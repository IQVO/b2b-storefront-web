import { describe, expect } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { TRACK_STEPS, canRequestCancel, statusLabel, trackStep } from "./order-status.ts";
import { isInDoubt, offerById, outcomeMessage, reviewGroups } from "./checkout.ts";
import type { Cart, CheckoutSession, QuotedOffer, SessionState, Tier } from "./types.ts";
import type { Order } from "./types.ts";

const params = fcParams();
longPropTimeout();

const GROUP = ["CREATED", "SHIPPED", "DELIVERED", "CANCELLED", "CANCELLATION_REQUESTED", "LOST", "RETURNED", "PARTIALLY_SHIPPED"];
const PKG = ["LABELLED", "VOIDED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "EXCEPTION", ""];
const groupStatus = fc.oneof(fc.constantFrom(...GROUP), fc.string());
const pkgState = fc.option(fc.oneof(fc.constantFrom(...PKG), fc.string()), { nil: undefined });

describe("order status", () => {
  it.prop([groupStatus, fc.array(pkgState, { maxLength: 6 })], params)("trackStep is -1 (stopped) or an index into TRACK_STEPS", (g, ps) => {
    const s = trackStep(g, ps);
    expect(s === -1 || (Number.isInteger(s) && s >= 0 && s < TRACK_STEPS.length)).toBe(true);
    if (["CANCELLED", "CANCELLATION_REQUESTED", "LOST", "RETURNED"].includes(g)) expect(s).toBe(-1);
  });

  it.prop([groupStatus, fc.array(pkgState, { maxLength: 6 }), fc.array(fc.nat({ max: 50 }), { minLength: 1, maxLength: 6 })], params)(
    "trackStep does not depend on the order of the packages",
    (g, ps, seed) => {
      const shuffled = ps.map((p, i) => [p, seed[i % seed.length] ?? 0, i] as const).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(([p]) => p);
      expect(trackStep(g, shuffled)).toBe(trackStep(g, ps));
    },
  );

  it.prop([fc.constantFrom("CREATED", "SHIPPED", "DELIVERED"), fc.array(fc.constantFrom("DELIVERED"), { minLength: 1, maxLength: 4 })], params)(
    "a delivered group, or every package delivered, is the last step",
    (g, ps) => {
      expect(trackStep("DELIVERED", [])).toBe(3);
      expect(trackStep(g, ps)).toBe(3);
    },
  );

  it.prop([fc.constantFrom("CREATED", "SHIPPED", "PARTIALLY_SHIPPED"), fc.array(fc.constantFrom("DELIVERED", "IN_TRANSIT", "LABELLED"), { minLength: 1, maxLength: 5 })], params)(
    "the last step needs every package delivered: one that is not keeps the shipment earlier",
    (g, ps) => {
      fc.pre(ps.some((s) => s !== "DELIVERED"));
      expect(trackStep(g, ps)).toBeLessThan(3);
    },
  );

  it.prop([fc.stringMatching(/^[A-Z]+(_[A-Z]+){0,3}$/)], params)("statusLabel: words capitalised, one space per underscore, nothing lost", (s) => {
    const l = statusLabel(s);
    expect(l.split(" ")).toHaveLength(s.split("_").length);
    expect(l.replace(/ /g, "_").toUpperCase()).toBe(s);
    for (const w of l.split(" ")) expect(w).toBe(w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  });

  it.prop([fc.string()], params)("statusLabel is total and preserves length", (s) => {
    expect(statusLabel(s)).toHaveLength(s.length);
  });

  it.prop([fc.constantFrom("SHIPPED", "PARTIALLY_SHIPPED", "PARTIALLY_DELIVERED", "DELIVERED", "LOST", "RETURNED", "CANCELLED"), fc.constantFrom("CREATED", "CONFIRMED", "PROCESSING", "")], params)(
    "cancel is offered only before anything shipped",
    (locked, open) => {
      expect(canRequestCancel({ status: locked } as Order)).toBe(false);
      expect(canRequestCancel({ status: open } as Order)).toBe(true);
    },
  );
});

const STATES: SessionState[] = ["OPEN", "AUTHORIZING", "DECLINED", "PLACING", "REQUOTE_REQUIRED", "COMPLETED", "EXPIRED", "FAILED"];
const TIERS: Tier[] = ["SAME_DAY", "NEXT_DAY", "TWO_DAY", "STANDARD", "CONSOLIDATED"];

const offerArb: fc.Arbitrary<QuotedOffer> = fc.record({
  offerId: fc.string({ minLength: 1, maxLength: 4 }),
  groupNo: fc.integer({ min: 1, max: 3 }),
  tier: fc.constantFrom(...TIERS),
  deliverByEarliest: fc.constant("2030-01-01T00:00:00Z"),
  deliverByLatest: fc.constant("2030-01-02T00:00:00Z"),
  expiresAt: fc.constant("2030-01-01T00:00:00Z"),
});
const lineArb = fc.record({ catalogItemId: fc.string({ minLength: 1, maxLength: 4 }), quantity: fc.integer({ min: 1, max: 9 }) });
const cartArb: fc.Arbitrary<Cart> = fc.record(
  {
    cartId: fc.constant("c"),
    state: fc.constant("OPEN"),
    lines: fc.array(lineArb, { maxLength: 5 }),
    version: fc.constant(1),
    deliveryQuote: fc.record({
      groups: fc.array(fc.record({ groupNo: fc.integer({ min: 1, max: 3 }), lineNos: fc.array(fc.integer({ min: 0, max: 7 }), { maxLength: 4 }), offers: fc.array(offerArb, { maxLength: 3 }) }), { maxLength: 3 }),
      unavailableTiers: fc.constant([]),
      quotedAt: fc.constant("2030-01-01T00:00:00Z"),
    }),
    selections: fc.array(fc.record({ groupNo: fc.integer({ min: 1, max: 3 }), offerId: fc.string({ minLength: 1, maxLength: 4 }) }), { maxLength: 3 }),
  },
  { requiredKeys: ["cartId", "state", "lines", "version"] },
);
const sessionArb: fc.Arbitrary<CheckoutSession> = fc.record(
  {
    sessionId: fc.constant("s"),
    state: fc.constantFrom(...STATES),
    cartId: fc.constant("c"),
    shopperId: fc.constant("u"),
    shipToAddressId: fc.constant("a"),
    lines: fc.uniqueArray(fc.record({ lineNo: fc.integer({ min: 1, max: 6 }), catalogItemId: fc.string({ minLength: 1, maxLength: 4 }), quantity: fc.integer({ min: 1, max: 9 }) }), { selector: (l) => l.lineNo, maxLength: 5 }),
    groups: fc.array(fc.record({ groupNo: fc.integer({ min: 1, max: 3 }), offerId: fc.string({ minLength: 1, maxLength: 4 }), tier: fc.constantFrom(...TIERS), lineNos: fc.array(fc.integer({ min: 1, max: 8 }), { maxLength: 4 }), amountMinor: fc.nat() }), { maxLength: 3 }),
    quoteExpiresAt: fc.constant("2030-01-01T00:00:00Z"),
    failureCode: fc.option(fc.string(), { nil: null }),
    version: fc.constant(1),
  },
  { requiredKeys: ["sessionId", "state", "cartId", "shopperId", "shipToAddressId", "lines", "groups", "quoteExpiresAt", "version"] },
);

describe("checkout", () => {
  it.prop([sessionArb], params)("outcomeMessage: a message exactly for the four non-success end states; FAILED names its code", (s) => {
    const m = outcomeMessage(s);
    expect(m !== null).toBe(["DECLINED", "REQUOTE_REQUIRED", "EXPIRED", "FAILED"].includes(s.state));
    if (s.state === "FAILED" && s.failureCode) expect(m).toContain(`(${s.failureCode})`);
    if (m !== null) expect(m.trim().length).toBeGreaterThan(0);
  });

  it.prop([fc.oneof(fc.string(), fc.constantFrom(...STATES))], params)("isInDoubt only for PLACING and AUTHORIZING", (s) => {
    expect(isInDoubt(s)).toBe(s === "PLACING" || s === "AUTHORIZING");
  });

  it.prop([fc.option(cartArb, { nil: null }), fc.string({ minLength: 1, maxLength: 4 })], params)("offerById finds an offer iff some group quotes that id", (cart, id) => {
    const o = offerById(cart, id);
    const all = (cart?.deliveryQuote?.groups ?? []).flatMap((g) => g.offers);
    expect(o !== undefined).toBe(all.some((x) => x.offerId === id));
    if (o) expect(o.offerId).toBe(id);
  });

  it.prop([fc.option(cartArb, { nil: null }), fc.option(sessionArb, { nil: null })], params)(
    "reviewGroups is total; one group per session group (else per cart selection); session lines come only from the session, in lineNos order",
    (cart, session) => {
      const gs = reviewGroups(cart, session);
      if (session) {
        expect(gs.map((g) => g.groupNo)).toEqual(session.groups.map((g) => g.groupNo));
        gs.forEach((g, i) => {
          const want = (session.groups[i]?.lineNos ?? []).flatMap((n) => session.lines.filter((l) => l.lineNo === n));
          expect(g.lines).toEqual(want);
        });
      } else {
        expect(gs.map((g) => g.groupNo)).toEqual((cart?.selections ?? []).map((s) => s.groupNo));
      }
    },
  );
});
