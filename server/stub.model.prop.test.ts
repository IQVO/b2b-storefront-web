// @vitest-environment node
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { P_STATEFUL, longPropTimeout } from "../app/test/fc.ts";
import { modelCoverage } from "../app/test/modelCoverage.ts";
import { businessRoutes } from "./stub-b2b.ts";
import { accountRoutes, checkoutRoutes, orderRoutes } from "./stub-commerce.ts";
import { cartRoutes, type Ctx, type Reply, type State } from "./stub.ts";
import { newStore, type Store } from "./stub-state.ts";

// Model-based test of the stub BFF's cart -> checkout -> order state (the double Playwright and Lighthouse run
// against, and `npm run start:stub`): it must keep the contract's rules or the web drifts from them unnoticed.
// The routes are called directly (no socket): the cookie state is carried between calls like a browser would.
// The business routes are in: a quick order (POST /quick-orders) fills the cookie's cart (or opens one) line by
// line, a bulk quote (POST /bulk-quotes) is a safe POST that changes nothing.
longPropTimeout();

const PRICE: Record<string, number> = { "item-kettle": 3499, "item-notebook": 899, "item-pen": 1899 };
const SKUS = [...Object.keys(PRICE), "item-nope"];
const SERVED = new Set(["786", "787"]); // the stub's seeded service areas (stub-delivery.ts)
const OFFERED = ["next_day", "two_day", "standard"];

interface MCart {
  id: string;
  owner: string | null;
  open: boolean;
  lines: { catalogItemId: string; quantity: number }[];
  dest: string | null;
  quoted: boolean;
  served: boolean;
  selected: string | null;
  version: number;
}
interface MSession {
  id: string;
  cartId: string;
  state: string;
  polls: number;
  orderId: string | null;
  total: number;
  shipTo: string;
  tier: string;
  shopperId: string;
  cartVersion: number;
}
interface Model {
  shopper: string | null;
  registered: Map<string, string>; // email -> shopperId
  addressOf: Map<string, string>; // shopperId -> its first saved address id
  addresses: Map<string, number>; // shopperId -> number of saved addresses
  carts: MCart[];
  /** The cart id the b2b_state cookie carries (the last cart opened), which a quick order fills. */
  cookie: string | null;
  sessions: MSession[];
  orders: { id: string; shopperId: string; status: string; lines: MCart["lines"]; total: number; postal: string; tier: string }[];
}
interface Real {
  store: Store;
  state: State;
}
type Cmd = fc.Command<Model, Real>;
const cov = modelCoverage();

function send(r: Real, method: string, path: string, body: Record<string, unknown> = {}): Reply {
  const url = new URL(`http://stub.local${path}`);
  const ctx: Ctx = { store: r.store, method, path: url.pathname, url, origin: "http://stub.local", body, state: { ...r.state }, setState: {} };
  const reply = cartRoutes(ctx) ?? checkoutRoutes(ctx) ?? orderRoutes(ctx) ?? accountRoutes(ctx) ?? businessRoutes(ctx);
  if (!reply) throw new Error(`no route for ${method} ${path}`);
  Object.assign(r.state, ctx.setState);
  return reply;
}
const json = (reply: Reply) => reply.body as Record<string, unknown>;
const slug = (reply: Reply) => String(json(reply)["type"]).split("/").pop();
/** The i-th item modulo the length; a negative i counts from the end (-1 = the newest). */
const pick = <T,>(xs: T[], i: number): T | undefined => (i < 0 ? xs[xs.length + i] : xs[i % (xs.length || 1)]);
const ready = (c: MCart) => c.lines.length > 0 && c.quoted && c.served && c.selected !== null;
const touch = (c: MCart) => {
  c.version++;
  c.quoted = false;
  c.selected = null;
};

/** Postcondition shared by every cart answer: the view equals the model cart. */
function expectCart(reply: Reply, c: MCart): void {
  const v = json(reply);
  expect(v["cartId"]).toBe(c.id);
  expect(v["state"]).toBe(c.open ? "OPEN" : "CHECKED_OUT");
  expect(v["lines"]).toEqual(c.lines);
  expect(v["version"]).toBe(c.version);
  expect(v["destinationPostalPrefix"]).toBe(c.dest);
  expect(v["shopperId"]).toBe(c.owner);
  expect(v["selections"]).toEqual(c.selected ? [{ groupNo: 1, offerId: c.selected }] : []);
  const est = v["estimate"] as { itemsMinor: number; deliveryMinor: number; taxMinor: number; totalMinor: number; estimateComplete: boolean };
  const items = itemsOf(c);
  const delivery = deliveryOf(c);
  const tax = c.dest === null ? 0 : Math.round(items * 0.0825); // the stub's flat 8.25 % once a destination is known
  expect([est.itemsMinor, est.deliveryMinor, est.taxMinor, est.totalMinor]).toEqual([items, delivery, tax, items + delivery + tax]);
  expect((v["estimate"] as { currency: string }).currency).toBe("USD");
  expect(est.estimateComplete).toBe(c.dest !== null && ready(c));
  expect(v["checkoutReadiness"]).toEqual({ ready: ready(c), allGroupsSelected: c.quoted && c.served && c.lines.length > 0 && c.selected !== null, noOfferExpired: true });
  expect(v["deliveryQuote"] !== undefined).toBe(c.quoted);
  if (c.quoted) {
    const q = v["deliveryQuote"] as { groups: { groupNo: number; lineNos: number[]; offers: { offerId: string }[] }[]; unavailableTiers: string[]; unavailable: { tier: string; constraint: string; groupNo?: number }[] };
    const groups = c.served && c.lines.length > 0 ? [{ groupNo: 1, lineNos: c.lines.map((_, i) => i + 1), offers: OFFERED.map((t) => `offer-${c.id}-1-${t}`) }] : [];
    expect(q.groups.map((g) => ({ groupNo: g.groupNo, lineNos: g.lineNos, offers: g.offers.map((o) => o.offerId) }))).toEqual(groups);
    expect(q.unavailableTiers).toEqual(c.served ? ["SAME_DAY"] : ["SAME_DAY", "NEXT_DAY", "TWO_DAY", "STANDARD"]);
    expect(q.unavailable).toEqual(
      c.served ? [{ tier: "SAME_DAY", constraint: "PAST_ORDER_DEADLINE", groupNo: 1 }] : ["SAME_DAY", "NEXT_DAY", "TWO_DAY", "STANDARD"].map((tier) => ({ tier, constraint: "DESTINATION_NOT_SERVED" })),
    );
  }
}

