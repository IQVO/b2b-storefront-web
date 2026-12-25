// OpenTelemetry setup of the SSR server (ADR 0010). Traces and metrics go over OTLP/gRPC to
// OTEL_EXPORTER_OTLP_ENDPOINT; without it nothing is exported, but trace context is still created and propagated.
// Exporting is asynchronous, so an unreachable collector never slows or fails a request.
import { diag, DiagLogLevel } from "@opentelemetry/api";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-grpc";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-grpc";
import { RuntimeNodeInstrumentation } from "@opentelemetry/instrumentation-runtime-node";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { PeriodicExportingMetricReader, type IMetricReader } from "@opentelemetry/sdk-metrics";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor, NoopSpanProcessor, type SpanProcessor } from "@opentelemetry/sdk-trace";
import { log, sanitise } from "./log.ts";
import { routeOf } from "./routes.ts";

export interface TelemetryOverrides { spanProcessors?: SpanProcessor[]; metricReaders?: IMetricReader[] }

const SHUTDOWN_TIMEOUT_MS = 5_000;

/** Starts the SDK and returns the flush-and-stop function. The sampler comes from OTEL_TRACES_SAMPLER. */
export function startTelemetry(overrides: TelemetryOverrides = {}): () => Promise<void> {
  const exporting = Boolean(process.env["OTEL_EXPORTER_OTLP_ENDPOINT"]);
  const report = (message: string) => log.warn("opentelemetry", { error: sanitise(message) });
  diag.setLogger({ error: report, warn: report, info: () => {}, debug: () => {}, verbose: () => {} }, { logLevel: DiagLogLevel.WARN, suppressOverrideMessage: true });

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      "service.name": process.env["OTEL_SERVICE_NAME"] || "b2b-storefront-web",
      "service.version": process.env["SERVICE_VERSION"] || "dev",
      "deployment.environment.name": process.env["ENVIRONMENT"] || "local",
    }),
    spanProcessors: overrides.spanProcessors ?? [exporting ? new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }) : new NoopSpanProcessor()],
    metricReaders: overrides.metricReaders ?? (exporting ? [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter() })] : []),
    logRecordProcessors: [],
    instrumentations: [
      new RuntimeNodeInstrumentation(),
      // The SSR loaders' fetch calls: client span, W3C headers. Ids and query strings never reach the span.
      new UndiciInstrumentation({
        requestHook: (span, request) => {
          const path = routeOf(new URL(request.path, "http://upstream.invalid").pathname);
          span.setAttributes({ "url.full": `${new URL(request.origin).origin}${path}`, "url.path": path, "url.query": "" });
        },
      }),
    ],
  });
  sdk.start();

  return async () => {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>((done) => (timer = setTimeout(done, SHUTDOWN_TIMEOUT_MS)));
    await Promise.race([sdk.shutdown().catch((error: unknown) => report(String(error))), deadline]);
    clearTimeout(timer);
  };
}
