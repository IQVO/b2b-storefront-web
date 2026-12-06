import { expect, test } from "@playwright/test";
import { checkout, chooseDelivery, register } from "./steps.ts";

// The business-buyer journey against the stub BFF: a bulk quote, a pasted quick order (one line the cart refuses),
// then the shared cart, delivery choice and checkout. Synthetic data only.
const email = `buyer-${Date.now()}@example.test`;
const austin = { name: "Harbor Point Supply", line1: "1100 Congress Ave", city: "Austin", region: "TX", zip: "78701", country: "US" };

test("bulk quote -> quick order with a refused line -> cart -> checkout", async ({ page }) => {
  const failures: string[] = [];
  page.on("response", (r) => {
    const u = new URL(r.url());
    // the quick order answers 200 even when a line is refused: the refusal is in the body, not the status
    if (u.pathname.startsWith("/api/b2b-storefront/") && r.status() >= 400) failures.push(`${r.request().method()} ${u.pathname} ${r.status()}`);
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Supplies for your business, in the quantities you need" })).toBeVisible();
  await page.getByRole("link", { name: /Bulk quote/ }).first().click();
  // Both pages have an "Items and quantities" field: wait for the page itself, or the text goes into the one being left.
  await expect(page.getByRole("heading", { level: 1, name: "Bulk delivery quote" })).toBeVisible();

  await page.getByLabel("Items and quantities").fill("item-kettle 120\nitem-mug 450");
  await page.getByLabel("Deliver to ZIP code").fill("78701");
  await page.getByRole("button", { name: "Get delivery quote" }).click();
  await expect(page.getByRole("heading", { name: "Quote for ZIP area 787" })).toBeVisible();
  await expect(page.getByText(/2 items, 570 units/)).toBeVisible();
  await expect(page.getByRole("rowheader", { name: "Next-Day Delivery" })).toBeVisible();

  // a quantity above the cart's line limit is refused on the page before the BFF is called
  await page.getByRole("link", { name: /Quick order/ }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Quick order" })).toBeVisible();
  await page.getByLabel("Items and quantities").fill("item-kettle 100");
  await page.getByRole("button", { name: "Add all to cart" }).click();
  await expect(page.getByRole("alert")).toContainText("at most 99");

  await page.getByLabel("Items and quantities").fill("item-kettle 12\nitem-mug 40\nitem-nope 1");
  await page.getByRole("button", { name: "Add all to cart" }).click();
  await expect(page.getByRole("heading", { name: "Some items are not in your cart" })).toBeVisible();
  await expect(page.getByText(/2 items added, 1 not added/)).toBeVisible();
  await expect(page.getByText("item-nope")).toBeVisible();

  await page.getByRole("link", { name: "View cart and choose delivery" }).click();
  await expect(page.getByRole("link", { name: "Glass Kettle 1.7 L" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Stoneware Mug Set (4)" })).toBeVisible();
  await chooseDelivery(page, "78701");

  await register(page, email, austin);
  await checkout(page);
  await expect(page.getByRole("heading", { name: "Order placed, thank you!" })).toBeVisible();
  expect(failures).toEqual([]);
});
