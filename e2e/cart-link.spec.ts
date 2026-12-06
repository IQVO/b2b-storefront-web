import { expect, test, type Browser, type Page } from "@playwright/test";
import { addToCart, chooseDelivery, register } from "./steps.ts";

// The MCP continue_url of b2b-storefront-bff (STOREFRONT_WEB_URL + /checkout?cartId=<id>, /cart?cartId=<id> while the
// cart is incomplete) must open THAT cart, whoever's browser it lands in. Synthetic data only.
const austin = { name: "Harbor Point Supply", line1: "1100 Congress Ave", city: "Austin", region: "TX", zip: "78701", country: "US" };
const cartIdOf = (page: Page) => page.evaluate(() => localStorage.getItem("sf.cartId"));

/** A cart in its own browser context (its own storage), the way an agent's cart exists before the shopper opens the link. */
async function preparedCart(browser: Browser, baseURL: string | undefined, product: string, ready: boolean): Promise<string> {
  const ctx = await browser.newContext({ baseURL });
  try {
    const page = await ctx.newPage();
    await page.goto(`/products/${product}`);
    await addToCart(page);
    await page.goto("/cart");
    if (ready) await chooseDelivery(page, "78701");
    const id = await cartIdOf(page);
    expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
    return id as string;
  } finally {
    await ctx.close();
  }
}

test("/cart?cartId= opens that cart in a browser that has none, adopts it and strips the id from the URL", async ({ browser, baseURL }) => {
  const id = await preparedCart(browser, baseURL, "item-kettle", false);
  const ctx = await browser.newContext({ baseURL });
  const page = await ctx.newPage();
  const logged: string[] = [];
  page.on("console", (m) => logged.push(m.text()));
  await page.goto(`/cart?cartId=${id}`);
  await expect(page.getByRole("link", { name: "Glass Kettle 1.7 L" })).toBeVisible();
  await expect(page).toHaveURL(/\/cart$/);
  expect(await cartIdOf(page)).toBe(id);
  await page.reload();
  await expect(page.getByRole("link", { name: "Glass Kettle 1.7 L" })).toBeVisible();
  expect(logged.filter((t) => t.includes(id))).toEqual([]);
  await ctx.close();
});

test("the linked cart replaces the visitor's own cart, which is not shown", async ({ browser, baseURL, page }) => {
  const id = await preparedCart(browser, baseURL, "item-kettle", false);
  await page.goto("/products/item-mug");
  await addToCart(page);
  await page.goto("/cart");
  await expect(page.getByRole("link", { name: "Stoneware Mug Set (4)" })).toBeVisible();
  const own = await cartIdOf(page);
  expect(own).not.toBe(id);

  await page.goto(`/cart?cartId=${id}`);
  await expect(page.getByRole("link", { name: "Glass Kettle 1.7 L" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Stoneware Mug Set (4)" })).toHaveCount(0);
  expect(await cartIdOf(page)).toBe(id);
});

test("an unknown or malformed cartId shows the empty cart, never the visitor's own, on /cart and /checkout", async ({ page }) => {
  await page.goto("/products/item-mug");
  await addToCart(page);
  await page.goto("/cart");
  await expect(page.getByRole("link", { name: "Stoneware Mug Set (4)" })).toBeVisible();
  const own = await cartIdOf(page);
  const lookups: string[] = [];
  page.on("request", (r) => {
    const p = new URL(r.url()).pathname;
    if (/^\/api\/b2b-storefront\/carts\/.+/.test(p)) lookups.push(p);
  });

  for (const [path, id] of [["/cart", "cart-does-not-exist"], ["/checkout", "cart-does-not-exist"], ["/cart", "-bad"], ["/checkout", "..%2F..%2Fme"], ["/cart", "%3Cscript%3E"]] as const) {
    await page.goto(`${path}?cartId=${id}`);
    await expect(page.getByRole("heading", { name: /Cart is empty/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "Stoneware Mug Set (4)" })).toHaveCount(0);
    await expect(page).toHaveURL(/\/cart$/);
    expect(await cartIdOf(page)).toBe(own);
  }
  // Besides the header's read of the visitor's own cart, only the well-formed unknown id reached the BFF; the malformed ones never left the browser.
  expect([...new Set(lookups)].filter((p) => !p.endsWith(`/${own}`))).toEqual(["/api/b2b-storefront/carts/cart-does-not-exist"]);
});

test("/checkout?cartId= checks out THAT cart for a signed-in visitor who holds another cart, and the link is dead once it is ordered", async ({ browser, baseURL, page }) => {
  const id = await preparedCart(browser, baseURL, "item-kettle", true);
  const email = `agent-link-${Date.now()}@example.test`;
  await page.goto("/products/item-mug");
  await addToCart(page);
  await register(page, email, austin);
  const opened: unknown[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/b2b-storefront/checkout") opened.push(r.postDataJSON());
  });

  await page.goto(`/checkout?cartId=${id}`);
  await expect(page.getByRole("heading", { name: "Checkout (1 item)" })).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/checkout$/);
  await expect(page.getByText("Glass Kettle 1.7 L")).toBeVisible();
  await expect(page.getByText("Stoneware Mug Set (4)")).toHaveCount(0);
  expect(await cartIdOf(page)).toBe(id);

  await page.getByRole("button", { name: "Use this address" }).first().click();
  await expect(page.getByRole("button", { name: "Place your order" })).toBeVisible({ timeout: 20_000 });
  expect(opened).toEqual([{ shipToAddressId: expect.any(String), cartId: id }]);
  await page.getByLabel(/Approve/).check();
  await page.getByRole("button", { name: "Place your order" }).click();
  await expect(page.getByRole("heading", { name: "Order placed, thank you!" })).toBeVisible({ timeout: 20_000 });

  // The order closed that cart: the same link now opens the empty cart and adopts nothing.
  const fresh = await browser.newContext({ baseURL });
  const visitor = await fresh.newPage();
  await visitor.goto(`/cart?cartId=${id}`);
  await expect(visitor.getByRole("heading", { name: /Cart is empty/ })).toBeVisible();
  expect(await cartIdOf(visitor)).toBeNull();
  await fresh.close();
});
