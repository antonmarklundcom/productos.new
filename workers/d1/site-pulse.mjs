// Site Pulse sender (contract v1, C:\Claude 1\site-pulse\docs\CONTRACT.md §3): once a day the Worker's cron sends
// yesterday's and today's counts for productos.com.py to Anton's overview hub. Counts and sums only: nothing that
// names, reaches or quotes a customer leaves the site. Off unless SITE_PULSE_URL and SITE_PULSE_TOKEN are both set.
// A failed send never throws: short timeout, one log line, nothing else.
import { paraguayDay, shiftDay } from "./visit-collect.mjs";

/** Site id in Site Pulse (same as its registry entry). */
export const SITE_PULSE_SITE = "productos";
/** 02:50 UTC = 23:50 in Asunción: "today" is almost complete, the next run sends it again as the final "yesterday". */
export const SITE_PULSE_CRON = "50 2 * * *";
export const SITE_PULSE_TIMEOUT_MS = 5000;
const SENDER = "productos.com.py workers";
/** The store's own "lo vendido" (src/domain/daily-digest.ts): orders created that day that are paid or beyond. */
export const SOLD_STATUSES = ["pagado", "preparando", "enviado", "entregado"];

/** Every field the payload may carry. Anything else is refused before a request is made. */
const ALLOWED = {
  top: ["sentAt", "sender", "site", "metrics", "events", "heartbeat"],
  metric: ["date", "key", "value", "dim"],
  event: ["id", "type", "at", "label"],
  heartbeat: ["ok", "version"],
};
const METRIC_KEYS = ["orders", "revenue", "visits", "pageviews"];
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const ISO = /\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?/g;
const looksPersonal = text => EMAIL.test(text) || /\d{7,}/.test(text.replace(ISO, "").replace(/[\s.-]/g, ""));

/** Both settings or nothing. The URL must be http(s); the token is never logged or returned. */
export function sitePulseConfig(env) {
  const url = typeof env?.SITE_PULSE_URL === "string" ? env.SITE_PULSE_URL.trim().replace(/\/+$/, "") : "";
  const token = typeof env?.SITE_PULSE_TOKEN === "string" ? env.SITE_PULSE_TOKEN.trim() : "";
  if (!url || !token) return null;
  try { if (!/^https?:$/.test(new URL(url).protocol)) return null; } catch { return null; }
  return { url, token };
}

/** "YYYY-MM-DD HH:MM:SS" (how D1 stores UTC timestamps) for the start of an Asunción calendar day. */
export function paraguayDayStartUtc(day) {
  const noon = new Date(day + "T12:00:00Z");
  const offset = new Intl.DateTimeFormat("en-US", { timeZone: "America/Asuncion", timeZoneName: "longOffset" })
    .formatToParts(noon).find(part => part.type === "timeZoneName")?.value ?? "GMT-03:00";
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(offset);
  const minutes = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : -180;
  return new Date(Date.parse(day + "T00:00:00Z") - minutes * 60000).toISOString().replace("T", " ").slice(0, 19);
}

const missingTable = error => /no such table/i.test(String(error?.message ?? error));

/**
 * Daily counts for the given Asunción days, as contract metrics. Reads aggregates only (COUNT/SUM), never a row.
 * - orders/revenue: only when the store takes orders through its own checkout (`includeOrders`). The D1 build is
 *   catalog-only today (checkout unported, orders go through WhatsApp and are not recorded), so they are left out
 *   rather than sent as a misleading 0.
 * - visits/pageviews: the store's own counter (visit_counts, migration 0007). Left out when the table is missing.
 */
export async function collectSitePulseMetrics(db, days, { includeOrders = false } = {}) {
  const metrics = [];
  if (includeOrders) {
    const placeholders = SOLD_STATUSES.map(() => "?").join(", ");
    const rows = await db.batch(days.map(day => db.prepare(
      `SELECT COUNT(*) AS orders, COALESCE(SUM(total_pyg), 0) AS revenue FROM orders WHERE status IN (${placeholders}) AND created_at >= ? AND created_at < ?`,
    ).bind(...SOLD_STATUSES, paraguayDayStartUtc(day), paraguayDayStartUtc(shiftDay(day, 1)))));
    days.forEach((day, i) => {
      const row = rows[i]?.results?.[0] ?? {};
      metrics.push({ date: day, key: "orders", value: Number(row.orders ?? 0) });
      metrics.push({ date: day, key: "revenue", value: Number(row.revenue ?? 0) });
    });
  }
  try {
    const { results = [] } = await db.prepare(
      `SELECT day, views, visitors FROM visit_counts WHERE dim = 'total' AND day IN (${days.map(() => "?").join(", ")})`,
    ).bind(...days).all();
    const byDay = new Map(results.map(row => [row.day, row]));
    for (const day of days) {
      const row = byDay.get(day);
      metrics.push({ date: day, key: "visits", value: Number(row?.visitors ?? 0) });
      metrics.push({ date: day, key: "pageviews", value: Number(row?.views ?? 0) });
    }
  } catch (error) {
    if (!missingTable(error)) throw error;
  }
  return metrics;
}

