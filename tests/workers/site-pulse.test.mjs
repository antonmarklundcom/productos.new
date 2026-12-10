import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import {
  SITE_PULSE_CRON, SITE_PULSE_SITE, SOLD_STATUSES, sendSitePulse, resetSitePulseState, sitePulseConfig, sitePulseGuard,
  paraguayDayStartUtc, collectSitePulseMetrics, buildSitePulseBatch, withDeadline,
} from "../../workers/d1/site-pulse.mjs";

// 2026-12-09 23:50 in Asunción (UTC-3): "today" is 2026-12-09, "yesterday" 2026-12-08.
const tick = new Date("2026-12-10T02:50:00Z");
const env = (extra = {}) => ({
  SITE_PULSE_URL: "https://pulse.example/",
  SITE_PULSE_TOKEN: "test-token-not-real",
  CF_VERSION_METADATA: { id: "a1b2c3d4-0000-4000-8000-000000000000", timestamp: "2026-12-07T10:00:00.000Z" },
  ...extra,
});

function database({ visits = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  for (const name of readdirSync("workers/d1/migrations").filter(n => n.endsWith(".sql")).sort()) {
    if (!visits && name.startsWith("0007")) continue;
    sqlite.exec(readFileSync("workers/d1/migrations/" + name, "utf8"));
  }
  const statement = (sql, args = []) => ({
    sql, args,
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  });
  return { sqlite, db: { prepare: sql => statement(sql), batch: async list => list.map(s => ({ results: sqlite.prepare(s.sql).all(...s.args) })) } };
}

// Fixture: personal data on every order, so a leak would show up in the payload.
const PERSONAL = ["Persona Prueba Uno", "0981123456", "persona@example.com", "Calle Falsa 123", "Barrio Centro", "4567890", "regalo para mamá"];
let orderNo = 0;
function order(sqlite, { status, total, created }) {
  orderNo += 1;
  sqlite.prepare(`INSERT INTO orders(order_number, access_token, status, customer_name, customer_phone, customer_email, doc_type, doc_number,
    ship_city, ship_barrio, ship_address, total_pyg, payment_method, gift_note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'CI', ?, 'Asunción', ?, ?, ?, 'transferencia', ?, ?, ?)`)
    .run(`PED-${orderNo}`, `tok-${orderNo}`, status, PERSONAL[0], PERSONAL[1], PERSONAL[2], PERSONAL[5], PERSONAL[4], PERSONAL[3], total, PERSONAL[6], created, created);
}
function seed(sqlite) {
  order(sqlite, { status: "pagado", total: 150000, created: "2026-12-08 03:00:00" });      // 08 00:00 PY -> 08
  order(sqlite, { status: "entregado", total: 50000, created: "2026-12-09 02:59:59" });    // 08 23:59 PY -> 08
  order(sqlite, { status: "pendiente_pago", total: 999000, created: "2026-12-08 15:00:00" }); // not sold
  order(sqlite, { status: "enviado", total: 75000, created: "2026-12-09 12:00:00" });      // 09
  order(sqlite, { status: "cancelado", total: 80000, created: "2026-12-09 13:00:00" });    // not sold
  order(sqlite, { status: "pagado", total: 10000, created: "2026-12-08 02:59:59" });       // 07 PY -> outside
  sqlite.exec(`INSERT INTO visit_counts(dim, day, key, views, visitors) VALUES
    ('total', '2026-12-08', '', 40, 12), ('total', '2026-12-09', '', 25, 9), ('page', '2026-12-09', '/', 20, 0)`);
}

function fakeFetch(reply = () => Response.json({ ok: true, accepted: { metrics: 8, events: 1, issues: 0 }, duplicates: 0, rejected: [] })) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return reply(url, init); };
  return { fn, calls };
}

test.beforeEach(() => resetSitePulseState());

