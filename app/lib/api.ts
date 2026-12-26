import type { Problem } from "./types.ts";

/** The ONLY backend base the browser bundle knows (ADR 0002, sensor no-network-url-in-bundle). */
export const API_BASE = "/api/b2b-storefront";

export class ApiError extends Error {
  readonly status: number;
  readonly problem: Problem | null;
  constructor(status: number, problem: Problem | null) {
    super(problem?.title ?? `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.problem = problem;
  }
  /** The short problem slug, e.g. "session-required" from /problems/session-required. */
  get slug(): string {
    return this.problem?.type.split("/").pop() ?? "";
  }
}

export interface CallOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** Deadline for the whole call; defaults to DEFAULT_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Server-side rendering only: an absolute base plus the forwarded cookie. */
  base?: string;
  cookie?: string;
  fetchImpl?: typeof fetch;
}

export interface CallResult<T> {
  status: number;
  data: T;
  setCookie: string[];
}

function parseProblem(text: string): Problem | null {
  try {
    const p = JSON.parse(text) as Partial<Problem>;
    return typeof p.type === "string" && typeof p.title === "string" && typeof p.status === "number" ? (p as Problem) : null;
  } catch {
    return null;
  }
}

/** Default deadline for one BFF call: no page may hang on a stuck upstream. */
export const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * One BFF call. Throws ApiError carrying the RFC 9457 problem on any non-2xx answer.
 * Every call has a deadline (DEFAULT_TIMEOUT_MS, or o.timeoutMs): when it passes the
 * fetch aborts and the promise rejects with a TimeoutError DOMException, so a stuck
 * upstream surfaces instead of pinning the loader forever. A caller's o.signal is
 * combined with the deadline — whichever fires first wins.
 */
export async function callRaw<T>(path: string, o: CallOptions = {}): Promise<CallResult<T>> {
  const headers: Record<string, string> = { Accept: "application/json, application/problem+json" };
  if (o.body !== undefined) headers["Content-Type"] = "application/json";
  const method = o.method ?? "GET";
  // Every POST and PATCH carries an Idempotency-Key: the caller's per-action key (reused on retry), else a fresh one.
  if (method === "POST" || method === "PATCH") headers["Idempotency-Key"] = o.idempotencyKey ?? crypto.randomUUID();
  if (o.cookie) headers["Cookie"] = o.cookie;
  const doFetch = o.fetchImpl ?? fetch;
  const init: RequestInit = { method, headers, credentials: "same-origin" };
  if (o.body !== undefined) init.body = JSON.stringify(o.body);
  const deadline = AbortSignal.timeout(o.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  init.signal = o.signal ? AbortSignal.any([o.signal, deadline]) : deadline;
  const res = await doFetch(`${o.base ?? API_BASE}${path}`, init);
  const text = await res.text();
  if (!res.ok) {
    const err = new ApiError(res.status, parseProblem(text));
    // 409 idempotency-key-reused is a bug in the page (one key reused for a different request), never retried.
    if (res.status === 409 && err.slug === "idempotency-key-reused") console.error("idempotency-key-reused: a key was reused for a different request", method, path.split("?")[0]);
    throw err;
  }
  const data = (text ? JSON.parse(text) : null) as T;
  return { status: res.status, data, setCookie: res.headers.getSetCookie?.() ?? [] };
}

export async function call<T>(path: string, o: CallOptions = {}): Promise<T> {
  return (await callRaw<T>(path, o)).data;
}

/**
 * Enrichment calls (a product card, a category tree a BFF may not serve yet) tolerate a
 * 404 and resolve null. Everything else — a timed-out call, a 5xx, a network failure —
 * propagates: loaders must surface real errors, not silently render a degraded page.
 */
export async function optional<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/** Path segment for an upstream id: encoded, so an id can never alter the route. */
export function seg(id: string): string {
  // "." and ".." survive encodeURIComponent, and a URL resolves them (also as %2E) to the parent route, so
  // `/carts/${seg("..")}/lines` would become `/lines`. They are never a valid id: send them as literal text (a 404).
  return encodeURIComponent(id === "." || id === ".." ? id.replaceAll(".", "%2E") : id);
}

export function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}
