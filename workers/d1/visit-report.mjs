// Admin reads for /admin/visitas. Pure functions over a D1 binding so the
// SQLite tests exercise the same SQL. Reads only aggregates; never visitor keys.
import { publishedCatalogProduct } from "./catalog-publication.mjs";
import { shiftDay } from "./visit-collect.mjs";

export const VISIT_PERIODS = [7, 30, 90];
const dims = ["source", "google_landing", "device", "country", "search", "search_empty"];

export function periodDays(value) {
  const days = Number(value);
  return VISIT_PERIODS.includes(days) ? days : 30;
}

const missingTable = error => /no such table/i.test(String(error?.message ?? error));

export function pageType(path) {
  if (path === "/") return "home";
  if (path === "/buscar") return "search";
  if (path.startsWith("/producto/")) return "product";
  if (path.startsWith("/categoria/")) return "category";
  return "other";
}

export async function visitReport(db, days, today) {
  const to = today, from = shiftDay(today, -(days - 1));
  let results;
  try {
    results = await db.batch([
      db.prepare("SELECT day, views, visitors FROM visit_counts WHERE dim = 'total' AND day BETWEEN ? AND ? ORDER BY day").bind(from, to),
      db.prepare("SELECT key, SUM(views) AS views FROM visit_counts WHERE dim = 'page' AND day BETWEEN ? AND ? GROUP BY key ORDER BY views DESC, key").bind(from, to),
      db.prepare(`SELECT dim, key, SUM(views) AS views, SUM(visitors) AS visitors FROM visit_counts WHERE dim IN (${dims.map(() => "?").join(", ")}) AND day BETWEEN ? AND ? GROUP BY dim, key ORDER BY views DESC, key`).bind(...dims, from, to),
      db.prepare(`SELECT p.slug, p.name FROM products p JOIN categories c ON c.id = p.category_id WHERE ${publishedCatalogProduct} ORDER BY p.name`),
      db.prepare("SELECT slug, name FROM categories WHERE is_active = 1 ORDER BY position, name"),
    ]);
  } catch (error) {
    return { available: false, reason: missingTable(error) ? "missing" : "error", days, from, to };
  }
  const [totalRows, pageRows, dimRows, productRows, categoryRows] = results.map(result => result.results ?? []);

  const byDay = new Map(totalRows.map(row => [row.day, row]));
  const daily = [];
  for (let day = from; day <= to; day = shiftDay(day, 1)) {
    const row = byDay.get(day);
    daily.push({ day, views: Number(row?.views ?? 0), visitors: Number(row?.visitors ?? 0) });
  }
  const totals = daily.reduce((sum, row) => ({ views: sum.views + row.views, visitors: sum.visitors + row.visitors }), { views: 0, visitors: 0 });

  const pages = pageRows.map(row => ({ path: String(row.key), views: Number(row.views) }));
  const types = {};
  for (const page of pages) types[pageType(page.path)] = (types[pageType(page.path)] ?? 0) + page.views;

  const productNames = new Map(productRows.map(row => [row.slug, row.name]));
  const categoryNames = new Map(categoryRows.map(row => [row.slug, row.name]));
  const viewed = new Set(pages.map(page => page.path));
  const named = (prefix, names) => pages.filter(page => page.path.startsWith(prefix)).map(page => {
    const slug = page.path.slice(prefix.length);
    return { slug, name: names.get(slug) ?? slug, views: page.views };
  });

  const group = dim => dimRows.filter(row => row.dim === dim).map(row => ({ key: String(row.key), views: Number(row.views), visitors: Number(row.visitors) }));
  const unseenProducts = productRows.filter(row => !viewed.has("/producto/" + row.slug)).map(row => ({ slug: row.slug, name: row.name }));
  const unseenCategories = categoryRows.filter(row => !viewed.has("/categoria/" + row.slug)).map(row => ({ slug: row.slug, name: row.name }));

  return {
    available: true, days, from, to, daily, totals,
    types: ["home", "category", "product", "search", "other"].map(type => ({ type, views: types[type] ?? 0 })),
    pages: pages.slice(0, 20),
    products: named("/producto/", productNames).slice(0, 15),
    categories: named("/categoria/", categoryNames).slice(0, 15),
    sources: group("source"),
    googleLandings: group("google_landing").slice(0, 15),
    devices: group("device"),
    countries: group("country").slice(0, 15),
    searches: group("search").slice(0, 20),
    emptySearches: group("search_empty").slice(0, 20),
    unseen: { products: unseenProducts.slice(0, 40), productsTotal: unseenProducts.length, categories: unseenCategories },
  };
}

export function dailyCsv(report) {
  const lines = ["dia,vistas,visitantes"];
  for (const row of report.daily ?? []) lines.push(`${row.day},${row.views},${row.visitors}`);
  return lines.join("\n") + "\n";
}
