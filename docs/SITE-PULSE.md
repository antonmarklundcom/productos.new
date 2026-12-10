# Site Pulse sender (productos.com.py)

Package E of `C:\Claude 1\site-pulse\docs\PLAN-ONLINE.md`. Contract: `C:\Claude 1\site-pulse\docs\CONTRACT.md` §3.
Code: `workers/d1/site-pulse.mjs`, called from `scheduled()` in `workers/preview-entry.mjs`; cron
`50 2 * * *` (02:50 UTC = 23:50 Asunción) in `wrangler.jsonc`. Tests: `tests/workers/site-pulse.test.mjs`.

## What is sent (one `POST /ingest/v1/batch` a day, site id `productos`)

| Item | Source | When |
|---|---|---|
| `orders`, `revenue` (PYG) for yesterday and today | `orders` table: orders **created** that Asunción day with status `pagado`, `preparando`, `enviado` or `entregado`; revenue = `SUM(total_pyg)`. Same definition as "lo vendido ayer" in `src/domain/daily-digest.ts`. | Only when the build takes orders through its own checkout. The live D1 build is catalog-only (`workers/d1/catalog-capabilities.ts`), so today they are **not sent** (a missing day is "unknown" at the hub; a 0 would be false: orders go through WhatsApp and are not recorded). |
| `visits`, `pageviews` for yesterday and today | `visit_counts` (`dim='total'`): `visitors` (unique visitors that day) → `visits`, `views` → `pageviews`. | When migration 0007 is applied; otherwise left out. |
| `deploy` event | `CF_VERSION_METADATA`: id `deploy-<first 6 hex of version id>`, `at` = version timestamp. Same version → `duplicate` at the hub. | When the binding has an id. |
| heartbeat | `{ok:true, version:<6 hex>}` | Always. |

Nothing else: an allow-list guard checks the finished batch (fields, metric keys, event type, personal-looking text)
before any request. Same-day resends are safe (metrics upsert per day; the deploy event id repeats). A failed send
(no answer within 5 s, HTTP error, broken database) logs one line `site_pulse_send_failed <reason>` and nothing else;
it runs in the cron only, so it cannot touch a page or an order.

## Settings

- `SITE_PULSE_URL`: hub base URL, plain Worker variable (no trailing path).
- `SITE_PULSE_TOKEN`: the sender token, Worker **secret**. Never in `wrangler.jsonc`, git or logs.

Either one missing → the cron does nothing and makes no request.

## Connect the live site (once Site Pulse is online)

1. In Site Pulse: make sure site `productos` exists (registry import), then
   `npm run pulse -- sources add --name productos-site --site productos` (prints the token once).
2. Here: `npx wrangler secret put SITE_PULSE_TOKEN` (paste the token), and add `"SITE_PULSE_URL": "<hub URL>"` to
   `vars` in `wrangler.jsonc` through a PR (not only in the dashboard: deploys come from `wrangler.jsonc` without
   `keep_vars`, so a dashboard-only variable is dropped by the next deploy; secrets are kept). The merge deploys it.
3. After the next 23:50 Asunción run, check the site card in Site Pulse: heartbeat, `visits`/`pageviews`, one deploy
   event, and the sender's "last used" time. Workers Logs show `site_pulse_*` lines only when something failed.

Local end-to-end check against a scratch hub (never the hub on port 4350): see
`site-pulse-e2e-productos.mjs` in the session notes folder of the build session (2026-12-10).
