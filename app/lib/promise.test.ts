import { describe, expect, it } from "vitest";
import { formatMinor } from "./money.ts";
import { chargeText, effectiveCharge, hideDominatedOffers, pickPromise, tierLabel } from "./promise.ts";
import type { DeliveryTier, QuotedOffer } from "./types.ts";

const usd = (amountMinor: number) => ({ amountMinor, currency: "USD" });
const std: DeliveryTier = { tier: "STANDARD", deliverByEarliest: "2026-11-03T18:00:00Z", deliverByLatest: "2026-11-05T18:00:00Z", charge: usd(499), freeOver: usd(2500) };
const two: DeliveryTier = { tier: "TWO_DAY", deliverByEarliest: "2026-11-01T18:00:00Z", deliverByLatest: "2026-11-01T18:00:00Z", charge: usd(599), freeOver: usd(5000) };
const next: DeliveryTier = { tier: "NEXT_DAY", deliverByEarliest: "2026-10-31T18:00:00Z", deliverByLatest: "2026-10-31T18:00:00Z", charge: usd(999) };

describe("delivery promise selection", () => {
  it("is free over the tier's threshold, else the tier's charge", () => {
    expect(effectiveCharge(std, 3499)).toBe(0);
    expect(effectiveCharge(std, 899)).toBe(499);
    expect(effectiveCharge({ ...std, charge: undefined, freeOver: undefined }, 1)).toBeNull();
  });
  it("leads with the cheapest tier and adds the fastest when it is another tier", () => {
    const p = pickPromise([next, two, std], 3499);
    expect(p?.main).toMatchObject({ tier: "STANDARD", chargeMinor: 0 });
    expect(p?.fastest).toMatchObject({ tier: "NEXT_DAY", chargeMinor: 999 });
  });
  it("breaks ties on the earliest arrival and omits a fastest line that repeats the main one", () => {
    const p = pickPromise([std, two], 6000);
    expect(p?.main.tier).toBe("TWO_DAY");
    expect(p?.fastest).toBeNull();
    expect(pickPromise([], 1)).toBeNull();
  });
  it("omits a faster tier that lands on the same promised day", () => {
    const sameDayStd: DeliveryTier = { ...std, deliverByEarliest: "2026-10-31T20:00:00Z", deliverByLatest: "2026-10-31T23:00:00Z" };
    const sameDayTwo: DeliveryTier = { ...two, deliverByEarliest: "2026-10-31T18:00:00Z", deliverByLatest: "2026-10-31T19:00:00Z" };
    expect(pickPromise([sameDayTwo, sameDayStd], 3999)).toMatchObject({ main: { tier: "STANDARD" }, fastest: null });
  });
  it("does not depend on the order the BFF lists tiers in when two tiers arrive in the same window", () => {
    // Shrunk counterexample from promise.prop.test.ts: two tiers tie on arrival, only the charge differs.
    const win = { deliverByEarliest: "2030-01-01T12:00:00.000Z", deliverByLatest: "2030-01-02T12:00:00.000Z" };
    const sameDay: DeliveryTier = { tier: "SAME_DAY", ...win };
    const twoDay: DeliveryTier = { tier: "TWO_DAY", ...win, charge: usd(500) };
    const free: DeliveryTier = { tier: "CONSOLIDATED", deliverByEarliest: "2030-01-02T00:00:00.000Z", deliverByLatest: "2030-01-02T12:00:00.000Z", freeOver: usd(0) };
    expect(pickPromise([sameDay, twoDay, free], 0)?.fastest).toMatchObject({ tier: "TWO_DAY", chargeMinor: 500 });
    expect(pickPromise([twoDay, sameDay, free], 0)?.fastest).toMatchObject({ tier: "TWO_DAY", chargeMinor: 500 });
    // equal in everything but the label: the faster tier leads, whatever the input order
    expect(pickPromise([{ ...twoDay, tier: "STANDARD" }, twoDay], 0)?.main.tier).toBe("TWO_DAY");
    expect(pickPromise([twoDay, { ...twoDay, tier: "STANDARD" }], 0)?.main.tier).toBe("TWO_DAY");
  });
  it("labels tiers and charges", () => {
    expect(tierLabel("NEXT_DAY")).toBe("Next-Day Delivery");
    expect(tierLabel("OTHER")).toBe("OTHER");
    expect(chargeText({ chargeMinor: 0, currency: "USD" }, formatMinor)).toBe("FREE");
    expect(chargeText({ chargeMinor: 499, currency: "USD" }, formatMinor)).toBe("$4.99");
    expect(chargeText({ chargeMinor: null, currency: "USD" }, formatMinor)).toBeNull();
  });
});

