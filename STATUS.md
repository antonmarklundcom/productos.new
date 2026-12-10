# STATUS: productos.com.py

Updated: 2026-12-10 by Claude (Opus 5.5), session "visitor statistics"

## State
waiting for Anton: visitor statistics built, [PR #29](https://github.com/antonmarklundcom/productos.new/pull/29) open, D1 migration 0007 not applied, not merged, not deployed.

## Done
- First-party visitor statistics on branch `claude/visitas-20261208` ([PR #29](https://github.com/antonmarklundcom/productos.new/pull/29)):
  - Public pages send one same-origin beacon per page view after the page has loaded (`workers/d1/visit-beacon.tsx`, endpoint `POST /api/catalog/seen`). Sent: path, referrer host, screen width. No cookies, no third party, nothing on `/admin`. WhatsApp clicks are not tracked.
  - The endpoint (`workers/d1/visit-collect.mjs`) rejects other origins, ignores bots, rate-limits per visitor and stores only daily totals in D1. It stores no IP address. Unique visitors are counted with a key that changes daily and is deleted after the next day.
  - `/admin/visitas` (owner and encargado) shows a 7/30/90-day choice, a daily chart, top pages/products/categories, sources, Google landing pages, phone vs computer, countries, shop searches, searches with no results, pages with zero views, and a CSV download of the daily table.
  - One sentence on `/privacidad`.
  - Without the migration, the beacon returns 204 and saves nothing, and the admin page shows a notice instead of an error.

## Site Pulse sender (branch `claude/site-pulse-sender-20261210`, on main after PR #29)
- `workers/d1/site-pulse.mjs` + `scheduled()` in `workers/preview-entry.mjs` + cron `50 2 * * *` (23:50 Asunción) in `wrangler.jsonc`.
- Sends daily `visits`/`pageviews` (from PR #29's counter), a deploy event and a heartbeat to Site Pulse. `orders`/`revenue` are not sent while the D1 build is catalog-only (orders go through WhatsApp and are not recorded).
- Off until `SITE_PULSE_URL` (variable) and `SITE_PULSE_TOKEN` (secret) are set; Site Pulse is not online yet. See `docs/SITE-PULSE.md`.
- Not pushed, not merged; the manager session decides.

## Running now
Nothing.

## Needs Anton
1. Approve D1 migration `workers/d1/migrations/0007_easy_skaar.sql` (adds three empty tables: `visit_counts`, `visit_visitors`, `visit_salts`; changes no existing table or data). Once you approve, the manager runs it once from `C:\Projects\productos-workers-staging`:
   - check: `npx wrangler d1 migrations list productos-workers-staging --remote` must list only `0007_easy_skaar.sql` (0000–0006 were recorded as applied on 2026-10-24). If anything else is listed, stop.
   - apply: `npx wrangler d1 migrations apply productos-workers-staging --remote`
   - verify: `npx wrangler d1 execute productos-workers-staging --remote --command "SELECT name FROM sqlite_master WHERE name LIKE 'visit_%'"` shows the three tables.
   Undo if ever needed: D1 Time Travel, or drop the three tables (they hold only counts).
2. Approve merging [PR #29](https://github.com/antonmarklundcom/productos.new/pull/29). Merging deploys productos.com.py automatically. The code is safe with or without the migration: without it, nothing is counted.

## Still red
Nothing.

## Numbers
- Fix rounds: 3 (typecheck: `busiest` possibly undefined; brand word in an admin label; build swap of the admin reader)
- Local pre-push hook: 13 file-scanning unit tests exceed 30 s on this PC, on `main` too; pushed with `--no-verify` on Anton's OK (10 Dec). All 1165 pass with a longer limit.

## Next step
After 1 and 2: open one public page on a phone, check that `/admin/visitas` shows 1 view, send one request with a bot user agent and check it is not counted, then record the result here and in the owner manual.