const deliveryOffered = (c: MCart): c is MCart & { selected: string } => c.selected !== null && c.quoted && c.served && c.lines.length > 0;
const tierOf = (offerId: string) => (offerId.split("-").pop() ?? "").toUpperCase();
const itemsOf = (c: MCart) => c.lines.reduce((n, l) => n + (PRICE[l.catalogItemId] ?? 0) * l.quantity, 0);
/** The stub's delivery charges (stub-delivery.ts schedule): next day 9.99; two-day 5.99, free from 50; standard 4.99, free from 25. */
function deliveryOf(c: MCart): number {
  if (!c.selected || !c.quoted || !c.served || c.lines.length === 0) return 0;
  const items = itemsOf(c);
  if (c.selected.endsWith("next_day")) return 999;
  if (c.selected.endsWith("two_day")) return items >= 5000 ? 0 : 599;
  return items >= 2500 ? 0 : 499;
}

/** A command on the cart picked by index; an unknown id (no cart yet, or "cart-missing") must answer 404 and change nothing. */
abstract class CartCmd implements Cmd {
  readonly i: number;
  constructor(i: number) {
    this.i = i;
  }
  check = () => true;
  abstract name: string;
  abstract call(r: Real, id: string): Reply;
  abstract expect(m: Model, c: MCart, reply: Reply): void;
  run(m: Model, r: Real): void {
    const c = pick(m.carts, this.i);
    const before = JSON.stringify([...r.store.carts.values()]);
    if (!c || this.i === 99) {
      const reply = this.call(r, "cart-missing");
      expect(reply.status).toBe(404);
      expect(JSON.stringify([...r.store.carts.values()])).toBe(before);
      cov.note("state: unknown cart");
      return;
    }
    const reply = this.call(r, c.id);
    if (!c.open) {
      // Illegal: a checked-out cart is closed for every change (409 cart-closed) and stays as it was.
      expect([reply.status, slug(reply)]).toEqual([409, "cart-closed"]);
      expect(JSON.stringify([...r.store.carts.values()])).toBe(before);
      cov.note("state: change to a closed cart");
      return;
    }
    this.expect(m, c, reply);
  }
  toString = () => `${this.name}`;
}

class AddLine extends CartCmd {
  readonly sku: string;
  readonly qty: number;
  constructor(i: number, sku: string, qty: number) {
    super(i);
    this.sku = sku;
    this.qty = qty;
  }
  get name() {
    return `AddLine(${this.i}, ${this.sku}, ${this.qty})`;
  }
  call = (r: Real, id: string) => send(r, "POST", `/carts/${id}/lines`, { catalogItemId: this.sku, quantity: this.qty });
  expect(m: Model, c: MCart, reply: Reply): void {
    if (!(this.sku in PRICE) || this.qty < 1 || this.qty > 99) {
      expect([reply.status, slug(reply)]).toEqual([422, "validation-failed"]);
      cov.note("state: invalid line rejected");
      return;
    }
    expect(reply.status).toBe(200);
    if (m.shopper && !c.owner) c.owner = m.shopper;
    const line = c.lines.find((l) => l.catalogItemId === this.sku);
    if (line) line.quantity = Math.min(99, line.quantity + this.qty);
    else c.lines.push({ catalogItemId: this.sku, quantity: this.qty });
    if (line?.quantity === 99) cov.note("state: line at 99");
    touch(c);
    expectCart(reply, c);
  }
}

class SetQty extends CartCmd {
  readonly sku: string;
  readonly qty: number;
  constructor(i: number, sku: string, qty: number) {
    super(i);
    this.sku = sku;
    this.qty = qty;
  }
  get name() {
    return `SetQty(${this.i}, ${this.sku}, ${this.qty})`;
  }
  call = (r: Real, id: string) => send(r, "PATCH", `/carts/${id}/lines/${this.sku}`, { quantity: this.qty });
  expect(_m: Model, c: MCart, reply: Reply): void {
    const line = c.lines.find((l) => l.catalogItemId === this.sku);
    if (!line) {
      expect(reply.status).toBe(404);
      return;
    }
    expect(reply.status).toBe(200);
    line.quantity = Math.max(1, Math.min(99, this.qty || 1)); // the stub clamps into 1..99
    touch(c);
    expectCart(reply, c);
  }
}

