// @vitest-environment node
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { InMemoryMetricExporter, AggregationTemporality, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { log, sanitise } from "./log.ts";
import { observe } from "./observe.ts";
import { proxyToBff } from "./proxy.ts";
import { API_BASE, API_ROUTES, PAGE_ROUTES, routeOf } from "./routes.ts";
import { startTelemetry } from "./telemetry.ts";

const spans = new InMemorySpanExporter();
const points = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
const reader = new PeriodicExportingMetricReader({ exporter: points, exportIntervalMillis: 60_000 });
const lines: Record<string, unknown>[] = [];
const upstream: IncomingHttpHeaders[] = [];
const TRACE = "0af7651916cd43dd8448eb211c80319c";
const PARENT = `00-${TRACE}-b7ad6b7169203331-01`;

let stop: () => Promise<void>;
let bff: Server;
let web: Server;
let origin = "";

const listen = async (server: Server) => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

beforeAll(async () => {
  stop = startTelemetry({ spanProcessors: [new SimpleSpanProcessor({ exporter: spans })], metricReaders: [reader] });
  bff = createServer((req, res) => {
    upstream.push(req.headers);
    res.writeHead(req.url?.includes("/orders") ? 503 : 200).end("{}");
  });
  const bffUrl = await listen(bff);
  web = createServer(
    observe(async (req, res) => {
      if (req.url?.startsWith(API_BASE)) return proxyToBff(bffUrl, req, res);
      if (req.url === "/account") throw new Error("boom token=?secret=1");
      // What an SSR loader does: a fetch to the BFF with an id and a search in the URL.
      await (await fetch(`${bffUrl}${API_BASE}/products/item-42?q=private`)).text();
      res.writeHead(200).end("page");
    }),
  );
  origin = await listen(web);
});

afterAll(async () => {
  web.close();
  bff.close();
  await stop();
});

beforeEach(() => {
  spans.reset();
  lines.length = 0;
  upstream.length = 0;
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    const text = String(chunk);
    if (text.startsWith("{")) lines.push(JSON.parse(text) as Record<string, unknown>);
    return true;
  });
});

const call = async (path: string, headers: Record<string, string> = {}, expectedSpans = 1) => {
  // node:http, not fetch: the instrumented fetch would add a client span of the test itself.
  const { request } = await import("node:http");
  const status = await new Promise<number>((done) => request(`${origin}${path}`, { headers }, (r) => r.resume().on("end", () => done(r.statusCode ?? 0))).end());
  // Spans reach the exporter once the async resource detectors have resolved, so wait for them as well as the log.
  await vi.waitFor(() => {
    expect(spans.getFinishedSpans().length).toBeGreaterThanOrEqual(expectedSpans);
    expect(lines.filter((l) => l["msg"] === "request")).toHaveLength(Math.min(expectedSpans, 1));
  });
  return status;
};
const span = (kind: number) => spans.getFinishedSpans().find((s) => s.kind === kind)!;
const [SERVER, CLIENT] = [1, 2];

