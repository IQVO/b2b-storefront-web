import { expect, test } from "@playwright/test";
import { checkout, chooseDelivery, register } from "./steps.ts";

// The business-buyer purchase through the UI against the deployed ecosystem (no stub): a bulk delivery quote, a pasted
// quick order of three real items, the shared cart, a delivery choice and an Approve checkout. Skipped unless
// E2E_LIVE=1, so CI never runs it. Run it with:
//   E2E_BASE_URL=http://b2b.localhost E2E_LIVE=1 npx playwright test e2e/live-business.spec.ts
// Synthetic buyer data only; the order it places is real in the cluster.
const live = process.env["E2E_LIVE"] === "1";
const company = { name: "Harbor Point Supply", line1: "1100 Congress Ave", city: "Austin", region: "TX", zip: "78701", country: "US" };

test.skip(!live, "the live business purchase runs only with E2E_LIVE=1 against a deployed storefront");

test("a business buyer quotes, quick-orders three items and buys them on the live network", async ({ page }) => {
  test.setTimeout(300_000);
  const note = (type: string, description: string) => {
    test.info().annotations.push({ type, description });
    console.log(`[live-b2b] ${type}: ${description}`);
  };

  // Three purchasable items from the real catalog, through this app's own BFF.
  const res = await page.request.get("/api/b2b-storefront/products?inStock=true&limit=10");
  expect(res.ok()).toBe(true);
  const items = ((await res.json()) as { items: { catalogItemId: string; title: string; purchasable: boolean }[] }).items.filter((i) => i.purchasable).slice(0, 3);
  expect(items.length, "fewer than 3 purchasable items: is the catalog provisioned?").toBe(3);
  const quantities = [12, 40, 3];
  const list = items.map((i, n) => `${i.catalogItemId} ${quantities[n]}`).join("\n");
  note("items", items.map((i, n) => `${quantities[n]} x ${i.title}`).join("; "));

  // 1. The bulk quote for the whole basket, before any cart exists.
  await page.goto("/bulk-quote");
  await expect(page.getByRole("heading", { level: 1, name: "Bulk delivery quote" })).toBeVisible();
  await page.getByLabel("Items and quantities").fill(list);
  await page.getByLabel("Deliver to ZIP code").fill(company.zip);
  await page.getByRole("button", { name: "Get delivery quote" }).click();
  await expect(page.getByRole("heading", { name: "Quote for ZIP area 787" })).toBeVisible({ timeout: 30_000 });
  note("quote", (await page.getByRole("status").innerText()).replace(/\s+/g, " ").slice(0, 400));

  // 2. The quick order: the quote's button posts the same list to the quick-order route, which places it at once.
  await page.getByRole("button", { name: "Add these items to the cart" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Quick order" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Everything is in your cart" })).toBeVisible({ timeout: 40_000 });
  note("quick-order", (await page.getByRole("status").innerText()).replace(/\s+/g, " ").slice(0, 200));

  // 3. The shared cart: delivery choice, then a synthetic business account and the Approve checkout.
  await page.getByRole("link", { name: "View cart and choose delivery" }).click();
  for (const i of items) await expect(page.getByRole("link", { name: i.title })).toBeVisible();
  const option = await chooseDelivery(page, company.zip);
  note("cart-option", option);

  const email = `live-b2b-${Date.now()}@example.test`;
  await register(page, email, company);
  note("buyer", `${company.name} <${email}>`);
  await checkout(page, /Approve/);
  await expect(page.getByRole("heading", { name: "Order placed, thank you!" })).toBeVisible({ timeout: 90_000 });
  const orderId = (await page.getByTestId("order-id").innerText()).trim();
  const promised = (await page.getByTestId("promise-window").first().innerText()).trim();
  note("order-id", orderId);
  note("promise-window", promised);
  expect(promised).toMatch(/^Arriving /);
});
