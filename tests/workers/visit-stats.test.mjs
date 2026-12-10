import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import {
  VISIT_ENDPOINT, DAY_LIMIT, MINUTE_LIMIT, handleVisitBeacon, parseVisit, recordVisit, pruneVisitData, resetVisitState,
  classifyReferrer, classifyPath, isBotUserAgent, paraguayDay, searchTermFor,
} from "../../workers/d1/visit-collect.mjs";
import { visitReport, dailyCsv, periodDays } from "../../workers/d1/visit-report.mjs";
import { d1StagingRoute } from "../../workers/d1/policy.mjs";

const origin = "https://productos.example";
const browser = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const desktop = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const noon = new Date("2026-12-08T15:00:00Z"); // 12:00 in Asunción

function database({ migrations = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  if (migrations) for (const name of readdirSync("workers/d1/migrations").filter(n => n.endsWith(".sql")).sort())
    sqlite.exec(readFileSync("workers/d1/migrations/" + name, "utf8"));
  const statement = (sql, args = []) => ({
    sql, args,
    bind: (...values) => statement(sql, values),
    first: async () => sqlite.prepare(sql).get(...args),
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    run: async () => sqlite.prepare(sql).run(...args),
  });
  const db = {
    prepare: sql => statement(sql),
    batch: async statements => {
      sqlite.exec("BEGIN");
      try {
        const out = statements.map(s => ({ success: true, results: /^\s*(SELECT|INSERT[\s\S]*RETURNING)/i.test(s.sql) ? sqlite.prepare(s.sql).all(...s.args) : (sqlite.prepare(s.sql).run(...s.args), []) }));
        sqlite.exec("COMMIT");
        return out;
      } catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    },
  };
  return { sqlite, db };
}

function seedCatalog(sqlite) {
  sqlite.exec(`INSERT INTO categories(id, slug, name) VALUES (1, 'hogar', 'Hogar'), (2, 'cocina', 'Cocina');
    INSERT INTO products(id, slug, name, category_id, published_at, sale_mode) VALUES
      (1, 'termo', 'Termo', 1, '2026-01-01', 'showcase'), (2, 'mate', 'Mate', 1, '2026-01-01', 'showcase'), (3, 'olla', 'Olla', 2, '2026-01-01', 'showcase');`);
}

function beacon(body, { headers = {}, ua = browser, ip = "203.0.113.7", country = "PY" } = {}) {
  const request = new Request(origin + VISIT_ENDPOINT, {
    method: "POST",
    headers: { origin, "sec-fetch-site": "same-origin", "content-type": "application/json", "user-agent": ua, "cf-connecting-ip": ip, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  Object.defineProperty(request, "cf", { value: { country } });
  return request;
}

const counts = (sqlite, dim) => sqlite.prepare("SELECT key, views, visitors FROM visit_counts WHERE dim = ? ORDER BY key").all(dim).map(row => ({ ...row }));

test("rejects other origins, wrong methods and malformed bodies without touching the database", async () => {
  const db = { prepare() { assert.fail("database touched"); }, batch() { assert.fail("database touched"); } };
  const env = { DB: db };
  assert.equal(await handleVisitBeacon(new Request(origin + "/"), env), null);
  assert.equal((await handleVisitBeacon(new Request(origin + VISIT_ENDPOINT), env)).status, 405);
  assert.equal((await handleVisitBeacon(beacon({ p: "/" }, { headers: { origin: "https://evil.example" } }), env)).status, 403);
  assert.equal((await handleVisitBeacon(beacon({ p: "/" }, { headers: { "sec-fetch-site": "cross-site" } }), env)).status, 403);
  assert.equal((await handleVisitBeacon(beacon({ p: "/" }, { headers: { "content-type": "text/plain" } }), env)).status, 415);
  assert.equal((await handleVisitBeacon(beacon({ p: "/", email: "a@b.example" }), env)).status, 400);
  assert.equal((await handleVisitBeacon(beacon({ p: "/", r: "evil host/" }), env)).status, 400);
  assert.equal((await handleVisitBeacon(beacon({ p: "/" + "x".repeat(600) }), env)).status, 400);
  assert.equal((await handleVisitBeacon(beacon("not json"), env)).status, 400);
  // Valid but ignored: admin and unknown paths, bots.
  for (const p of ["/admin", "/admin/visitas", "/checkout", "/api/health"]) assert.equal((await parseVisit(beacon({ p }))).ignored, "path");
  const response = await handleVisitBeacon(beacon({ p: "/" }, { ua: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" }), env);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});

test("bot filter and classifiers", () => {
  for (const ua of ["", "curl/8.5.0", "Mozilla/5.0 (compatible; bingbot/2.0)", "facebookexternalhit/1.1", "WhatsApp/2.23.20.0", "Mozilla/5.0 HeadlessChrome/120", "python-requests/2.31", "Mozilla/5.0 (compatible; AhrefsBot/7.0)", "Mozilla/5.0 Chrome-Lighthouse"]) assert.ok(isBotUserAgent(ua), ua);
  for (const ua of [browser, desktop, "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 [FBAN/FBIOS] Instagram 300.0"]) assert.equal(isBotUserAgent(ua), false, ua);
  assert.equal(classifyReferrer("", "productos.com.py"), "directo");
  assert.equal(classifyReferrer("www.productos.com.py", "productos.com.py"), "internal");
  assert.equal(classifyReferrer("www.google.com.py", "productos.com.py"), "google");
  assert.equal(classifyReferrer("com.google.android.googlequicksearchbox", "productos.com.py"), "google");
  assert.equal(classifyReferrer("l.facebook.com", "productos.com.py"), "facebook");
  assert.equal(classifyReferrer("l.instagram.com", "productos.com.py"), "instagram");
  assert.equal(classifyReferrer("web.whatsapp.com", "productos.com.py"), "whatsapp");
  assert.equal(classifyReferrer("www.tiktok.com", "productos.com.py"), "tiktok");
  assert.equal(classifyReferrer("www.bing.com", "productos.com.py"), "bing");
  assert.equal(classifyReferrer("www.duckduckgo.com", "productos.com.py"), "otro:duckduckgo.com");
  assert.equal(classifyReferrer("googlefake.example", "productos.com.py"), "otro:googlefake.example");
  assert.deepEqual(classifyPath("/producto/termo-1l"), { path: "/producto/termo-1l", type: "product", slug: "termo-1l" });
  assert.equal(classifyPath("/producto/../admin"), null);
  assert.equal(paraguayDay(new Date("2026-12-09T02:59:00Z")), "2026-12-08");
  assert.equal(paraguayDay(new Date("2026-12-09T03:00:00Z")), "2026-12-09");
  assert.equal(searchTermFor("  Térmo  Inox "), "termo inox");
  assert.equal(searchTermFor("0981 123 456"), null);
  assert.equal(searchTermFor("ana@correo.example"), null);
});

test("counts a view once, a unique visitor once per day, sources, landings, devices and countries", async () => {
  resetVisitState();
  const { sqlite, db } = database();
  seedCatalog(sqlite);
  const send = async (body, options) => {
    const pending = [];
    const response = await handleVisitBeacon(beacon(body, options), { DB: db }, { waitUntil: p => pending.push(p) }, noon);
    assert.equal(response.status, 204);
    return (await Promise.all(pending))[0];
  };
  assert.equal((await send({ p: "/producto/termo", r: "www.google.com.py", w: 390 })).newVisitor, true);
  assert.equal((await send({ p: "/categoria/hogar", r: "productos.example", w: 390 })).newVisitor, false);
  assert.equal((await send({ p: "/", r: "", w: 1440 }, { ua: desktop, ip: "198.51.100.2", country: "AR" })).newVisitor, true);
  assert.deepEqual(await send({ p: "/producto/no-existe", w: 390 }), { counted: false, reason: "unknown-page" });
  await send({ p: "/", w: 390 }, { ua: "Mozilla/5.0 (compatible; Googlebot/2.1)" });

  assert.deepEqual(counts(sqlite, "total"), [{ key: "", views: 3, visitors: 2 }]);
  assert.deepEqual(counts(sqlite, "page"), [{ key: "/", views: 1, visitors: 0 }, { key: "/categoria/hogar", views: 1, visitors: 0 }, { key: "/producto/termo", views: 1, visitors: 0 }]);
  assert.deepEqual(counts(sqlite, "source"), [{ key: "directo", views: 1, visitors: 1 }, { key: "google", views: 1, visitors: 1 }]);
  assert.deepEqual(counts(sqlite, "google_landing"), [{ key: "/producto/termo", views: 1, visitors: 0 }]);
  assert.deepEqual(counts(sqlite, "device"), [{ key: "escritorio", views: 1, visitors: 1 }, { key: "movil", views: 2, visitors: 1 }]);
  assert.deepEqual(counts(sqlite, "country"), [{ key: "AR", views: 1, visitors: 1 }, { key: "PY", views: 2, visitors: 1 }]);
  // Nothing personal is stored: only 16-hex visitor keys, no IP, no user agent.
  const stored = JSON.stringify(sqlite.prepare("SELECT * FROM visit_visitors").all()) + JSON.stringify(sqlite.prepare("SELECT * FROM visit_counts").all());
  assert.ok(!stored.includes("203.0.113.7") && !stored.includes("Android"));
  for (const row of sqlite.prepare("SELECT visitor FROM visit_visitors").all()) assert.match(row.visitor, /^[0-9a-f]{16}$/);

  // Next Paraguay day: same person is a new unique visitor with a new salt and key.
  const tomorrow = new Date("2026-12-09T15:00:00Z");
  const result = await recordVisit(db, (await parseVisit(beacon({ p: "/", w: 390 }))).visit, tomorrow);
  assert.equal(result.newVisitor, true);
  const keys = sqlite.prepare("SELECT day, visitor FROM visit_visitors ORDER BY day").all();
  assert.notEqual(keys.find(row => row.day === "2026-12-08")?.visitor, keys.find(row => row.day === "2026-12-09").visitor);
  sqlite.close();
});

test("search terms and searches without results", async () => {
  resetVisitState();
  const { sqlite, db } = database();
  seedCatalog(sqlite);
  for (const q of ["Termo", "termo", "heladera", "0981123456"]) {
    const { visit } = await parseVisit(beacon({ p: "/buscar?q=" + encodeURIComponent(q), w: 390 }));
    await recordVisit(db, visit, noon);
  }
  assert.deepEqual(counts(sqlite, "search"), [{ key: "heladera", views: 1, visitors: 0 }, { key: "termo", views: 2, visitors: 0 }]);
  assert.deepEqual(counts(sqlite, "search_empty"), [{ key: "heladera", views: 1, visitors: 0 }]);
  assert.deepEqual(counts(sqlite, "page"), [{ key: "/buscar", views: 4, visitors: 0 }]);
  sqlite.close();
});

test("rate limit per visitor key per minute and per day", async () => {
  resetVisitState();
  const { sqlite, db } = database();
  const { visit } = await parseVisit(beacon({ p: "/", w: 390 }));
  const results = [];
  for (let i = 0; i < MINUTE_LIMIT + 5; i += 1) results.push(await recordVisit(db, visit, noon));
  assert.equal(results.filter(result => result.counted).length, MINUTE_LIMIT);
  assert.equal(counts(sqlite, "total")[0].views, MINUTE_LIMIT);
  // Day cap, enforced in D1 so it holds across isolates.
  sqlite.exec(`UPDATE visit_visitors SET views = ${DAY_LIMIT}`);
  resetVisitState();
  assert.deepEqual(await recordVisit(db, visit, new Date(noon.getTime() + 120000)), { counted: false, reason: "rate" });
  sqlite.close();
});

test("visitor keys and salts are pruned after the next day; aggregates stay", async () => {
  const { sqlite, db } = database();
  sqlite.exec(`INSERT INTO visit_visitors(day, visitor, views) VALUES ('2026-12-05', 'a', 1), ('2026-12-07', 'b', 1), ('2026-12-08', 'c', 1);
    INSERT INTO visit_salts(day, salt) VALUES ('2026-12-05', 'x'), ('2026-12-07', 'y'), ('2026-12-08', 'z');
    INSERT INTO visit_counts(dim, day, key, views, visitors) VALUES ('total', '2026-12-05', '', 4, 2);`);
  await pruneVisitData(db, "2026-12-08");
  assert.deepEqual(sqlite.prepare("SELECT day FROM visit_visitors ORDER BY day").all().map(row => row.day), ["2026-12-07", "2026-12-08"]);
  assert.deepEqual(sqlite.prepare("SELECT day FROM visit_salts ORDER BY day").all().map(row => row.day), ["2026-12-07", "2026-12-08"]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM visit_counts").get().n, 1);
  // The collector prunes once per isolate per day.
  resetVisitState();
  sqlite.exec("INSERT INTO visit_visitors(day, visitor, views) VALUES ('2026-12-01', 'old', 1)");
  await recordVisit(db, (await parseVisit(beacon({ p: "/" }))).visit, noon);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM visit_visitors WHERE day = '2026-12-01'").get().n, 0);
  sqlite.close();
});

test("fails soft when the migration is not applied", async () => {
  resetVisitState();
  const { sqlite, db } = database({ migrations: false });
  const warn = console.warn; const warnings = [];
  console.warn = message => warnings.push(message);
  try {
    const response = await handleVisitBeacon(beacon({ p: "/" }), { DB: db }, undefined, noon);
    assert.equal(response.status, 204);
    assert.match(warnings[0], /visit_beacon_failed/);
    assert.deepEqual(await visitReport(db, 30, "2026-12-08"), { available: false, reason: "missing", days: 30, from: "2026-11-09", to: "2026-12-08" });
  } finally { console.warn = warn; sqlite.close(); }
  assert.equal((await handleVisitBeacon(beacon({ p: "/" }), {})).status, 204, "no DB binding");
});

test("admin report: daily series, top lists, Google landings, searches and pages with no views", async () => {
  const { sqlite, db } = database();
  seedCatalog(sqlite);
  sqlite.exec(`
    INSERT INTO visit_counts(dim, day, key, views, visitors) VALUES
     ('total', '2026-12-02', '', 10, 4), ('total', '2026-12-08', '', 5, 3), ('total', '2026-10-01', '', 99, 99),
     ('page', '2026-12-02', '/producto/termo', 6, 0), ('page', '2026-12-08', '/producto/termo', 2, 0), ('page', '2026-12-08', '/categoria/hogar', 3, 0),
     ('page', '2026-12-02', '/', 4, 0), ('page', '2026-10-01', '/producto/mate', 50, 0),
     ('source', '2026-12-02', 'google', 3, 3), ('source', '2026-12-08', 'otro:duckduckgo.com', 1, 1),
     ('google_landing', '2026-12-02', '/producto/termo', 3, 0), ('device', '2026-12-02', 'movil', 9, 4),
     ('country', '2026-12-02', 'PY', 10, 4), ('search', '2026-12-08', 'heladera', 2, 0), ('search_empty', '2026-12-08', 'heladera', 2, 0);`);
  const report = await visitReport(db, 7, "2026-12-08");
  assert.equal(report.available, true);
  assert.equal(report.from, "2026-12-02");
  assert.equal(report.daily.length, 7);
  assert.deepEqual(report.daily[0], { day: "2026-12-02", views: 10, visitors: 4 });
  assert.deepEqual(report.daily[3], { day: "2026-12-05", views: 0, visitors: 0 });
  assert.deepEqual(report.totals, { views: 15, visitors: 7 });
  assert.deepEqual(report.products, [{ slug: "termo", name: "Termo", views: 8 }]);
  assert.deepEqual(report.categories, [{ slug: "hogar", name: "Hogar", views: 3 }]);
  assert.deepEqual(report.types.find(row => row.type === "product"), { type: "product", views: 8 });
  assert.deepEqual(report.sources.map(row => row.key), ["google", "otro:duckduckgo.com"]);
  assert.deepEqual(report.googleLandings, [{ key: "/producto/termo", views: 3, visitors: 0 }]);
  assert.deepEqual(report.emptySearches, [{ key: "heladera", views: 2, visitors: 0 }]);
  // Mate was viewed only outside the period, olla never: both show as unseen.
  assert.deepEqual(report.unseen.products.map(row => row.slug), ["mate", "olla"]);
  assert.deepEqual(report.unseen.categories.map(row => row.slug), ["cocina"]);
  assert.equal(dailyCsv(report).split("\n")[0], "dia,vistas,visitantes");
  assert.equal(dailyCsv(report).split("\n")[1], "2026-12-02,10,4");
  assert.equal(periodDays("90"), 90);
  assert.equal(periodDays("365"), 30);
  sqlite.close();
});

test("the admin page route is allowed and the beacon path is not a public page", () => {
  assert.equal(d1StagingRoute(new Request(origin + "/admin/visitas")), null);
  assert.equal(d1StagingRoute(new Request(origin + VISIT_ENDPOINT, { method: "POST", headers: { origin } })).status, 404);
});