class RemoveLine extends CartCmd {
  readonly sku: string;
  constructor(i: number, sku: string) {
    super(i);
    this.sku = sku;
  }
  get name() {
    return `RemoveLine(${this.i}, ${this.sku})`;
  }
  call = (r: Real, id: string) => send(r, "DELETE", `/carts/${id}/lines/${this.sku}`);
  expect(_m: Model, c: MCart, reply: Reply): void {
    expect(reply.status).toBe(200);
    c.lines = c.lines.filter((l) => l.catalogItemId !== this.sku);
    touch(c);
    expectCart(reply, c);
  }
}

class SetDestination extends CartCmd {
  readonly prefix: string;
  constructor(i: number, prefix: string) {
    super(i);
    this.prefix = prefix;
  }
  get name() {
    return `SetDestination(${this.i}, ${JSON.stringify(this.prefix)})`;
  }
  call = (r: Real, id: string) => send(r, "PUT", `/carts/${id}/destination`, { destinationPostalPrefix: this.prefix });
  expect(_m: Model, c: MCart, reply: Reply): void {
    if (this.prefix === "") {
      expect(reply.status).toBe(422);
      return;
    }
    expect(reply.status).toBe(200);
    c.dest = this.prefix;
    touch(c);
    expectCart(reply, c);
  }
}

class Quote extends CartCmd {
  get name() {
    return `Quote(${this.i})`;
  }
  call = (r: Real, id: string) => send(r, "POST", `/carts/${id}/delivery-quotes`);
  expect(_m: Model, c: MCart, reply: Reply): void {
    if (c.dest === null) {
      expect([reply.status, slug(reply)]).toEqual([422, "no-destination"]);
      return;
    }
    expect(reply.status).toBe(200);
    c.version++;
    c.quoted = true;
    c.served = SERVED.has(c.dest);
    c.selected = null;
    if (!c.served) cov.note("state: quoted, not served");
    expectCart(reply, c);
  }
}

class Select extends CartCmd {
  readonly tier: string;
  constructor(i: number, tier: string) {
    super(i);
    this.tier = tier;
  }
  get name() {
    return `Select(${this.i}, ${this.tier})`;
  }
  call = (r: Real, id: string) => send(r, "PUT", `/carts/${id}/delivery-selection`, { groupNo: 1, offerId: `offer-${id}-1-${this.tier}` });
  expect(_m: Model, c: MCart, reply: Reply): void {
    // An offer counts only when it is part of the CURRENT quote: none after a change, none for an unserved area or an empty cart.
    const valid = c.quoted && c.served && c.lines.length > 0 && OFFERED.includes(this.tier);
    if (!valid) {
      expect([reply.status, slug(reply)]).toEqual([409, "stale-delivery-selection"]);
      cov.note("state: stale selection rejected");
      return;
    }
    expect(reply.status).toBe(200);
    c.version++;
    c.selected = `offer-${c.id}-1-${this.tier}`;
    cov.note("state: ready for checkout");
    expectCart(reply, c);
  }
}

class CreateCart implements Cmd {
  check = (m: Readonly<Model>) => m.carts.length < 4;
  run(m: Model, r: Real): void {
    const reply = send(r, "POST", "/carts");
    expect(reply.status).toBe(201);
    const id = String(json(reply)["cartId"]);
    expect(m.carts.some((c) => c.id === id)).toBe(false); // ids are never reused
    const c: MCart = { id, owner: m.shopper, open: true, lines: [], dest: null, quoted: false, served: false, selected: null, version: 1 };
    m.carts.push(c);
    m.cookie = id;
    expect(r.state.c).toBe(id);
    expectCart(reply, c);
  }
  toString = () => "CreateCart";
}

type QLine = { catalogItemId: string; quantity: number };

/**
 * POST /quick-orders: up to 50 distinct lines into the cookie's cart, opening one when the cookie has none. Not
 * atomic: every line is added or rejected with the cart's own answer. Illegal requests (no line, a repeated item, a
 * quantity outside 1..99) are refused 422 before any cart call, so nothing changes.
 */
class QuickOrder implements Cmd {
  readonly lines: QLine[];
  constructor(lines: QLine[]) {
    this.lines = lines;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const before = JSON.stringify([...r.store.carts.values()]);
    const reply = send(r, "POST", "/quick-orders", { lines: this.lines });
    const ids = this.lines.map((l) => l.catalogItemId);
    if (this.lines.length === 0 || new Set(ids).size !== ids.length || this.lines.some((l) => l.quantity < 1 || l.quantity > 99)) {
      expect([reply.status, slug(reply)]).toEqual([422, "validation-failed"]);
      expect(JSON.stringify([...r.store.carts.values()])).toBe(before);
      expect(r.state.c ?? null).toBe(m.cookie);
      cov.note("state: quick order refused");
      return;
    }
    expect(reply.status).toBe(200);
    let c = m.carts.find((x) => x.id === m.cookie);
    if (!c) {
      const id = String(json(reply)["cartId"]);
      expect(m.carts.some((x) => x.id === id)).toBe(false);
      c = { id, owner: m.shopper, open: true, lines: [], dest: null, quoted: false, served: false, selected: null, version: 1 };
      m.carts.push(c);
      m.cookie = id;
      cov.note("state: quick order opened a cart");
    }
    expect(r.state.c).toBe(c.id);
    const added: QLine[] = [];
    const rejected: (QLine & { status: number })[] = [];
    for (const l of this.lines) {
      if (!c.open) rejected.push({ ...l, status: 409 });
      else if (!(l.catalogItemId in PRICE)) rejected.push({ ...l, status: 422 });
      else {
        if (m.shopper && !c.owner) c.owner = m.shopper;
        const line = c.lines.find((x) => x.catalogItemId === l.catalogItemId);
        if (line) line.quantity = Math.min(99, line.quantity + l.quantity);
        else c.lines.push({ ...l });
        touch(c);
        added.push(l);
      }
    }
    if (rejected.some((x) => x.status === 409)) cov.note("state: quick order into an ordered cart");
    if (added.length > 0 && rejected.length > 0) cov.note("state: quick order partly added");
    const v = json(reply);
    expect(v["cartId"]).toBe(c.id);
    expect(v["added"]).toEqual(added);
    const got = v["rejected"] as (QLine & { status: number; problem?: { type?: string } })[];
    expect(got.map(({ catalogItemId, quantity, status }) => ({ catalogItemId, quantity, status }))).toEqual(rejected);
    for (const x of got) expect(String(x.problem?.type)).toBe(x.status === 409 ? "/problems/cart-closed" : "/problems/validation-failed");
    expectCart(send(r, "GET", `/carts/${c.id}`), c);
  }
  toString = () => `QuickOrder(${JSON.stringify(this.lines)})`;
}