test("config: both settings or nothing, http(s) only, trailing slash dropped", () => {
  assert.equal(sitePulseConfig({}), null);
  assert.equal(sitePulseConfig({ SITE_PULSE_URL: "https://pulse.example" }), null);
  assert.equal(sitePulseConfig({ SITE_PULSE_TOKEN: "t" }), null);
  assert.equal(sitePulseConfig({ SITE_PULSE_URL: "  ", SITE_PULSE_TOKEN: "t" }), null);
  assert.equal(sitePulseConfig({ SITE_PULSE_URL: "ftp://pulse.example", SITE_PULSE_TOKEN: "t" }), null);
  assert.equal(sitePulseConfig({ SITE_PULSE_URL: "not a url", SITE_PULSE_TOKEN: "t" }), null);
  assert.deepEqual(sitePulseConfig(env()), { url: "https://pulse.example", token: "test-token-not-real" });
});

test("no config: no request, no log, no database read", async () => {
  const { fn, calls } = fakeFetch();
  const logs = [];
  const db = { prepare() { throw new Error("must not read"); }, batch() { throw new Error("must not read"); } };
  for (const e of [{}, { SITE_PULSE_URL: "https://pulse.example" }, { SITE_PULSE_TOKEN: "x" }]) {
    assert.deepEqual(await sendSitePulse(e, { db, now: tick, fetchImpl: fn, log: l => logs.push(l) }), { status: "off" });
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(logs, []);
});

test("Asunción day boundaries in D1's UTC text", () => {
  assert.equal(paraguayDayStartUtc("2026-12-08"), "2026-12-08 03:00:00");
  assert.equal(paraguayDayStartUtc("2026-12-09"), "2026-12-09 03:00:00");
});

test("payload from fixture data: yesterday and today, contract names, deploy event, heartbeat", async () => {
  const { sqlite, db } = database();
  seed(sqlite);
  const { fn, calls } = fakeFetch();
  const result = await sendSitePulse(env(), { db, now: tick, fetchImpl: fn, includeOrders: true, log: () => assert.fail("no log on success") });
  assert.equal(result.status, "sent");
  assert.equal(calls.length, 1);
  const [{ url, init, body }] = calls;
  assert.equal(url, "https://pulse.example/ingest/v1/batch");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, "Bearer test-token-not-real");
  assert.equal(init.headers["Content-Type"], "application/json");
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(body, {
    sentAt: "2026-12-10T02:50:00.000Z",
    sender: "productos.com.py workers",
    site: SITE_PULSE_SITE,
    metrics: [
      { date: "2026-12-08", key: "orders", value: 2 },
      { date: "2026-12-08", key: "revenue", value: 200000 },
      { date: "2026-12-09", key: "orders", value: 1 },
      { date: "2026-12-09", key: "revenue", value: 75000 },
      { date: "2026-12-08", key: "visits", value: 12 },
      { date: "2026-12-08", key: "pageviews", value: 40 },
      { date: "2026-12-09", key: "visits", value: 9 },
      { date: "2026-12-09", key: "pageviews", value: 25 },
    ],
    events: [{ id: "deploy-a1b2c3", type: "deploy", at: "2026-12-07T10:00:00.000Z", label: "Worker version a1b2c3" }],
    heartbeat: { ok: true, version: "a1b2c3" },
  });
  assert.deepEqual(SOLD_STATUSES, ["pagado", "preparando", "enviado", "entregado"]);
});

test("catalog-only (today's live build): orders and revenue are left out, not sent as 0", async () => {
  const { sqlite, db } = database();
  seed(sqlite);
  const metrics = await collectSitePulseMetrics(db, ["2026-12-08", "2026-12-09"]);
  assert.deepEqual([...new Set(metrics.map(m => m.key))], ["visits", "pageviews"]);
});

test("visit table missing (migration 0007 not applied): visits left out, the rest still sent", async () => {
  const { db } = database({ visits: false });
  const { fn, calls } = fakeFetch();
  assert.equal((await sendSitePulse(env(), { db, now: tick, fetchImpl: fn, includeOrders: true })).status, "sent");
  assert.deepEqual([...new Set(calls[0].body.metrics.map(m => m.key))], ["orders", "revenue"]);
  const onlyHeartbeat = await collectSitePulseMetrics(db, ["2026-12-09"]);
  assert.deepEqual(onlyHeartbeat, []);
});

