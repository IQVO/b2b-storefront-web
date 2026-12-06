import { describe, expect, it } from "vitest";
import { MAX_CART_QUANTITY, MAX_LINES, MAX_QUOTE_QUANTITY, parseLines, unitsOf } from "./quick-lines.ts";

describe("parseLines", () => {
  it("reads item ids with a quantity separated by space, tab, comma or semicolon, one per line", () => {
    const r = parseLines("sku-1 12\nsku-2\t5\nsku-3,7\nsku-4;9\r\nsku-5, 2", MAX_CART_QUANTITY);
    expect(r.errors).toEqual([]);
    expect(r.lines).toEqual([
      { catalogItemId: "sku-1", quantity: 12 },
      { catalogItemId: "sku-2", quantity: 5 },
      { catalogItemId: "sku-3", quantity: 7 },
      { catalogItemId: "sku-4", quantity: 9 },
      { catalogItemId: "sku-5", quantity: 2 },
    ]);
  });

  it("takes quantity 1 when it is omitted and skips blank lines and comments", () => {
    const r = parseLines("# purchase request 41\n\nsku-1\n   \nsku-2 3", MAX_CART_QUANTITY);
    expect(r.errors).toEqual([]);
    expect(r.lines).toEqual([{ catalogItemId: "sku-1", quantity: 1 }, { catalogItemId: "sku-2", quantity: 3 }]);
  });

  it("adds up a repeated item, because the BFF takes each item once", () => {
    const r = parseLines("sku-1 5\nsku-2 1\nsku-1 7", MAX_CART_QUANTITY);
    expect(r.lines).toEqual([{ catalogItemId: "sku-1", quantity: 12 }, { catalogItemId: "sku-2", quantity: 1 }]);
  });

  it("names the line of every input it cannot read", () => {
    const r = parseLines("sku-1 2\n!!bad 3\nsku-2 two\nsku-3 0\n-x 1", MAX_CART_QUANTITY);
    expect(r.errors).toHaveLength(4);
    expect(r.errors[0]).toContain("Line 2");
    expect(r.errors[1]).toContain("Line 3");
    expect(r.errors[2]).toContain("Line 4");
    expect(r.errors[3]).toContain("Line 5");
    expect(r.lines).toEqual([{ catalogItemId: "sku-1", quantity: 2 }]);
  });

  it("refuses a quantity above the limit it is parsed for (99 for the cart, 999 for a quote)", () => {
    expect(parseLines("sku-1 100", MAX_CART_QUANTITY).errors[0]).toContain("at most 99");
    expect(parseLines("sku-1 100", MAX_QUOTE_QUANTITY).errors).toEqual([]);
    expect(parseLines("sku-1 1000", MAX_QUOTE_QUANTITY).errors[0]).toContain("at most 999");
    // adding up is checked after: two lines of 60 are 120
    expect(parseLines("sku-1 60\nsku-1 60", MAX_CART_QUANTITY).errors[0]).toContain("120");
  });

  it("refuses an empty paste and more than 50 different items", () => {
    expect(parseLines("  \n# nothing", MAX_CART_QUANTITY).errors).toEqual(["Enter at least one item id."]);
    const many = Array.from({ length: MAX_LINES + 1 }, (_, i) => `sku-${i}`).join("\n");
    expect(parseLines(many, MAX_CART_QUANTITY).errors[0]).toContain("At most 50");
    expect(parseLines(many.split("\n").slice(0, MAX_LINES).join("\n"), MAX_CART_QUANTITY).errors).toEqual([]);
  });

  it("refuses an item id longer than the contract's 64 characters", () => {
    expect(parseLines(`${"a".repeat(65)} 1`, MAX_CART_QUANTITY).errors).toHaveLength(1);
    expect(parseLines(`${"a".repeat(64)} 1`, MAX_CART_QUANTITY).errors).toEqual([]);
  });

  it("counts the units of a basket", () => {
    expect(unitsOf([{ catalogItemId: "a", quantity: 3 }, { catalogItemId: "b", quantity: 40 }])).toBe(43);
    expect(unitsOf([])).toBe(0);
  });
});
