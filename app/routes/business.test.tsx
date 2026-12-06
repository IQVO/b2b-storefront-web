import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRoutesStub } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "~/components/Session.tsx";
import { ApiError } from "~/lib/api.ts";
import { readCartId } from "~/lib/cart-session.ts";
import * as q from "~/lib/queries.ts";
import type { BulkQuote, QuickOrder } from "~/lib/types.ts";
import type { Route as BulkRoute } from "./+types/bulk-quote";
import type { Route as QuickRoute } from "./+types/quick-order";
import BulkQuotePage, { clientAction as bulkAction } from "./bulk-quote.tsx";
import QuickOrderPage, { clientAction as quickAction } from "./quick-order.tsx";

vi.mock("~/lib/queries.ts");
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

const post = (fields: Record<string, string>) => {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new Request("http://web.test/x", { method: "POST", body });
};

describe("quick order action", () => {
  const run = (f: Record<string, string>) => quickAction({ request: post(f), params: {} } as QuickRoute.ClientActionArgs);
  const order: QuickOrder = { cartId: "c-9", added: [{ catalogItemId: "sku-1", quantity: 12 }], rejected: [] };

  it("sends the parsed lines with the page's action id, remembers the cart and announces its size", async () => {
    vi.mocked(q.placeQuickOrder).mockResolvedValue(order);
    vi.mocked(q.getCart).mockResolvedValue({ cartId: "c-9", state: "OPEN", version: 1, lines: [{ catalogItemId: "sku-1", quantity: 12 }] } as never);
    const heard: number[] = [];
    const on = (e: Event) => heard.push((e as CustomEvent<number>).detail);
    window.addEventListener("sf:cart-changed", on);
    expect(await run({ lines: "sku-1 12\nsku-2", actionId: "act-1" })).toEqual({ ok: true, value: order });
    window.removeEventListener("sf:cart-changed", on);
    expect(q.placeQuickOrder).toHaveBeenCalledWith([{ catalogItemId: "sku-1", quantity: 12 }, { catalogItemId: "sku-2", quantity: 1 }], "act-1");
    expect(readCartId()).toBe("c-9");
    expect(heard).toEqual([12]); // the badge counts units, like the cart page
  });

  it("refuses an unreadable or over-limit list before calling the BFF, naming every problem", async () => {
    const r = await run({ lines: "sku-1 100\n!! 2" });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("Line 2") });
    expect(r).toMatchObject({ error: expect.stringContaining("at most 99") });
    expect(q.placeQuickOrder).not.toHaveBeenCalled();
  });

  it("still succeeds when the cart badge cannot be read afterwards", async () => {
    vi.mocked(q.placeQuickOrder).mockResolvedValue(order);
    vi.mocked(q.getCart).mockRejectedValue(new ApiError(503, null));
    expect(await run({ lines: "sku-1 12" })).toEqual({ ok: true, value: order });
    expect(readCartId()).toBe("c-9");
  });

  it("turns an edge problem into shopper text instead of throwing", async () => {
    vi.mocked(q.placeQuickOrder).mockRejectedValue(new ApiError(504, null));
    expect(await run({ lines: "sku-1 1" })).toEqual({ ok: false, error: expect.stringContaining("too long") });
  });
});

describe("bulk quote action", () => {
  const run = (f: Record<string, string>) => bulkAction({ request: post(f), params: {} } as BulkRoute.ClientActionArgs);

  it("quotes with the ZIP's 3-character prefix, never the full ZIP", async () => {
    vi.mocked(q.quoteBulkDelivery).mockResolvedValue({ postalPrefix: "787" } as never);
    expect(await run({ items: "sku-1 450", zip: "78701", actionId: "act-2" })).toMatchObject({ ok: true });
    expect(q.quoteBulkDelivery).toHaveBeenCalledWith("787", [{ catalogItemId: "sku-1", quantity: 450 }], "act-2");
  });

  it("refuses a list with an unreadable line, a quantity over 999 or a ZIP without a prefix, before the BFF", async () => {
    expect(await run({ items: "sku-1 1000", zip: "78701" })).toMatchObject({ ok: false, error: expect.stringContaining("at most 999") });
    expect(await run({ items: "??", zip: "78701" })).toMatchObject({ ok: false });
    expect(await run({ items: "sku-1 5", zip: "7" })).toEqual({ ok: false, error: "Enter a valid ZIP code." });
    expect(q.quoteBulkDelivery).not.toHaveBeenCalled();
  });
});

// Route components read their action data from the router: the stub answers the submitted form with a fixed result.
let sent = "";
const mount = (Component: React.ComponentType, result: unknown, zip?: string) => {
  const Stub = createRoutesStub([{ path: "/", Component, action: () => result }, { path: "/quick-order", Component: () => <p>quick order page</p>, action: async ({ request }) => { sent = String((await request.formData()).get("lines")); return null; } }]);
  return render(<SessionProvider initialDestination={zip ? { zip, prefix: zip.slice(0, 3) } : null}><Stub /></SessionProvider>);
};