test("no version metadata: no deploy event, heartbeat still sent", async () => {
  const { db } = database();
  const { fn, calls } = fakeFetch();
  await sendSitePulse(env({ CF_VERSION_METADATA: undefined }), { db, now: tick, fetchImpl: fn });
  assert.equal(calls[0].body.events, undefined);
  assert.deepEqual(calls[0].body.heartbeat, { ok: true });
});

test("failures are swallowed: network error, timeout, HTTP error, bad JSON, broken database", async () => {
  const { db } = database();
  const cases = [
    [async () => { throw new TypeError("fetch failed"); }, "site_pulse_send_failed TypeError"],
    [async () => { throw new DOMException("timed out", "TimeoutError"); }, "site_pulse_send_failed timeout"],
    [async () => Response.json({ ok: false, error: "unauthorized" }, { status: 401 }), "site_pulse_send_failed http_401"],
    [async () => new Response("<html>", { status: 502 }), "site_pulse_send_failed http_502"],
  ];
  for (const [fetchImpl, line] of cases) {
    resetSitePulseState();
    const logs = [];
    const result = await sendSitePulse(env(), { db, now: tick, fetchImpl, log: l => logs.push(l) });
    assert.equal(result.status, "failed");
    assert.deepEqual(logs, [line]);
    assert.ok(!logs[0].includes("test-token-not-real") && !logs[0].includes("pulse.example"));
  }
  const logs = [];
  const broken = { prepare() { throw new Error("D1_ERROR: boom"); }, batch() { throw new Error("D1_ERROR: boom"); } };
  assert.equal((await sendSitePulse(env(), { db: broken, now: tick, fetchImpl: async () => assert.fail("no send"), includeOrders: true, log: l => logs.push(l) })).status, "failed");
  assert.equal(logs.length, 1);
  // A failed send is retried by a later call the same day (it did not count as sent).
  const { fn, calls } = fakeFetch();
  assert.equal((await sendSitePulse(env(), { db, now: tick, fetchImpl: fn })).status, "sent");
  assert.equal(calls.length, 1);
});

test("a hanging hub times out: the fetch is aborted and the failure swallowed", async () => {
  const { db } = database();
  const logs = [];
  let aborted = false;
  // Honours the signal like a real fetch: rejects with the abort reason.
  const hang = (_url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => { aborted = true; reject(init.signal.reason); }));
  assert.equal((await sendSitePulse(env(), { db, now: tick, fetchImpl: hang, timeoutMs: 20, log: l => logs.push(l) })).status, "failed");
  assert.equal(aborted, true);
  assert.deepEqual(logs, ["site_pulse_send_failed timeout"]);
});

test("the deadline holds even when fetch ignores the signal and never settles", async () => {
  const { db } = database();
  const logs = [];
  const started = Date.now();
  const never = () => new Promise(() => {});
  assert.equal((await sendSitePulse(env(), { db, now: tick, fetchImpl: never, timeoutMs: 20, log: l => logs.push(l) })).status, "failed");
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual(logs, ["site_pulse_send_failed timeout"]);
});

test("the deadline also covers a response body that never finishes", async () => {
  const { db } = database();
  const logs = [];
  const slowBody = async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) });
  assert.equal((await sendSitePulse(env(), { db, now: tick, fetchImpl: slowBody, timeoutMs: 20, log: l => logs.push(l) })).status, "failed");
  assert.deepEqual(logs, ["site_pulse_send_failed timeout"]);
  // Not counted as sent: the next call the same day tries again.
  const { fn, calls } = fakeFetch();
  assert.equal((await sendSitePulse(env(), { db, now: tick, fetchImpl: fn })).status, "sent");
  assert.equal(calls.length, 1);
});

test("withDeadline returns the result and leaves no timer behind", async () => {
  const before = process.getActiveResourcesInfo().filter(r => r === "Timeout").length;
  assert.equal(await withDeadline(60_000, async signal => { assert.ok(signal instanceof AbortSignal); return 7; }), 7);
  await assert.rejects(withDeadline(60_000, async () => { throw new TypeError("boom"); }), TypeError);
  assert.equal(process.getActiveResourcesInfo().filter(r => r === "Timeout").length, before);
});

