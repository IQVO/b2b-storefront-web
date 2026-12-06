import { Form, Link, useActionData, useNavigation } from "react-router";
import type { Route } from "./+types/quick-order";
import { useRenewedActionId } from "~/lib/action-id.ts";
import { guarded, formString, type ActionResult } from "~/lib/action-result.ts";
import { announceCartChanged } from "~/lib/cart-events.ts";
import { lineCount, rememberCartId } from "~/lib/cart-session.ts";
import { getCart, placeQuickOrder } from "~/lib/queries.ts";
import { MAX_CART_QUANTITY, MAX_LINES, parseLines } from "~/lib/quick-lines.ts";
import type { QuickOrder } from "~/lib/types.ts";

// Client-rendered like the other pages with a form (cart, account): a form submitted before hydration would be a
// plain browser POST to a route that has no server action, so nothing is shown until React owns the page.
export function clientLoader() {
  return null;
}
clientLoader.hydrate = true as const;

export function HydrateFallback() {
  return <p className="page" aria-busy="true">Loading the quick order…</p>;
}

export function meta() {
  return [{ title: "Quick order · Crateway Business" }];
}

/**
 * One submit, up to 50 lines into the cart (POST /quick-orders). The BFF is not atomic: the answer lists what the
 * cart took and what it refused, and the page shows both. The cart id the BFF returns is remembered like any other.
 */
export async function clientAction({ request }: Route.ClientActionArgs): Promise<ActionResult<QuickOrder>> {
  const form = await request.formData();
  const parsed = parseLines(formString(form, "lines"), MAX_CART_QUANTITY);
  if (parsed.errors.length > 0) return { ok: false, error: parsed.errors.join(" ") };
  const actionId = formString(form, "actionId") || undefined;
  return guarded(async () => {
    const order = await placeQuickOrder(parsed.lines, actionId);
    rememberCartId(order.cartId);
    // The header badge shows the cart's line count; reading it is best effort, the order is already placed.
    try {
      announceCartChanged(lineCount(await getCart(order.cartId)));
    } catch {
      /* the badge catches up on the next page */
    }
    return order;
  });
}

/** What a refused line says: the provider's problem title, or the edge status when the cart service did not answer. */
function why(r: QuickOrder["rejected"][number]): string {
  if (r.status === 503 || r.status === 504) return "the cart service did not answer; try again";
  return r.problem?.title ?? `refused (HTTP ${r.status})`;
}

export default function QuickOrderPage() {
  const result = useActionData<ActionResult<QuickOrder>>();
  const busy = useNavigation().state === "submitting";
  const order = result?.ok ? result.value : undefined;
  const error = result && !result.ok ? result.error : null;
  const actionId = useRenewedActionId(order ?? null);
  return (
    <section className="page quick-order" aria-labelledby="qo-h">
      <h1 id="qo-h">Quick order</h1>
      <p className="muted">
        Paste a list from a purchase request or a spreadsheet: one item id per line, then the quantity (up to {MAX_CART_QUANTITY} of an item, {MAX_LINES} different items at a time).
        Item ids are on each product page and in search results. <Link to="/search">Find items</Link>
      </p>
      <Form method="post" className="panel lines-form">
        <input type="hidden" name="actionId" value={actionId} />
        <div className="field">
          <label htmlFor="qo-lines">Items and quantities</label>
          <textarea id="qo-lines" name="lines" className="lines-input" rows={10} spellCheck={false} placeholder={"sku-1001 12\nsku-1002, 40\nsku-1003"} aria-describedby="qo-help" required />
          <p id="qo-help" className="muted small">Separate the item id and the quantity with a space, a tab, a comma or a semicolon. Without a quantity, 1.</p>
        </div>
        {error && <p className="alert" role="alert">{error}</p>}
        <button type="submit" className="btn btn-cart" disabled={busy}>{busy ? "Adding…" : "Add all to cart"}</button>
      </Form>
      {order && (
        <section className="panel quick-result" aria-labelledby="qo-result-h" role="status">
          <h2 id="qo-result-h">{order.rejected.length === 0 ? "Everything is in your cart" : "Some items are not in your cart"}</h2>
          <p>
            {order.added.length} {order.added.length === 1 ? "item" : "items"} added{order.rejected.length > 0 ? `, ${order.rejected.length} not added` : ""}. {" "}
            <Link to="/cart" className="btn btn-primary">View cart and choose delivery</Link>
          </p>
          {order.rejected.length > 0 && (
            <>
              <p className="muted small">Each item is its own cart command, so the rest of your list is in the cart. Fix the ones below and send them again.</p>
              <ul className="rejected-list">
                {order.rejected.map((r) => (
                  <li key={r.catalogItemId}><code>{r.catalogItemId}</code> × {r.quantity}: {why(r)}</li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </section>
  );
}
