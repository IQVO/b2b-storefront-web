import { afterEach, beforeEach, describe, expect, vi } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { ApiError } from "./api.ts";
import { addToCart, currentCart, forgetCartId, readCartId, rememberCartId } from "./cart-session.ts";
import * as q from "./queries.ts";
import { forgetShopper, hasShopperSession, rememberShopper } from "./shopper.ts";
import type { Cart } from "./types.ts";
import { PROP_TIMEOUT_MS, fcParams, longPropTimeout } from "~/test/fc.ts";

vi.mock("./queries.ts");

const params = fcParams();
longPropTimeout();

// ---- A fake BFF (the real system under test is the cart session code in the browser) -----------------------
interface FakeCart {
  id: string;
  owner: string | null;
  state: "OPEN" | "ORDERED";
  lines: Map<string, number>;
}
class FakeBff {
  carts = new Map<string, FakeCart>();
  seq = 0;
  created: string[] = [];
  /** The session the browser holds, mirrored by the "sf.shopperId" marker. */
  sessionOwner: string | null = null;
  /** GET /carts calls made without a session (the BFF answers 422): the browser must never make them. */
  anonymousLists = 0;
  view(c: FakeCart): Cart {
    return { cartId: c.id, state: c.state, lines: [...c.lines].map(([catalogItemId, quantity]) => ({ catalogItemId, quantity })), version: 1 };
  }
}
const problem = (status: number) => new ApiError(status, { type: "/problems/x", title: "x", status });

function wire(bff: FakeBff) {
  vi.mocked(q.getCart).mockImplementation(async (id) => {
    const c = bff.carts.get(id);
    if (!c) throw problem(404);
    return bff.view(c);
  });
  vi.mocked(q.listCarts).mockImplementation(async () => {
    if (bff.sessionOwner === null) {
      bff.anonymousLists++;
      throw problem(422);
    }
    return { items: [...bff.carts.values()].filter((c) => c.owner === bff.sessionOwner && c.state === "OPEN").map((c) => bff.view(c)) };
  });
  vi.mocked(q.createCart).mockImplementation(async () => {
    const c: FakeCart = { id: `cart-${++bff.seq}`, owner: bff.sessionOwner, state: "OPEN", lines: new Map() };
    bff.carts.set(c.id, c);
    bff.created.push(c.id);
    return bff.view(c);
  });
  vi.mocked(q.addCartLine).mockImplementation(async (id, item, quantity) => {
    const c = bff.carts.get(id);
    if (!c) throw problem(404);
    c.lines.set(item, (c.lines.get(item) ?? 0) + quantity);
    return bff.view(c);
  });
}

// ---- The model: what the browser SHOULD do, written without the implementation's control flow ----------------
interface Model {
  remembered: string | null;
  signedIn: boolean;
}
interface Real {
  bff: FakeBff;
}
type Cmd = fc.AsyncCommand<Model, Real>;

/** The cart the shopper should land on, per the documented rules; null = none (a new one must be made). */
function expectedCart(m: Model, bff: FakeBff): FakeCart | null {
  const mine = m.remembered ? bff.carts.get(m.remembered) : undefined;
  if (mine?.state === "OPEN") return mine;
  if (!m.signedIn) return null;
  return [...bff.carts.values()].find((c) => c.owner === bff.sessionOwner && c.state === "OPEN") ?? null;
}

