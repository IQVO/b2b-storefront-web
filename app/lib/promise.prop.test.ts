import { describe, expect } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { effectiveCharge, hideDominatedOffers, pickPromise } from "./promise.ts";
import type { DeliveryTier, QuotedOffer, Tier } from "./types.ts";

const params = fcParams();
longPropTimeout();

const TIERS: Tier[] = ["SAME_DAY", "NEXT_DAY", "TWO_DAY", "STANDARD", "CONSOLIDATED"];
const base = Date.UTC(2030, 0, 1);
// Order values are multiples of 500, like the thresholds and charges, so an order equal to a threshold is common.
const orderMinor = fc.integer({ min: 0, max: 12 }).map((n) => n * 500);
// A handful of instants, so ties on arrival and charge actually happen.
const instant = fc.integer({ min: 0, max: 6 }).map((h) => new Date(base + h * 12 * 3600_000).toISOString());
const money = fc.option(fc.record({ amountMinor: fc.integer({ min: 0, max: 5 }).map((n) => n * 500), currency: fc.constant("USD") }), { nil: undefined });

const tierArb: fc.Arbitrary<DeliveryTier> = fc
  .record({ tier: fc.constantFrom(...TIERS), a: instant, b: instant, charge: money, freeOver: money }, { requiredKeys: ["tier", "a", "b"] })
  .map(({ tier, a, b, charge, freeOver }) => {
    const [deliverByEarliest, deliverByLatest] = a <= b ? [a, b] : [b, a];
    return { tier, deliverByEarliest, deliverByLatest, ...(charge ? { charge } : {}), ...(freeOver ? { freeOver } : {}) };
  });
const tiers = fc.uniqueArray(tierArb, { selector: (t) => t.tier, maxLength: 5 });

const offerArb = (offerId: string, tier: Tier) =>
  fc.tuple(instant, instant).map(([a, b]): QuotedOffer => {
    const [deliverByEarliest, deliverByLatest] = a <= b ? [a, b] : [b, a];
    return { offerId, groupNo: 1, tier, deliverByEarliest, deliverByLatest, expiresAt: "2031-01-01T00:00:00Z" };
  });
const offers = fc
  .uniqueArray(fc.tuple(fc.constantFrom(...TIERS), fc.integer({ min: 0, max: 9 })), { selector: ([, n]) => n, maxLength: 8 })
  .chain((xs) => (xs.length === 0 ? fc.constant([] as QuotedOffer[]) : fc.tuple(...xs.map(([tier, n]) => offerArb(`o-${n}`, tier)))));
// A per-tier charge table (null = unknown), like the buy box derives from the tiers.
const chargeTable = fc.dictionary(fc.constantFrom(...TIERS), fc.option(fc.integer({ min: 0, max: 4 }).map((n) => n * 500), { nil: null }));
const chargeFrom = (t: Partial<Record<string, number | null>>) => (tier: string) => t[tier] ?? null;

const cost = (c: number | null) => c ?? Number.MAX_SAFE_INTEGER;
const shuffle = <T,>(xs: T[], seed: number[]): T[] => xs.map((x, i) => [x, seed[i % Math.max(seed.length, 1)] ?? 0, i] as const).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(([x]) => x);

describe("effectiveCharge", () => {
  it.prop([tierArb, orderMinor], params)("free at or over the threshold, else the charge, else unknown", (t, order) => {
    const c = effectiveCharge(t, order);
    const over = t.freeOver?.amountMinor;
    if (over !== undefined && order >= over) expect(c).toBe(0);
    else expect(c).toBe(t.charge?.amountMinor ?? null);
  });

  it.prop([tierArb, orderMinor, orderMinor], params)("never rises as the order grows", (t, a, b) => {
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    const cl = effectiveCharge(t, lo);
    const ch = effectiveCharge(t, hi);
    if (cl !== null && ch !== null) expect(ch).toBeLessThanOrEqual(cl);
    if (cl === null) expect(ch === null || ch === 0).toBe(true);
  });
});

