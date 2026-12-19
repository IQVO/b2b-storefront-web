import { describe, expect } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { API_BASE, ApiError, call, callRaw, optional, query, seg } from "./api.ts";

const params = fcParams();
longPropTimeout();
const text = fc.string({ unit: "binary" });

const respond = (status: number, body: string) => async () => new Response(status === 204 || status === 205 ? null : body, { status });
const fetchOf = (status: number, body: string) => respond(status, body) as unknown as typeof fetch;

describe("seg / query", () => {
  const routeChars = fc.string({ unit: fc.constantFrom(..."/?#&=:%@+ \t\n.a1;\\") });
  const isDotSegment = (id: string) => id === "." || id === "..";
  const traversal = fc.constantFrom(".", "..", "%2e%2e", "%2E", "../..", "a/../b", "/", "\\");
  it.prop([fc.oneof(fc.string({ unit: "binary" }), routeChars, traversal)], params)("seg round-trips and can never alter the route", (id) => {
    const s = seg(id);
    // The two dot segments are the one exception to the round trip: they go out as literal text ("%2E" per dot).
    expect(decodeURIComponent(s)).toBe(isDotSegment(id) ? id.replaceAll(".", "%2E") : id);
    expect(s).not.toMatch(/[/?#\s]/);
    // As a path segment of a real URL it stays exactly one segment of the same route: no dot-segment climb.
    const url = new URL(`${API_BASE}/carts/${s}/lines`, "http://x.test");
    expect(url.pathname.split("/")).toHaveLength(`${API_BASE}/carts/x/lines`.split("/").length);
    expect(url.pathname.startsWith(`${API_BASE}/carts/`) && url.pathname.endsWith("/lines")).toBe(true);
    expect(url.search + url.hash).toBe("");
  });

  it.prop(
    [fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), fc.oneof(text, fc.double({ noNaN: true }), fc.boolean(), fc.constant(undefined), fc.constant(null)))],
    params,
  )("query keeps exactly the defined, non-empty entries and decodes back", (obj) => {
    const q = query(obj);
    const want = Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== "");
    if (want.length === 0) {
      expect(q).toBe("");
      return;
    }
    expect(q.startsWith("?")).toBe(true);
    const got = new URLSearchParams(q.slice(1));
    expect([...got.keys()].length).toBe(want.length);
    for (const [k, v] of want) expect(got.get(k)).toBe(String(v));
  });
});

describe("callRaw / call", () => {
  it.prop([fc.integer({ min: 200, max: 599 }).filter((s) => s > 299 && s !== 304), text], params)(
    "every non-2xx answer, whatever the body, is an ApiError carrying that status",
    async (status, body) => {
      const err = await call("/x", { fetchImpl: fetchOf(status, body) }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(status);
      expect(typeof (err as ApiError).slug).toBe("string");
    },
  );

  const problemLike = fc.record(
    { type: fc.oneof(fc.string(), fc.integer()), title: fc.oneof(fc.string(), fc.integer()), status: fc.oneof(fc.integer(), fc.string()), detail: fc.string() },
    { requiredKeys: [] },
  );
  it.prop([fc.integer({ min: 400, max: 599 }), fc.oneof(fc.jsonValue(), problemLike)], params)(
    "a problem is exposed only when it has a string type, a string title and a numeric status",
    async (status, v) => {
      const err = (await call("/x", { fetchImpl: fetchOf(status, JSON.stringify(v)) }).catch((e: unknown) => e)) as ApiError;
      const o = (typeof v === "object" && v !== null && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
      const valid = typeof o["type"] === "string" && typeof o["title"] === "string" && typeof o["status"] === "number";
      expect(err.problem !== null).toBe(valid);
      if (!valid) expect(err.slug).toBe("");
    },
  );

  it.prop([fc.jsonValue().filter((v) => v !== null)], params)("a 2xx JSON body comes back unchanged", async (body) => {
    const r = await callRaw("/x", { fetchImpl: fetchOf(200, JSON.stringify(body)) });
    expect(r.status).toBe(200);
    expect(r.data).toEqual(JSON.parse(JSON.stringify(body))); // JSON has no -0
  });

  it.prop([fc.stringMatching(/^\/[a-z0-9/_-]{0,20}$/), fc.constantFrom("GET", "POST", "PUT", "PATCH", "DELETE"), fc.option(fc.uuid(), { nil: undefined })], params)(
    "the request goes to API_BASE + path; POST and PATCH always carry an Idempotency-Key (the caller's when given)",
    async (path, method, key) => {
      let seen: { url: string; headers: Record<string, string> } | undefined;
      const fetchImpl = (async (url: string, init: RequestInit) => {
        seen = { url, headers: init.headers as Record<string, string> };
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch;
      await call(path, { method: method as "GET", fetchImpl, ...(key ? { idempotencyKey: key } : {}) });
      expect(seen?.url).toBe(`${API_BASE}${path}`);
      const sent = seen?.headers["Idempotency-Key"];
      if (method === "POST" || method === "PATCH") expect(key ? sent === key : typeof sent === "string" && sent.length > 0).toBe(true);
      else expect(sent).toBeUndefined();
    },
  );

  it.prop([fc.integer({ min: 200, max: 599 }).filter((s) => s > 299 && s !== 304), text], params)(
    "optional resolves null only for a 404 and rethrows everything else unchanged",
    async (status, body) => {
      const r = await optional(call("/x", { fetchImpl: fetchOf(status, body) })).then(
        (v) => ({ v }),
        (e: unknown) => ({ e }),
      );
      if (status === 404) expect(r).toEqual({ v: null });
      else expect((r as { e: unknown }).e).toBeInstanceOf(ApiError);
    },
  );
});