test("same-day resend is idempotent: once per isolate, and a resend from a new isolate is byte-identical", async () => {
  const { sqlite, db } = database();
  seed(sqlite);
  const { fn, calls } = fakeFetch();
  assert.equal((await sendSitePulse(env(), { db, now: tick, fetchImpl: fn, includeOrders: true })).status, "sent");
  assert.equal((await sendSitePulse(env(), { db, now: new Date(tick.getTime() + 60000), fetchImpl: fn, includeOrders: true })).status, "skipped");
  assert.equal(calls.length, 1);
  resetSitePulseState(); // a second isolate / a cron retry
  await sendSitePulse(env(), { db, now: tick, fetchImpl: fn, includeOrders: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].init.body, calls[0].init.body);
  // Metrics are upserts on (site, date, key, dim) and the deploy event id is per version, so the hub stores no duplicate.
  const event = calls[0].body.events[0];
  assert.equal(event.id, "deploy-a1b2c3");
  // The next day moves the window and sends again.
  await sendSitePulse(env(), { db, now: new Date(tick.getTime() + 86400000), fetchImpl: fn, includeOrders: true });
  assert.equal(calls.length, 3);
  assert.deepEqual([...new Set(calls[2].body.metrics.map(m => m.date))], ["2026-12-09", "2026-12-10"]);
});

test("no personal field can appear in the payload", async () => {
  const { sqlite, db } = database();
  seed(sqlite);
  const { fn, calls } = fakeFetch();
  await sendSitePulse(env(), { db, now: tick, fetchImpl: fn, includeOrders: true });
  const raw = calls[0].init.body;
  for (const value of PERSONAL) assert.ok(!raw.includes(value), `payload leaked ${value}`);
  for (const word of ["customer", "phone", "email", "name", "address", "ship", "doc", "gift", "message", "token", "PED-"])
    assert.ok(!raw.toLowerCase().includes(word.toLowerCase()), `payload mentions ${word}`);
  const body = calls[0].body;
  assert.deepEqual(Object.keys(body).sort(), ["events", "heartbeat", "metrics", "sender", "sentAt", "site"]);
  for (const m of body.metrics) assert.deepEqual(Object.keys(m).sort(), ["date", "key", "value"]);
  for (const e of body.events) assert.deepEqual(Object.keys(e).sort(), ["at", "id", "label", "type"]);
});

test("the guard refuses anything outside the allow-list before a request is made", async () => {
  const base = () => buildSitePulseBatch({ metrics: [{ date: "2026-12-09", key: "orders", value: 1 }], version: "a1b2c3", now: tick });
  assert.equal(sitePulseGuard(base()), null);
  const cases = [
    b => { b.metrics[0].customer = "x"; },
    b => { b.metrics[0].key = "customers"; },
    b => { b.metrics[0].dim = "0981123456"; },
    b => { b.events[0].label = "persona@example.com"; },
    b => { b.events[0].channel = "whatsapp"; },
    b => { b.events[0].type = "order"; },
    b => { b.issues = []; },
    b => { b.heartbeat.version = "1234567"; },
    b => { b.metrics[0].value = Number.NaN; },
  ];
  for (const mutate of cases) { const b = base(); mutate(b); assert.notEqual(sitePulseGuard(b), null, JSON.stringify(b)); }
  // An ISO date in a label is fine (contract amendment 5).
  const b = base(); b.events[0].label = "Deploy 2026-12-09T10:00:00Z"; assert.equal(sitePulseGuard(b), null);
});

test("cron trigger is declared once in wrangler.jsonc and matches the module", () => {
  const config = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync("wrangler.jsonc", "utf8")).config;
  assert.deepEqual(config.triggers, { crons: [SITE_PULSE_CRON] });
  assert.equal(config.vars.SITE_PULSE_TOKEN, undefined, "the token is a secret, never a var");
});

test("the Worker's scheduled() sends through the module and never throws", async () => {
  const entry = readFileSync("workers/preview-entry.mjs", "utf8");
  assert.match(entry, /async scheduled\(_controller, env, ctx\)/);
  assert.match(entry, /ctx\.waitUntil\(sendSitePulse\(env, \{ db: env\.DB, includeOrders: !catalogOnly \}\)\)/);
});