describe("observe", () => {
  it("joins the caller's trace and carries it into an SSR loader's fetch", async () => {
    expect(await call("/products/item-42?q=private", { traceparent: PARENT, cookie: "sid=s3cret" }, 2)).toBe(200);

    const server = span(SERVER);
    const client = span(CLIENT);
    expect(server.name).toBe("GET /products/:id");
    expect(server.spanContext().traceId).toBe(TRACE);
    expect(client.spanContext().traceId).toBe(TRACE);
    expect(client.parentSpanContext?.spanId).toBe(server.spanContext().spanId);
    expect(upstream[0]?.["traceparent"]).toBe(`00-${TRACE}-${client.spanContext().spanId}-01`);
    expect(client.attributes["url.path"]).toBe(`${API_BASE}/products/{id}`);
    expect(JSON.stringify([client.attributes, server.attributes, lines])).not.toMatch(/item-42|private|s3cret/);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ msg: "request", route: "/products/:id", status: 200, trace_id: TRACE, span_id: server.spanContext().spanId });
  });

  it("replaces the browser's trace headers on a proxied call and marks an upstream failure", async () => {
    expect(await call(`${API_BASE}/orders/o-1`, { traceparent: PARENT, baggage: "a=b", "x-request-id": "req-1" }, 2)).toBe(503);

    const client = span(CLIENT);
    expect(upstream[0]?.["traceparent"]).toBe(`00-${TRACE}-${client.spanContext().spanId}-01`);
    expect(upstream[0]?.["x-request-id"]).toBe("req-1");
    expect(client.attributes).toMatchObject({ "url.path": `${API_BASE}/orders/{id}`, "http.response.status_code": 503, "error.type": "503" });
    expect(span(SERVER).status.code).toBe(2);
    expect(lines[0]).toMatchObject({ level: "ERROR", request_id: "req-1" });
  });

  it("ends the client span as failed when the BFF cannot be reached", async () => {
    const down = createServer(observe((req, res) => proxyToBff("http://127.0.0.1:1", req, res)));
    const url = await listen(down);
    const before = origin;
    origin = url;
    expect(await call(`${API_BASE}/carts`, {}, 2)).toBe(503);
    origin = before;
    down.close();
    expect(span(CLIENT).attributes["error.type"]).toBe("upstream_unavailable");
    expect(span(CLIENT).status.code).toBe(2);
  });

  it("answers 500 and records a sanitised exception when the handler throws", async () => {
    expect(await call("/account")).toBe(500);
    expect(span(SERVER).events[0]?.attributes?.["exception.message"]).toBe("boom token=?…");
    expect(JSON.stringify(lines)).not.toContain("secret=1");
  });

  it("does not observe the health probes", async () => {
    expect(await call("/healthz", {}, 0)).toBe(200);
    expect(spans.getFinishedSpans()).toHaveLength(0);
    expect(lines).toHaveLength(0);
  });

  it("records the duration histograms with bounded routes, and runtime metrics", async () => {
    await call("/no/such/page/123");
    await reader.forceFlush();
    const all = points.getMetrics().at(-1)!.scopeMetrics.flatMap((s) => s.metrics);
    const server = all.find((m) => m.descriptor.name === "http.server.request.duration")!;
    expect(server.descriptor.unit).toBe("s");
    const routes = server.dataPoints.map((p) => p.attributes["http.route"]);
    expect(routes).toContain("unmatched");
    expect(routes).not.toContain("/no/such/page/123");
    expect(all.some((m) => m.descriptor.name === "http.client.request.duration")).toBe(true);
    expect(all.some((m) => m.descriptor.name.startsWith("nodejs.") || m.descriptor.name.startsWith("v8js."))).toBe(true);
  });
});

describe("log", () => {
  it("honours LOG_LEVEL", () => {
    vi.stubEnv("LOG_LEVEL", "warn");
    log.info("hidden");
    log.warn("shown");
    vi.unstubAllEnvs();
    expect(lines.map((l) => l["msg"])).toEqual(["shown"]);
  });

  it("keeps one line without a query string", () => {
    expect(sanitise("a\nb /x?token=1")).toBe("a b /x?…");
  });
});

describe("routeOf", () => {
  it("lists exactly the pages of app/routes.ts", () => {
    const source = readFileSync("app/routes.ts", "utf8");
    const pages = ["/", ...[...source.matchAll(/route\("([^"]+)"/g)].map((m) => `/${m[1]}`)];
    expect([...PAGE_ROUTES].sort()).toEqual(pages.sort());
  });

  it("lists exactly the operations of the pinned BFF spec", () => {
    const spec = readFileSync("openapi/b2b-storefront-bff.yaml", "utf8");
    expect([...API_ROUTES].sort()).toEqual([...spec.matchAll(/^ {2}(\/\S+):$/gm)].map((m) => m[1]!).sort());
  });

  it.each([
    ["/", "/"],
    ["/_root.data", "/"],
    ["/orders/123.data", "/orders/:id"],
    ["/search/", "/search"],
    ["/assets/entry-abc.js", "/assets/*"],
    ["/__manifest", "/__manifest"],
    [`${API_BASE}/carts/c1/lines/i1`, `${API_BASE}/carts/{id}/lines/{item}`],
    [`${API_BASE}/nope/1`, `${API_BASE}/*`],
    ["/wp-admin", "unmatched"],
  ])("%s -> %s", (path, route) => expect(routeOf(path)).toBe(route));
});
