// Structured JSON logs on stdout (ADR 0010). Also bundled into the SSR build through app/entry.server.tsx, so it
// depends only on @opentelemetry/api (whose globals both copies share) and process.env.
import { trace } from "@opentelemetry/api";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
export type Level = keyof typeof LEVELS;
type Fields = Record<string, string | number | boolean | undefined>;

const threshold = (): number => {
  const name = (process.env["LOG_LEVEL"] ?? "info").toLowerCase();
  return Object.hasOwn(LEVELS, name) ? LEVELS[name as Level] : LEVELS.info;
};

/** Makes a value that may carry caller input safe to log: one line, no query string, bounded length. */
export function sanitise(value: string): string {
  return value.replace(/\?[^\s"']*/g, "?…").replace(/[\p{Cc}\u2028\u2029]+/gu, " ").slice(0, 300);
}

function write(level: Level, msg: string, fields: Fields = {}): void {
  if (LEVELS[level] < threshold()) return;
  const span = trace.getActiveSpan()?.spanContext();
  process.stdout.write(
    `${JSON.stringify({
      time: new Date().toISOString(),
      level: level.toUpperCase(),
      msg,
      service: process.env["OTEL_SERVICE_NAME"] || "b2b-storefront-web",
      ...(span ? { trace_id: span.traceId, span_id: span.spanId } : {}),
      ...fields,
    })}\n`,
  );
}

export const log = {
  debug: (msg: string, fields?: Fields) => write("debug", msg, fields),
  info: (msg: string, fields?: Fields) => write("info", msg, fields),
  warn: (msg: string, fields?: Fields) => write("warn", msg, fields),
  error: (msg: string, fields?: Fields) => write("error", msg, fields),
};

/**
 * The loggable part of a thrown value: its class and a sanitised message, never the stack or the value itself.
 * Messages that quote data are replaced or masked: parse errors quote the parsed body, an ApiError carries the
 * upstream problem's text, and runtime errors quote offending values in double quotes.
 */
export function errorFields(error: unknown): { error_type: string; error: string } {
  if (!(error instanceof Error)) return { error_type: typeof error, error: "non-Error thrown" };
  return { error_type: error.name, error: sanitise(describe(error)) };
}

function describe(error: Error): string {
  if (error.name === "SyntaxError") return "invalid syntax in parsed data";
  if (error.name === "ApiError") return `HTTP ${Number((error as Error & { status?: unknown }).status) || "error"}`;
  return error.message.replace(/\/\/[^/\s"']*@/g, "//").replace(/"[^"]*"/g, '"…"');
}