/** Short version from the Worker's version metadata: 6 hex characters (never 7 digits in a row). */
export function sitePulseVersion(env) {
  const id = String(env?.CF_VERSION_METADATA?.id ?? "").toLowerCase().replace(/[^0-9a-f]/g, "");
  return id.length >= 6 ? id.slice(0, 6) : null;
}

export function buildSitePulseBatch({ metrics, version, deployedAt, now }) {
  const batch = { sentAt: now.toISOString(), sender: SENDER, site: SITE_PULSE_SITE, metrics };
  if (version) {
    const at = deployedAt && !Number.isNaN(Date.parse(deployedAt)) ? new Date(deployedAt).toISOString() : now.toISOString();
    batch.events = [{ id: `deploy-${version}`, type: "deploy", at, label: `Worker version ${version}` }];
  }
  batch.heartbeat = version ? { ok: true, version } : { ok: true };
  return batch;
}

/** Hard allow-list over the finished batch. Returns the first problem, or null when it may leave the site. */
export function sitePulseGuard(batch) {
  const fields = (obj, allowed, where) => Object.keys(obj).find(k => !allowed.includes(k)) && `${where}:unknown_field`;
  const texts = [];
  let problem = fields(batch, ALLOWED.top, "batch");
  for (const [i, m] of (batch.metrics ?? []).entries()) {
    problem ||= fields(m, ALLOWED.metric, `metrics[${i}]`);
    if (!METRIC_KEYS.includes(m.key)) problem ||= `metrics[${i}]:key`;
    if (typeof m.value !== "number" || !Number.isFinite(m.value)) problem ||= `metrics[${i}]:value`;
    if (m.dim !== undefined) texts.push(m.dim);
  }
  for (const [i, e] of (batch.events ?? []).entries()) {
    problem ||= fields(e, ALLOWED.event, `events[${i}]`);
    if (e.type !== "deploy") problem ||= `events[${i}]:type`;
    texts.push(e.id, e.label);
  }
  if (batch.heartbeat) { problem ||= fields(batch.heartbeat, ALLOWED.heartbeat, "heartbeat"); texts.push(batch.heartbeat.version ?? ""); }
  texts.push(batch.sender, batch.site);
  if (texts.some(t => typeof t !== "string" || looksPersonal(t))) problem ||= "personal_looking_text";
  return problem || null;
}

/**
 * Runs `work` with an abort signal and a hard deadline. The deadline settles the send even when `fetch` (or the body
 * read) ignores the signal, so a hanging hub can never leave the cron's promise pending. It uses a plain setTimeout
 * (kept alive in Node, unlike AbortSignal.timeout) and always clears it.
 */
export async function withDeadline(ms, work) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error("site_pulse_timeout");
      error.name = "TimeoutError";
      controller.abort(error);
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Last Asunción day this isolate sent for: the cron fires once a day, this stops a duplicate fire in one isolate. */
let sentDay = "";
export function resetSitePulseState() { sentDay = ""; }

/**
 * Collect, guard and send one batch. Never throws. Returns a small status for tests and logs:
 * "off" (not configured), "skipped" (already sent today in this isolate), "sent", "refused" (guard), "failed".
 */
export async function sendSitePulse(env, { db = env?.DB, now = new Date(), fetchImpl = globalThis.fetch, includeOrders = false, log = console.warn, timeoutMs = SITE_PULSE_TIMEOUT_MS } = {}) {
  const config = sitePulseConfig(env);
  if (!config) return { status: "off" };
  const today = paraguayDay(now);
  if (sentDay === today) return { status: "skipped" };
  try {
    if (!db) throw new Error("no_database");
    const metrics = await collectSitePulseMetrics(db, [shiftDay(today, -1), today], { includeOrders });
    const batch = buildSitePulseBatch({ metrics, version: sitePulseVersion(env), deployedAt: env?.CF_VERSION_METADATA?.timestamp, now });
    const problem = sitePulseGuard(batch);
    if (problem) { log(`site_pulse_guard_refused ${problem}`); return { status: "refused", problem }; }
    const { response, body } = await withDeadline(timeoutMs, async signal => {
      const response = await fetchImpl(`${config.url}/ingest/v1/batch`, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(batch),
        signal,
      });
      return { response, body: await response.json().catch(() => null) };
    });
    if (!response.ok) { log(`site_pulse_send_failed http_${response.status}`); return { status: "failed", http: response.status }; }
    sentDay = today;
    if (body?.rejected?.length) log(`site_pulse_items_rejected ${body.rejected.map(r => `${r.path}:${r.reason}`).join(",").slice(0, 300)}`);
    return { status: "sent", accepted: body?.accepted ?? null, rejected: body?.rejected?.length ?? 0 };
  } catch (error) {
    log(`site_pulse_send_failed ${error?.name === "TimeoutError" ? "timeout" : String(error?.name ?? "error")}`);
    return { status: "failed" };
  }
}
