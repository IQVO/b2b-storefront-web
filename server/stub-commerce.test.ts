// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import { accountRoutes, checkoutRoutes, orderRoutes } from "./stub-commerce.ts";
import { cartRoutes, type Ctx, type Reply, type State } from "./stub.ts";
import { newStore } from "./stub-state.ts";

// Regression tests for the findings of the stub model test (PBT.md, findings 6 and 7).
const store = newStore();
const state: State = {};
function send(method: string, path: string, body: Record<string, unknown> = {}): Reply {
  const url = new URL(`http://stub.local${path}`);
  const ctx: Ctx = { store, method, path: url.pathname, url, origin: "http://stub.local", body, state: { ...state }, setState: {} };
  const reply = cartRoutes(ctx) ?? checkoutRoutes(ctx) ?? accountRoutes(ctx);
  if (!reply) throw new Error(`no route for ${method} ${path}`);
  Object.assign(state, ctx.setState);
  return reply;
}
const body = (r: Reply) => r.body as Record<string, unknown>;

function readyCart(): { cartId: string; address: string } {
  const cartId = String(body(send("POST", "/carts"))["cartId"]);
  send("POST", `/carts/${cartId}/lines`, { catalogItemId: "item-kettle", quantity: 1 });
  send("PUT", `/carts/${cartId}/destination`, { destinationPostalPrefix: "787" });
  send("POST", `/carts/${cartId}/delivery-quotes`);
  expect(send("PUT", `/carts/${cartId}/delivery-selection`, { groupNo: 1, offerId: `offer-${cartId}-1-two_day` }).status).toBe(200);
  const me = body(send("GET", "/me"));
  return { cartId, address: String((me["savedAddresses"] as { addressId: string }[])[0]?.addressId) };
}

describe("stub checkout: one cart is ordered once", () => {
  send("POST", "/shoppers", { email: "regress@example.test", savedAddresses: [{ line1: "1 Main St", postalCode: "78701" }] });

  it("refuses a checkout session for a cart that was already ordered (409 cart-not-ready)", () => {
    const { cartId, address } = readyCart();
    const s = body(send("POST", "/checkout", { cartId, shipToAddressId: address }));
    expect(body(send("POST", `/checkout/${String(s["sessionId"])}/confirmations`, { paymentMethodToken: "tok_visa" }))["state"]).toBe("COMPLETED");
    const again = send("POST", "/checkout", { cartId, shipToAddressId: address });
    expect([again.status, String(body(again)["type"])]).toEqual([409, "/problems/cart-not-ready"]);
  });

  it("a second session of an ordered cart cannot confirm (409 cart-closed), and its in-doubt placement expires", () => {
    const orders = store.orders.size;
    const { cartId, address } = readyCart();
    const a = String(body(send("POST", "/checkout", { cartId, shipToAddressId: address }))["sessionId"]);
    const b = String(body(send("POST", "/checkout", { cartId, shipToAddressId: address }))["sessionId"]);
    const c = String(body(send("POST", "/checkout", { cartId, shipToAddressId: address }))["sessionId"]);
    expect(send("POST", `/checkout/${c}/confirmations`, { paymentMethodToken: "tok_timeout" }).status).toBe(202);
    expect(body(send("POST", `/checkout/${a}/confirmations`, { paymentMethodToken: "tok_visa" }))["state"]).toBe("COMPLETED");
    const second = send("POST", `/checkout/${b}/confirmations`, { paymentMethodToken: "tok_visa" });
    expect([second.status, String(body(second)["type"])]).toEqual([409, "/problems/cart-closed"]);
    send("GET", `/checkout/${c}`);
    expect(body(send("GET", `/checkout/${c}`))["state"]).toBe("EXPIRED");
    expect(store.orders.size).toBe(orders + 1);
  });

  it("a cart changed after its checkout opened is not placed with the new lines and the old total: REQUOTE_REQUIRED (finding 7)", () => {
    const orders = store.orders.size;
    const { cartId, address } = readyCart();
    const sessionId = String(body(send("POST", "/checkout", { cartId, shipToAddressId: address }))["sessionId"]);
    send("POST", `/carts/${cartId}/lines`, { catalogItemId: "item-kettle", quantity: 1 });
    const confirmed = body(send("POST", `/checkout/${sessionId}/confirmations`, { paymentMethodToken: "tok_visa" }));
    expect([confirmed["state"], confirmed["orderId"]]).toEqual(["REQUOTE_REQUIRED", null]);
    expect(store.orders.size).toBe(orders);
    expect(body(send("GET", `/carts/${cartId}`))["state"]).toBe("OPEN");
  });
});

describe("stub commerce routes answer only their own method and path", () => {
  // Its own session and order, made in a hook: under StrykerJS a test runs alone, without the journeys above.
  beforeAll(() => {
    send("POST", "/shoppers", { email: "routes@example.test", savedAddresses: [{ line1: "1 Main St", postalCode: "78701" }] });
    const { cartId, address } = readyCart();
    const s = body(send("POST", "/checkout", { cartId, shipToAddressId: address }));
    send("POST", `/checkout/${String(s["sessionId"])}/confirmations`, { paymentMethodToken: "tok_visa" });
  });
  const route = (method: string, path: string) => {
    const url = new URL(`http://stub.local${path}`);
    const ctx: Ctx = { store, method, path: url.pathname, url, origin: "http://stub.local", body: {}, state: { ...state }, setState: {} };
    return checkoutRoutes(ctx) ?? orderRoutes(ctx) ?? accountRoutes(ctx);
  };
  it.each([
    ["GET", "/checkout"],
    ["GET", "/checkout/sess-1/confirmations"],
    ["POST", "/checkout/sess-1"],
    ["POST", "/checkout/sess-1/confirmations/x"],
    ["GET", "/x/checkout/sess-1"],
    ["POST", "/orders"],
    ["GET", "/orders/ord-1/cancellations"],
    ["POST", "/orders/ord-1"],
    ["GET", "/orders/ord-1/cancellations/x"],
    ["GET", "/x/orders/ord-1"],
    ["GET", "/shoppers"],
    ["GET", "/sessions"],
    ["POST", "/me"],
    ["GET", "/me/addresses"],
  ])("%s %s is not theirs (null: the handler answers 404)", (method, path) => {
    // Real ids from the journeys above, so a wrong match would find them and answer something.
    const real = path.replace("sess-1", [...store.sessions.keys()][0] ?? "").replace("ord-1", [...store.orders.keys()][0] ?? "");
    expect(route(method, real)).toBeNull();
  });

  it("an unknown session or order is a 404 problem", () => {
    expect(route("GET", "/checkout/sess-none")?.status).toBe(404);
    expect(route("GET", "/orders/ord-none")?.status).toBe(404);
  });
});
