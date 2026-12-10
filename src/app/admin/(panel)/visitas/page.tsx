import type { Metadata } from "next";
import type React from "react";
import Link from "next/link";

import { dailyCsv, getVisitReport, periodDays, VISIT_PERIODS, type VisitRow } from "@/domain/visit-stats";
import { requireCapabilityPage } from "@/lib/admin-guard";

export const metadata: Metadata = { title: "Visitas" };
export const dynamic = "force-dynamic";

const numero = new Intl.NumberFormat("es-PY");
const n = (value: number) => numero.format(value);

const typeLabels = { home: "Inicio", category: "Categorías", product: "Fichas de producto", search: "Búsqueda", other: "Otras páginas" } as const;
const sourceLabels: Record<string, string> = {
  google: "Google", bing: "Bing", facebook: "Facebook", instagram: "Instagram",
  whatsapp: "WhatsApp", tiktok: "TikTok", directo: "Directo o sin dato",
};
const deviceLabels: Record<string, string> = { movil: "Celular", escritorio: "Computadora" };
const sourceLabel = (key: string) => sourceLabels[key] ?? (key.startsWith("otro:") ? key.slice(5) : key);
const countryName = (code: string) => {
  if (code === "??") return "Sin dato";
  try { return new Intl.DisplayNames(["es"], { type: "region" }).of(code) ?? code; } catch { return code; }
};
const shortDay = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border p-4 sm:p-5">
      <h2 className="font-semibold">{title}</h2>
      {hint ? <p className="text-muted-foreground mt-1 text-sm">{hint}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** Ranked list with a proportional bar; numbers first so it reads on a phone. */
function Ranking({ rows, empty = "Todavía sin datos en este período." }: { rows: { label: React.ReactNode; value: number; extra?: string }[]; empty?: string }) {
  if (!rows.length) return <p className="text-muted-foreground text-sm">{empty}</p>;
  const max = Math.max(...rows.map((row) => row.value), 1);
  return (
    <ol className="space-y-2">
      {rows.map((row, index) => (
        <li key={index} className="text-sm">
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 break-words">{row.label}</span>
            <span className="shrink-0 font-semibold tabular-nums">{n(row.value)}{row.extra ? <span className="text-muted-foreground font-normal"> {row.extra}</span> : null}</span>
          </div>
          <div className="bg-muted mt-1 h-1.5 rounded-full" aria-hidden="true">
            <div className="bg-primary h-1.5 rounded-full" style={{ width: `${Math.max(2, (row.value / max) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ol>
  );
}

const withVisitors = (row: VisitRow) => (row.visitors ? `· ${n(row.visitors)} visitantes` : undefined);

export default async function AdminVisitsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireCapabilityPage("visitas");
  const query = await searchParams;
  const days = periodDays(Array.isArray(query.dias) ? query.dias[0] : query.dias);
  const report = await getVisitReport(days);

  const picker = (
    <nav aria-label="Período" className="flex gap-2">
      {VISIT_PERIODS.map((period) => (
        <Link
          key={period}
          href={`/admin/visitas?dias=${period}`}
          aria-current={period === days ? "page" : undefined}
          className={`rounded-full border px-3 py-1 text-sm ${period === days ? "bg-primary text-primary-foreground border-transparent" : ""}`}
        >
          {period} días
        </Link>
      ))}
    </nav>
  );

  if (!report.available) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold tracking-tight">Visitas</h1>
        <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          {report.reason === "missing"
            ? "El contador de visitas está listo, pero la base de datos todavía no tiene sus tablas (migración 0007). Cuando se aplique, las visitas empiezan a contarse desde ese momento."
            : report.reason === "runtime"
              ? "Las estadísticas de visitas sólo funcionan en la tienda publicada en Cloudflare."
              : "No se pudieron leer las estadísticas en este momento. Probá de nuevo en unos minutos."}
        </p>
      </div>
    );
  }

  const maxDay = Math.max(...report.daily.map((row) => row.views), 1);
  const csv = "data:text/csv;charset=utf-8," + encodeURIComponent(dailyCsv(report));
  const busiest = report.daily.reduce<{ day: string; views: number } | null>((best, row) => (row.views > (best?.views ?? 0) ? row : best), null);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight">Visitas</h1>
        {picker}
      </div>
      <p className="text-muted-foreground text-sm">
        Del {shortDay(report.from)} al {shortDay(report.to)} (hora de Paraguay). Contadas por la propia tienda, sin cookies ni servicios de terceros; no se cuentan robots ni el panel.
      </p>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ["Páginas vistas", n(report.totals.views)],
          ["Visitantes (suma de cada día)", n(report.totals.visitors)],
          ["Promedio por día", n(Math.round(report.totals.views / report.days))],
          ["Día con más vistas", busiest ? `${shortDay(busiest.day)} · ${n(busiest.views)}` : "—"],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl border p-4">
            <dt className="text-muted-foreground text-xs sm:text-sm">{label}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums sm:text-2xl">{value}</dd>
          </div>
        ))}
      </dl>

      <Section title="Vistas y visitantes por día" hint="Barra clara: páginas vistas. Barra oscura: visitantes distintos ese día.">
        <div
          role="img"
          aria-label={`Gráfico de ${report.days} días: ${n(report.totals.views)} vistas en total`}
          className="flex h-40 items-end gap-px"
        >
          {report.daily.map((row) => (
            <div key={row.day} className="relative flex h-full flex-1 items-end" title={`${shortDay(row.day)}: ${row.views} vistas, ${row.visitors} visitantes`}>
              <div className="bg-primary/30 w-full rounded-t-sm" style={{ height: `${(row.views / maxDay) * 100}%` }} />
              <div className="bg-primary absolute bottom-0 left-1/4 w-1/2 rounded-t-sm" style={{ height: `${(row.visitors / maxDay) * 100}%` }} />
            </div>
          ))}
        </div>
        <div className="text-muted-foreground mt-1 flex justify-between text-xs">
          <span>{shortDay(report.from)}</span>
          <span>{shortDay(report.to)}</span>
        </div>
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer underline">Ver la tabla por día</summary>
          <table className="mt-2 w-full text-left tabular-nums">
            <thead>
              <tr className="text-muted-foreground"><th className="py-1 font-normal">Día</th><th className="py-1 text-right font-normal">Vistas</th><th className="py-1 text-right font-normal">Visitantes</th></tr>
            </thead>
            <tbody>
              {[...report.daily].reverse().map((row) => (
                <tr key={row.day} className="border-t"><td className="py-1">{shortDay(row.day)}</td><td className="py-1 text-right">{n(row.views)}</td><td className="py-1 text-right">{n(row.visitors)}</td></tr>
              ))}
            </tbody>
          </table>
        </details>
        <a href={csv} download={`visitas-${report.from}-a-${report.to}.csv`} className="mt-3 inline-block text-sm underline">
          Descargar la tabla diaria (CSV)
        </a>
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="De dónde llegan" hint="Cómo entraron a la tienda: buscador, red social, WhatsApp o escribiendo la dirección.">
          <Ranking rows={report.sources.map((row) => ({ label: sourceLabel(row.key), value: row.views, extra: withVisitors(row) }))} />
        </Section>
        <Section title="Celular o computadora">
          <Ranking rows={report.devices.map((row) => ({ label: deviceLabels[row.key] ?? row.key, value: row.views, extra: withVisitors(row) }))} />
        </Section>
        <Section title="Los productos más vistos">
          <Ranking rows={report.products.map((row) => ({ label: <Link className="underline" href={`/producto/${row.slug}`}>{row.name}</Link>, value: row.views }))} />
        </Section>
        <Section title="Las categorías más vistas">
          <Ranking rows={report.categories.map((row) => ({ label: <Link className="underline" href={`/categoria/${row.slug}`}>{row.name}</Link>, value: row.views }))} />
        </Section>
        <Section title="Páginas donde entran desde Google" hint="La primera página que abrieron al llegar desde Google. Lo que escribieron en Google no se puede ver sin las herramientas de Google.">
          <Ranking rows={report.googleLandings.map((row) => ({ label: row.key, value: row.views }))} empty="Ninguna visita desde Google en este período." />
        </Section>
        <Section title="Tipo de página">
          <Ranking rows={report.types.filter((row) => row.views).map((row) => ({ label: typeLabels[row.type], value: row.views }))} />
        </Section>
        <Section title="Lo que buscan en la tienda" hint="Palabras escritas en el buscador de la tienda.">
          <Ranking rows={report.searches.map((row) => ({ label: row.key, value: row.views }))} empty="Nadie usó el buscador en este período." />
        </Section>
        <Section title="Búsquedas sin resultados" hint="Gente que buscó algo que la tienda no tiene (o lo escribió distinto).">
          <Ranking rows={report.emptySearches.map((row) => ({ label: row.key, value: row.views }))} empty="Ninguna búsqueda quedó vacía." />
        </Section>
        <Section title="Países">
          <Ranking rows={report.countries.map((row) => ({ label: countryName(row.key), value: row.views, extra: withVisitors(row) }))} />
        </Section>
        <Section title="Páginas más vistas">
          <Ranking rows={report.pages.map((row) => ({ label: row.path, value: row.views }))} />
        </Section>
      </div>

      <Section
        title="Sin ninguna vista en el período"
        hint={`${n(report.unseen.productsTotal)} productos visibles y ${n(report.unseen.categories.length)} categorías que nadie abrió.`}
      >
        {report.unseen.categories.length ? (
          <p className="text-sm">
            <span className="font-medium">Categorías: </span>
            {report.unseen.categories.map((row) => row.name).join(", ")}
          </p>
        ) : null}
        {report.unseen.products.length ? (
          <ul className="mt-2 columns-1 text-sm sm:columns-2">
            {report.unseen.products.map((row) => (
              <li key={row.slug}><Link className="underline" href={`/producto/${row.slug}`}>{row.name}</Link></li>
            ))}
          </ul>
        ) : <p className="text-muted-foreground text-sm">Todos los productos tuvieron al menos una vista.</p>}
        {report.unseen.productsTotal > report.unseen.products.length ? (
          <p className="text-muted-foreground mt-2 text-sm">Y {n(report.unseen.productsTotal - report.unseen.products.length)} más.</p>
        ) : null}
      </Section>

      <p className="text-muted-foreground text-xs">
        «Visitantes» se cuenta por día con una clave que cambia cada día y no se puede volver a una persona; la suma de varios días no es la cantidad de personas distintas. Lo que la gente escribió en Google y la posición de la tienda en Google sólo se ven en las herramientas de Google.
      </p>
    </div>
  );
}