/** POST /bulk-quotes: a safe POST over the delivery network; whatever it answers, no cart, session or order changes. */
class BulkQuote implements Cmd {
  readonly prefix: string;
  readonly items: QLine[];
  constructor(prefix: string, items: QLine[]) {
    this.prefix = prefix;
    this.items = items;
  }
  check = () => true;
  run(_m: Model, r: Real): void {
    const before = JSON.stringify([[...r.store.carts.values()], [...r.store.sessions.values()], [...r.store.orders.values()], r.state]);
    const reply = send(r, "POST", "/bulk-quotes", { postalPrefix: this.prefix, items: this.items });
    expect(JSON.stringify([[...r.store.carts.values()], [...r.store.sessions.values()], [...r.store.orders.values()], r.state])).toBe(before);
    const ids = this.items.map((l) => l.catalogItemId);
    const valid = this.prefix.trim() !== "" && this.items.length > 0 && new Set(ids).size === ids.length && this.items.every((l) => l.quantity >= 1 && l.quantity <= 999);
    if (!valid) {
      expect([reply.status, slug(reply)]).toEqual([422, "validation-failed"]);
      cov.note("state: bulk quote refused");
      return;
    }
    expect(reply.status).toBe(200);
    const v = json(reply) as { postalPrefix: string; lines: number; units: number; delivery: { estimates: { catalogItemId: string; quantity: number; options: { tier: string }[]; constraints: { code: string }[] }[] } };
    expect([v.postalPrefix, v.lines, v.units]).toEqual([this.prefix, this.items.length, this.items.reduce((n, l) => n + l.quantity, 0)]);
    const served = SERVED.has(this.prefix);
    expect(v.delivery.estimates.map((e) => [e.catalogItemId, e.quantity, e.options.map((o) => o.tier), e.constraints.map((c) => c.code)])).toEqual(
      this.items.map((l) => {
        if (!(l.catalogItemId in PRICE)) return [l.catalogItemId, l.quantity, [], ["ITEM_QUANTITY_NOT_AVAILABLE"]];
        if (!served) return [l.catalogItemId, l.quantity, [], ["DESTINATION_NOT_SERVED"]];
        return [l.catalogItemId, l.quantity, OFFERED.map((t) => t.toUpperCase()), []];
      }),
    );
    cov.note(served ? "state: bulk quote served" : "state: bulk quote not served");
  }
  toString = () => `BulkQuote(${JSON.stringify(this.prefix)}, ${JSON.stringify(this.items)})`;
}

class Register implements Cmd {
  readonly email: string;
  constructor(email: string) {
    this.email = email;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const reply = send(r, "POST", "/shoppers", { email: this.email, savedAddresses: [{ line1: "1 Main St", postalCode: "78701", floor: 3 }] });
    if (!this.email.includes("@")) {
      expect([reply.status, slug(reply)]).toEqual([422, "validation-failed"]);
      return;
    }
    if (m.registered.has(this.email.toLowerCase())) {
      expect([reply.status, slug(reply)]).toEqual([409, "email-taken"]);
      cov.note("state: email taken");
      return;
    }
    expect(reply.status).toBe(201);
    const v = json(reply);
    const id = String(v["shopperId"]);
    m.registered.set(this.email.toLowerCase(), id);
    // Only string fields of an address are kept; ids are minted per shopper and position.
    expect(v).toEqual({ shopperId: id, email: this.email.toLowerCase(), status: "ACTIVE", registeredAt: "2030-01-01T00:00:00Z", savedAddresses: [{ addressId: `addr-${id}-1`, line1: "1 Main St", postalCode: "78701" }] });
    m.addressOf.set(id, `addr-${id}-1`);
    m.addresses.set(id, 1);
    m.shopper = id;
    expect(r.state.s).toBe(id);
  }
  toString = () => `Register(${this.email})`;
}

class SignIn implements Cmd {
  readonly email: string;
  constructor(email: string) {
    this.email = email;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const reply = send(r, "POST", "/sessions", { email: this.email });
    const id = m.registered.get(this.email.toLowerCase());
    if (!id) {
      expect(reply.status).toBe(404);
      return;
    }
    expect([reply.status, json(reply)["shopperId"]]).toEqual([200, id]);
    m.shopper = id;
  }
  toString = () => `SignIn(${this.email})`;
}

