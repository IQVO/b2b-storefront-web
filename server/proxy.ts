import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { traceUpstream } from "./observe.ts";

const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer", "host"]);

// Requests are parsed against this throwaway origin: a request target that carries its own
// authority (absolute-form "http://host/x" or protocol-relative "//host/x") resolves to a
// different host than a plain root-relative path, which is how we detect it.
const PARSE_ORIGIN = "http://request.target.invalid";

function rejectTarget(res: ServerResponse): void {
  res.writeHead(400, { "Content-Type": "application/problem+json" });
  res.end(JSON.stringify({ type: "/problems/invalid-request-target", title: "Invalid request target", status: 400 }));
}

/**
 * Upstream deadline: 20 s for every BFF call. The longest one is the quick order, whose whole submit the BFF
 * bounds at 15 s (its confirm budget), so one deadline serves every route.
 */
export const UPSTREAM_TIMEOUT_MS = 20_000;

export interface ProxyLimits { defaultMs: number }
const LIMITS: ProxyLimits = { defaultMs: UPSTREAM_TIMEOUT_MS };

function problem(res: ServerResponse, status: number, slug: string, title: string): void {
  res.writeHead(status, { "Content-Type": "application/problem+json" });
  res.end(JSON.stringify({ type: `/problems/${slug}`, title, status }));
}

/**
 * Local/dev reverse proxy for /api/b2b-storefront to the BFF (BFF_URL). In the cluster the gateway
 * routes that prefix itself; this keeps `npm start` single-origin so the b2b_state cookie flows.
 *
 * The upstream origin is pinned to `bffUrl`: scheme, host and port of the outgoing request come
 * from that trusted setting alone, and only the path and query of the incoming request are
 * forwarded. A request target with its own authority is rejected with 400 rather than followed,
 * so the proxy cannot be pointed at an arbitrary host (SSRF).
 */
export function proxyToBff(bffUrl: string, req: IncomingMessage, res: ServerResponse, limits: ProxyLimits = LIMITS): void {
  let incoming: URL;
  try {
    incoming = new URL(req.url ?? "/", PARSE_ORIGIN);
  } catch {
    return rejectTarget(res);
  }
  if (incoming.host !== new URL(PARSE_ORIGIN).host) return rejectTarget(res);

  const base = new URL(bffUrl);
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !HOP.has(k)));
  const finish = traceUpstream(req.method, base, incoming.pathname, headers);
  const doRequest = base.protocol === "https:" ? httpsRequest : httpRequest;
  const up = doRequest(base, { method: req.method, path: `${incoming.pathname}${incoming.search}`, headers }, (r) => {
    const out = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !HOP.has(k)));
    res.writeHead(r.statusCode ?? 502, out);
    r.pipe(res);
    r.once("close", () => finish(r.statusCode));
  });
  let timedOut = false;
  up.setTimeout(limits.defaultMs, () => {
    timedOut = true;
    up.destroy(new Error("upstream timeout"));
  });
  up.on("error", () => {
    finish();
    if (res.headersSent) res.destroy();
    else if (timedOut) problem(res, 504, "gateway-timeout", "The store took too long to answer");
    else problem(res, 503, "upstream-unavailable", "The store is temporarily unavailable");
  });
  req.pipe(up);
}
