import { byId } from "./fixtures.ts";
import { cartRoutes, ok, problem, str, unknownField, type Ctx, type Reply } from "./stub.ts";
import { chargeSchedule, estimateOptions, isServed } from "./stub-delivery.ts";

// The business storefront's two own routes, as b2b-storefront-bff answers them (its ADR 0008): the same limits,
// slugs and answer shapes as the real edge, over the stub's cart and delivery network.
const MAX_ITEMS = 50;
const MAX_CART_QUANTITY = 99; // shopping-cart's own per-line limit
const MAX_ESTIMATE_QUANTITY = 999; // delivery-promise's batch limit

interface Item { catalogItemId: string; quantity: number }

/** The items array of a request, or the 422 the real BFF answers before any upstream call. */
function itemsOf(raw: unknown, maxQuantity: number): Item[] | Reply {
  const bad = problem(422, "validation-failed", "Validation failed", `items must list 1 to ${MAX_ITEMS} distinct catalogItemIds with a quantity of 1 to ${maxQuantity}`);
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_ITEMS) return bad;
  const seen = new Set<string>();
  const items: Item[] = [];
  for (const r of raw as unknown[]) {
    if (typeof r !== "object" || r === null) return bad;
    const o = r as Record<string, unknown>;
    if (unknownField(o, ["catalogItemId", "quantity"])) return problem(400, "malformed-request", "Malformed request");
    const id = str(o["catalogItemId"]);
    const quantity = o["quantity"];
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(id) || seen.has(id)) return bad;
    if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > maxQuantity) return bad;
    seen.add(id);
    items.push({ catalogItemId: id, quantity });
  }
  return items;
}

const isReply = (v: Item[] | Reply): v is Reply => !Array.isArray(v);

export function businessRoutes(ctx: Ctx): Reply | null {
  const { method, path, body } = ctx;
  if (method !== "POST") return null;
  if (path === "/quick-orders") {
    const bad = unknownField(body, ["lines"]);
    if (bad) return bad;
    const lines = itemsOf(body["lines"], MAX_CART_QUANTITY);
    if (isReply(lines)) return lines;
    // The cookie's cart, else a new one (POST /carts) owned by the cookie's shopper, stored in the cookie.
    let cartId = ctx.state.c ?? "";
    if (!cartId) {
      const opened = cartRoutes({ ...ctx, path: "/carts", method: "POST", body: {} });
      cartId = ctx.setState.c ?? "";
      if (!opened || opened.status >= 300 || !cartId) return opened ?? problem(503, "upstream-unavailable", "Upstream unavailable");
    }
    const added: Item[] = [];
    const rejected: (Item & { status: number; problem?: unknown })[] = [];
    for (const line of lines) {
      const r = cartRoutes({ ...ctx, path: `/carts/${encodeURIComponent(cartId)}/lines`, method: "POST", body: { ...line } });
      if (r && r.status < 300) added.push(line);
      else rejected.push({ ...line, status: r?.status ?? 503, ...(r?.body ? { problem: r.body } : {}) });
    }
    return ok({ cartId, added, rejected });
  }
  if (path === "/bulk-quotes") {
    const bad = unknownField(body, ["postalPrefix", "items"]);
    if (bad) return bad;
    const prefix = str(body["postalPrefix"]).trim();
    if (!/^[0-9A-Za-z -]{1,10}$/.test(prefix) || prefix.trim() === "") return problem(422, "validation-failed", "Validation failed", "postalPrefix is required (a postal prefix, not an address)");
    const items = itemsOf(body["items"], MAX_ESTIMATE_QUANTITY);
    if (isReply(items)) return items;
    const now = Date.now();
    const served = isServed(prefix);
    const estimates = items.map((i) => {
      if (!byId(i.catalogItemId)) return { ...i, options: [], constraints: [{ code: "ITEM_QUANTITY_NOT_AVAILABLE" }] };
      if (!served) return { ...i, options: [], constraints: [{ code: "DESTINATION_NOT_SERVED" }] };
      return { ...i, options: estimateOptions(now), constraints: [] };
    });
    return ok({
      postalPrefix: prefix,
      lines: items.length,
      units: items.reduce((n, i) => n + i.quantity, 0),
      delivery: { computedAt: new Date(now).toISOString(), destinationPostalPrefix: prefix, estimates },
      charges: chargeSchedule(),
    });
  }
  return null;
}