class AddAddress implements Cmd {
  check = () => true;
  run(m: Model, r: Real): void {
    const reply = send(r, "POST", "/me/addresses", { line1: "2 Side St", postalCode: "78610", note: null });
    if (!m.shopper) {
      expect([reply.status, slug(reply)]).toEqual([422, "session-required"]);
      return;
    }
    const n = (m.addresses.get(m.shopper) ?? 0) + 1;
    m.addresses.set(m.shopper, n);
    expect(reply.status).toBe(201);
    const saved = json(reply)["savedAddresses"] as Record<string, string>[];
    expect(saved.map((a) => a["addressId"])).toEqual(Array.from({ length: n }, (_, i) => `addr-${m.shopper}-${i + 1}`));
    expect(saved.at(-1)).toEqual({ addressId: `addr-${m.shopper}-${n}`, line1: "2 Side St", postalCode: "78610" });
    cov.note("state: second address");
  }
  toString = () => "AddAddress";
}

class SignOut implements Cmd {
  check = () => true;
  run(m: Model, r: Real): void {
    delete r.state.s; // the browser drops the cookie's shopper part
    m.shopper = null;
    expect(send(r, "GET", "/me").status).toBe(422);
  }
  toString = () => "SignOut";
}

class OpenCheckout implements Cmd {
  readonly i: number;
  readonly goodAddress: boolean;
  constructor(i: number, goodAddress: boolean) {
    this.i = i;
    this.goodAddress = goodAddress;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const c = pick(m.carts, this.i);
    const address = this.goodAddress && m.shopper ? (m.addressOf.get(m.shopper) ?? "") : "addr-nobody-1";
    const reply = send(r, "POST", "/checkout", { cartId: c?.id ?? "cart-missing", shipToAddressId: address });
    if (!m.shopper) {
      expect([reply.status, slug(reply)]).toEqual([422, "session-required"]);
      return;
    }
    if (!c || !c.open || !ready(c)) {
      expect([reply.status, slug(reply)]).toEqual([409, "cart-not-ready"]);
      cov.note("state: checkout refused, cart not ready");
      return;
    }
    if (!this.goodAddress) {
      expect([reply.status, slug(reply)]).toEqual([422, "validation-failed"]);
      return;
    }
    expect(reply.status).toBe(201);
    const v = json(reply);
    expect([v["state"], v["cartId"], v["cartVersion"]]).toEqual(["OPEN", c.id, c.version]);
    if (m.sessions.some((x) => x.cartId === c.id && x.state !== "COMPLETED")) cov.note("state: two sessions for one cart");
    const items = itemsOf(c);
    const tier = tierOf(c.selected ?? "");
    const session: MSession = { id: String(v["sessionId"]), cartId: c.id, state: "OPEN", polls: 0, orderId: null, total: items + deliveryOf(c) + Math.round(items * 0.0825), shipTo: address, tier, shopperId: m.shopper, cartVersion: c.version };
    expect(r.state.k).toBe(session.id);
    expectSession(v, session, m);
    m.sessions.push(session);
    cov.note("state: checkout open");
  }
  toString = () => `OpenCheckout(${this.i}, ${this.goodAddress ? "own address" : "unknown address"})`;
}

/** Postcondition of every session answer: the view equals the model session (lines and group from its cart). */
function expectSession(v: Record<string, unknown>, s: MSession, m: Model): void {
  const c = m.carts.find((x) => x.id === s.cartId);
  const lines = (c?.lines ?? []).map((l, i) => ({ lineNo: i + 1, ...l }));
  expect(v).toMatchObject({ sessionId: s.id, state: s.state, cartId: s.cartId, cartVersion: c?.version, shopperId: s.shopperId, shipToAddressId: s.shipTo, currency: "USD", totalMinor: s.total, orderId: s.orderId });
  expect(v["lines"]).toEqual(lines);
  // The group shows the cart's CURRENT selection (none after a change: the placeholder offer, STANDARD).
  const offered = c !== undefined && deliveryOffered(c);
  expect(v["groups"]).toEqual([{ groupNo: 1, offerId: offered ? c.selected : "offer", tier: offered ? tierOf(c.selected) : "STANDARD", lineNos: lines.map((l) => l.lineNo), amountMinor: c ? deliveryOf(c) : 0 }]);
  expect(typeof v["quoteExpiresAt"]).toBe("string");
  expect(Date.parse(String(v["quoteExpiresAt"]))).toBeGreaterThan(Date.now() + 14 * 60_000);
}

/**
 * The order the stub must place: the cart's lines, once; the cart closes and the session completes. Unless the
 * cart changed after the session opened: then nothing is placed and the session needs a re-quote (finding 7).
 */
function placed(m: Model, s: MSession, reply: Reply): void {
  const c = m.carts.find((x) => x.id === s.cartId);
  if (!c) throw new Error("session without cart");
  if (c.version !== s.cartVersion) {
    expect(json(reply)["state"]).toBe("REQUOTE_REQUIRED");
    expect(json(reply)["orderId"]).toBeNull();
    s.state = "REQUOTE_REQUIRED";
    cov.note("state: cart changed after checkout, re-quote");
    return;
  }
  // One cart is ordered at most once: a second checkout session of an already ordered cart must not place again.
  expect(c.open).toBe(true);
  const v = json(reply);
  expect(v["state"]).toBe("COMPLETED");
  const orderId = String(v["orderId"]);
  expect(m.orders.some((o) => o.id === orderId)).toBe(false);
  m.orders.push({ id: orderId, shopperId: String(v["shopperId"]), status: "PLACED", lines: structuredClone(c.lines), total: s.total, postal: c.dest ?? "000", tier: s.tier });
  c.open = false;
  s.state = "COMPLETED";
  s.orderId = orderId;
  cov.note("state: order placed");
}

