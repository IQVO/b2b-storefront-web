import { call, query, seg, type CallOptions } from "./api.ts";
import type {
  CancelOrderRequest,
  BulkQuote,
  Cart,
  CategoryList,
  CheckoutSession,
  ConfirmCheckoutRequest,
  CreateSessionRequest,
  DeliveryDates,
  DeliveryDatesRequest,
  DeliveryEstimatesRequest,
  OpenCheckoutRequest,
  Order,
  OrderList,
  ProductSearchResult,
  ProductView,
  QuickOrder,
  QuickOrderRequest,
  Shopper,
} from "./types.ts";

export interface SearchParams {
  q?: string | undefined;
  categoryId?: string | undefined;
  inStock?: boolean | undefined;
  priceMin?: number | undefined;
  priceMax?: number | undefined;
  sort?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export const searchProducts = (p: SearchParams, o?: CallOptions) =>
  call<ProductSearchResult>(`/products${query({ ...p })}`, o);
export const getProduct = (id: string, o?: CallOptions) => call<ProductView>(`/products/${seg(id)}`, o);
export const listCategories = (o?: CallOptions) => call<CategoryList>("/categories", o);
export const quoteDeliveryDates = (id: string, postalPrefix: string, o?: CallOptions) =>
  call<DeliveryDates>(`/products/${seg(id)}/delivery-date-quotes`, { ...o, method: "POST", body: { postalPrefix } satisfies DeliveryDatesRequest });

export const createCart = (actionId?: string) =>
  call<Cart>("/carts", { method: "POST", ...(actionId ? { idempotencyKey: actionId } : {}) });
export const listCarts = (state = "OPEN", cursor?: string) =>
  call<{ items: Cart[]; nextCursor?: string }>(`/carts${query({ state, cursor })}`);
export const getCart = (id: string) => call<Cart>(`/carts/${seg(id)}`);
export const addCartLine = (id: string, catalogItemId: string, quantity: number, actionId?: string) =>
  call<Cart>(`/carts/${seg(id)}/lines`, { method: "POST", body: { catalogItemId, quantity }, ...(actionId ? { idempotencyKey: actionId } : {}) });
export const setLineQuantity = (id: string, item: string, quantity: number, actionId?: string) =>
  call<Cart>(`/carts/${seg(id)}/lines/${seg(item)}`, { method: "PATCH", body: { quantity }, ...(actionId ? { idempotencyKey: actionId } : {}) });
export const removeLine = (id: string, item: string, actionId?: string) =>
  call<Cart>(`/carts/${seg(id)}/lines/${seg(item)}`, { method: "DELETE", ...(actionId ? { idempotencyKey: actionId } : {}) });
/** The BFF relays the body unchanged to shopping-cart :set-destination, whose strict decoder wants destinationPostalPrefix. */
export const setDestination = (id: string, destinationPostalPrefix: string, actionId?: string) =>
  call<Cart>(`/carts/${seg(id)}/destination`, { method: "PUT", body: { destinationPostalPrefix }, ...(actionId ? { idempotencyKey: actionId } : {}) });
export const quoteCartDelivery = (id: string, actionId?: string) =>
  call<Cart>(`/carts/${seg(id)}/delivery-quotes`, { method: "POST", ...(actionId ? { idempotencyKey: actionId } : {}) });
export const selectCartDelivery = (id: string, groupNo: number, offerId: string, actionId?: string) =>
  call<Cart>(`/carts/${seg(id)}/delivery-selection`, { method: "PUT", body: { groupNo, offerId }, ...(actionId ? { idempotencyKey: actionId } : {}) });

export const openCheckout = (shipToAddressId: string, cartId?: string, actionId?: string) =>
  call<CheckoutSession>("/checkout", {
    method: "POST",
    body: { shipToAddressId, ...(cartId ? { cartId } : {}) } satisfies OpenCheckoutRequest,
    ...(actionId ? { idempotencyKey: actionId } : {}),
  });
export const getCheckout = (id: string) => call<CheckoutSession>(`/checkout/${seg(id)}`);
export const confirmCheckout = (id: string, paymentMethodToken: string, actionId?: string) =>
  call<CheckoutSession>(`/checkout/${seg(id)}/confirmations`, {
    method: "POST",
    body: { paymentMethodToken } satisfies ConfirmCheckoutRequest,
    ...(actionId ? { idempotencyKey: actionId } : {}),
  });

export const listOrders = (cursor?: string) => call<OrderList>(`/orders${query({ cursor })}`);
export const getOrder = (id: string) => call<Order>(`/orders/${seg(id)}`);
export const cancelOrder = (id: string, reason: string, actionId?: string) =>
  call<Order>(`/orders/${seg(id)}/cancellations`, { method: "POST", body: { reason } satisfies CancelOrderRequest, ...(actionId ? { idempotencyKey: actionId } : {}) });

/**
 * The BFF bounds a whole quick order (up to 51 cart commands) at 15 s, its confirm budget, and the Node proxy
 * allows 20 s; the browser waits a little longer than the BFF so its own 504 problem arrives first.
 */
export const QUICK_ORDER_TIMEOUT_MS = 17_000;
/** Up to 50 lines into the cart in one submit; not atomic: the answer lists what was added and what the cart refused. */
export const placeQuickOrder = (lines: QuickOrderRequest["lines"], actionId?: string) =>
  call<QuickOrder>("/quick-orders", { method: "POST", body: { lines } satisfies QuickOrderRequest, timeoutMs: QUICK_ORDER_TIMEOUT_MS, ...(actionId ? { idempotencyKey: actionId } : {}) });
/** A safe POST (nothing stored): the BFF ignores the key, the web still sends its per-click one. */
export const quoteBulkDelivery = (postalPrefix: string, items: DeliveryEstimatesRequest["items"], actionId?: string) =>
  call<BulkQuote>("/bulk-quotes", { method: "POST", body: { postalPrefix, items } satisfies DeliveryEstimatesRequest, ...(actionId ? { idempotencyKey: actionId } : {}) });

export const createSession = (email: string) =>
  call<Shopper>("/sessions", { method: "POST", body: { email } satisfies CreateSessionRequest });
export const registerShopper = (body: unknown, actionId?: string) =>
  call<Shopper>("/shoppers", { method: "POST", body, ...(actionId ? { idempotencyKey: actionId } : {}) });
export const getMe = () => call<Shopper>("/me");
export const addMyAddress = (body: unknown, actionId?: string) =>
  call<unknown>("/me/addresses", { method: "POST", body, ...(actionId ? { idempotencyKey: actionId } : {}) });
