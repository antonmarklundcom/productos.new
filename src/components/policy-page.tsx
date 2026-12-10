import type { Metadata } from "next";
import type React from "react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ProductDescription } from "@/components/product-description";
import { PAGINAS_DEFAULT } from "@/config/paginas-default";
import { getStoreSettings } from "@/domain/store-settings";
import type { PaginaSlug } from "@/domain/store-settings-schema";
import { markdownToText } from "@/lib/markdown";
import { paginaEfectiva, valoresDePlaceholders } from "@/lib/paginas";
import { reemplazarPlaceholders } from "@/lib/placeholders";
import { siteOrigin } from "@/lib/site-url";

/**
 * Una página de políticas (`/envios`, `/devoluciones`,
 * `/preguntas-frecuentes`, `/terminos`, `/privacidad`).
 *
 * El texto lo edita el dueño en `/admin/ajustes`; sin editar, sale el de
 * `src/config/paginas-default.ts`. Apagada desde el panel, es un 404 de
 * verdad (y sale del pie y del sitemap).
 *
 * El markdown pasa por `ProductDescription` → `renderMarkdown`, el mismo
 * camino seguro de las descripciones de producto: el dueño escribe texto,
 * nunca HTML.
 *
 * Es piel: cada tienda puede rediseñar esta página sin tocar nada más.
 */
/** `extra`: texto fijo del runtime (p. ej. el contador de visitas de Workers), después del editable. */
export async function PolicyPage({ slug, extra }: { slug: PaginaSlug; extra?: React.ReactNode }) {
  const pagina = paginaEfectiva(await getStoreSettings(), slug);
  // Unpublished merchant copy stays private. The initial preparation page
  // contains only the honest, store-specific defaults, never disabled custom copy.
  if (!pagina.activo && !pagina.cuerpoPorDefecto) notFound();

  const valores = await valoresDePlaceholders();
  const cuerpo = reemplazarPlaceholders(
    pagina.activo ? pagina.cuerpo : PAGINAS_DEFAULT[slug].cuerpo,
    valores
  );

  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8">
      <p className="eyebrow text-muted-foreground">Información para vos</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight">
        {pagina.activo ? pagina.titulo : PAGINAS_DEFAULT[slug].titulo}
      </h1>
      <ProductDescription
        markdown={cuerpo}
        className="mt-6 text-sm leading-relaxed"
      />
      {extra}
      <Link href="/contacto" className="mt-6 inline-block text-sm underline underline-offset-4">
        Contacto
      </Link>
    </main>
  );
}

/** El `<title>`, la descripción y el canonical de una página de políticas. */
export async function policyMetadata(slug: PaginaSlug): Promise<Metadata> {
  const pagina = paginaEfectiva(await getStoreSettings(), slug);
  if (!pagina.activo && !pagina.cuerpoPorDefecto) return {};

  const publica = pagina.activo ? pagina : PAGINAS_DEFAULT[slug];
  const valores = await valoresDePlaceholders();
  const description = markdownToText(
    reemplazarPlaceholders(publica.cuerpo, valores)
  ).slice(0, 160);
  const origin = siteOrigin();

  return {
    title: publica.titulo,
    description,
    ...(origin
      ? { alternates: { canonical: new URL(`/${slug}`, origin).toString() } }
      : {}),
  };
}