class Confirm implements Cmd {
  readonly i: number;
  readonly token: string;
  readonly cardField: boolean;
  constructor(i: number, token: string, cardField = false) {
    this.i = i;
    this.token = token;
    this.cardField = cardField;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const s = pick(m.sessions, this.i);
    const ordersBefore = r.store.orders.size;
    const reply = send(r, "POST", `/checkout/${s?.id ?? "sess-missing"}/confirmations`, { paymentMethodToken: this.token, ...(this.cardField ? { CardNumber: "x" } : {}) });
    if (!s) {
      expect(reply.status).toBe(404);
      return;
    }
    if (this.cardField || /\d{12,}/.test(this.token.replace(/[\s-]/g, ""))) {
      // Illegal: card data is never accepted (ADR 0004); nothing changes.
      expect([reply.status, slug(reply)]).toEqual([422, "validation-failed"]);
      expect(r.store.orders.size).toBe(ordersBefore);
      cov.note("state: card data refused");
      return;
    }
    if (s.state === "COMPLETED") {
      // Idempotent: confirming a completed checkout again answers the same order and places no second one.
      expect([reply.status, json(reply)["orderId"]]).toEqual([200, s.orderId]);
      expect(r.store.orders.size).toBe(ordersBefore);
      cov.note("state: confirm repeated");
      return;
    }
    if (!m.carts.find((c) => c.id === s.cartId)?.open) {
      // Illegal: the cart was ordered through another session; this one cannot place a second order.
      expect([reply.status, slug(reply)]).toEqual([409, "cart-closed"]);
      expect(r.store.orders.size).toBe(ordersBefore);
      cov.note("state: second session of an ordered cart refused");
      return;
    }
    if (this.token === "tok_decline") {
      expect([reply.status, json(reply)["state"]]).toEqual([200, "DECLINED"]);
      s.state = "DECLINED";
      cov.note("state: declined");
      return;
    }
    if (this.token === "tok_timeout") {
      expect([reply.status, json(reply)["state"]]).toEqual([202, "PLACING"]);
      s.state = "PLACING";
      s.polls = 0;
      cov.note("state: placing (in doubt)");
      return;
    }
    expect(reply.status).toBe(200);
    placed(m, s, reply);
  }
  toString = () => `Confirm(${this.i}, ${this.token}${this.cardField ? ", with a card field" : ""})`;
}

class Poll implements Cmd {
  readonly i: number;
  constructor(i: number) {
    this.i = i;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const s = pick(m.sessions, this.i);
    const reply = send(r, "GET", `/checkout/${s?.id ?? "sess-missing"}`);
    if (!s) {
      expect(reply.status).toBe(404);
      return;
    }
    expect(reply.status).toBe(200);
    if (s.state === "PLACING" && ++s.polls >= 2 && !m.carts.find((c) => c.id === s.cartId)?.open) {
      expect(json(reply)["state"]).toBe("EXPIRED");
      expect(r.store.orders.size).toBe(m.orders.length);
      s.state = "EXPIRED";
      return;
    }
    if (s.state === "PLACING" && s.polls >= 2) {
      placed(m, s, reply);
      if (m.orders.some((o) => o.id === s.orderId)) cov.note("state: placed after polling");
      return;
    }
    expect(json(reply)["state"]).toBe(s.state);
  }
  toString = () => `Poll(${this.i})`;
}

class Cancel implements Cmd {
  readonly i: number;
  readonly reason: string;
  constructor(i: number, reason: string) {
    this.i = i;
    this.reason = reason;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const o = pick(m.orders, this.i);
    const reply = send(r, "POST", `/orders/${o?.id ?? "ord-missing"}/cancellations`, { reason: this.reason });
    if (!o) {
      expect(reply.status).toBe(404);
      return;
    }
    if (this.reason === "") {
      expect(reply.status).toBe(422);
      return;
    }
    // PLACED (and an already CANCELLED order, idempotently) can be cancelled in the stub.
    expect([reply.status, json(reply)["status"]]).toEqual([200, "CANCELLED"]);
    o.status = "CANCELLED";
    cov.note("state: order cancelled");
  }
  toString = () => `Cancel(${this.i}, ${JSON.stringify(this.reason)})`;
}

