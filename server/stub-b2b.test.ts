// @vitest-environment node
import { describe, expect, it } from "vitest";
import { businessRoutes } from "./stub-b2b.ts";
import { cartRoutes, type Ctx, type Reply, type State } from "./stub.ts";
import { newStore } from "./stub-state.ts";

// Exact request limits of the stub's business routes (b2b-storefront-bff ADR 0008), the edges StrykerJS showed the
// model test (server/stub.model.prop.test.ts) does not draw: 50 vs 51 items, non-object items, fractional or
// string quantities, the id format, the postal prefix's trim and characters, the methods.
const DETAIL_99 = "items must list 1 to 50 distinct catalogItemIds with a quantity of 1 to 99";
const DETAIL_999 = "items must list 1 to 50 distinct catalogItemIds with a quantity of 1 to 999";

function client() {
  const store = newStore();
  const state: State = {};
  const send = (method: string, path: string, body: Record<string, unknown> = {}): Reply | null => {
    const url = new URL(`http://stub.local${path}`);
    const ctx: Ctx = { store, method, path: url.pathname, url, origin: "http://stub.local", body, state: { ...state }, setState: {} };
    const reply = businessRoutes(ctx) ?? cartRoutes(ctx);
    Object.assign(state, ctx.setState);
    return reply;
  };
  return { store, state, send };
}
const json = (r: Reply | null) => r?.body as Record<string, unknown>;
const items = (n: number, quantity = 1) => Array.from({ length: n }, (_, i) => ({ catalogItemId: `item-${i}`, quantity }));

describe("stub quick order and bulk quote limits", () => {
  it("accepts 50 distinct items and refuses 51, with the BFF's detail", () => {
    const { send } = client();
    expect(send("POST", "/bulk-quotes", { postalPrefix: "787", items: items(50) })?.status).toBe(200);
    const over = send("POST", "/bulk-quotes", { postalPrefix: "787", items: items(51) });
    expect([over?.status, json(over)["type"], json(over)["detail"]]).toEqual([422, "/problems/validation-failed", DETAIL_999]);
    const quick = send("POST", "/quick-orders", { lines: items(51) });
    expect([quick?.status, json(quick)["detail"]]).toEqual([422, DETAIL_99]);
  });

  it("refuses items that are not objects, quantities that are not whole numbers, and ids outside the format", () => {
    const { send, store } = client();
    for (const bad of [[null], ["item-kettle"], [{ catalogItemId: "item-kettle", quantity: 1.5 }], [{ catalogItemId: "item-kettle", quantity: "2" }], [{ catalogItemId: "-kettle", quantity: 1 }], [{ catalogItemId: `a${"b".repeat(64)}`, quantity: 1 }], [{ catalogItemId: "item kettle", quantity: 1 }]]) {
      const r = send("POST", "/quick-orders", { lines: bad });
      expect([r?.status, json(r)["type"]]).toEqual([422, "/problems/validation-failed"]);
    }
    expect(store.carts.size).toBe(0); // refused before any cart call
    expect(send("POST", "/bulk-quotes", { postalPrefix: "787", items: [{ catalogItemId: `a${"b".repeat(63)}`, quantity: 999 }] })?.status).toBe(200);
    expect(send("POST", "/bulk-quotes", { postalPrefix: "787", items: [{ catalogItemId: "item-kettle", quantity: 1000 }] })?.status).toBe(422);
    expect(send("POST", "/quick-orders", { lines: [{ catalogItemId: "item-kettle", quantity: 1, note: "x" }] })?.status).toBe(400);
    expect(send("POST", "/bulk-quotes", { postalPrefix: "787", items: [], extra: 1 })?.status).toBe(400);
  });

  it("a quick order without a cookie cart opens one for it; a rejected line carries the cart's problem", () => {
    const { send, state } = client();
    const r = send("POST", "/quick-orders", { lines: [{ catalogItemId: "item-kettle", quantity: 2 }, { catalogItemId: "item-nope", quantity: 1 }] });
    expect(r?.status).toBe(200);
    expect(json(r)["cartId"]).toBe(state.c);
    expect(json(r)["added"]).toEqual([{ catalogItemId: "item-kettle", quantity: 2 }]);
    expect(json(r)["rejected"]).toEqual([{ catalogItemId: "item-nope", quantity: 1, status: 422, problem: { type: "/problems/validation-failed", title: "Invalid line", status: 422 } }]);
  });

  it("the bulk quote's postal prefix is trimmed, 1 to 10 postal characters, never blank", () => {
    const { send } = client();
    const ok = send("POST", "/bulk-quotes", { postalPrefix: " 787 ", items: [{ catalogItemId: "item-kettle", quantity: 3 }] });
    expect([ok?.status, json(ok)["postalPrefix"], json(ok)["units"], json(ok)["lines"]]).toEqual([200, "787", 3, 1]);
    expect((json(ok)["delivery"] as { destinationPostalPrefix: string }).destinationPostalPrefix).toBe("787");
    for (const prefix of ["", "   ", "78!01", "12345678901"]) {
      const r = send("POST", "/bulk-quotes", { postalPrefix: prefix, items: [{ catalogItemId: "item-kettle", quantity: 1 }] });
      expect([prefix, r?.status, json(r)["detail"]]).toEqual([prefix, 422, "postalPrefix is required (a postal prefix, not an address)"]);
    }
    expect(send("POST", "/bulk-quotes", { postalPrefix: "AB-1 2", items: [{ catalogItemId: "item-kettle", quantity: 1 }] })?.status).toBe(200);
  });

  it("only POST reaches the business routes, and only on their own paths", () => {
    const { send } = client();
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      expect(send(method, "/quick-orders", { lines: items(1) })).toBeNull();
      expect(send(method, "/bulk-quotes", { postalPrefix: "787", items: items(1) })).toBeNull();
    }
    expect(businessRoutes({ store: newStore(), method: "POST", path: "/quick-orders/x", url: new URL("http://s/quick-orders/x"), origin: "", body: {}, state: {}, setState: {} })).toBeNull();
  });
});
