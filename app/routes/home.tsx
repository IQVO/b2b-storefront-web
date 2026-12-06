import { Link } from "react-router";
import type { Route } from "./+types/home";
import { ProductCard } from "~/components/ProductCard.tsx";
import { serverOpts } from "~/lib/api.server.ts";
import { optional } from "~/lib/api.ts";
import { departments, illustrationFor } from "~/lib/departments.ts";
import { listCategories, searchProducts } from "~/lib/queries.ts";
import type { ProductHit } from "~/lib/types.ts";

const ROWS = 4;
const PER_ROW = 6;

interface Row {
  title: string;
  categoryId?: string;
  hits: ProductHit[];
}

/**
 * Department cards from the category tree, then one "Popular in" row per busiest department (one
 * search each, SSR). Without a tree (a BFF that does not serve /categories yet) the rows come from
 * one search grouped by the department name the hits carry.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const opts = serverOpts(request);
  const depts = departments(await optional(listCategories(opts)));
  let rows: Row[];
  if (depts.length > 0) {
    const busiest = [...depts].sort((a, b) => b.purchasableCount - a.purchasableCount).slice(0, ROWS);
    rows = await Promise.all(
      busiest.map(async (d) => ({ title: d.name, categoryId: d.categoryId, hits: (await searchProducts({ categoryId: d.categoryId, limit: PER_ROW }, opts)).items })),
    );
  } else {
    const { items: hits } = await searchProducts({ limit: 48 }, opts);
    const byDept = new Map<string, ProductHit[]>();
    for (const h of hits) {
      const name = h.categoryPath?.[0] ?? "Featured";
      byDept.set(name, [...(byDept.get(name) ?? []), h]);
    }
    rows = [...byDept].sort((a, b) => b[1].length - a[1].length).slice(0, ROWS).map(([title, list]) => ({ title, hits: list.slice(0, PER_ROW) }));
  }
  return {
    departments: depts.map((d) => ({ categoryId: d.categoryId, name: d.name, count: d.purchasableCount, image: illustrationFor(d.name) })),
    rows: rows.filter((r) => r.hits.length > 0),
  };
}

export function headers() {
  return { "Cache-Control": "private, max-age=0, must-revalidate" };
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const { departments: depts, rows } = loaderData;
  return (
    <div className="home">
      <section className="hero" aria-labelledby="hero-h">
        <div className="hero-inner">
          <h1 id="hero-h">Supplies for your business, in the quantities you need</h1>
          <p>Paste a list and it is in your cart. See when a whole basket can arrive, and what delivery costs, before you buy. Enter your ZIP code to plan a delivery.</p>
          <Link to="/quick-order" className="btn btn-primary hero-cta">Start a quick order</Link>{" "}
          <Link to="/bulk-quote" className="btn btn-secondary hero-cta">Get a bulk delivery quote</Link>
        </div>
      </section>

      <section className="shelf" aria-labelledby="biz-h">
        <h2 id="biz-h">Buying for a business</h2>
        <ul className="biz-points">
          <li className="biz-point"><h3>Quick order</h3><p>One item id and quantity per line, pasted from a purchase request or a spreadsheet. Up to 50 items at a time. <Link to="/quick-order">Open quick order</Link></p></li>
          <li className="biz-point"><h3>Bulk delivery quote</h3><p>The earliest delivery of every item and the delivery charge of each speed, for a destination, before a cart exists. <Link to="/bulk-quote">Get a quote</Link></p></li>
          <li className="biz-point"><h3>Track your orders</h3><p>The same delivery promise and tracking as every order in the network. <Link to="/orders">Your orders</Link></p></li>
        </ul>
      </section>

      {depts.length > 0 && (
        <section className="shelf" aria-labelledby="dept-h">
          <h2 id="dept-h">Shop by department</h2>
          <ul className="dept-grid">
            {depts.map((d) => (
              <li key={d.categoryId} className="dept-card">
                <Link to={`/search?categoryId=${encodeURIComponent(d.categoryId)}`} className="dept-link">
                  <span className="dept-media">
                    {d.image ? <img src={d.image} alt="" width="200" height="150" loading="lazy" /> : <span className="no-image" />}
                  </span>
                  <span className="dept-name">{d.name}</span>{" "}
                  <span className="dept-count">{d.count} {d.count === 1 ? "item" : "items"}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {rows.length === 0 ? (
        <p className="panel">No products are available right now.</p>
      ) : (
        rows.map((r, i) => (
          <section key={r.title} className="shelf" aria-labelledby={`row-${i}`}>
            <div className="shelf-head">
              <h2 id={`row-${i}`}>Popular in {r.title}</h2>
              {r.categoryId && <Link to={`/search?categoryId=${encodeURIComponent(r.categoryId)}`} className="see-more">See more</Link>}
            </div>
            <ul className="tile-row">{r.hits.map((h, j) => <ProductCard key={h.catalogItemId} hit={h} priority={i === 0 && j < 4} />)}</ul>
          </section>
        ))
      )}
    </div>
  );
}
