import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, callRaw } from "./api.ts";

// Exact request shape and error decoding of the one BFF client (ADR 0002), pinned with a recording fetch.
interface Seen {
  url: string;
  init: RequestInit;
}
function stub(status: number, body: string, headers: Record<string, string> = {}): { fetchImpl: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(body === "" ? null : body, { status, headers });
  }) as unknown as typeof fetch;
  return { fetchImpl, seen };
}
const problem = (status: number, slug: string) => JSON.stringify({ type: `/problems/${slug}`, title: "T", status });

afterEach(() => vi.restoreAllMocks());

describe("callRaw request shape", () => {
  it("a GET sends exactly Accept, no body, no Content-Type, no Cookie, no Idempotency-Key", async () => {
    const { fetchImpl, seen } = stub(200, "{}");
    await callRaw("/carts", { fetchImpl });
    expect(seen[0]?.url).toBe("/api/b2b-storefront/carts");
    // toStrictEqual: a header or body key that is present but undefined is a difference too.
    expect(seen[0]?.init.headers).toStrictEqual({ Accept: "application/json, application/problem+json" });
    expect(Object.keys(seen[0]?.init ?? {})).not.toContain("body");
    expect(seen[0]?.init.method).toBe("GET");
  });

  it("a server-side call forwards the cookie, a body is JSON with its Content-Type", async () => {
    const { fetchImpl, seen } = stub(200, "{}");
    await callRaw("/x", { fetchImpl, method: "PUT", body: { a: 1 }, cookie: "b2b_state=z", base: "http://bff/api/b2b-storefront" });
    expect(seen[0]?.url).toBe("http://bff/api/b2b-storefront/x");
    expect(seen[0]?.init.headers).toEqual({ Accept: "application/json, application/problem+json", "Content-Type": "application/json", Cookie: "b2b_state=z" });
    expect(seen[0]?.init.body).toBe('{"a":1}');
  });

  it("answers the Set-Cookie list, empty when the runtime has no getSetCookie", async () => {
    const { fetchImpl } = stub(200, "{}");
    const plain = (async (u: string, i: RequestInit) => {
      const r = await fetchImpl(u, i);
      Object.defineProperty(r.headers, "getSetCookie", { value: undefined });
      return r;
    }) as unknown as typeof fetch;
    expect((await callRaw("/x", { fetchImpl: plain })).setCookie).toEqual([]);
    const { fetchImpl: withCookie } = stub(200, "{}", { "Set-Cookie": "b2b_state=a; Path=/" });
    expect((await callRaw("/x", { fetchImpl: withCookie })).setCookie).toEqual(["b2b_state=a; Path=/"]);
  });
});

describe("callRaw errors", () => {
  it("an ApiError is named ApiError and carries the problem only when type, title and status are all present", async () => {
    for (const [body, kept] of [
      [problem(400, "x"), true],
      [JSON.stringify({ title: "T", status: 400 }), false],
      [JSON.stringify({ type: "/problems/x", status: 400 }), false],
      [JSON.stringify({ type: "/problems/x", title: "T" }), false],
      ["not json", false],
    ] as const) {
      const { fetchImpl } = stub(400, body);
      const e = await callRaw("/x", { fetchImpl }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).name).toBe("ApiError");
      expect((e as ApiError).problem !== null).toBe(kept);
      expect((e as ApiError).message).toBe(kept ? "T" : "HTTP 400");
    }
  });

  it("logs exactly the 409 idempotency-key-reused answer (a page bug), nothing else", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const [status, slug] of [[409, "cart-closed"], [400, "idempotency-key-reused"], [422, "validation-failed"]] as const) {
      await callRaw("/x", { fetchImpl: stub(status, problem(status, slug)).fetchImpl }).catch(() => undefined);
    }
    expect(log).not.toHaveBeenCalled();
    await callRaw("/carts", { method: "POST", fetchImpl: stub(409, problem(409, "idempotency-key-reused")).fetchImpl }).catch(() => undefined);
    expect(log).toHaveBeenCalledWith("idempotency-key-reused: a key was reused for a different request", "POST", "/carts");
  });
});