describe("hiding delivery options another option beats", () => {
  const offer = (tier: QuotedOffer["tier"], day: string, id = `o-${tier}`, early = day): QuotedOffer => ({ offerId: id, groupNo: 1, tier, deliverByEarliest: early, deliverByLatest: day, expiresAt: "2030-01-01T00:00:00Z" });
  const price: Record<string, number | null> = { NEXT_DAY: 1299, TWO_DAY: 799, STANDARD: 599 };
  const chargeOf = (tier: string) => price[tier] ?? null;
  const tiers = (os: QuotedOffer[], sel?: string) => hideDominatedOffers(os, chargeOf, sel).map((o) => o.tier);

  it("keeps only the cheapest when every tier lands on the same day (the single-lane network)", () => {
    expect(tiers([offer("NEXT_DAY", "2026-12-06"), offer("TWO_DAY", "2026-12-06"), offer("STANDARD", "2026-12-06")])).toEqual(["STANDARD"]);
  });
  it("keeps a faster tier that really arrives earlier, and hides the one it ties with", () => {
    expect(tiers([offer("NEXT_DAY", "2026-12-06"), offer("TWO_DAY", "2026-12-07"), offer("STANDARD", "2026-12-07")])).toEqual(["NEXT_DAY", "STANDARD"]);
  });
  it("keeps every tier when each is later and cheaper, and keeps the original order", () => {
    expect(tiers([offer("NEXT_DAY", "2026-12-06"), offer("TWO_DAY", "2026-12-07"), offer("STANDARD", "2026-12-09")])).toEqual(["NEXT_DAY", "TWO_DAY", "STANDARD"]);
  });
  it("needs the earliest day to be no later as well as the latest", () => {
    // STANDARD is cheaper and ends the same day, but its window opens a day later: not a match.
    expect(tiers([offer("TWO_DAY", "2026-12-07", "a", "2026-12-06"), offer("STANDARD", "2026-12-07", "b", "2026-12-07")])).toEqual(["TWO_DAY", "STANDARD"]);
  });
  it("uses the charge for this order: a free-over tier beats a cheaper list price", () => {
    const free = (tier: string) => (tier === "STANDARD" ? 0 : 799);
    expect(hideDominatedOffers([offer("TWO_DAY", "2026-12-07"), offer("STANDARD", "2026-12-07")], free).map((o) => o.tier)).toEqual(["STANDARD"]);
  });
  it("on a full tie keeps the faster tier, and then the lower offer id", () => {
    const same = () => 500;
    expect(hideDominatedOffers([offer("STANDARD", "2026-12-07"), offer("TWO_DAY", "2026-12-07")], same).map((o) => o.tier)).toEqual(["TWO_DAY"]);
    expect(hideDominatedOffers([offer("STANDARD", "2026-12-07", "b"), offer("STANDARD", "2026-12-07", "a")], same).map((o) => o.offerId)).toEqual(["a"]);
  });
  it("does not hide an offer for one that arrives later, however cheap", () => {
    // STANDARD is cheaper and opens the same day, but may arrive a day after TWO_DAY's promised day.
    expect(tiers([offer("TWO_DAY", "2026-12-07", "a", "2026-12-06"), offer("STANDARD", "2026-12-08", "b", "2026-12-06")])).toEqual(["TWO_DAY", "STANDARD"]);
  });
  it("hides an offer for one at the same price that opens earlier or ends earlier, whichever tier it is", () => {
    const same = () => 500;
    expect(hideDominatedOffers([offer("TWO_DAY", "2026-12-07", "a", "2026-12-07"), offer("STANDARD", "2026-12-07", "b", "2026-12-06")], same).map((o) => o.tier)).toEqual(["STANDARD"]);
    expect(hideDominatedOffers([offer("TWO_DAY", "2026-12-08", "a", "2026-12-06"), offer("STANDARD", "2026-12-07", "b", "2026-12-06")], same).map((o) => o.tier)).toEqual(["STANDARD"]);
  });
  it("ranks a tier it does not know after every known one when everything else ties", () => {
    const same = () => 500;
    const odd = { ...offer("STANDARD", "2026-12-07", "z"), tier: "WEEKEND" as never };
    expect(hideDominatedOffers([odd, offer("STANDARD", "2026-12-07")], same).map((o) => o.offerId)).toEqual(["o-STANDARD"]);
  });
  it("never hides or compares an offer whose charge is unknown", () => {
    const unknownStd = (tier: string) => (tier === "STANDARD" ? null : 1299);
    expect(hideDominatedOffers([offer("NEXT_DAY", "2026-12-06"), offer("STANDARD", "2026-12-06")], unknownStd).map((o) => o.tier)).toEqual(["NEXT_DAY", "STANDARD"]);
    expect(hideDominatedOffers([offer("STANDARD", "2026-12-06")], () => null)).toHaveLength(1);
  });
  it("never hides the offer already selected", () => {
    const all = [offer("NEXT_DAY", "2026-12-06"), offer("STANDARD", "2026-12-06")];
    expect(tiers(all)).toEqual(["STANDARD"]);
    expect(tiers(all, "o-NEXT_DAY")).toEqual(["NEXT_DAY", "STANDARD"]);
  });
  it("always leaves at least one offer", () => {
    expect(tiers([offer("NEXT_DAY", "2026-12-06")])).toEqual(["NEXT_DAY"]);
    expect(tiers([])).toEqual([]);
  });
});
