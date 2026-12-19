import { beforeEach, describe, expect, it, vi } from "vitest";
import * as fc from "fast-check";
import { ApiError } from "./api.ts";
import { addToCart, currentCart, forgetCartId, readCartId, rememberCartId } from "./cart-session.ts";
import * as q from "./queries.ts";
import { forgetShopper, hasShopperSession, rememberShopper } from "./shopper.ts";
import type { Cart } from "./types.ts";
import { P_STATEFUL, longPropTimeout } from "~/test/fc.ts";
import { modelCoverage } from "~/test/modelCoverage.ts";

vi.mock("./queries.ts");
longPropTimeout();

// ---- A fake b2b-storefront-bff: the server side of the cart, in memory (the system under test is the browser's
// cart session code; the fake is its world, not its model) --------------------------------------------------------
interface FakeCart {
  id: string;
  owner: string | null;
  state: "OPEN" | "ORDERED";
  lines: Map<string, number>;
}
class FakeBff {
  carts: FakeCart[] = [];
  seq = 0;
  created: string[] = [];
  /** The shopper whose session the BFF holds (the HttpOnly b2b_state cookie), null = anonymous. */
  session: string | null = null;
  outage = false;
  /** GET /carts answers 404 (a BFF that does not list carts): the same as "no cart". */
  listingGone = false;
  /** GET /carts calls made while the browser had no shopper marker: the browser must never make them. */
  anonymousLists = 0;
  /** Every call goes through it first (the scheduled race property delays the answers with it). */
  gate: <T>(f: () => T) => Promise<T> = async (f) => f();
  view(c: FakeCart): Cart {
    return { cartId: c.id, state: c.state, lines: [...c.lines].map(([catalogItemId, quantity]) => ({ catalogItemId, quantity })), version: 1 };
  }
  find(id: string): FakeCart {
    if (this.outage) throw problem(503);
    const c = this.carts.find((x) => x.id === id);
    if (!c) throw problem(404);
    return c;
  }
  open = (): FakeCart[] => this.carts.filter((c) => c.state === "OPEN");
  /** The open carts GET /carts lists for the session's shopper, oldest first. */
  mine = (): FakeCart[] => this.open().filter((c) => this.session !== null && c.owner === this.session);
  total = (item: string): number => this.carts.reduce((n, c) => n + (c.lines.get(item) ?? 0), 0);
  snapshot = (): string => JSON.stringify(this.carts.map((c) => [c.id, c.owner, c.state, [...c.lines]]));
}
const problem = (status: number) => new ApiError(status, { type: `/problems/s${status}`, title: "x", status });

function wire(bff: FakeBff): void {
  vi.mocked(q.getCart).mockImplementation((id) => bff.gate(() => bff.view(bff.find(id))));
  vi.mocked(q.listCarts).mockImplementation((state = "OPEN") =>
    bff.gate(() => {
      if (!hasShopperSession()) bff.anonymousLists++;
      if (bff.outage) throw problem(503);
      if (bff.listingGone) throw problem(404);
      if (bff.session === null) throw problem(422);
      return { items: bff.carts.filter((c) => c.owner === bff.session && c.state === state).map((c) => bff.view(c)) };
    }),
  );
  vi.mocked(q.createCart).mockImplementation(() =>
    bff.gate(() => {
      if (bff.outage) throw problem(503);
      const c: FakeCart = { id: `cart-${++bff.seq}`, owner: bff.session, state: "OPEN", lines: new Map() };
      bff.carts.push(c);
      bff.created.push(c.id);
      return bff.view(c);
    }),
  );
  vi.mocked(q.addCartLine).mockImplementation((id, item, quantity) =>
    bff.gate(() => {
      const c = bff.find(id);
      if (c.state !== "OPEN") throw problem(409);
      c.lines.set(item, (c.lines.get(item) ?? 0) + quantity);
      return bff.view(c);
    }),
  );
}

// ---- The model: the flags the commands toggled (browser marker, server session, outage, listing) -------------------
interface Model {
  marker: boolean;
  serverSession: boolean;
  outage: boolean;
  listingGone: boolean;
}
interface Real {
  bff: FakeBff;
}
type Cmd = fc.AsyncCommand<Model, Real>;

const SKUS = ["a", "b", "c"] as const;
const cov = modelCoverage();

/** The cart the shopper should land on, per the documented rules; null = none reachable (a new one must be made). */
function reachable(m: Model, bff: FakeBff): FakeCart | null {
  const remembered = readCartId();
  const kept = bff.open().find((c) => c.id === remembered);
  if (kept) return kept;
  if (!m.marker || !m.serverSession || m.listingGone) return null;
  return bff.mine()[0] ?? null;
}