/** Read-only observation: carts, the shopper's open carts and orders equal the model; reading changes nothing. */
class Observe implements Cmd {
  check = () => true;
  run(m: Model, r: Real): void {
    const before = JSON.stringify([...r.store.carts.values(), ...r.store.sessions.values(), ...r.store.orders.values()]);
    for (const c of m.carts) {
      const reply = send(r, "GET", `/carts/${c.id}`);
      expect(reply.status).toBe(200);
      expectCart(reply, c);
      for (const l of c.lines) expect(l.quantity >= 1 && l.quantity <= 99).toBe(true);
    }
    // Sessions (a PLACING one is not read: reading it is the poll that may place the order).
    for (const s of m.sessions.filter((x) => x.state !== "PLACING")) {
      const reply = send(r, "GET", `/checkout/${s.id}`);
      expect(reply.status).toBe(200);
      expectSession(json(reply), s, m);
    }
    expect(r.store.orders.size).toBe(m.orders.length);
    // Orders: the placed lines, destination, promise group and total; cancelled ones carry the time and status.
    for (const o of m.orders) {
      const v = json(send(r, "GET", `/orders/${o.id}`));
      const group = o.status === "CANCELLED" ? "CANCELLED" : "PROMISED";
      expect(v).toMatchObject({ orderId: o.id, shopperId: o.shopperId, status: o.status, destinationPostalPrefix: o.postal, totals: { currency: "USD", totalMinor: o.total } });
      expect(v["lines"]).toEqual(o.lines.map((l, i) => ({ lineNo: i + 1, ...l })));
      expect("cancelledAt" in v).toBe(o.status === "CANCELLED");
      const groups = v["groups"] as { groupNo: number; tier: string; status: string; promiseId: string; lineNos: number[]; timeZone: string }[];
      expect(groups.map((g) => [g.groupNo, g.tier, g.status, g.promiseId, g.lineNos, g.timeZone])).toEqual([[1, o.tier, group, `prm-${o.id}-1`, o.lines.map((_, i) => i + 1), "America/Chicago"]]);
      const tracking = v["tracking"] as { orderId: string; status: string; groups: { status: string; promiseId: string }[] };
      expect([tracking.orderId, tracking.status, tracking.groups.map((g) => [g.status, g.promiseId])]).toEqual([o.id, o.status, [[group, `prm-${o.id}-1`]]]);
    }
    const me = send(r, "GET", "/me");
    if (m.shopper) {
      const v = json(me);
      expect([me.status, v["shopperId"], (v["savedAddresses"] as unknown[]).length]).toEqual([200, m.shopper, m.addresses.get(m.shopper)]);
      expect([...m.registered].find(([, id]) => id === m.shopper)?.[0]).toBe(v["email"]);
    } else expect([me.status, slug(me)]).toEqual([422, "session-required"]);
    const list = send(r, "GET", "/carts?state=OPEN");
    const orders = send(r, "GET", "/orders");
    if (m.shopper) {
      const mine = m.carts.filter((c) => c.open && c.owner === m.shopper).map((c) => c.id);
      expect((json(list)["items"] as { cartId: string }[]).map((c) => c.cartId)).toEqual(mine);
      const placedMine = m.orders.filter((o) => o.shopperId === m.shopper).reverse();
      expect((json(orders)["items"] as { orderId: string; status: string; lines: unknown[] }[]).map((o) => [o.orderId, o.status, o.lines.length])).toEqual(
        placedMine.map((o) => [o.id, o.status, o.lines.length]),
      );
    } else {
      expect(list.status).toBe(422);
      expect(orders.status).toBe(422);
    }
    expect(JSON.stringify([...r.store.carts.values(), ...r.store.sessions.values(), ...r.store.orders.values()])).toBe(before);
  }
  toString = () => "Observe";
}

/** The shopper walks the cart page in one go (destination, quote, offer): each step is still checked by its own command. */
class PrepareCart implements Cmd {
  readonly i: number;
  readonly steps: Cmd[];
  constructor(i: number) {
    this.i = i;
    this.steps = [new SetDestination(i, "787"), new Quote(i), new Select(i, "two_day")];
  }
  check = () => true;
  run(m: Model, r: Real): void {
    for (const s of this.steps) s.run(m, r);
  }
  toString = () => `PrepareCart(${this.i})`;
}

/** A checkout journey in one go (each step still checked by its own command): the shopper's clicks in a row. */
class Journey implements Cmd {
  readonly name: string;
  readonly steps: Cmd[];
  constructor(name: string, steps: Cmd[]) {
    this.name = name;
    this.steps = steps;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    for (const s of this.steps) s.run(m, r);
  }
  toString = () => this.name;
}
const journeys = (i: number) => [
  new Journey(`PayNow(${i})`, [new OpenCheckout(i, true), new Confirm(-1, "tok_visa")]),
  new Journey(`InDoubt(${i})`, [new OpenCheckout(i, true), new Confirm(-1, "tok_timeout"), new Poll(-1), new Poll(-1)]),
  new Journey(`TwoTabs(${i})`, [new OpenCheckout(i, true), new OpenCheckout(i, true), new Confirm(-2, "tok_visa"), new Confirm(-1, "tok_visa")]),
];

const idx = fc.oneof({ weight: 6, arbitrary: fc.nat(2) }, { weight: 1, arbitrary: fc.constant(99) });
const sku = fc.constantFrom(...SKUS);
/** Lines of a quick order or bulk quote: mostly valid, with the boundaries (0, 1, the limit, one over) and repeats. */
const qlines = (max: number) =>
  fc.array(fc.record({ catalogItemId: sku, quantity: fc.oneof({ weight: 4, arbitrary: fc.integer({ min: 1, max: 3 }) }, { weight: 1, arbitrary: fc.constantFrom(0, 1, max, max + 1) }) }), { maxLength: 4 });
