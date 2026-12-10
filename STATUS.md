# STATUS: productos.com.py

Updated: 2026-12-10 12:20 PY by Claude (Opus 5.5), session "visitor statistics"

## State
live: first-party visitor statistics are counting on productos.com.py.

## Done
- **Visitor statistics, live on 2026-12-10** ([PR #29](https://github.com/antonmarklundcom/productos.new/pull/29), merge `2aa6141`, Worker version `9823d332` at 100%; previous version `062d996f` is the code rollback).
  - D1 migration `0007_easy_skaar.sql` applied once on Anton's approval (only 0007 was pending). Tables `visit_counts`, `visit_visitors`, `visit_salts` exist; catalogue unchanged (262 products, 19 categories, 8 migrations recorded). Time Travel bookmark before the change: `00000e33-00000000-0000513d-bfab49783202c53d2db408af30c0a945`.
  - Public pages send one same-origin beacon per page view after load (`POST /api/catalog/seen`). They send path, referrer host and screen width; no cookies, no third party, nothing from `/admin`, no WhatsApp-click tracking.
  - `/admin/visitas` (owner and encargado; menu item after Productos): 7/30/90 days, daily chart and CSV, sources, Google landing pages, devices, countries, top products/categories/pages, shop searches, searches with no results, zero-view pages.
  - One sentence on `/privacidad` (live).
- **Live check, 2026-12-10 12:10–12:15 PY:**
  - All pages answered 200 in about 1 s: home, health, privacidad, buscar, a category.
  - A real browser view sent the beacon after load (204). It was not counted, because that browser's user agent contains "Claude" and the bot filter ignores it.
  - Two normal-phone beacons were counted: 2 views, 1 visitor, source Google, PY, phone.
  - A Googlebot beacon was not counted, and a post from another origin got 403.
  - Only a 16-hex visitor key and the day's salt are stored; no IP.
  - `/admin/visitas` without login redirects to login.
  - Those 2 test views from the check are in today's numbers.

## Running now
Nothing.

## Needs Anton
1. Open `/admin/visitas` once on your phone (logged in) and check that it reads well. I can't log in for you.
2. Optional: say if the 2 test views from today's check should be removed from the numbers (2 views and 1 visitor on 10 Dec, source "Google").

## Still red
Nothing.

## Numbers
- Fix rounds: 4 (typecheck; brand word in an admin label; build swap of the admin reader; admin menu position vs sidebar e2e)
- CI on PR #29: checks, tests (MariaDB), e2e, isolated-worker all green on `fcb1799`.

## Follow-ups (separate from this work)
- WebKit `tests/workers-e2e/audit47.spec.mjs:89` (keyboard search) is flaky: it failed on PR #29's second run and on PR #30, and passed on `main` and on PR #29's first and last runs.
- 13 file-scanning unit tests take 30–48 s on Anton's PC against a 30 s limit, on `main` too, so the local pre-push hook often fails there.

## Next step
None for this feature. Look at `/admin/visitas` after a week of traffic.
