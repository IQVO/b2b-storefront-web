# 9. Quick order and bulk quote pages

Status: Accepted. Design source: b2b-storefront-bff ADR 0008 (`POST /quick-orders`, `POST /bulk-quotes`).

## Context

This app is the web of the second client of the ecosystem: a storefront for business buyers, next to the consumer
storefront-web, over the same upstream contexts. A business buys many items at once from a list, and wants to know
when a whole basket can arrive and what delivery costs before it commits to a cart. The shared catalog, cart,
checkout and order pages already serve the rest of the journey and are kept as they are.

## Decision

- **`/quick-order`.** A textarea takes one item id per line, then a quantity, separated by a space, tab, comma or
  semicolon, so rows pasted from a spreadsheet or a purchase request work as they are. Quantity 1 when omitted;
  blank lines and `#` comments are skipped; a repeated item id is added up, because the BFF takes each item once.
  Every refused input line is named by its line number before anything is sent (`app/lib/quick-lines.ts`).
- **Limits are the contract's.** 1 to 50 distinct items. A quick order allows 1 to 99 of an item, shopping-cart's
  own line limit, so the page refuses a larger quantity with the reason instead of letting the cart refuse it.
- **Not atomic, shown as such.** The BFF answers `{cartId, added[], rejected[]}`; the page lists what the cart took
  and what it refused, with the provider's reason (or "the cart service did not answer; try again" for 503/504), and
  links to the cart. The cart id is remembered like any other and the header badge is refreshed. The deadline is
  17 s: above the BFF's 15 s confirm budget, below the proxy's 20 s, so the BFF's own problem arrives first.
- **`/bulk-quote`.** The same list format (1 to 999 of an item here, delivery-promise's batch limit) and a ZIP code,
  sent as the 3-character prefix only. The result shows totals, the charge of each delivery speed and the earliest
  delivery or the blocking reason of each item. It is a safe POST: nothing is stored. A button hands the quoted
  items to the quick order. The quote is an estimate and says so; the cart's own delivery quote is the one bought.
- **No company model.** customer-ordering has no company concept, so the account form asks for a company name that
  rides in the saved address `name`. No authentication was added; the cookie is state only.
- **No assistant.** The consumer storefront's chat drawer is not part of this app; the BFF defers its AI surfaces.

## Consequences

- The stub BFF (`server/stub-b2b.ts`) answers both routes with the real limits and shapes, so the pages are
  testable and the journeys run without a backend.
- Buying 500 of one item is not possible in one cart line (the cart caps a line at 99); a higher limit is a
  shopping-cart change to ask for, not something the edge simulates.
