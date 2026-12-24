import { describe, expect, it } from "vitest";
import { priceBand } from "./departments.ts";
import { trackStep } from "./order-status.ts";
import { effectiveCharge } from "./promise.ts";
import type { DeliveryTier } from "./types.ts";

// Edges StrykerJS showed no test pinned (MUTATION.md, "killed by example tests"): each case names the boundary.

describe("trackStep: a package scanned beyond its label means shipped", () => {
  it.each([
    ["PROMISED", ["IN_TRANSIT"], 1],
    ["PROMISED", ["LABELLED", "PICKED_UP"], 1],
    ["PROMISED", ["LABELLED"], 0],
    ["PROMISED", ["VOIDED"], 0],
    ["PROMISED", ["LABELLED", "VOIDED", undefined], 0],
    ["PROMISED", [""], 0],
    ["PROMISED", [], 0],
    ["SHIPPED", [], 1],
    ["SHIPPED", ["LABELLED"], 1],
  ] as const)("%s with packages %j is step %i", (group, packages, step) => {
    expect(trackStep(group, [...packages])).toBe(step);
  });
});

describe("effectiveCharge at the free-delivery threshold", () => {
  const tier = { tier: "STANDARD", charge: { amountMinor: 499, currency: "USD" }, freeOver: { amountMinor: 2500, currency: "USD" } } as DeliveryTier;
  it("is free exactly at the threshold, charged one cent below", () => {
    expect(effectiveCharge(tier, 2500)).toBe(0);
    expect(effectiveCharge(tier, 2499)).toBe(499);
  });
});

describe("priceBand parses only whole facet values", () => {
  it("labels the upper edge of a range as the next dollar", () => {
    expect(priceBand("2500-4950")?.label).toBe("$25 to $50");
    expect(priceBand("2500-4948")?.label).toBe("$25 to $49");
  });
  it.each(["x<2500", "<2500x", "2500-4999x", "x2500-4999", "25000+x", "x25000+"])("rejects %j", (v) => {
    expect(priceBand(v)).toBeNull();
  });
});
