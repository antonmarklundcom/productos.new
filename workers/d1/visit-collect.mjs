// First-party page-view counting for the public catalogue.
//
// The browser sends only {p: path, r: referrer host, w: viewport width} after a
// page has loaded. Everything else is derived here and stored as daily
// aggregates in D1 (`visit_counts`). No cookie is read or set and no IP address
// is stored: a visitor key is a truncated SHA-256 of a random salt that exists
// for one Paraguay day plus IP plus user agent. Keys and salts are deleted after
// the following day, so a key can never be tied back to a person.
//
// Every failure is silent (204): a missing table (migration not applied yet),
// a D1 hiccup or a malformed beacon must never affect shoppers.
import { protectStagingResponse } from "./policy.mjs";
import { searchPlan, normalizeSearchTerm } from "./catalog-search-sql.mjs";

export const VISIT_ENDPOINT = "/api/catalog/seen";
const maxBytes = 512;
export const MINUTE_LIMIT = 30;
export const DAY_LIMIT = 600;
const staticPages = new Set(["/", "/contacto", "/envios", "/preguntas-frecuentes", "/devoluciones", "/privacidad", "/terminos", "/buscar"]);
const slugPage = /^\/(producto|categoria)\/([a-z0-9-]{1,120})$/;

// Scripted clients, crawlers, link previews and headless browsers. Most bots do
// not run the page script at all; this catches the ones that do.
export const BOT_USER_AGENT = /bot\b|bot\/|crawl|spider|slurp|scrape|fetch|headless|lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|preview|facebookexternalhit|meta-externalagent|whatsapp|telegram|discord|skype|curl|wget|python|httpx|aiohttp|java\/|okhttp|go-http|axios|node-fetch|undici|postman|insomnia|phantom|selenium|puppeteer|playwright|chrome-lighthouse|bytespider|petalbot|ahrefs|semrush|mj12|dotbot|yandex|baidu|duckduckbot|applebot|gptbot|chatgpt|claude|anthropic|perplexity|ccbot/i;

export function isBotUserAgent(userAgent) {
  return !userAgent || userAgent.length < 20 || BOT_USER_AGENT.test(userAgent);
}

