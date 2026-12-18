// @vitest-environment node
import { EventEmitter } from "node:events";
import type * as Http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, vi } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { proxyToBff } from "./proxy.ts";

const params = fcParams();
longPropTimeout();

// Capture what the proxy would dial: no sockets, so thousands of cases run in milliseconds.
const dialled: { target: unknown; options: { path: string; headers: Record<string, string> } }[] = [];
vi.mock("node:http", async (importOriginal) => ({
  ...(await importOriginal<typeof Http>()),
  request: (target: unknown, options: { path: string; headers: Record<string, string> }) => {
    dialled.push({ target, options });
    return Object.assign(new PassThrough(), { setTimeout: () => undefined });
  },
}));

const BFF = "http://bff.internal:8080";

function run(url: string, headers: Record<string, string> = {}) {
  const req = Object.assign(new PassThrough(), { url, method: "GET", headers }) as unknown as IncomingMessage;
  const sent: { status?: number; body?: string } = {};
  const res = new EventEmitter() as unknown as ServerResponse;
  Object.assign(res, {
    headersSent: false,
    writeHead: (status: number) => {
      sent.status = status;
    },
    end: (body?: string) => {
      sent.body = body;
    },
  });
  proxyToBff(BFF, req, res);
  return sent;
}

// Targets a browser never sends, mixed with arbitrary text.
const target = fc.oneof(
  fc.string({ unit: "binary" }),
  fc.webUrl(),
  fc.webPath().map((p) => `/api/b2b-storefront${p}`),
  fc.constantFrom("//evil.test/x", "http://evil.test/", "https://evil.test:9/", "///evil.test", "/\\evil.test/", "\\\\evil.test", "http:evil.test", "@evil.test", "/api/b2b-storefront/../../x"),
  fc.tuple(fc.constantFrom("//", "http://", "/\\", "\\\\", "/", ""), fc.domain(), fc.webPath()).map(([a, b, c]) => `${a}${b}${c}`),
);

describe("proxyToBff", () => {
  beforeEach(() => {
    dialled.length = 0;
  });

  it.prop([target], params)(
    "SSRF: any request target either gets a 400 problem and no upstream call, or dials exactly the configured BFF origin with a root-relative path",
    (url) => {
      const sent = run(url);
      if (dialled.length === 0) {
        expect(sent.status).toBe(400);
        expect(JSON.parse(sent.body ?? "{}")).toMatchObject({ type: "/problems/invalid-request-target", status: 400 });
        return;
      }
      expect(dialled).toHaveLength(1);
      expect(new URL(dialled[0]!.target as string).origin).toBe(BFF);
      const path = dialled[0]!.options.path;
      expect(path.startsWith("/")).toBe(true);
      expect([...path].some((c) => c <= " " || c === "\u007f")).toBe(false); // no whitespace or control character: no request splitting
      expect(sent.status).toBeUndefined();
    },
  );

  it.prop([fc.constantFrom("//", "http://", "https://"), fc.domain(), fc.webPath()], params)(
    "a request target that names its own authority is refused, never rewritten onto the BFF",
    (lead, host, path) => {
      const sent = run(`${lead}${host}${path}`);
      expect(dialled).toHaveLength(0);
      expect(sent.status).toBe(400);
    },
  );

  it.prop([fc.webPath(), fc.option(fc.webQueryParameters(), { nil: undefined })], params)("a plain root-relative request is forwarded with its path and query unchanged", (p, qs) => {
    const url = `/api/b2b-storefront${p}${qs ? `?${qs}` : ""}`;
    const parsed = new URL(url, "http://x.invalid");
    run(url);
    expect(dialled).toHaveLength(1);
    expect(dialled[0]!.options.path).toBe(`${parsed.pathname}${parsed.search}`);
  });

  it.prop([fc.dictionary(fc.constantFrom("host", "connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer", "cookie", "x-a", "accept"), fc.string({ minLength: 1, maxLength: 8 }))], params)(
    "hop-by-hop headers and the browser's Host never reach the BFF; every other header does, unchanged",
    (headers) => {
      run("/api/b2b-storefront/carts", headers);
      const out = dialled[0]!.options.headers;
      for (const h of ["host", "connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer"]) expect(out).not.toHaveProperty(h);
      for (const [k, v] of Object.entries(headers)) {
        if (!["host", "connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer"].includes(k)) expect(out[k]).toBe(v);
      }
    },
  );
});
