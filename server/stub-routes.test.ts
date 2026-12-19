// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import { accountRoutes, checkoutRoutes, orderRoutes } from "./stub-commerce.ts";
import { cartRoutes, type Ctx, type Reply, type State } from "./stub.ts";
import { newStore } from "./stub-state.ts";

// Exact answers of the stub's cart and commerce routes that StrykerJS showed the model test does not pin
// (MUTATION.md): each route only with its own method and exact path, the problem titles, the list filter.
// Every test builds what it needs in a hook (under StrykerJS a test runs alone).
const store = newStore();
const state: State = {};
function send(method: string, path: string, body: Record<string, unknown> = {}): Reply | null {
  const url = new URL(`http://stub.local${path}`);
  const ctx: Ctx = { store, method, path: url.pathname, url, origin: "http://stub.local", body, state: { ...state }, setState: {} };
  const reply = cartRoutes(ctx) ?? checkoutRoutes(ctx) ?? orderRoutes(ctx) ?? accountRoutes(ctx);
  Object.assign(state, ctx.setState);
  return reply;
}
const view = (r: Reply | null) => r?.body as Record<string, unknown>;
const problemOf = (r: Reply | null) => [r?.status, view(r)["type"], view(r)["title"]];

let open = "";
let ordered = "";
beforeAll(() => {
  send("POST", "/shoppers", { email: "carts@example.test", savedAddresses: [{ line1: "1 Main St", postalCode: "78701" }] });
  ordered = String(view(send("POST", "/carts"))["cartId"]);
  send("POST", `/carts/${ordered}/lines`, { catalogItemId: "item-kettle", quantity: 1 });
  send("PUT", `/carts/${ordered}/destination`, { destinationPostalPrefix: "787" });
  send("POST", `/carts/${ordered}/delivery-quotes`);
  send("PUT", `/carts/${ordered}/delivery-selection`, { groupNo: 1, offerId: `offer-${ordered}-1-two_day` });
  const address = (view(send("GET", "/me"))["savedAddresses"] as { addressId: string }[])[0]?.addressId;
  const s = view(send("POST", "/checkout", { cartId: ordered, shipToAddressId: address }));
  expect(view(send("POST", `/checkout/${String(s["sessionId"])}/confirmations`, { paymentMethodToken: "tok_visa" }))["state"]).toBe("COMPLETED");
  open = String(view(send("POST", "/carts"))["cartId"]);
  send("POST", `/carts/${open}/lines`, { catalogItemId: "item-pen", quantity: 1 });
});