/** Calendar day in Paraguay (UTC-3 all year since 2024; tzdata decides). */
export function paraguayDay(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Asuncion", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export function shiftDay(day, delta) {
  const date = new Date(day + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

/** Page type and slug from a public path, or null for anything not public. */
export function classifyPath(path) {
  if (staticPages.has(path)) return { path, type: path === "/" ? "home" : path === "/buscar" ? "search" : "other" };
  const match = slugPage.exec(path);
  if (!match) return null;
  return { path, type: match[1] === "producto" ? "product" : "category", slug: match[2] };
}

const sources = [
  ["google", /(^|\.)google\.[a-z.]{2,8}$|googlequicksearchbox|^com\.google\.android/],
  ["bing", /(^|\.)bing\.com$/],
  ["facebook", /(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/],
  ["instagram", /(^|\.)instagram\.com$/],
  ["whatsapp", /(^|\.)(whatsapp\.com|whatsapp\.net|wa\.me)$/],
  ["tiktok", /(^|\.)tiktok\.com$/],
];
const bareHost = host => host.replace(/^www\./, "");

/** "internal" for navigation inside the shop, else the source class. */
export function classifyReferrer(host, ownHost) {
  if (!host) return "directo";
  const clean = host.toLowerCase();
  if (bareHost(clean) === bareHost(ownHost.toLowerCase())) return "internal";
  for (const [name, pattern] of sources) if (pattern.test(clean)) return name;
  return "otro:" + bareHost(clean);
}

export function deviceFor(width, userAgent) {
  if (Number.isSafeInteger(width) && width > 0) return width < 768 ? "movil" : "escritorio";
  return /Mobi|Android|iPhone/i.test(userAgent) ? "movil" : "escritorio";
}

/** Search terms worth keeping: never anything that looks like a phone, document number or e-mail. */
export function searchTermFor(rawQuery) {
  if (typeof rawQuery !== "string") return null;
  const term = normalizeSearchTerm(rawQuery).slice(0, 60).trim();
  if (term.length < 2 || /@/.test(term) || (term.match(/\d/g) ?? []).length >= 6) return null;
  return term;
}

function reply(status, headers) {
  return protectStagingResponse(new Response(null, { status, headers }));
}

async function readBeacon(request) {
  let text;
  try {
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > maxBytes) return null;
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    const beacon = JSON.parse(text);
    if (!beacon || typeof beacon !== "object" || Array.isArray(beacon)) return null;
    const { p, r = "", w = 0 } = beacon;
    if (Object.keys(beacon).some(key => !["p", "r", "w"].includes(key))) return null;
    if (typeof p !== "string" || !p.startsWith("/") || p.length > 300) return null;
    if (typeof r !== "string" || r.length > 253 || (r && !/^[a-z0-9.-]+$/i.test(r))) return null;
    if (!Number.isSafeInteger(w) || w < 0 || w > 20000) return null;
    return { p, r, w };
  } catch {
    return null;
  }
}

/** Accept the beacon and describe the view; never touches the database. */
export async function parseVisit(request) {
  const url = new URL(request.url);
  if (url.pathname !== VISIT_ENDPOINT) return { response: null };
  if (request.method !== "POST" || url.search) return { response: reply(request.method === "POST" ? 404 : 405, { allow: "POST" }) };
  const site = request.headers.get("sec-fetch-site");
  if (request.headers.get("origin") !== url.origin || (site && site !== "same-origin")) return { response: reply(403) };
  if (!String(request.headers.get("content-type")).startsWith("application/json")) return { response: reply(415) };
  if (Number(request.headers.get("content-length")) > maxBytes) return { response: reply(413) };
  const beacon = await readBeacon(request);
  if (!beacon) return { response: reply(400) };
  const userAgent = request.headers.get("user-agent") ?? "";
  if (isBotUserAgent(userAgent)) return { response: reply(204), ignored: "bot" };

  let target;
  try { target = new URL(beacon.p, url.origin); } catch { return { response: reply(400) }; }
  const path = target.pathname.length > 1 ? target.pathname.replace(/\/+$/, "") : target.pathname;
  const page = classifyPath(path);
  if (!page) return { response: reply(204), ignored: "path" };
  const country = /^[A-Z]{2}$/.test(String(request.cf?.country)) && !["XX", "T1"].includes(request.cf.country) ? request.cf.country : "??";
  return {
    response: reply(204),
    visit: {
      ...page,
      source: classifyReferrer(beacon.r, url.host),
      device: deviceFor(beacon.w, userAgent),
      country,
      search: page.type === "search" ? searchTermFor(target.searchParams.get("q")) : null,
      ip: request.headers.get("cf-connecting-ip") ?? "",
      userAgent,
    },
  };
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

let saltCache = { day: "", salt: "" };
let prunedDay = "";
const isolateLimiter = new Map();
/** Test hook: forget per-isolate caches. */
export function resetVisitState() { saltCache = { day: "", salt: "" }; prunedDay = ""; isolateLimiter.clear(); }

async function daySalt(db, day) {
  if (saltCache.day === day) return saltCache.salt;
  const fresh = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, "0")).join("");
  await db.prepare("INSERT OR IGNORE INTO visit_salts(day, salt) VALUES (?, ?)").bind(day, fresh).run();
  const row = await db.prepare("SELECT salt FROM visit_salts WHERE day = ?").bind(day).first();
  saltCache = { day, salt: String(row.salt) };
  return saltCache.salt;
}

export async function visitorKey(salt, ip, userAgent) {
  return (await sha256Hex(salt + "|" + ip + "|" + userAgent)).slice(0, 16);
}

/** Visitor keys and salts are useless after their day; keep today and yesterday only. */
export async function pruneVisitData(db, day) {
  const cutoff = shiftDay(day, -1);
  await db.batch([
    db.prepare("DELETE FROM visit_visitors WHERE day < ?").bind(cutoff),
    db.prepare("DELETE FROM visit_salts WHERE day < ?").bind(cutoff),
  ]);
}

function isolateAllows(key, minute) {
  if (isolateLimiter.size > 5000) isolateLimiter.clear();
  const entry = isolateLimiter.get(key);
  if (!entry || entry.minute !== minute) { isolateLimiter.set(key, { minute, count: 1 }); return true; }
  entry.count += 1;
  return entry.count <= MINUTE_LIMIT;
}

const upsertCount = "INSERT INTO visit_counts(dim, day, key, views, visitors) VALUES (?, ?, ?, ?, ?) ON CONFLICT(dim, day, key) DO UPDATE SET views = views + excluded.views, visitors = visitors + excluded.visitors";

/** Write one view. Returns what happened, for tests and logs. */
export async function recordVisit(db, visit, now = new Date()) {
  const day = paraguayDay(now);
  const minute = Math.floor(now.getTime() / 60000);
  if (prunedDay !== day) { prunedDay = day; await pruneVisitData(db, day); }
  const salt = await daySalt(db, day);
  const key = await visitorKey(salt, visit.ip, visit.userAgent);
  if (!isolateAllows(key, minute)) return { counted: false, reason: "rate" };

  const exists = visit.slug
    ? db.prepare(visit.type === "product" ? "SELECT 1 AS ok FROM products WHERE slug = ? AND is_active = 1" : "SELECT 1 AS ok FROM categories WHERE slug = ? AND is_active = 1").bind(visit.slug)
    : db.prepare("SELECT 1 AS ok");
  const [found, seen] = await db.batch([
    exists,
    db.prepare(`INSERT INTO visit_visitors(day, visitor, views, minute, minute_views) VALUES (?, ?, 1, ?, 1)
      ON CONFLICT(day, visitor) DO UPDATE SET views = views + 1,
        minute_views = CASE WHEN minute = excluded.minute THEN minute_views + 1 ELSE 1 END, minute = excluded.minute
      RETURNING views, minute_views`).bind(day, key, minute),
  ]);
  if (!found.results?.length) return { counted: false, reason: "unknown-page" };
  const { views, minute_views: minuteViews } = seen.results[0];
  if (views > DAY_LIMIT || minuteViews > MINUTE_LIMIT) return { counted: false, reason: "rate" };
  const fresh = views === 1 ? 1 : 0;

  const rows = [["total", "", fresh], ["page", visit.path, 0], ["device", visit.device, fresh], ["country", visit.country, fresh]];
  if (visit.source !== "internal") rows.push(["source", visit.source, fresh]);
  if (visit.source === "google") rows.push(["google_landing", visit.path, 0]);
  if (visit.search) {
    rows.push(["search", visit.search, 0]);
    const plan = searchPlan(visit.search);
    const total = plan.statements ? await db.prepare(plan.statements[1].sql).bind(...plan.statements[1].args).first() : null;
    if (!Number(total?.total)) rows.push(["search_empty", visit.search, 0]);
  }
  await db.batch(rows.map(([dim, value, visitors]) => db.prepare(upsertCount).bind(dim, day, value, 1, visitors)));
  return { counted: true, day, newVisitor: Boolean(fresh), dims: rows.map(([dim]) => dim) };
}

/**
 * Worker entry: returns null for any other path. The response never waits for
 * D1 when a ctx is given (the write runs in waitUntil).
 */
export async function handleVisitBeacon(request, env, ctx, now) {
  const { response, visit } = await parseVisit(request);
  if (!response) return null;
  if (!visit || !env.DB || env.WORKERS_VISITS === "0") return response;
  const work = recordVisit(env.DB, visit, now ?? new Date()).catch(error => {
    // A missing table (0007 not applied) lands here: stay silent apart from one log line.
    console.warn(JSON.stringify({ metric: "visit_beacon_failed", error: String(error?.message ?? error).slice(0, 120) }));
    return { counted: false, reason: "error" };
  });
  if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
  return response;
}
