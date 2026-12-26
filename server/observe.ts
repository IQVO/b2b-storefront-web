// HTTP instrumentation of the SSR server (ADR 0010): one server span, one http.server.request.duration point and
// one log line per request, and a client span for each call the /api proxy makes. Health probes are not observed.
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { context, metrics, propagation, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Attributes } from "@opentelemetry/api";
import { errorFields, log } from "./log.ts";
import { routeOf } from "./routes.ts";

const SCOPE = "b2b-storefront-web/server";
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const methodOf = (method: string | undefined): string => (method && METHODS.has(method) ? method : "_OTHER");

function duration(name: string, seconds: number, attributes: Attributes): void {
  metrics.getMeter(SCOPE).createHistogram(name, { unit: "s", advice: { explicitBucketBoundaries: BUCKETS } }).record(seconds, attributes);
}

const pathOf = (url: string | undefined): string => {
  try {
    return new URL(`http://local${url ?? "/"}`).pathname;
  } catch {
    return "";
  }
};

export type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<unknown> | unknown;

/** The request listener: answers the probes itself and observes everything else. */
export function observe(handler: Handler): (req: IncomingMessage, res: ServerResponse) => void {
  const fail = (res: ServerResponse) => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  };
  return (req, res) => {
    const path = pathOf(req.url);
    if (path === "/healthz" || path === "/readyz") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      return void res.end("ok");
    }
    const started = performance.now();
    const method = methodOf(req.method);
    const route = routeOf(path);
    const given = req.headers["x-request-id"];
    const requestId = typeof given === "string" && /^[\w.:-]{1,64}$/.test(given) ? given : randomUUID();
    req.headers["x-request-id"] = requestId;

    const parent = propagation.extract(ROOT_CONTEXT, req.headers);
    const span = trace.getTracer(SCOPE).startSpan(
      `${method} ${route}`,
      { kind: SpanKind.SERVER, attributes: { "http.request.method": method, "http.route": route, "url.scheme": "http" } },
      parent,
    );
    const active = trace.setSpan(parent, span);

    res.once("close", () =>
      context.with(active, () => {
        const status = res.statusCode;
        const seconds = (performance.now() - started) / 1000;
        span.setAttribute("http.response.status_code", status);
        if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR }).setAttribute("error.type", String(status));
        duration("http.server.request.duration", seconds, {
          "http.request.method": method,
          "http.route": route,
          "http.response.status_code": status,
          "url.scheme": "http",
        });
        log[status >= 500 ? "error" : "info"]("request", {
          request_id: requestId,
          method,
          route,
          status,
          duration_ms: Math.round(seconds * 1000),
          ...(res.writableFinished ? {} : { aborted: true }),
        });
        span.end();
      }),
    );

    context.with(active, () => {
      void (async () => handler(req, res))().catch((error: unknown) => {
        span.recordException({ name: errorFields(error).error_type, message: errorFields(error).error });
        log.error("request failed", errorFields(error));
        fail(res);
      });
    });
  };
}

/**
 * A client span for one proxied call. Replaces whatever trace headers the browser sent in `headers` with this
 * span's W3C context, and returns the function that ends the span with the upstream status (or a failure).
 */
export function traceUpstream(method: string | undefined, upstream: URL, pathname: string, headers: Record<string, unknown>): (status?: number) => void {
  const started = performance.now();
  const verb = methodOf(method);
  const route = routeOf(pathname);
  const base = { "http.request.method": verb, "server.address": upstream.hostname, "server.port": Number(upstream.port || (upstream.protocol === "https:" ? 443 : 80)) };
  const span = trace.getTracer(SCOPE).startSpan(`${verb} ${route}`, {
    kind: SpanKind.CLIENT,
    attributes: { ...base, "url.path": route, "url.full": `${upstream.origin}${route}` },
  });
  for (const field of ["traceparent", "tracestate", "baggage"]) delete headers[field];
  propagation.inject(trace.setSpan(context.active(), span), headers);

  let done = false;
  return (status) => {
    if (done) return;
    done = true;
    const failed = status === undefined || status >= 400;
    if (status !== undefined) span.setAttribute("http.response.status_code", status);
    if (failed) span.setStatus({ code: SpanStatusCode.ERROR }).setAttribute("error.type", String(status ?? "upstream_unavailable"));
    duration("http.client.request.duration", (performance.now() - started) / 1000, { ...base, ...(status === undefined ? {} : { "http.response.status_code": status }) });
    span.end();
  };
}