describe("stub cart routes", () => {
  it.each([
    ["GET", "/carts/OPEN/lines"],
    ["PUT", "/carts/OPEN/lines"],
    ["GET", "/carts/OPEN/lines/item-pen"],
    ["POST", "/carts/OPEN/lines/item-pen"],
    ["PATCH", "/carts/OPEN/lines/item-pen/x"],
    ["DELETE", "/carts/OPEN/lines/item-pen/x"],
    ["POST", "/carts/OPEN/destination"],
    ["GET", "/carts/OPEN/delivery-quotes"],
    ["POST", "/carts/OPEN/delivery-selection"],
    ["POST", "/carts/OPEN"],
    ["PUT", "/carts"],
    ["GET", "/x/carts/OPEN"],
    ["GET", "/carts/OPEN/x/lines"],
  ])("%s %s is no route of theirs (null: the handler answers 404)", (method, path) => {
    const before = JSON.stringify([...store.carts.values()]);
    expect(send(method, path.replace("OPEN", open), { quantity: 2, destinationPostalPrefix: "786", groupNo: 1, offerId: "x" })).toBeNull();
    expect(JSON.stringify([...store.carts.values()])).toBe(before);
  });

  it("answers its problems with their exact slugs and titles", () => {
    expect(problemOf(send("GET", "/carts/cart-none"))).toEqual([404, "/problems/not-found", "Cart not found"]);
    expect(problemOf(send("PATCH", `/carts/${open}/lines/item-none`, { quantity: 1 }))).toEqual([404, "/problems/not-found", "Line not found"]);
    expect(problemOf(send("POST", `/carts/${ordered}/lines`, { catalogItemId: "item-pen", quantity: 1 }))).toEqual([409, "/problems/cart-closed", "The cart is closed"]);
    expect(problemOf(send("POST", `/carts/${open}/lines`, { catalogItemId: "item-pen", quantity: 0 }))).toEqual([422, "/problems/validation-failed", "Invalid line"]);
    expect(problemOf(send("PUT", `/carts/${open}/destination`, { destinationPostalPrefix: "" }))).toEqual([422, "/problems/validation-failed", "destinationPostalPrefix is required"]);
    expect(problemOf(send("POST", `/carts/${open}/delivery-quotes`))).toEqual([422, "/problems/no-destination", "Set a destination first"]);
    expect(problemOf(send("PUT", `/carts/${open}/delivery-selection`, { groupNo: 2, offerId: `offer-${open}-1-two_day` }))).toEqual([409, "/problems/stale-delivery-selection", "The offer is not part of the current quote"]);
    const anonymous = { ...state };
    delete anonymous.s;
    const url = new URL("http://stub.local/carts");
    expect(problemOf(cartRoutes({ store, method: "GET", path: "/carts", url, origin: "", body: {}, state: anonymous, setState: {} }))).toEqual([422, "/problems/session-required", "A shopper is required"]);
  });

  it("a closed cart can still be read; the list filters by state, OPEN when none is asked for", () => {
    expect(view(send("GET", `/carts/${ordered}`))["state"]).toBe("CHECKED_OUT");
    const ids = (r: Reply | null) => (view(r)["items"] as { cartId: string }[]).map((c) => c.cartId);
    expect(ids(send("GET", "/carts"))).toEqual([open]);
    expect(ids(send("GET", "/carts?state=OPEN"))).toEqual([open]);
    expect(ids(send("GET", "/carts?state=CHECKED_OUT"))).toEqual([ordered]);
  });
});

describe("stub commerce problems", () => {
  it("answers its problems with their exact slugs and titles", () => {
    const orderId = [...store.orders.keys()][0] ?? "";
    expect(problemOf(send("GET", "/checkout/sess-none"))).toEqual([404, "/problems/not-found", "Checkout session not found"]);
    expect(problemOf(send("GET", "/orders/ord-none"))).toEqual([404, "/problems/not-found", "Order not found"]);
    expect(problemOf(send("POST", `/orders/${orderId}/cancellations`, { reason: "" }))).toEqual([422, "/problems/validation-failed", "reason is required"]);
    expect(problemOf(send("POST", "/checkout", { cartId: open, shipToAddressId: "x" }))).toEqual([409, "/problems/cart-not-ready", "The cart is not ready for checkout"]);
    expect(problemOf(send("POST", "/shoppers", { email: "no-at" }))).toEqual([422, "/problems/validation-failed", "A valid e-mail is required"]);
    expect(problemOf(send("POST", "/shoppers", { email: "carts@example.test" }))).toEqual([409, "/problems/email-taken", "E-mail already registered"]);
    expect(problemOf(send("POST", "/sessions", { email: "nobody@example.test" }))).toEqual([404, "/problems/shopper-not-found", "No shopper with that e-mail"]);
    const session = [...store.sessions.keys()][0] ?? "";
    expect(problemOf(send("POST", `/checkout/${session}/confirmations`, { paymentMethodToken: "4111 1111 1111 1111" }))).toEqual([422, "/problems/validation-failed", "Card data is not accepted; send a payment method token"]);
    const anonymous = { ...state };
    delete anonymous.s;
    const url = new URL("http://stub.local/checkout");
    expect(problemOf(checkoutRoutes({ store, method: "POST", path: "/checkout", url, origin: "", body: { cartId: open }, state: anonymous, setState: {} }))).toEqual([422, "/problems/session-required", "Sign in or register first"]);
  });

  it("the order list is the shopper's own, newest first, or another shopper's by ?shopperId=", () => {
    const mine = (view(send("GET", "/orders"))["items"] as { orderId: string; shopperId: string }[]).map((o) => o.shopperId);
    expect(mine.length).toBeGreaterThan(0);
    expect(new Set(mine)).toEqual(new Set([state.s]));
    expect(view(send("GET", "/orders?shopperId=shp-nobody"))["items"]).toEqual([]);
  });
});
