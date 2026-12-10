/**
 * Estadísticas de visitas propias (`/admin/visitas`).
 *
 * Sólo existen en el runtime Workers + D1 de productos.com.py: el build D1
 * reemplaza este módulo por `workers/d1/visit-stats.ts`
 * (`workers/d1/build-plugin.mjs`). En el build MySQL del template no hay
 * contador, y la página lo dice en vez de fallar.
 */
export type VisitRow = { key: string; views: number; visitors: number };
export type VisitReport =
  | { available: false; reason: "missing" | "error" | "runtime"; days: number; from?: string; to?: string }
  | {
      available: true;
      days: number;
      from: string;
      to: string;
      daily: { day: string; views: number; visitors: number }[];
      totals: { views: number; visitors: number };
      types: { type: "home" | "category" | "product" | "search" | "other"; views: number }[];
      pages: { path: string; views: number }[];
      products: { slug: string; name: string; views: number }[];
      categories: { slug: string; name: string; views: number }[];
      sources: VisitRow[];
      googleLandings: VisitRow[];
      devices: VisitRow[];
      countries: VisitRow[];
      searches: VisitRow[];
      emptySearches: VisitRow[];
      unseen: { products: { slug: string; name: string }[]; productsTotal: number; categories: { slug: string; name: string }[] };
    };

export const VISIT_PERIODS = [7, 30, 90] as const;

export function periodDays(value: unknown): number {
  const days = Number(value);
  return (VISIT_PERIODS as readonly number[]).includes(days) ? days : 30;
}

export async function getVisitReport(days: number): Promise<VisitReport> {
  return { available: false, reason: "runtime", days };
}

export function dailyCsv(report: VisitReport): string {
  return "dia,vistas,visitantes\n" + (report.available ? report.daily.map((row) => `${row.day},${row.views},${row.visitors}`).join("\n") + "\n" : "");
}
