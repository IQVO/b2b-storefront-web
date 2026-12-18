import { describe, expect } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { formatMinor, formatMoney, priceParts } from "./money.ts";

const params = fcParams();
longPropTimeout();

const currency = fc.constantFrom("USD", "EUR", "GBP", "BRL", "CAD", "AUD", "MXN");
const minor = fc.integer({ min: 0, max: Math.floor(Number.MAX_SAFE_INTEGER / 100) });

describe("money", () => {
  it.prop([minor, currency], params)("formatMinor is total on non-negative integer minor units and shows exactly two fraction digits", (m, c) => {
    const s = formatMinor(m, c);
    expect(s).toMatch(/\.\d{2}(?!\d)/);
    expect(s).not.toMatch(/NaN|Infinity|undefined/);
  });

  it.prop([minor], params)("USD digits are exactly the integer minor units (no float drift)", (m) => {
    const digits = formatMinor(m, "USD").replace(/\D/g, "");
    expect(BigInt(digits)).toBe(BigInt(m));
  });

  it.prop([minor, currency], params)("priceParts recomposes: whole and cents are the digits of the amount", (m, c) => {
    const p = priceParts(m, c);
    expect(p.cents).toMatch(/^\d{2}$/);
    expect(p.whole.replace(/\D/g, "")).toBe(String(Math.trunc(m / 100)));
    expect(Number(p.cents)).toBe(m % 100);
    expect(p.symbol.length).toBeGreaterThan(0);
  });

  it.prop([minor, minor, currency], params)("formatting is monotone in the amount (more money never prints fewer integer digits)", (a, b, c) => {
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    expect(priceParts(lo, c).whole.replace(/\D/g, "").length).toBeLessThanOrEqual(priceParts(hi, c).whole.replace(/\D/g, "").length);
  });

  it.prop([fc.option(fc.record({ amountMinor: minor, currency }), { nil: undefined }), fc.string()], params)(
    "formatMoney: the fallback iff there is no money, else formatMinor",
    (m, fb) => {
      if (m === undefined) expect(formatMoney(m, fb)).toBe(fb);
      else expect(formatMoney(m, fb)).toBe(formatMinor(m.amountMinor, m.currency));
    },
  );
});
