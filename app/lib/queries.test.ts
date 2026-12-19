import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as q from "./queries.ts";

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response("{}", { status: 200 })));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const last = () => {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, method: init.method, body: init.body as string | undefined, headers: init.headers as Record<string, string> };
};

describe("BFF operations hit only /api/b2b-storefront with the documented verbs", () => {
  const cases: [string, () => Promise<unknown>, string, string, unknown?][] = [
    ["searchProducts", () => q.searchProducts({ q: "mug", limit: 5 }), "GET", "/api/b2b-storefront/products?q=mug&limit=5"],
    ["searchProducts by category", () => q.searchProducts({ categoryId: "cat-1" }), "GET", "/api/b2b-storefront/products?categoryId=cat-1"],
    ["getProduct", () => q.getProduct("a/b"), "GET", "/api/b2b-storefront/products/a%2Fb"],
    ["listCategories", () => q.listCategories(), "GET", "/api/b2b-storefront/categories"],
    ["quoteDeliveryDates", () => q.quoteDeliveryDates("p1", "787"), "POST", "/api/b2b-storefront/products/p1/delivery-date-quotes", { postalPrefix: "787" }],
    ["createCart", () => q.createCart("act"), "POST", "/api/b2b-storefront/carts"],
    ["listCarts", () => q.listCarts(), "GET", "/api/b2b-storefront/carts?state=OPEN"],
    ["getCart", () => q.getCart("c1"), "GET", "/api/b2b-storefront/carts/c1"],
    ["addCartLine", () => q.addCartLine("c1", "i1", 2), "POST", "/api/b2b-storefront/carts/c1/lines", { catalogItemId: "i1", quantity: 2 }],
    ["setLineQuantity", () => q.setLineQuantity("c1", "i1", 3), "PATCH", "/api/b2b-storefront/carts/c1/lines/i1", { quantity: 3 }],
    ["removeLine", () => q.removeLine("c1", "i1"), "DELETE", "/api/b2b-storefront/carts/c1/lines/i1"],
    ["setDestination", () => q.setDestination("c1", "787"), "PUT", "/api/b2b-storefront/carts/c1/destination", { destinationPostalPrefix: "787" }],
    ["quoteCartDelivery", () => q.quoteCartDelivery("c1"), "POST", "/api/b2b-storefront/carts/c1/delivery-quotes"],
    ["selectCartDelivery", () => q.selectCartDelivery("c1", 1, "o1"), "PUT", "/api/b2b-storefront/carts/c1/delivery-selection", { groupNo: 1, offerId: "o1" }],
    ["openCheckout", () => q.openCheckout("addr-1"), "POST", "/api/b2b-storefront/checkout", { shipToAddressId: "addr-1" }],
    ["getCheckout", () => q.getCheckout("s1"), "GET", "/api/b2b-storefront/checkout/s1"],
    ["confirmCheckout", () => q.confirmCheckout("s1", "tok_approve"), "POST", "/api/b2b-storefront/checkout/s1/confirmations", { paymentMethodToken: "tok_approve" }],
    ["listOrders", () => q.listOrders("n1"), "GET", "/api/b2b-storefront/orders?cursor=n1"],
    ["getOrder", () => q.getOrder("o1"), "GET", "/api/b2b-storefront/orders/o1"],
    ["cancelOrder", () => q.cancelOrder("o1", "why"), "POST", "/api/b2b-storefront/orders/o1/cancellations", { reason: "why" }],
    ["createSession", () => q.createSession("a@example.test"), "POST", "/api/b2b-storefront/sessions", { email: "a@example.test" }],
    ["registerShopper", () => q.registerShopper({ email: "a@example.test" }), "POST", "/api/b2b-storefront/shoppers", { email: "a@example.test" }],
    ["getMe", () => q.getMe(), "GET", "/api/b2b-storefront/me"],
    ["addMyAddress", () => q.addMyAddress({ line1: "x" }), "POST", "/api/b2b-storefront/me/addresses", { line1: "x" }],
    ["placeQuickOrder", () => q.placeQuickOrder([{ catalogItemId: "i1", quantity: 12 }]), "POST", "/api/b2b-storefront/quick-orders", { lines: [{ catalogItemId: "i1", quantity: 12 }] }],
    ["quoteBulkDelivery", () => q.quoteBulkDelivery("787", [{ catalogItemId: "i1", quantity: 120 }]), "POST", "/api/b2b-storefront/bulk-quotes", { postalPrefix: "787", items: [{ catalogItemId: "i1", quantity: 120 }] }],
  ];
  it.each(cases)("%s", async (_n, run, method, url, body) => {
    await run();
    const c = last();
    expect(c.method).toBe(method);
    expect(c.url).toBe(url);
    if (body) expect(JSON.parse(c.body ?? "null")).toEqual(body);
  });

  it("sends the cart destination as exactly {destinationPostalPrefix}: shopping-cart's strict decoder rejects postalPrefix", async () => {
    await q.setDestination("c1", "787", "act-9");
    expect(Object.keys(JSON.parse(last().body ?? "{}"))).toEqual(["destinationPostalPrefix"]);
    expect(last().method).toBe("PUT");
    expect(last().headers["Idempotency-Key"]).toBeUndefined();
  });

  it("sends a fresh Idempotency-Key on every POST and PATCH, never the retired X-Action-Id, and none on GET/PUT/DELETE", async () => {
    await q.addCartLine("c1", "i1", 1);
    const a = last().headers["Idempotency-Key"];
    await q.addCartLine("c1", "i1", 1);
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(last().headers["Idempotency-Key"]).not.toBe(a);
    await q.setLineQuantity("c1", "i1", 2);
    expect(last().headers["Idempotency-Key"]).toBeTruthy();
    await q.setDestination("c1", "787");
    expect(last().headers["Idempotency-Key"]).toBeUndefined();
    expect(last().headers["X-Action-Id"]).toBeUndefined();
  });

  it("passes the optional cartId and action ids through", async () => {
    await q.openCheckout("addr-1", "c9", "act-1");
    expect(JSON.parse(last().body ?? "{}")).toEqual({ shipToAddressId: "addr-1", cartId: "c9" });
    expect(last().headers["Idempotency-Key"]).toBe("act-1");
  });

  it("every keyed command (POST/PATCH) sends the caller's per-click action id as its Idempotency-Key", async () => {
    const keyed: [string, () => Promise<unknown>][] = [
      ["createCart", () => q.createCart("act-2")],
      ["addCartLine", () => q.addCartLine("c1", "i1", 1, "act-2")],
      ["setLineQuantity", () => q.setLineQuantity("c1", "i1", 3, "act-2")],
      ["quoteCartDelivery", () => q.quoteCartDelivery("c1", "act-2")],
      ["confirmCheckout", () => q.confirmCheckout("s1", "tok_visa", "act-2")],
      ["cancelOrder", () => q.cancelOrder("o1", "changed my mind", "act-2")],
      ["quoteBulkDelivery", () => q.quoteBulkDelivery("787", [{ catalogItemId: "i1", quantity: 2 }], "act-2")],
      ["registerShopper", () => q.registerShopper({ email: "a@b.test" }, "act-2")],
      ["addMyAddress", () => q.addMyAddress({ line1: "1 Main St" }, "act-2")],
    ];
    for (const [name, run] of keyed) {
      await run();
      expect([name, last().headers["Idempotency-Key"]]).toEqual([name, "act-2"]);
    }
  });

  it("sends the quick order with the per-click key; its deadline outlasts the BFF's 15 s confirm budget", async () => {
    await q.placeQuickOrder([{ catalogItemId: "i1", quantity: 2 }], "act-7");
    expect(last().headers["Idempotency-Key"]).toBe("act-7");
    expect(q.QUICK_ORDER_TIMEOUT_MS).toBeGreaterThan(15_000);
    expect(q.QUICK_ORDER_TIMEOUT_MS).toBeLessThan(20_000); // the Node proxy's own deadline answers first otherwise
  });
});
