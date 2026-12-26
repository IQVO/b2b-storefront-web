import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequestListener } from "@react-router/node";
import { log } from "./log.ts";
import { observe } from "./observe.ts";
import { proxyToBff } from "./proxy.ts";
import { serveStatic } from "./static.ts";
import { createStubHandler } from "./stub-handler.ts";
import { startTelemetry } from "./telemetry.ts";

// Before anything serves or fetches: registers the propagator, the tracer and meter providers.
const stopTelemetry = startTelemetry();

const root = resolve(import.meta.dirname, "..", "build");
const port = Number(process.env["PORT"] ?? 3000);
const bff = process.env["BFF_URL"] ?? "http://127.0.0.1:8080";
const useStub = process.env["STOREFRONT_STUB"] === "1";

const build = (await import(pathToFileURL(resolve(root, "server", "index.js")).href)) as Parameters<typeof createRequestListener>[0]["build"];
const ssr = createRequestListener({ build, mode: "production" });
const stub = useStub ? createStubHandler() : null;

if (useStub) {
  // The SSR loaders reach the BFF over loopback; with the stub that is this very process.
  process.env["BFF_URL"] = `http://127.0.0.1:${port}`;
}

const server = createServer(
  observe(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://local").pathname;
    if (path === "/api/b2b-storefront" || path.startsWith("/api/b2b-storefront/")) {
      if (stub && (await stub(req, res))) return;
      return proxyToBff(bff, req, res);
    }
    if (serveStatic(resolve(root, "client"), req, res)) return;
    ssr(req, res);
  }),
);

server.listen(port, () => {
  log.info(`b2b-storefront-web listening on :${port}`, { bff: useStub ? "stub" : new URL(bff).origin });
});

// Drain, then flush the buffered spans and metrics. The timer covers a connection that never closes.
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await stopTelemetry();
  process.exit(0);
};
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    server.close(() => void stop());
    setTimeout(() => void stop(), 20_000).unref();
  });
}
