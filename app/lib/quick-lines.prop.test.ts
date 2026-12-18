import { describe, expect } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { MAX_CART_QUANTITY, MAX_LINES, MAX_QUOTE_QUANTITY, parseLines, unitsOf } from "./quick-lines.ts";

const params = fcParams();
longPropTimeout();

const itemId = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,20}$/);
const sep = fc.constantFrom(" ", "\t", ",", ";", ", ", " ; ", "  ");
const eol = fc.constantFrom("\n", "\r\n");
const entry = fc.record({ id: itemId, qty: fc.integer({ min: 1, max: 99 }), withQty: fc.boolean(), sep });
const limit = fc.constantFrom(MAX_CART_QUANTITY, MAX_QUOTE_QUANTITY);

type Entry = { id: string; qty: number; withQty: boolean; sep: string };
const render = (entries: Entry[], nl: string) => entries.map((e) => (e.withQty ? `${e.id}${e.sep}${e.qty}` : e.id)).join(nl);
const unitsIn = (entries: Entry[]) => entries.reduce((n, e) => n + (e.withQty ? e.qty : 1), 0);

describe("parseLines", () => {
  it.prop([fc.string({ unit: "binary" }), limit], params)("never throws and always returns lines or an error", (text, max) => {
    const r = parseLines(text, max);
    expect(r.lines.length > 0 || r.errors.length > 0).toBe(true);
  });

  it.prop([fc.array(entry, { minLength: 1, maxLength: MAX_LINES }), eol], params)(
    "reads back what was rendered: quantities of a repeated id add up, first-seen order kept, no errors",
    (entries, nl) => {
      const r = parseLines(render(entries, nl), MAX_QUOTE_QUANTITY * 100);
      const want = new Map<string, number>();
      for (const e of entries) want.set(e.id, (want.get(e.id) ?? 0) + (e.withQty ? e.qty : 1));
      expect(r.errors).toEqual([]);
      expect(r.lines).toEqual([...want].map(([catalogItemId, quantity]) => ({ catalogItemId, quantity })));
    },
  );

  it.prop([fc.array(entry, { minLength: 1, maxLength: 30 }), limit], params)("units are conserved and ids are distinct", (entries, max) => {
    const r = parseLines(render(entries, "\n"), max * 100);
    expect(new Set(r.lines.map((l) => l.catalogItemId)).size).toBe(r.lines.length);
    expect(unitsOf(r.lines)).toBe(unitsIn(entries));
    for (const l of r.lines) expect(l.quantity).toBeGreaterThanOrEqual(1);
  });

  it.prop([fc.array(entry, { minLength: 1, maxLength: 20 }), fc.array(fc.constantFrom("", "   ", "# note", "  # a comment 3"), { minLength: 1, maxLength: 6 }), limit], params)(
    "blank lines and # comments between rows change nothing",
    (entries, noise, max) => {
      const rows = render(entries, "\n").split("\n");
      const plain = parseLines(rows.join("\n"), max);
      const mixed = [...noise, ...rows.flatMap((r, i) => [r, noise[i % noise.length] ?? ""])];
      const noisy = parseLines(mixed.join("\n"), max);
      expect(noisy.lines).toEqual(plain.lines);
      expect(noisy.errors.length).toBe(plain.errors.length);
    },
  );

  it.prop([fc.array(entry, { minLength: 1, maxLength: 20 }), limit], params)(
    "a per-item limit error is raised exactly when some summed quantity exceeds it",
    (entries, max) => {
      const r = parseLines(render(entries, "\n"), max);
      const over = r.lines.some((l) => l.quantity > max);
      expect(r.errors.some((e) => e.includes(`at most ${max} per item`))).toBe(over);
    },
  );

  it.prop([fc.integer({ min: 1, max: MAX_LINES + 20 })], params)("the batch limit: MAX_LINES distinct items pass, one more is an error", (n) => {
    const text = Array.from({ length: n }, (_, i) => `sku-${i}`).join("\n");
    const r = parseLines(text, MAX_CART_QUANTITY);
    expect(r.errors.some((e) => e.includes(`At most ${MAX_LINES}`))).toBe(n > MAX_LINES);
    expect(r.lines).toHaveLength(n);
  });

  it.prop([itemId, fc.constantFrom("0", "00", "000"), limit], params)("a zero quantity is refused with its line number and the item is not added", (id, zero, max) => {
    const r = parseLines(`ok-1 2\n${id} ${zero}`, max);
    expect(r.errors.some((e) => e.startsWith("Line 2:") && e.includes("at least 1"))).toBe(true);
    expect(r.lines.some((l) => l.catalogItemId === id && id !== "ok-1")).toBe(false);
  });

  it.prop([fc.integer({ min: 1, max: 6 })], params)("an unreadable row names its own 1-based line number", (n) => {
    const rows = [...Array.from({ length: n - 1 }, (_, i) => `ok-${i}`), "!!bad 3"];
    const r = parseLines(rows.join("\n"), MAX_CART_QUANTITY);
    expect(r.errors.some((e) => e.startsWith(`Line ${n}:`))).toBe(true);
  });
});
