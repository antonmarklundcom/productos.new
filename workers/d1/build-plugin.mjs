import path from "node:path";
import ts from "typescript";
const normalize=(value)=>value.replaceAll("\\", "/").replace(/\.(?:mjs|ts|tsx)$/, "");
/** Critical source adapters must fail closed when template source changes. */
export function replaceRequired(source, find, replacement, label, expected = 1) {
  const matches = typeof find === "string" ? source.split(find).length - 1 :
    [...source.matchAll(new RegExp(find.source, find.flags.includes("g") ? find.flags : find.flags + "g"))].length;
  if (matches !== expected) throw new Error("D1 source drift [" + label + "]: expected " + expected + " match(es), found " + matches);
  return typeof find === "string" && expected > 1 ? source.split(find).join(replacement) : source.replace(find, replacement);
}
const allowedActions={
  "admin-auth":new Set(["loginAdmin","logoutAdmin"]),
  "admin-export":new Set(["exportProductsCsv"]),
  "admin-products":new Set(["saveProduct","saveProductVariant","saveVariantSupplierCost","previewCatalogImport","applyCatalogImport","uploadProductImage","removeProductImage"]),
  "admin-ajustes":new Set(["guardarAjustes","restaurarAjustes","quitarImagenPortada","quitarImagenMarca"]),
  "admin-categories":new Set(["crearCategoria","editarCategoria","cambiarEstadoCategoria","moverCategoria"]),
};
export function d1StagingPlugin(root) {
  const replacements=new Map([
    ["src/db/index","workers/d1/database.ts"],
    ["src/db/schema","workers/d1/schema.ts"],
    ["src/domain/supplier-costs","workers/d1/supplier-costs.ts"],
    ["src/domain/admin-categories","workers/d1/admin-categories.ts"],
    ["src/domain/catalog-import-plan","workers/d1/catalog-import-plan.ts"],
    ["src/domain/store-settings","workers/d1/store-settings.ts"],
    ["src/domain/visit-stats","workers/d1/visit-stats.ts"],
  ].map(([from,to])=>[normalize(path.resolve(root,from)),path.resolve(root,to)]));
  return {name:"isolated-d1-catalog-pilot",enforce:"pre",
    resolveId(source,importer) {
      const candidate=source.startsWith("@/")?path.resolve(root,"src",source.slice(2)):source.startsWith(".")&&importer?path.resolve(path.dirname(importer.split("?")[0]),source):path.isAbsolute(source)?source:undefined;
      if(!candidate)return;
      const normalized=normalize(candidate);
      return replacements.get(normalized) || (normalized===normalize(path.resolve(root,"src/db"))?path.resolve(root,"workers/d1/database.ts"):undefined);
    },
    transform(original,id) {
      const file=id.split("?")[0].replaceAll("\\","/");
      if(!file.startsWith(root.replaceAll("\\","/")+"/src/"))return;
      if(file.endsWith("/admin/(panel)/page.tsx"))return {code: `export const dynamic = "force-dynamic"; export { default } from ${JSON.stringify(path.resolve(root,"workers/d1/admin-summary.tsx").replaceAll("\\","/"))};`,map:null};
      let code=original;
      // Vite's earlier @ alias resolver can consume importer-specific aliases.
      // Rewrite only reviewed public import sites before resolution instead.
      const publicModule=JSON.stringify(path.resolve(root,"workers/d1/public-catalog.ts").replaceAll("\\","/"));
      const publicPage=["/app/page.tsx","/app/producto/[slug]/page.tsx","/app/categoria/[slug]/page.tsx","/app/buscar/page.tsx","/app/sitemap.ts"].some(suffix=>file.endsWith(suffix));
      if(publicPage)code=replaceRequired(code,/(["'])@\/db\/queries\1/g,publicModule,"public reader import");
      if(file.endsWith("/app/producto/[slug]/page.tsx"))code=replaceRequired(code,/(["'])@\/domain\/reviews\1/g,publicModule,"public review import");
      code=code.replace(/(["'])@\/components\/store-categories\1/g,publicModule);
      code=code.replace(/(["'])\.\/supplier-costs\1/g, JSON.stringify(path.resolve(root,"workers/d1/supplier-costs.ts").replaceAll("\\","/")));
      code=code.replace(/(["'])\.\/store-settings\1/g, JSON.stringify(path.resolve(root,"workers/d1/store-settings.ts").replaceAll("\\","/")));
      // Exact, reviewed clock translation in modules used by this pilot. No
      // runtime SQL rewriting or MySQL session-state emulation.
      if(file.endsWith("/domain/stock.ts")||file.endsWith("/lib/auth.ts"))code=replaceRequired(code,"sql`NOW()`","sql`CURRENT_TIMESTAMP`","SQL UTC clock",file.endsWith("/domain/stock.ts")?3:1);
      if(file.endsWith("/db/queries.ts"))code=replaceRequired(replaceRequired(code,"<=>","IS","null-safe SQL comparisons",3),'sql`MATCH(${products.name}, ${products.description}) AGAINST (${booleanTerm} IN BOOLEAN MODE)`','sql`(${products.name} LIKE ${"%"+cleaned+"%"} OR ${products.description} LIKE ${"%"+cleaned+"%"})`',"retained SQL search adaptation",3);
      if(file.endsWith("/instrumentation.ts")){
        code=code.replace("error: safeError(error).message,", 'error: safeError(error).message, stack: safeError(error).stack, stagingErrorClass: ["SESSION_SECRET", "cookie", "searchParams", "useTransition", "server reference", "action", "request scope"].filter((token)=>String((error as Error)?.message).includes(token)),');
      }
      if(file.endsWith("/lib/session.ts")){
        code='import { getD1SessionSecret } from "../../workers/d1/database";\n'+replaceRequired(code,"process.env.SESSION_SECRET","getD1SessionSecret()","session secret binding");
        // iron-session probes typeof cookieStore.set; vinext read-only stores
        // throw on property access. Defer that access until an actual write,
        // retaining the framework's server-action-only mutation protection.
        code=replaceRequired(code,"getIronSession<AdminSession>(cookieStore, sessionOptions())", "getIronSession<AdminSession>({ get: (name: string) => cookieStore.get(name), getAll: () => cookieStore.getAll(), set: (...args: Parameters<typeof cookieStore.set>) => cookieStore.set(...args) }, sessionOptions())","session cookie adapter");
      }
      if(file.endsWith("/domain/admin-dashboard.ts")){
        // Raw SQL Date parameters have no column encoder by default. Keep the
        // existing Paraguay day boundaries, but bind through the UTC D1 column.
        const raw='const inDay = sql`${orders.createdAt} >= ${start} AND ${orders.createdAt} < ${end}`;';
        const encoded='const inDay = sql`${orders.createdAt} >= ${sql.param(start, orders.createdAt)} AND ${orders.createdAt} < ${sql.param(end, orders.createdAt)}`;';
        if(!code.includes(raw))throw new Error('D1 dashboard date binding source drift');
        code=code.replace(raw,encoded);
      }
      if(file.endsWith("/admin/(panel)/ajustes/page.tsx"))code=replaceRequired(code,"cloudinaryConfigured()", "false","native settings media capability",2);
      if(file.endsWith("/proxy.ts")) {
        // The owner uses existing automatic Cloudflare RUM injection. Cloudflare
        // supplies the CSP nonce on dynamic pages; public nonce-free pages need
        // its exact script host and beacon connection host, without changing admin.
        for(const [from,to] of [
          ['  const scriptHosts = [', '  const scriptHosts = [\n    ...(!isAdmin ? [" https://static.cloudflareinsights.com"] : []),'],
          ['  const connectHosts = [', '  const connectHosts = [\n    ...(!isAdmin ? [" https://cloudflareinsights.com"] : []),'],
        ]) {
          if(!code.includes(from)) throw new Error("D1 Web Analytics CSP source drift");
          code=code.replace(from,to);
        }
        const routes = 'export const RUTAS_CACHEADAS = ["/", "/categoria"] as const;';
        const end = '  return withSecurityHeaders(response, nonce, isAdmin, reqId);';
        if (!code.includes(routes) || !code.includes(end)) throw new Error("D1 public cache middleware source drift");
        code = 'import { catalogRendererCacheControl } from ' + JSON.stringify(path.resolve(root,"workers/d1/public-response.mjs").replaceAll("\\","/")) + ';\n' + code;
        code = code.replace(routes, 'export const RUTAS_CACHEADAS = ["/", "/categoria", "/producto"] as const;');
        const cached = '  const cacheada = esRutaCacheada(request.nextUrl.pathname);';
        if (!code.includes(cached)) throw new Error("D1 public cache nonce source drift");
        code = code.replace(cached, '  const cacheada = esRutaCacheada(request.nextUrl.pathname) && (!request.nextUrl.pathname.startsWith("/producto/") || Boolean(catalogRendererCacheControl(request)));');
        code = code.replace(end, `  const publicPolicy = !nonce && catalogRendererCacheControl(request);
  if (publicPolicy) response.headers.set("Cache-Control", publicPolicy);
${end}`);
      }
      if(file.endsWith("/app/page.tsx")) {
        code=replaceRequired(code,"Consultá la información de tu pedido.","Consultá tus dudas por WhatsApp.","enquiry homepage copy");
        code=replaceRequired(code,"getCatalog({ featured: true, limit: 4 }).catch(() => [])","getFeaturedProducts(4).catch(() => [])","native featured ordering");
        const repeated = `    Promise.all(
      CATEGORIAS_INICIALES.map((category) =>
        getCategoryProducts({
          categorySlug: category.slug,
          sort: "nuevos",
          perPage: 1,
        }).catch(() => null)
      )
    ),`;
        if (!code.includes(repeated)) throw new Error("D1 homepage category query source drift");
        code = 'import { getLatestCategoryProducts, getFeaturedProducts } from ' + JSON.stringify(path.resolve(root,"workers/d1/public-catalog.ts").replaceAll("\\","/")) + ';\n' + code;
        code = code.replace(repeated, '    getLatestCategoryProducts(CATEGORIAS_INICIALES.map(category => category.slug)).catch(() => []),');
        code = replaceRequired(code,'  getCategoryProducts,\n', '', 'homepage native category import');
      }
      // The @ alias resolves before resolveId sees it: point the page at the D1 reader explicitly.
      if(file.endsWith("/admin/(panel)/visitas/page.tsx"))code=replaceRequired(code,/(["'])@\/domain\/visit-stats\1/g,JSON.stringify(path.resolve(root,"workers/d1/visit-stats.ts").replaceAll("\\","/")),"native visit statistics reader");
      if(file.endsWith("/app/privacidad/page.tsx"))code=replaceRequired(code,'<PolicyPage slug="privacidad" />','<PolicyPage slug="privacidad" extra={<p className="mt-6 text-sm leading-relaxed">Contamos las visitas nosotros mismos, sin cookies ni servicios de terceros: guardamos sólo totales por día (qué páginas se vieron, desde qué sitio llegaron, el país, si fue celular o computadora y qué se buscó en la tienda) y, para no contar dos veces a la misma persona, una clave que cambia cada día, no guarda tu dirección IP y se borra al día siguiente.</p>} />',"privacy visit counting sentence");
      if(file.endsWith("/admin/login/page.tsx"))code=replaceRequired(code,"<LoginForm next={next} />", "<LoginForm next={next} passwordRecoveryAvailable />","native recovery entry");
      if(file.endsWith("/lib/admin-guard.ts")){
        const fallback='redirect("/admin/pedidos")';
        if(!code.includes(fallback))throw new Error("D1 admin capability fallback source drift");
        code=code.replace(fallback, 'redirect("/admin/estado?seccion=pedidos")');
      }
      if(file.endsWith("/actions/admin-auth.ts")){
        code=replaceRequired(code,'from "@/lib/rate-limit"','from "../../../workers/d1/login-limit"',"login limiter import");
        code=replaceRequired(code,"= rateLimit(","= await rateLimit(","IP limiter await");
        code=replaceRequired(code,"? rateLimit(","? await rateLimit(","email limiter short circuit await");
        code=replaceRequired(code,/^(\s*)resetRateLimitKey\(/gm,"$1await resetRateLimitKey(","limiter reset awaits",2);
      }
      if(file.endsWith("/actions/admin-products.ts")){
        const start=code.indexOf("    await db.transaction(async (tx) => {");
        const end=code.indexOf("    revalidatePath(\"/admin/productos\");",start);
        if(start<0||end<0)throw new Error("D1 supplier action patch requires review");
        code=code.slice(0,start)+`    await saveD1SupplierOffer(productId, variantId, offerId, { ...offer, productUrl, supplierUrl, checkedAt: checkedAt ? new Date(checkedAt) : null }, expectedRevision);\n`+code.slice(end);
        code=replaceRequired(code,'  writeSupplierOffer,','  saveD1SupplierOffer,','native supplier writer');
      }
      if(file.endsWith("/admin/(panel)/layout.tsx")){
        // Preserve the full role-authorised navigation. Unported sections lead to
        // an authenticated availability screen, never an unsafe legacy form.
        const navHref='href: item.id === "resumen" ? "/admin" : `/admin/${item.id}`,';
        if(!code.includes(navHref))throw new Error('D1 admin navigation source drift');
        code=code.replace(navHref,`href: ["resumen","productos","categorias","ajustes","visitas"].includes(item.id) ? (item.id === "resumen" ? "/admin" : \`/admin/\${item.id}\`) : \`/admin/estado?seccion=\${item.id}\`,
      ...(!["resumen","productos","categorias","ajustes","visitas"].includes(item.id) ? { availabilityLabel: "Pendiente" } : {}),`);
        code=code.replace("        {children}",'<p role="status" className="mb-5 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">Catálogo de consultas: productos, categorías, proveedores y ajustes están disponibles. Las secciones marcadas «Pendiente» explican lo que falta para habilitarlas.</p>\n        {children}');
      }
      if(file.endsWith("/components/admin/product-images.tsx")){
        code=replaceRequired(code,/^(\s*["']use client["'];)/,'$1\nimport { prepareR2ImageForm } from "@/lib/prepare-r2-images";',"image client directive");
        code=replaceRequired(code,'            const result = await uploadProductImage(data);','            await prepareR2ImageForm(data, prepareOptions); if (prepareOptions.signal.aborted) return;\n            const result = await uploadProductImage(data);',"image preparation handoff");
      }
      if(file.endsWith("/components/admin/catalog-import.tsx")){
        code=replaceRequired(code,'    if (!file) {','    if(file && file.size>800*1024){toast.error("Dividí la planilla en archivos de hasta 800 KB y 500 productos.");return null;}\n    if (!file) {',"catalog file bound");
        code=replaceRequired(code,'      const result = await applyCatalogImport(formData);', `      const sendBatch = async (): Promise<Awaited<ReturnType<typeof applyCatalogImport>> & {nextOffset?:number|null}> => {
        try { return await applyCatalogImport(formData); }
        catch { return {ok:false,errores:["Se interrumpió la conexión. Volvé a elegir el mismo archivo y opciones para continuar: los recibos guardados evitan repetir los lotes confirmados."]}; }
      };
      let result = await sendBatch();
      let saved=0, variants=0, photos=0;
      while(result.ok && result.nextOffset != null){saved=result.nextOffset;variants+=result.variantesEscritas;photos+=result.fotosSubidas;
        formData.set("batchOffset",String(saved));toast.message(\`Importados \${saved} productos; guardando el siguiente lote…\`);
        result=await sendBatch();}
      if(result.ok){result.variantesEscritas+=variants;result.fotosSubidas+=photos;}
      if(!result.ok && saved)result.errores.unshift(\`Se confirmó el guardado de \${saved} productos. Volvé a intentar con el mismo archivo y opciones para continuar desde los recibos confirmados.\`);`,"catalog batch handoff");
      }
      if(file.endsWith("/actions/admin-products.ts"))code=replaceRequired(code,'if (file.size > MAX_CATALOG_FILE_BYTES)', 'if (file.size > 800 * 1024)','native catalog file bound');
      if(file.endsWith("/actions/admin-products.ts"))code=replaceRequired(code,/^(\s*["']use server["'];)/,'$1\nimport { applyD1CatalogImport, publishD1CatalogImport, bulkSetD1ProductsActive, bulkMoveD1ProductsCategory, duplicateD1Product, uploadD1ProductImage, removeD1ProductImage, saveD1Product, saveD1ProductVariant, editD1ProductImage, reorderD1ProductImages, restoreD1ProductImage, listD1RemovedProductImages } from '+JSON.stringify(path.resolve(root,"workers/d1/catalog-actions.ts").replaceAll("\\","/"))+';','native product action imports');
      if(file.endsWith("/actions/admin-categories.ts"))code=replaceRequired(code,/^(\s*["']use server["'];)/,'$1\nimport { uploadD1CategoryImage } from '+JSON.stringify(path.resolve(root,"workers/d1/category-image.ts").replaceAll("\\","/"))+';','native category image import');
      // An action ID can be posted to a different page. Route filtering alone
      // is insufficient: deny unported actions at their implementation boundary.
      if(file.endsWith("/app/layout.tsx")) {
        const header="          <SiteHeader />";
        if(!code.includes(header))throw new Error("D1 navigation progress layout source drift");
        code='import { Suspense as NavigationSuspense } from "react";\nimport { NavigationProgress } from '+JSON.stringify(path.resolve(root,"workers/d1/navigation-progress.tsx").replaceAll("\\","/"))+';\nimport { VisitBeacon } from '+JSON.stringify(path.resolve(root,"workers/d1/visit-beacon.tsx").replaceAll("\\","/"))+';\n'+code;
        // First-party page counting, inside StorefrontOnly: never on /admin.
        code=code.replace(header,'          <NavigationSuspense fallback={null}><NavigationProgress /></NavigationSuspense>\n          <NavigationSuspense fallback={null}><VisitBeacon /></NavigationSuspense>\n'+header);
      }
      if(file.endsWith("/components/search-box.tsx")||file.endsWith("/components/catalog-filters.tsx")) {
        code=code.replace(/^(\s*["']use client["'];)/,'$1\nimport { navigateWithProgress } from '+JSON.stringify(path.resolve(root,"workers/d1/navigation-progress.tsx").replaceAll("\\","/"))+';');
        code=code.replaceAll("router.push(","navigateWithProgress(router, ");
      }
      const moduleIsServer=/^[\s]*["']use server["']/.test(code);
      const ast=ts.createSourceFile(file,code,ts.ScriptTarget.Latest,true,file.endsWith(".tsx")?ts.ScriptKind.TSX:ts.ScriptKind.TS);
      const edits=[];
      const nativeActions=file.endsWith("/actions/admin-products.ts")?{saveProduct:"saveD1Product(input)",saveProductVariant:"saveD1ProductVariant(input)",applyCatalogImport:"applyD1CatalogImport(formData)",publishCatalogImport:"publishD1CatalogImport(input)",bulkSetProductsActive:"bulkSetD1ProductsActive(input)",bulkMoveProductsCategory:"bulkMoveD1ProductsCategory(input)",duplicateProductAction:"duplicateD1Product(input)",uploadProductImage:"uploadD1ProductImage(formData)",removeProductImage:"removeD1ProductImage(input)",editProductImage:"editD1ProductImage(_input)",reorderProductImages:"reorderD1ProductImages(_input)",restoreProductImage:"restoreD1ProductImage(_input)",listRemovedProductImages:"listD1RemovedProductImages(_input)"}:file.endsWith("/actions/admin-categories.ts")?{uploadCategoryImage:"uploadD1CategoryImage(formData)"}:{};
      const nativeReplaced=new Set();
      // Public catalogue links must not issue uncached D1-backed flight renders
      // for destinations a visitor never opens. Normal Next builds retain defaults.
      const publicLinks = !/\/(?:admin|pedido|cuenta|actions)\//.test(file) && /import Link from ["']next\/link["']/.test(code);
      function walk(node){
        if(publicLinks && (ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node)) && node.tagName.getText(ast)==="Link" && !node.attributes.properties.some(attribute=>ts.isJsxAttribute(attribute)&&attribute.name.getText(ast)==="prefetch"))
          edits.push({at:node.tagName.end,text:" prefetch={false}"});
        const isFunction=ts.isFunctionDeclaration(node)||ts.isArrowFunction(node)||ts.isFunctionExpression(node);
        if(isFunction&&node.body&&ts.isBlock(node.body)){
          const exported=ts.isFunctionDeclaration(node)&&node.modifiers?.some((m)=>m.kind===ts.SyntaxKind.ExportKeyword);
          const inline=node.body.statements.some((statement)=>ts.isExpressionStatement(statement)&&ts.isStringLiteral(statement.expression)&&statement.expression.text==="use server");
          if((moduleIsServer&&exported)||inline){
            const name=node.name?.getText(ast);
            const actionModule=path.basename(file,".ts");
            if(nativeActions[name]){nativeReplaced.add(name);edits.push({at:node.body.getStart(ast)+1,end:node.body.end-1,text:"\nreturn "+nativeActions[name]+";\n"});return;}
            if(!allowedActions[actionModule]?.has(name))edits.push({at:node.body.getStart(ast)+1,text:'\nthrow new Error("Esta función todavía no está habilitada en la prueba D1.");\n'});
          }
        }
        ts.forEachChild(node,walk);
      }
      walk(ast);
      if(file.endsWith("/actions/admin-products.ts")||file.endsWith("/actions/admin-categories.ts"))
        for(const name of Object.keys(nativeActions))
          if(!nativeReplaced.has(name))throw new Error("D1 source drift [native action routing]: missing " + name);
      if(publicLinks) {
        const replacement='import { CatalogLink as Link } from '+JSON.stringify(path.resolve(root,"workers/d1/navigation-progress.tsx").replaceAll("\\","/"))+';';
        const match=/import Link from ["']next\/link["'];?/.exec(code);
        edits.push({at:match.index,end:match.index+match[0].length,text:replacement});
      }
      for(const edit of edits.sort((a,b)=>b.at-a.at))code=code.slice(0,edit.at)+edit.text+code.slice(edit.end??edit.at);
      return code===original?undefined:{code,map:null};
    },
  };
}