const email = fc.constantFrom("ana@example.test", "ANA@example.test", "bo@example.test", "no-at-sign");
const commands = [
  cov.counted("CreateCart", fc.constant(new CreateCart())),
  cov.counted("AddLine", fc.tuple(idx, sku, fc.constantFrom(-1, 0, 1, 2, 50, 98, 99, 100)).map(([i, s, q]) => new AddLine(i, s, q))),
  cov.counted("AddLine", fc.tuple(idx, sku, fc.integer({ min: 1, max: 3 })).map(([i, s, q]) => new AddLine(i, s, q))),
  cov.counted("SetQty", fc.tuple(idx, sku, fc.constantFrom(0, 1, 7, 99, 150)).map(([i, s, q]) => new SetQty(i, s, q))),
  cov.counted("RemoveLine", fc.tuple(idx, sku).map(([i, s]) => new RemoveLine(i, s))),
  cov.counted("SetDestination", fc.tuple(idx, fc.constantFrom("786", "787", "100", "")).map(([i, p]) => new SetDestination(i, p))),
  cov.counted("Quote", idx.map((i) => new Quote(i))),
  cov.counted("Quote", idx.map((i) => new Quote(i))),
  cov.counted("Select", fc.tuple(idx, fc.constantFrom(...OFFERED, "same_day")).map(([i, t]) => new Select(i, t))),
  cov.counted("Select", fc.tuple(idx, fc.constantFrom(...OFFERED)).map(([i, t]) => new Select(i, t))),
  cov.counted("Register", email.map((e) => new Register(e))),
  cov.counted("SignIn", email.map((e) => new SignIn(e))),
  cov.counted("SignOut", fc.constant(new SignOut())),
  cov.counted("OpenCheckout", fc.tuple(fc.nat(3), fc.boolean()).map(([i, a]) => new OpenCheckout(i, a))),
  cov.counted("OpenCheckout", fc.tuple(fc.nat(3), fc.constant(true)).map(([i, a]) => new OpenCheckout(i, a))),
  cov.counted("Confirm", fc.tuple(fc.nat(3), fc.constantFrom("tok_visa", "tok_decline", "tok_timeout", "4111 1111 1111 1111")).map(([i, t]) => new Confirm(i, t))),
  cov.counted("Poll", fc.nat(2).map((i) => new Poll(i))),
  cov.counted("Poll", fc.nat(2).map((i) => new Poll(i))),
  cov.counted("Cancel", fc.tuple(fc.nat(3), fc.constantFrom("", "changed my mind")).map(([i, s]) => new Cancel(i, s))),
  cov.counted("Observe", fc.constant(new Observe())),
  cov.counted("PrepareCart", fc.nat(2).map((i) => new PrepareCart(i))),
  cov.counted("PrepareCart", fc.nat(2).map((i) => new PrepareCart(i))),
  cov.counted("AddAddress", fc.constant(new AddAddress())),
  cov.counted("Confirm", fc.tuple(fc.nat(2), fc.boolean()).map(([i, card]) => new Confirm(i, "tok_visa", card))),
  cov.counted("Journey", fc.tuple(fc.nat(2), fc.nat(2)).map(([i, j]) => journeys(i)[j] as Cmd)),
  cov.counted("Confirm", fc.tuple(fc.nat(2), fc.constantFrom("tok_visa", "tok_decline", "tok_timeout")).map(([i, t]) => new Confirm(i, t))),
  cov.counted("QuickOrder", qlines(99).map((ls) => new QuickOrder(ls))),
  cov.counted("QuickOrder", qlines(99).map((ls) => new QuickOrder(ls))),
  cov.counted("BulkQuote", fc.tuple(fc.constantFrom("786", "787", "100", "", " "), qlines(999)).map(([p, ls]) => new BulkQuote(p, ls))),
];

describe("stub BFF cart, checkout and orders (model-based)", () => {
  it("any sequence of cart edits, quotes, selections, sign-ins, checkouts, confirmations and cancellations follows the contract", async () => {
    await fc.assert(
      fc.property(fc.boolean(), fc.commands(commands, { maxCommands: 80, size: "max" }), (warm, cmds) => {
        const model: Model = { shopper: null, registered: new Map(), addressOf: new Map(), addresses: new Map(), carts: [], cookie: null, sessions: [], orders: [] };
        const real: Real = { store: newStore(), state: {} };
        // Half the runs start from a signed-in shopper with a cart ready for checkout (the deep states are then
        // reached by short sequences); the warm-up goes through the same checked commands.
        if (warm) for (const c of [new Register("ana@example.test"), new CreateCart(), new AddLine(0, "item-kettle", 1), new PrepareCart(0)]) c.run(model, real);
        fc.modelRun(() => ({ model, real }), cmds);
      }),
      P_STATEFUL,
    );
    cov.expectReached([
      ...["CreateCart", "AddLine", "SetQty", "RemoveLine", "SetDestination", "Quote", "Select", "Register", "SignIn", "SignOut", "OpenCheckout", "Confirm", "Poll", "Cancel", "Observe", "PrepareCart", "Journey", "AddAddress", "QuickOrder", "BulkQuote"].map((c) => `cmd: ${c}`),
      ...["unknown cart", "change to a closed cart", "invalid line rejected", "line at 99", "quoted, not served", "stale selection rejected", "ready for checkout", "email taken"].map((s) => `state: ${s}`),
      ...["checkout refused, cart not ready", "checkout open", "card data refused", "declined", "placing (in doubt)", "placed after polling", "order placed", "confirm repeated", "order cancelled", "two sessions for one cart", "second session of an ordered cart refused", "cart changed after checkout, re-quote", "second address"].map((s) => `state: ${s}`),
      ...["quick order refused", "quick order opened a cart", "quick order into an ordered cart", "quick order partly added", "bulk quote refused", "bulk quote served", "bulk quote not served"].map((s) => `state: ${s}`),
    ]);
  });
});
