# 8. `/cart` and `/checkout` accept a `cartId` query parameter

Status: Accepted. Note for this repo: b2b-storefront-bff has no MCP surface (deferred, its ADR 0009); the parameter stays because any other
client of the ecosystem can hand a cart over with the same link. Design source: b2b-storefront-bff ADR 0008 (MCP surface, section 2 "Hand-off, not purchase") and its
follow-up "the web app adopts a `cartId` query parameter".

## Context

b2b-storefront-bff's MCP `prepare_checkout` hands a prepared cart to the human with a `continue_url`:
`STOREFRONT_WEB_URL` + `/checkout?cartId=<id>` when the cart is ready, `/cart?cartId=<id>` while it is not. The cart
id is the only state the link carries. Until now this app read its cart from `localStorage` (`sf.cartId`) and ignored
the query, so the link opened the visitor's own cart. The fleet has no authentication: the id is a capability, and
the page is the shopper's own confirmation of what an agent prepared.

## Decision

- **Where.** The `clientLoader`s of `/cart` and `/checkout` (shopper-state pages, ADR 0001) read `cartId` through
  `adoptLinkedCart` (`app/lib/cart-link.ts`). Without the parameter nothing changes.
- **Format.** The id must match the BFF's id format (pinned OpenAPI `Id` parameter, `composition.ValidID`:
  `^[A-Za-z0-9][A-Za-z0-9._-]*$`, 1 to 128 characters). A malformed or repeated parameter never reaches the BFF.
- **Adopt.** A well-formed id is loaded with `GET /carts/{id}` (the call the app already uses). An `OPEN` cart is
  adopted: `sf.cartId` is overwritten and the page shows it. On `/checkout` the address form carries the cart id into
  `POST /checkout` (`cartId` of `OpenCheckoutRequest`), so the order is for the linked cart and not the one in the BFF
  cookie. A remembered checkout session (`sf.checkoutId`) of another cart is dropped, not shown.
- **Unknown means empty.** A malformed id, a 404/422 and a cart that is not `OPEN` show the app's existing empty-cart
  state (`/checkout` redirects to `/cart` carrying the same parameter, which does). The visitor's own cart is neither
  shown nor changed: there is no silent fallback to a different cart. Any other failure (503, 504) goes to the error
  boundary and adopts nothing.
- **Strip.** Once the page is shown the parameter is removed with `history.replaceState` (no new history entry), so the
  id does not stay in the address bar, bookmarks or later Referer headers.
- **No leaks.** The id is never logged (no `console` call receives it), sent to analytics (the app has none) or
  written anywhere except `sf.cartId` and the `GET /carts/{id}` / `POST /checkout` calls.

## Consequences

- Anyone holding the link can open and edit that cart: the same exposure the BFF's `GET /carts/{id}` already has with
  no authentication. Placing an order still needs a signed-in shopper, a saved address and a simulated-payment click
  on the page (ADR 0004).
- Opening a link replaces the visitor's remembered cart; their previous cart stays open in the BFF.
- A router revalidation (after a cart edit) re-reads the router's location, which still holds the parameter, and
  re-adopts the same cart; it cannot switch to another one.
