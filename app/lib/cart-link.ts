import { useEffect } from "react";
import { ApiError } from "./api.ts";
import { rememberCartId } from "./cart-session.ts";
import { getCart } from "./queries.ts";
import type { Cart } from "./types.ts";

// A link that names a cart (`/cart?cartId=<id>`, `/checkout?cartId=<id>`) is how an agent hands a prepared
// cart to the shopper: b2b-storefront-bff's MCP `continue_url`. The id is the only state the link carries.
// The app has no authentication (fleet rule), so the id is a capability: it is validated, resolved by the
// BFF, adopted, then removed from the address bar, and it is never logged or sent anywhere but `GET /carts/{id}`.

export const CART_ID_PARAM = "cartId";

// The id format the BFF accepts (OpenAPI `Id` parameter, mirrors its composition.ValidID): letters, digits, dot,
// underscore, dash; the first a letter or digit; 1 to 128 characters.
const CART_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const isCartId = (value: string): boolean => CART_ID.test(value);

export type LinkedCart = { linked: false } | { linked: true; cart: Cart | null };

/** The `?cartId=...` query of the request as it was sent (every occurrence), to carry a link on to another page. */
export function cartIdSearch(request: Request): string {
  const out = new URLSearchParams();
  for (const v of new URL(request.url).searchParams.getAll(CART_ID_PARAM)) out.append(CART_ID_PARAM, v);
  const s = out.toString();
  return s ? `?${s}` : "";
}

/**
 * Resolves the cart a link names. `{linked: false}` when the request carries no `cartId`, so the page reads
 * its own cart as before. Otherwise `{linked: true, cart}`: the open cart, adopted as the current one
 * (`sf.cartId`), or `null` when the id is malformed (no BFF call), repeated, unknown (404/422) or the cart is
 * not open. A linked cart that cannot be shown is never replaced by the visitor's own cart, and the visitor's
 * remembered cart is left alone. An outage (any other failure) is thrown, nothing is adopted.
 */
export async function adoptLinkedCart(request: Request): Promise<LinkedCart> {
  const ids = new URL(request.url).searchParams.getAll(CART_ID_PARAM);
  if (ids.length === 0) return { linked: false };
  const id = ids.length === 1 ? (ids[0] ?? "") : "";
  if (!isCartId(id)) return { linked: true, cart: null };
  try {
    const cart = await getCart(id);
    if (cart.state !== "OPEN") return { linked: true, cart: null };
    rememberCartId(id);
    return { linked: true, cart };
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 422)) return { linked: true, cart: null };
    throw e;
  }
}

/** Replaces the current history entry with the same URL minus `cartId` (no new entry, history state kept). */
export function stripCartIdParam(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has(CART_ID_PARAM)) return;
  url.searchParams.delete(CART_ID_PARAM);
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

/** Once the page for a linked cart is shown, the id leaves the address bar (bookmarks, history, referrers, screenshots). */
export function useStripCartIdParam(): void {
  useEffect(stripCartIdParam, []);
}
