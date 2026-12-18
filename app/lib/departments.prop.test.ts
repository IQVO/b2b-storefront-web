import { describe, expect } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { ILLUSTRATED, breadcrumb, categoryNames, departmentSlug, departments, illustrationFor, mediaSrc, priceBand } from "./departments.ts";
import { CART_ID_PARAM, cartIdSearch, isCartId } from "./cart-link.ts";
import { lineCount } from "./cart-session.ts";
import type { Cart, Category, CategoryList } from "./types.ts";

const params = fcParams();
longPropTimeout();

const category: fc.Arbitrary<Category> = fc.record(
  {
    categoryId: fc.integer({ min: 0, max: 9 }).map((n) => `c${n}`),
    name: fc.string({ maxLength: 12 }),
    parentId: fc.option(fc.integer({ min: 0, max: 9 }).map((n) => `c${n}`), { nil: undefined }),
    purchasableCount: fc.integer({ min: 0, max: 3 }),
  },
  { requiredKeys: ["categoryId", "name", "purchasableCount"] },
) as fc.Arbitrary<Category>;
const categoryList = fc.record({ categories: fc.array(category, { maxLength: 12 }) }) as fc.Arbitrary<CategoryList>;

describe("departments", () => {
  it.prop([fc.option(categoryList, { nil: null })], params)("departments are roots only, and with a buyable one they are all buyable", (list) => {
    const ds = departments(list);
    for (const d of ds) expect(d.parentId).toBeFalsy();
    const roots = (list?.categories ?? []).filter((c) => !c.parentId);
    const buyable = roots.filter((c) => c.purchasableCount > 0);
    expect(ds).toEqual(buyable.length > 0 ? buyable : roots);
  });

  it.prop([fc.option(categoryList, { nil: null }), fc.option(fc.integer({ min: 0, max: 9 }).map((n) => `c${n}`), { nil: undefined }), fc.option(fc.array(fc.string({ maxLength: 5 }), { maxLength: 3 }), { nil: undefined })], params)(
    "breadcrumb terminates on any (even cyclic) tree, is at most 8 deep, and ends at the category asked for",
    (list, id, names) => {
      const trail = breadcrumb(id, names, list);
      expect(trail.length).toBeLessThanOrEqual(Math.max(8, names?.length ?? 0));
      const hit = list?.categories.find((c) => c.categoryId === id);
      if (hit) expect(trail.at(-1)?.id).toBe(hit.categoryId);
      else expect(trail.map((t) => t.name)).toEqual(names ?? []);
    },
  );

  it.prop([fc.option(categoryList, { nil: null })], params)("categoryNames: the tree wins over the hits and covers every category id", (list) => {
    const names = categoryNames(list, [{ catalogItemId: "i", title: "t", categoryId: "c0", categoryPath: ["From hit"] } as never]);
    for (const c of list?.categories ?? []) expect(names.get(c.categoryId)).toBeDefined();
    const last = [...(list?.categories ?? [])].reverse().find((c) => c.categoryId === "c0");
    expect(names.get("c0")).toBe(last ? last.name : "From hit");
  });

  it.prop([fc.constantFrom(...ILLUSTRATED), fc.array(fc.constantFrom("&", " ", ",", "-", "and"), { maxLength: 3 })], params)(
    "a name containing every word of a slug finds an illustration, and it is a same-site svg",
    (slug, noise) => {
      const name = [...slug.split("-"), ...noise].join(" ");
      expect(departmentSlug(name)).not.toBeNull();
      expect(illustrationFor(name)).toMatch(/^\/media\/departments\/[a-z0-9-]+\.svg$/);
    },
  );

  it.prop([fc.string({ unit: "binary" })], params)("illustrationFor never throws and only ever yields a /media/departments/*.svg path or null", (name) => {
    const p = illustrationFor(name);
    expect(p === null || /^\/media\/departments\/[a-z0-9-]+\.svg$/.test(p)).toBe(true);
  });

  it.prop([fc.webUrl(), fc.stringMatching(/^[a-z0-9-]{1,20}$/)], params)("mediaSrc maps a department illustration URL to a same-origin path and leaves other URLs alone", (host, slug) => {
    expect(mediaSrc(`${host}/media/departments/${slug}.svg`)).toBe(`/media/departments/${slug}.svg`);
    expect(mediaSrc(host)).toBe(host);
  });
});