describe("quick order page", () => {
  it("explains the format, then shows what was added and what the cart refused", async () => {
    const order: QuickOrder = {
      cartId: "c-1",
      added: [{ catalogItemId: "sku-1", quantity: 12 }],
      rejected: [
        { catalogItemId: "sku-2", quantity: 5, status: 422, problem: { type: "/problems/item-unavailable", title: "Item unavailable", status: 422 } },
        { catalogItemId: "sku-3", quantity: 1, status: 504 },
        { catalogItemId: "sku-4", quantity: 1, status: 409 },
      ],
    };
    mount(QuickOrderPage, { ok: true, value: order });
    expect(screen.getByRole("heading", { name: "Quick order" })).toBeInTheDocument();
    expect(screen.getByText(/up to 99 of an item, 50 different items/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Items and quantities"), "sku-1 12");
    await userEvent.click(screen.getByRole("button", { name: "Add all to cart" }));
    expect(await screen.findByRole("heading", { name: "Some items are not in your cart" })).toBeInTheDocument();
    expect(screen.getByText(/1 item added, 3 not added/)).toBeInTheDocument();
    expect(screen.getByText(/Item unavailable/)).toBeInTheDocument();
    expect(screen.getByText(/the cart service did not answer; try again/)).toBeInTheDocument();
    expect(screen.getByText(/refused \(HTTP 409\)/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View cart and choose delivery" })).toHaveAttribute("href", "/cart");
  });

  it("says so when everything is in the cart", async () => {
    mount(QuickOrderPage, { ok: true, value: { cartId: "c-1", added: [{ catalogItemId: "a", quantity: 1 }, { catalogItemId: "b", quantity: 1 }], rejected: [] } });
    await userEvent.type(screen.getByLabelText("Items and quantities"), "a");
    await userEvent.click(screen.getByRole("button", { name: "Add all to cart" }));
    expect(await screen.findByRole("heading", { name: "Everything is in your cart" })).toBeInTheDocument();
    expect(screen.getByText(/2 items added/)).toBeInTheDocument();
  });

  it("shows an action error as an alert", async () => {
    mount(QuickOrderPage, { ok: false, error: "Line 2: nope" });
    await userEvent.type(screen.getByLabelText("Items and quantities"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Add all to cart" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Line 2: nope");
  });
});

describe("bulk quote page", () => {
  const quote: BulkQuote = {
    postalPrefix: "787",
    lines: 3,
    units: 570,
    charges: [
      { tier: "NEXT_DAY", charge: { amountMinor: 999, currency: "USD" } },
      { tier: "STANDARD", charge: { amountMinor: 0, currency: "USD" }, freeOver: { amountMinor: 2500, currency: "USD" } },
    ],
    delivery: {
      computedAt: "2026-12-06T12:00:00Z",
      destinationPostalPrefix: "787",
      estimates: [
        { catalogItemId: "sku-1", quantity: 120, constraints: [], options: [{ tier: "NEXT_DAY", basis: "SCHEDULED", window: { start: "2026-12-08T14:00:00Z", end: "2026-12-09T02:00:00Z", timeZone: "America/Chicago" } }] },
        { catalogItemId: "sku-2", quantity: 450, options: [], constraints: [{ code: "DESTINATION_NOT_SERVED" }] },
        { catalogItemId: "sku-3", quantity: 0, options: [], constraints: [] },
      ],
    },
  };

  it("shows totals, the charge of each speed and the earliest delivery or the blocking reason of each item", async () => {
    mount(BulkQuotePage, { ok: true, value: quote }, "78701");
    expect(screen.getByLabelText("Deliver to ZIP code")).toHaveValue("78701");
    await userEvent.type(screen.getByLabelText("Items and quantities"), "sku-1 120");
    await userEvent.click(screen.getByRole("button", { name: "Get delivery quote" }));
    expect(await screen.findByRole("heading", { name: "Quote for ZIP area 787" })).toBeInTheDocument();
    expect(screen.getByText(/3 items, 570 units/)).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "Next-Day Delivery" })).toBeInTheDocument();
    expect(screen.getByText("$9.99")).toBeInTheDocument();
    expect(screen.getByText(/FREE \(free over \$25\.00\)/)).toBeInTheDocument();
    expect(screen.getByText(/Tuesday, December 8 · Next-Day Delivery/)).toBeInTheDocument();
    expect(screen.getByText(/Not available: destination not served/)).toBeInTheDocument();
    expect(screen.getByText(/Not available: no delivery option/)).toBeInTheDocument();
    expect(screen.getByText(/An estimate, not a promise/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add these items to the cart" })).toBeInTheDocument();
  });

  it("hands the quoted items to the quick order with the add button", async () => {
    mount(BulkQuotePage, { ok: true, value: quote });
    await userEvent.type(screen.getByLabelText("Items and quantities"), "x");
    await userEvent.type(screen.getByLabelText("Deliver to ZIP code"), "78701");
    await userEvent.click(screen.getByRole("button", { name: "Get delivery quote" }));
    await userEvent.click(await screen.findByRole("button", { name: "Add these items to the cart" }));
    expect(await screen.findByText("quick order page")).toBeInTheDocument();
    expect(sent).toBe("sku-1 120\nsku-2 450\nsku-3 0"); // every estimate line is handed over as "item quantity"
  });

  it("shows an action error as an alert and an empty charge list as no table", async () => {
    mount(BulkQuotePage, { ok: false, error: "Enter a valid ZIP code." });
    await userEvent.type(screen.getByLabelText("Items and quantities"), "x");
    await userEvent.type(screen.getByLabelText("Deliver to ZIP code"), "78701");
    await userEvent.click(screen.getByRole("button", { name: "Get delivery quote" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a valid ZIP code.");
    expect(screen.queryByRole("table")).toBeNull();
  });
});
