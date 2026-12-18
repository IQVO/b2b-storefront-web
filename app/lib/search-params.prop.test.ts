import { describe, expect } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { PAGE_SIZE, SORTS, offsetFromUrl, paramsFromUrl, searchHref } from "./search-params.ts";
import type { SearchParams } from "./queries.ts";

const params = fcParams();
longPropTimeout();
const text = fc.string({ unit: "binary", minLength: 1, maxLength: 30 });

const searchParams: fc.Arbitrary<SearchParams> = fc.record(
  {
    q: text,
    categoryId: text,
    inStock: fc.constant(true),
    priceMin: fc.nat({ max: 10_000_000 }),
    priceMax: fc.nat({ max: 10_000_000 }),
    sort: fc.constantFrom(...SORTS.map((s) => s.id)),
  },
  { requiredKeys: [] },
);

const urlOf = (href: string) => new URL(`http://x.test${href}`);

describe("search params", () => {
  it.prop([searchParams], params)("searchHref then paramsFromUrl restores every filter", (p) => {
    const back = paramsFromUrl(urlOf(searchHref(p)));
    const want: SearchParams = { ...p, limit: PAGE_SIZE };
    for (const k of ["q", "categoryId", "inStock", "priceMin", "priceMax", "sort"] as const) expect(back[k]).toEqual(want[k]);
    expect(back.limit).toBe(PAGE_SIZE);
    expect(back.cursor).toBeUndefined();
  });

  it.prop([searchParams], params)("searchHref is a /search path, never carries the cursor or an empty value", (p) => {
    const href = searchHref(p);
    expect(href.startsWith("/search")).toBe(true);
    expect(href).not.toContain("cursor");
    expect(href).not.toMatch(/=(&|$)/);
  });

  it.prop([searchParams, text], params)("an override wins over the current filter; undefined removes it", (p, q) => {
    expect(paramsFromUrl(urlOf(searchHref(p, { q }))).q).toBe(q);
    expect(paramsFromUrl(urlOf(searchHref(p, { q: undefined }))).q).toBeUndefined();
  });

  it.prop([fc.string({ unit: "binary" })], params)("paramsFromUrl never throws on any query string, pins the page size, drops unknown sorts", (qs) => {
    const p = paramsFromUrl(urlOf(`/search?${qs}`));
    expect(p.limit).toBe(PAGE_SIZE);
    expect(p.sort === undefined || SORTS.some((s) => s.id === p.sort)).toBe(true);
    for (const n of [p.priceMin, p.priceMax]) expect(n === undefined || (Number.isInteger(n) && n >= 0)).toBe(true);
  });

  it.prop([fc.string({ unit: "binary" })], params)("an unknown sort is dropped, a known one is kept", (s) => {
    const sort = paramsFromUrl(urlOf(`/search?sort=${encodeURIComponent(s)}`)).sort;
    expect(sort).toBe(SORTS.find((x) => x.id === s)?.id);
  });

  it.prop([fc.record({ q: fc.constantFrom("", "x"), categoryId: fc.constantFrom("", "c"), priceMin: fc.constantFrom(undefined, 0, 5), inStock: fc.constantFrom(undefined, false, true) }, { requiredKeys: [] })], params)(
    "searchHref drops empty strings and false, keeps 0",
    (p) => {
      const sp = new URL(searchHref(p as never), "http://x.test").searchParams;
      expect(sp.get("q")).toBe(p.q || null);
      expect(sp.get("categoryId")).toBe(p.categoryId || null);
      expect(sp.get("inStock")).toBe(p.inStock ? "true" : null);
      expect(sp.get("priceMin")).toBe(p.priceMin === undefined ? null : String(p.priceMin));
    },
  );

  it.prop([fc.stringMatching(/^\d{0,9}$/)], params)("offsetFromUrl: 1 to 6 digits are an offset, everything else is 0", (v) => {
    const o = offsetFromUrl(urlOf(`/search?from=${v}`));
    expect(o).toBe(/^\d{1,6}$/.test(v) ? Number(v) : 0);
  });

  it.prop([fc.string({ unit: "binary" })], params)("offsetFromUrl is a non-negative integer below 1e6, and 0 for anything that is not 1-6 digits", (v) => {
    const o = offsetFromUrl(urlOf(`/search?from=${encodeURIComponent(v)}`));
    expect(Number.isInteger(o) && o >= 0 && o < 1_000_000).toBe(true);
    if (!/^\d{1,6}$/.test(v)) expect(o).toBe(0);
  });

  it.prop([fc.nat({ max: 999_999 })], params)("offsetFromUrl reads back a valid offset", (n) => {
    expect(offsetFromUrl(urlOf(`/search?from=${n}`))).toBe(n);
  });
});