class Add implements Cmd {
  readonly item: string;
  readonly qty: number;
  constructor(item: string, qty: number) {
    this.item = item;
    this.qty = qty;
  }
  check = () => true;
  async run(m: Model, r: Real) {
    const target = expectedCart(m, r.bff);
    const before = target?.lines.get(this.item) ?? 0;
    const made = r.bff.created.length;
    const got = await addToCart(this.item, this.qty);
    // never a second cart when an open one exists; exactly one new cart when none did
    expect(r.bff.created.length).toBe(made + (target ? 0 : 1));
    if (target) expect(got.cartId).toBe(target.id);
    expect(got.state).toBe("OPEN");
    // nothing lost: the line holds what it held plus what was added, and the cart is the one now remembered
    expect(got.lines.find((l) => l.catalogItemId === this.item)?.quantity).toBe(before + this.qty);
    expect(readCartId()).toBe(got.cartId);
    m.remembered = got.cartId;
  }
  toString = () => `add(${this.item}, ${this.qty})`;
}
class Current implements Cmd {
  check = () => true;
  async run(m: Model, r: Real) {
    const target = expectedCart(m, r.bff);
    const made = r.bff.created.length;
    const got = await currentCart();
    expect(r.bff.created.length).toBe(made); // reading never creates
    expect(got?.cartId ?? null).toBe(target?.id ?? null);
    if (got) m.remembered = got.cartId;
    else if (readCartId() !== null) expect(r.bff.carts.get(readCartId()!)?.state).toBe("OPEN"); // a stale id is forgotten, never kept
    if (!got) m.remembered = readCartId();
  }
  toString = () => "currentCart()";
}
class SignIn implements Cmd {
  check = (m: Readonly<Model>) => !m.signedIn;
  async run(m: Model, r: Real) {
    r.bff.sessionOwner = "shopper-1";
    rememberShopper("shopper-1");
    m.signedIn = true;
  }
  toString = () => "signIn";
}
class SignOut implements Cmd {
  check = (m: Readonly<Model>) => m.signedIn;
  async run(m: Model, r: Real) {
    r.bff.sessionOwner = null;
    forgetShopper();
    m.signedIn = false;
  }
  toString = () => "signOut";
}
class CloseCart implements Cmd {
  readonly pick: number;
  constructor(pick: number) {
    this.pick = pick;
  }
  check = () => true;
  async run(_m: Model, r: Real) {
    const all = [...r.bff.carts.values()];
    const c = all[this.pick % Math.max(all.length, 1)];
    if (c) c.state = "ORDERED"; // placed an order from another tab, say
  }
  toString = () => `closeCart#${this.pick}`;
}
class DeleteCart implements Cmd {
  readonly pick: number;
  constructor(pick: number) {
    this.pick = pick;
  }
  check = () => true;
  async run(_m: Model, r: Real) {
    const all = [...r.bff.carts.keys()];
    const id = all[this.pick % Math.max(all.length, 1)];
    if (id) r.bff.carts.delete(id); // expired upstream
  }
  toString = () => `deleteCart#${this.pick}`;
}
class OtherTab implements Cmd {
  check = (m: Readonly<Model>) => m.signedIn;
  async run(_m: Model, r: Real) {
    // another tab or device of the same shopper opened a second cart: listCarts then offers two
    const id = `cart-${++r.bff.seq}`;
    r.bff.carts.set(id, { id, owner: r.bff.sessionOwner, state: "OPEN", lines: new Map() });
  }
  toString = () => "otherTabOpensCart";
}
class ForgetLocal implements Cmd {
  check = () => true;
  async run(m: Model) {
    forgetCartId();
    m.remembered = null;
  }
  toString = () => "clearLocalStorageCartId";
}
class Remember implements Cmd {
  readonly pick: number;
  constructor(pick: number) {
    this.pick = pick;
  }
  check = () => true;
  async run(m: Model, r: Real) {
    const ids = [...r.bff.carts.keys(), "cart-unknown"];
    const id = ids[this.pick % ids.length] as string;
    rememberCartId(id); // a ?cartId= link adopted by another page
    m.remembered = id;
  }
  toString = () => `rememberCartId#${this.pick}`;
}

const commands = fc.commands(
  [
    fc.tuple(fc.constantFrom("a", "b", "c"), fc.integer({ min: 1, max: 5 })).map(([i, n]) => new Add(i, n)),
    fc.constant(new Current()),
    fc.constant(new SignIn()),
    fc.constant(new SignOut()),
    fc.nat({ max: 9 }).map((n) => new CloseCart(n)),
    fc.nat({ max: 9 }).map((n) => new DeleteCart(n)),
    fc.constant(new OtherTab()),
    fc.constant(new ForgetLocal()),
    fc.nat({ max: 9 }).map((n) => new Remember(n)),
  ],
  { maxCommands: 30 },
);

describe("cart session (model-based, against a fake BFF)", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => localStorage.clear());

  it.prop([commands], params)(
    "any sequence of add / read / sign in-out / cart closed or expired upstream / local id lost or adopted keeps one open cart per shopper, loses no line and never creates on read",
    async (cmds) => {
      localStorage.clear();
      const bff = new FakeBff();
      wire(bff);
      const setup = () => ({ model: { remembered: null, signedIn: false } as Model, real: { bff } });
      await fc.asyncModelRun(setup, cmds);
      expect(bff.anonymousLists).toBe(0);
      // the marker and the fake's session always agree at the end
      expect(hasShopperSession()).toBe(bff.sessionOwner !== null);
    },
    PROP_TIMEOUT_MS,
  );
});