describe("priceBand", () => {
  it.prop([fc.integer({ min: 1, max: 10_000_000 })], params)("<N is under N minor units: max is N-1, no min", (n) => {
    expect(priceBand(`<${n}`)).toMatchObject({ value: `<${n}`, priceMax: n - 1 });
    expect(priceBand(`<${n}`)?.priceMin).toBeUndefined();
  });

  it.prop([fc.nat({ max: 10_000_000 }), fc.nat({ max: 10_000_000 })], params)("A-B and A+ carry exactly their bounds", (a, b) => {
    expect(priceBand(`${a}-${b}`)).toMatchObject({ priceMin: a, priceMax: b });
    expect(priceBand(`${a}+`)).toMatchObject({ priceMin: a });
    expect(priceBand(`${a}+`)?.priceMax).toBeUndefined();
  });

  it.prop([fc.string({ unit: "binary" })], params)("anything else is null, a band's label is never blank, and no input throws", (s) => {
    const b = priceBand(s);
    if (b === null) expect(/^(<\d+|\d+-\d+|\d+\+)$/.test(s)).toBe(false);
    else expect(b.label.trim().length).toBeGreaterThan(0);
  });
});

describe("cart link", () => {
  it.prop([fc.oneof(fc.string({ unit: "binary" }), fc.stringMatching(/^[A-Za-z0-9._-]{0,140}$/))], params)("isCartId matches the BFF id format exactly (1-128 of [A-Za-z0-9._-], first alphanumeric)", (s) => {
    expect(isCartId(s)).toBe(s.length >= 1 && s.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s) && !/\n/.test(s));
  });

  it.prop([fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)], params)("every well-formed id is accepted", (s) => {
    expect(isCartId(s)).toBe(true);
  });

  it.prop([fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{126}$/), fc.stringMatching(/^[A-Za-z0-9._-]{1,10}$/)], params)("128 characters pass, 129 or more do not", (id127, extra) => {
    expect(isCartId(id127 + "a")).toBe(true);
    expect(isCartId(id127 + "a" + extra)).toBe(false);
  });

  it.prop([fc.array(fc.tuple(fc.constantFrom(CART_ID_PARAM, "x", "q"), fc.string({ unit: "binary", maxLength: 12 })), { maxLength: 5 })], params)(
    "cartIdSearch carries every cartId occurrence, in order, and nothing else",
    (pairs) => {
      const url = new URL("http://x.test/cart");
      for (const [k, v] of pairs) url.searchParams.append(k, v);
      const s = cartIdSearch(new Request(url));
      const want = pairs.filter(([k]) => k === CART_ID_PARAM).map(([, v]) => v);
      expect(new URLSearchParams(s).getAll(CART_ID_PARAM)).toEqual(want);
      expect([...new URLSearchParams(s).keys()].every((k) => k === CART_ID_PARAM)).toBe(true);
      expect(s === "" || s.startsWith("?")).toBe(true);
    },
  );
});

describe("lineCount", () => {
  it.prop([fc.option(fc.array(fc.record({ catalogItemId: fc.string(), quantity: fc.integer({ min: 0, max: 99 }) }), { maxLength: 10 }), { nil: null })], params)(
    "is the units in the cart, 0 for no cart",
    (lines) => {
      expect(lineCount(lines && ({ cartId: "c", state: "OPEN", lines, version: 1 } as Cart))).toBe(lines?.reduce((n, l) => n + l.quantity, 0) ?? 0);
    },
  );
});
