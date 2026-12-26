// The route label of every span, metric and log: a template from a closed list, so that ids, searches and unknown
// paths can never grow the cardinality. server/observe.test.ts holds it equal to app/routes.ts and the BFF spec.
export const PAGE_ROUTES = [
  "/",
  "/search",
  "/products/:id",
  "/quick-order",
  "/bulk-quote",
  "/cart",
  "/account",
  "/checkout",
  "/confirmation/:sessionId",
  "/orders",
  "/orders/:id",
];

export const API_BASE = "/api/b2b-storefront";
export const API_ROUTES = [
  "/products",
  "/categories",
  "/products/{id}",
  "/products/{id}/delivery-date-quotes",
  "/delivery-estimates",
  "/carts",
  "/carts/{id}",
  "/carts/{id}/lines",
  "/carts/{id}/lines/{item}",
  "/carts/{id}/destination",
  "/carts/{id}/delivery-quotes",
  "/carts/{id}/delivery-selection",
  "/checkout",
  "/checkout/{id}",
  "/checkout/{id}/confirmations",
  "/orders",
  "/orders/{id}",
  "/orders/{id}/cancellations",
  "/shoppers",
  "/sessions",
  "/me",
  "/me/addresses",
  "/quick-orders",
  "/bulk-quotes",
];

const compile = (template: string) => ({ template, pattern: new RegExp(`^${template.replace(/\{\w+\}|:\w+/g, "[^/]+")}$`) });
// Literal templates first, so a parameter never shadows a fixed path.
const TABLE = [...PAGE_ROUTES, ...API_ROUTES.map((r) => `${API_BASE}${r}`)]
  .sort((a, b) => a.split(/[:{]/).length - b.split(/[:{]/).length)
  .map(compile);

export function routeOf(pathname: string): string {
  if (pathname.startsWith("/assets/")) return "/assets/*";
  if (pathname === "/__manifest") return pathname;
  // React Router's single fetch asks for "<page>.data" ("/_root.data" for the home page).
  const page = pathname.replace(/^\/_root\.data$/, "/").replace(/\.data$/, "").replace(/(?<=.)\/$/, "");
  const match = TABLE.find((r) => r.pattern.test(page));
  if (match) return match.template;
  return pathname.startsWith(`${API_BASE}/`) ? `${API_BASE}/*` : "unmatched";
}