describe("pickPromise", () => {
  it.prop([tiers, orderMinor], params)("null iff there are no tiers; otherwise the main line is one of them at the lowest charge", (ts, order) => {
    const r = pickPromise(ts, order);
    if (ts.length === 0) {
      expect(r).toBeNull();
      return;
    }
    expect(r).not.toBeNull();
    const costs = ts.map((t) => cost(effectiveCharge(t, order)));
    expect(ts.some((t) => t.tier === r?.main.tier)).toBe(true);
    expect(cost(r?.main.chargeMinor ?? null)).toBe(Math.min(...costs));
  });

  it.prop([tiers, orderMinor], params)("the fastest line, when shown, is another tier that arrives no later than the main one", (ts, order) => {
    const r = pickPromise(ts, order);
    if (!r?.fastest) return;
    expect(r.fastest.tier).not.toBe(r.main.tier);
    expect(r.fastest.latest <= r.main.latest).toBe(true);
    expect(ts.every((t) => r.fastest!.latest <= t.deliverByLatest)).toBe(true);
  });

  it.prop([tiers, orderMinor, fc.array(fc.nat({ max: 100 }), { minLength: 1, maxLength: 5 })], params)(
    "the promise (tier, charge and window of the main and fastest lines) does not depend on the order the tiers arrive in",
    (ts, order, seed) => {
      const key = (o: { tier: string; chargeMinor: number | null; earliest: string; latest: string } | null | undefined) => (o ? [o.tier, o.chargeMinor, o.earliest, o.latest] : null);
      const a = pickPromise(ts, order);
      const b = pickPromise(shuffle(ts, seed), order);
      expect(key(b?.main)).toEqual(key(a?.main));
      expect(key(b?.fastest)).toEqual(key(a?.fastest));
    },
  );

  it.prop([tiers, orderMinor, orderMinor], params)("the cheapest charge never rises as the order grows", (ts, a, b) => {
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    const cLo = pickPromise(ts, lo)?.main.chargeMinor;
    const cHi = pickPromise(ts, hi)?.main.chargeMinor;
    if (cLo !== undefined && cHi !== undefined) expect(cost(cHi)).toBeLessThanOrEqual(cost(cLo));
  });
});

describe("hideDominatedOffers", () => {
  it.prop([offers, chargeTable, fc.option(fc.integer({ min: 0, max: 9 }).map((n) => `o-${n}`), { nil: undefined })], params)(
    "keeps a subsequence in the original order, never hides everything, always keeps the selected offer",
    (os, table, selected) => {
      const kept = hideDominatedOffers(os, chargeFrom(table), selected);
      let at = 0;
      for (const k of kept) {
        const i = os.findIndex((o, j) => j >= at && o.offerId === k.offerId);
        expect(i).toBeGreaterThanOrEqual(at);
        at = i + 1;
      }
      expect(kept.length > 0).toBe(os.length > 0);
      if (selected && os.some((o) => o.offerId === selected)) expect(kept.some((o) => o.offerId === selected)).toBe(true);
    },
  );

  it.prop([offers, chargeTable, fc.option(fc.integer({ min: 0, max: 9 }).map((n) => `o-${n}`), { nil: undefined })], params)("idempotent", (os, table, selected) => {
    const once = hideDominatedOffers(os, chargeFrom(table), selected);
    expect(hideDominatedOffers(once, chargeFrom(table), selected)).toEqual(once);
  });

  it.prop([offers, chargeTable, fc.array(fc.nat({ max: 100 }), { minLength: 1, maxLength: 8 })], params)(
    "which offers survive does not depend on the order they arrive in",
    (os, table, seed) => {
      const ids = (xs: QuotedOffer[]) => xs.map((o) => o.offerId).sort();
      expect(ids(hideDominatedOffers(shuffle(os, seed), chargeFrom(table)))).toEqual(ids(hideDominatedOffers(os, chargeFrom(table))));
    },
  );

  it.prop([offers], params)("an unknown charge never hides and is never hidden", (os) => {
    expect(hideDominatedOffers(os, () => null)).toEqual(os);
  });

  it.prop([offers, chargeTable], params)("a survivor is never beaten on every axis by another survivor", (os, table) => {
    const kept = hideDominatedOffers(os, chargeFrom(table));
    for (const x of kept) {
      for (const y of kept) {
        if (x === y) continue;
        const cx = table[x.tier] ?? null;
        const cy = table[y.tier] ?? null;
        if (cx === null || cy === null) continue;
        const same = x.deliverByEarliest === y.deliverByEarliest && x.deliverByLatest === y.deliverByLatest && cx === cy;
        const worse = y.deliverByEarliest <= x.deliverByEarliest && y.deliverByLatest <= x.deliverByLatest && cy <= cx && !same;
        expect(worse).toBe(false);
      }
    }
  });
});