/** Invariants after every command, plus the labels of the states a run reached (asserted after the property). */
function invariants(m: Model, r: Real): void {
  const { bff } = r;
  expect(hasShopperSession()).toBe(m.marker);
  expect(bff.anonymousLists).toBe(0);
  for (const c of bff.carts) for (const n of c.lines.values()) expect(n).toBeGreaterThan(0);
  if (m.outage) cov.note("state: outage");
  if (m.listingGone && m.marker && m.serverSession) cov.note("state: listing answers 404");
  if (m.marker && m.serverSession) cov.note("state: signed in");
  if (m.marker && !m.serverSession) cov.note("state: stale shopper marker");
  const id = readCartId();
  if (id !== null && !bff.open().some((c) => c.id === id)) cov.note("state: remembered cart is dead");
  if (bff.mine().length > 1) cov.note("state: several open carts of the shopper");
  if (bff.carts.some((c) => c.state === "ORDERED")) cov.note("state: a cart was ordered");
}

/** The shopper clicks "Add to cart". */
class Add implements Cmd {
  readonly item: string;
  readonly qty: number;
  constructor(item: string, qty: number) {
    this.item = item;
    this.qty = qty;
  }
  check = () => true;
  async run(m: Model, r: Real): Promise<void> {
    const { bff } = r;
    const before = bff.total(this.item);
    const made = bff.created.length;
    const remembered = readCartId();
    if (m.outage) {
      // Illegal while the BFF is down: the call rejects, the remembered cart is kept, the server is unchanged.
      const snap = bff.snapshot();
      await expect(addToCart(this.item, this.qty)).rejects.toBeInstanceOf(ApiError);
      expect(readCartId()).toBe(remembered);
      expect(bff.snapshot()).toBe(snap);
      invariants(m, r);
      return;
    }
    const target = reachable(m, bff);
    const got = await addToCart(this.item, this.qty);
    // Never a second cart while one is reachable; exactly one new cart when none was.
    expect(bff.created.length).toBe(made + (target ? 0 : 1));
    if (target) expect(got.cartId).toBe(target.id);
    // Conservation: exactly the requested quantity landed, once, on an open cart that exists on the server.
    expect(got.state).toBe("OPEN");
    expect(bff.total(this.item)).toBe(before + this.qty);
    expect(bff.view(bff.find(got.cartId))).toEqual(got);
    // And the browser remembers the cart that now holds the item.
    expect(readCartId()).toBe(got.cartId);
    invariants(m, r);
  }
  toString = () => `add(${this.item}, ${this.qty})`;
}

/** Reading the cart is a pure query: it never creates anything and never changes the server. */
class Current implements Cmd {
  check = () => true;
  async run(m: Model, r: Real): Promise<void> {
    const { bff } = r;
    const snap = bff.snapshot();
    const remembered = readCartId();
    if (m.outage) {
      // Without a remembered id or a shopper marker no call is made at all, so the answer is simply "no cart".
      if (remembered === null && !m.marker) expect(await currentCart()).toBeNull();
      else await expect(currentCart()).rejects.toBeInstanceOf(ApiError);
      expect(readCartId()).toBe(remembered);
    } else {
      const target = reachable(m, bff);
      const got = await currentCart();
      expect(got?.cartId ?? null).toBe(target?.id ?? null);
      if (got) {
        expect(got.state).toBe("OPEN");
        expect(readCartId()).toBe(got.cartId);
      } else expect(readCartId()).toBeNull(); // a stale id is forgotten, never kept
    }
    expect(bff.snapshot()).toBe(snap);
    invariants(m, r);
  }
  toString = () => "currentCart()";
}

/** A change of the world outside the cart code: sign-in, expiry, storage cleared, a cart ordered or expired, outage. */
class World implements Cmd {
  readonly name: string;
  readonly f: (m: Model, r: Real) => void;
  constructor(name: string, f: (m: Model, r: Real) => void) {
    this.name = name;
    this.f = f;
  }
  check = () => true;
  async run(m: Model, r: Real): Promise<void> {
    this.f(m, r);
    invariants(m, r);
  }
  toString = () => this.name;
}

const world = (label: string, name: string, f: (m: Model, r: Real) => void) => cov.countedAsync(label, fc.constant(new World(name, f)));
const at = (bff: FakeBff, i: number): FakeCart | undefined => bff.carts[i % (bff.carts.length || 1)];

