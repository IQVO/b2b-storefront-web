import { Form, useActionData, useNavigation } from "react-router";
import type { Route } from "./+types/bulk-quote";
import { useSession } from "~/components/Session.tsx";
import { useRenewedActionId } from "~/lib/action-id.ts";
import { guarded, formString, type ActionResult } from "~/lib/action-result.ts";
import { promiseDate } from "~/lib/dates.ts";
import { postalPrefixOf } from "~/lib/destination.ts";
import { formatMinor } from "~/lib/money.ts";
import { tierLabel } from "~/lib/promise.ts";
import { quoteBulkDelivery } from "~/lib/queries.ts";
import { MAX_CART_QUANTITY, MAX_LINES, MAX_QUOTE_QUANTITY, parseLines } from "~/lib/quick-lines.ts";
import type { BulkQuote, DeliveryEstimate } from "~/lib/types.ts";

// Client-rendered like the other pages with a form (cart, account): a form submitted before hydration would be a
// plain browser POST to a route that has no server action, so nothing is shown until React owns the page.
export function clientLoader() {
  return null;
}
clientLoader.hydrate = true as const;

export function HydrateFallback() {
  return <p className="page" aria-busy="true">Loading the delivery quote…</p>;
}

export function meta() {
  return [{ title: "Bulk delivery quote · Crateway Business" }];
}

/** Prices the delivery of a whole basket before a cart exists (POST /bulk-quotes, a safe POST: nothing is stored). */
export async function clientAction({ request }: Route.ClientActionArgs): Promise<ActionResult<BulkQuote>> {
  const form = await request.formData();
  const parsed = parseLines(formString(form, "items"), MAX_QUOTE_QUANTITY);
  if (parsed.errors.length > 0) return { ok: false, error: parsed.errors.join(" ") };
  // The network's destination is the postal code's 3-character prefix, never the full ZIP.
  const prefix = postalPrefixOf(formString(form, "zip"));
  if (!prefix) return { ok: false, error: "Enter a valid ZIP code." };
  const actionId = formString(form, "actionId") || undefined;
  return guarded(() => quoteBulkDelivery(prefix, parsed.lines, actionId));
}

/** The earliest option of an item (the options come ordered by tier, fastest first). */
function fastest(e: DeliveryEstimate) {
  return e.options[0];
}

function blocked(e: DeliveryEstimate): string {
  const first = e.constraints[0];
  return first ? first.code.toLowerCase().replaceAll("_", " ") : "no delivery option";
}

export default function BulkQuotePage() {
  const { destination } = useSession();
  const result = useActionData<ActionResult<BulkQuote>>();
  const busy = useNavigation().state === "submitting";
  const quote = result?.ok ? result.value : undefined;
  const error = result && !result.ok ? result.error : null;
  const actionId = useRenewedActionId(quote ?? null);
  const lines = quote?.delivery.estimates.map((e) => `${e.catalogItemId} ${e.quantity}`).join("\n") ?? "";
  return (
    <section className="page bulk-quote" aria-labelledby="bq-h">
      <h1 id="bq-h">Bulk delivery quote</h1>
      <p className="muted">
        See when a whole basket can arrive and what delivery costs before you put anything in a cart. Up to {MAX_LINES} different items, up to {MAX_QUOTE_QUANTITY} of each.
      </p>
      <Form method="post" className="panel lines-form">
        <input type="hidden" name="actionId" value={actionId} />
        <div className="field">
          <label htmlFor="bq-items">Items and quantities</label>
          <textarea id="bq-items" name="items" className="lines-input" rows={8} spellCheck={false} placeholder={"sku-1001 120\nsku-1002 450"} required />
        </div>
        <div className="field field-sm">
          <label htmlFor="bq-zip">Deliver to ZIP code</label>
          <input id="bq-zip" name="zip" required maxLength={10} autoComplete="postal-code" placeholder="78701" defaultValue={destination?.zip ?? ""} />
        </div>
        {error && <p className="alert" role="alert">{error}</p>}
        <button type="submit" className="btn btn-cart" disabled={busy}>{busy ? "Quoting…" : "Get delivery quote"}</button>
      </Form>
      {quote && (
        <section className="panel quote-result" aria-labelledby="bq-result-h" role="status">
          <h2 id="bq-result-h">Quote for ZIP area {quote.postalPrefix}</h2>
          <p>{quote.lines} {quote.lines === 1 ? "item" : "items"}, {quote.units} {quote.units === 1 ? "unit" : "units"}.</p>
          {quote.charges.length > 0 && (
            <table className="attr-table charges-table">
              <caption className="sr-only">Delivery charge by speed</caption>
              <thead><tr><th scope="col">Delivery</th><th scope="col">Charge</th></tr></thead>
              <tbody>
                {quote.charges.map((c) => {
                  const charge = c.charge as { amountMinor: number; currency: string };
                  const free = c.freeOver as { amountMinor: number; currency: string } | undefined;
                  return (
                    <tr key={c.tier}>
                      <th scope="row">{tierLabel(c.tier)}</th>
                      <td>{charge.amountMinor === 0 ? "FREE" : formatMinor(charge.amountMinor, charge.currency)}{free ? ` (free over ${formatMinor(free.amountMinor, free.currency)})` : ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <table className="attr-table estimates-table">
            <caption className="sr-only">Earliest delivery of each item</caption>
            <thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Earliest delivery</th></tr></thead>
            <tbody>
              {quote.delivery.estimates.map((e) => {
                const o = fastest(e);
                return (
                  <tr key={e.catalogItemId}>
                    <td><code>{e.catalogItemId}</code></td>
                    <td>{e.quantity}</td>
                    <td>{o ? `${promiseDate(o.window.start, o.window.end, o.window.timeZone)} · ${tierLabel(o.tier)}` : <span className="muted">Not available: {blocked(e)}</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="muted small">An estimate, not a promise: it reserves nothing and can change before you check out. The delivery quote in your cart is the one you buy against.</p>
          <Form method="post" action="/quick-order">
            <input type="hidden" name="lines" value={lines} />
            <button type="submit" className="btn btn-primary">Add these items to the cart</button>
            <span className="muted small"> Up to {MAX_CART_QUANTITY} of an item go into one cart line; a larger quantity is refused with the reason.</span>
          </Form>
        </section>
      )}
    </section>
  );
}