const commands = [
  // Adds weigh more: they are what the page does, and what the other commands change the meaning of.
  ...[1, 2, 3].map(() => cov.countedAsync("Add", fc.tuple(fc.constantFrom(...SKUS), fc.integer({ min: 1, max: 5 })).map(([i, n]) => new Add(i, n)))),
  cov.countedAsync("Current", fc.constant(new Current())),
  cov.countedAsync("Current", fc.constant(new Current())),
  world("SignIn", "signIn (server session + browser marker)", (m, { bff }) => {
    bff.session = "shopper-1";
    rememberShopper("shopper-1");
    m.serverSession = m.marker = true;
  }),
  world("SignOut", "signOut (both)", (m, { bff }) => {
    bff.session = null;
    forgetShopper();
    m.serverSession = m.marker = false;
  }),
  world("SessionExpires", "sessionExpires (server only: the browser marker goes stale)", (m, { bff }) => {
    bff.session = null;
    m.serverSession = false;
  }),
  world("ClearBrowserData", "clearBrowserData", (m) => {
    localStorage.clear();
    m.marker = false;
  }),
  world("ForgetCartId", "forgetCartId", () => forgetCartId()),
  fc.nat(5).chain((i) =>
    world("OrderedElsewhere", `orderedElsewhere#${i}`, (_m, { bff }) => {
      const c = at(bff, i);
      if (c) c.state = "ORDERED"; // placed an order from another tab, say
    }),
  ),
  fc.nat(5).chain((i) =>
    world("CartExpiresOnServer", `cartExpiresOnServer#${i}`, (_m, { bff }) => {
      bff.carts.splice(i % (bff.carts.length || 1), 1);
    }),
  ),
  world("OtherTab", "otherTabOpensCart (another tab or device of the same shopper)", (_m, { bff }) => {
    bff.carts.push({ id: `cart-${++bff.seq}`, owner: bff.session, state: "OPEN", lines: new Map() });
  }),
  fc.nat(9).chain((i) =>
    world("RememberCartId", `rememberCartId#${i} (a ?cartId= link adopted by another page)`, (_m, { bff }) => {
      const ids = [...bff.carts.map((c) => c.id), "cart-unknown"];
      rememberCartId(ids[i % ids.length] as string);
    }),
  ),
  world("OutageStarts", "outageStarts", (m, { bff }) => {
    bff.outage = m.outage = true;
  }),
  world("OutageEnds", "outageEnds", (m, { bff }) => {
    bff.outage = m.outage = false;
  }),
  world("ListingGone", "listingGone (GET /carts answers 404)", (m, { bff }) => {
    bff.listingGone = m.listingGone = true;
  }),
  world("ListingBack", "listingBack", (m, { bff }) => {
    bff.listingGone = m.listingGone = false;
  }),
];

const CMD_LABELS = ["Add", "Current", "SignIn", "SignOut", "SessionExpires", "ClearBrowserData", "ForgetCartId", "OrderedElsewhere", "CartExpiresOnServer", "OtherTab", "RememberCartId", "OutageStarts", "OutageEnds", "ListingGone", "ListingBack"];
const STATE_LABELS = ["outage", "listing answers 404", "signed in", "stale shopper marker", "remembered cart is dead", "several open carts of the shopper", "a cart was ordered"].map((s) => `state: ${s}`);

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

describe("cart session (model-based, against a fake BFF)", () => {
  it("any sequence of add / read / sign in-out / session expiry / cart closed or expired upstream / local id lost or adopted / outage keeps one open cart per shopper, loses no line and never creates on read", async () => {
    await fc.assert(
      fc.asyncProperty(fc.commands(commands, { maxCommands: 30, size: "max" }), async (cmds) => {
        vi.resetAllMocks();
        localStorage.clear();
        const bff = new FakeBff();
        wire(bff);
        await fc.asyncModelRun(() => ({ model: { marker: false, serverSession: false, outage: false, listingGone: false }, real: { bff } }), cmds);
      }),
      P_STATEFUL,
    );
    cov.expectReached([...CMD_LABELS.map((l) => `cmd: ${l}`), ...STATE_LABELS]);
  });

  // Two clicks on "Add to cart" (two product cards, or the quick-order page and a product page in two tabs) can be
  // in flight at once. fc.scheduler releases the BFF's answers in every order; nothing may be lost or land twice.
  it("concurrent adds (BFF answers in any order): every unit lands exactly once on an open cart, and the browser remembers a cart that was used", async () => {
    let duplicates = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(fc.tuple(fc.constantFrom(...SKUS), fc.integer({ min: 1, max: 5 })), { minLength: 2, maxLength: 4 }),
        fc.boolean(),
        fc.boolean(),
        async (s, adds, existing, signedIn) => {
          vi.resetAllMocks();
          localStorage.clear();
          const bff = new FakeBff();
          wire(bff);
          if (signedIn) {
            bff.session = "shopper-1";
            rememberShopper("shopper-1");
          }
          if (existing) rememberCartId((await q.createCart()).cartId);
          bff.gate = (f) => s.schedule(Promise.resolve()).then(() => f());
          const carts = await s.waitFor(Promise.all(adds.map(([item, n]) => addToCart(item, n))));
          for (const item of SKUS) expect(bff.total(item)).toBe(adds.filter(([x]) => x === item).reduce((t, [, n]) => t + n, 0));
          for (const c of carts) expect(bff.find(c.cartId).state).toBe("OPEN");
          expect(carts.map((c) => c.cartId)).toContain(readCartId());
          if (existing) expect(new Set(carts.map((c) => c.cartId)).size).toBe(1);
          expect(bff.anonymousLists).toBe(0);
          if (bff.open().length > 1) duplicates++;
        },
      ),
      P_STATEFUL,
    );
    // Observation in PBT.md: concurrent FIRST adds each create a cart. The generator must reach that race.
    if (P_STATEFUL.numRuns >= 100) expect(duplicates).toBeGreaterThan(0);
  });
});
