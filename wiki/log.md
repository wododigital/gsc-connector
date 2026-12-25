Chronological record of ingests, queries, and maintenance passes.

## 2026-12-25: Signed-out users never finished connecting an app

`/api/oauth/authorize` sent signed-out users to `/auth/login?next=<absolute URL>`, but the login page read only `return_to` and `/api/auth/google` accepts only relative paths. They signed in, landed on the dashboard, and the connecting app never got its code. Now the route sends a relative path and the login page accepts both names (the `gsc/connect` and `platform/connect` routes also send `next`). Regression test in `tests/oauth.test.ts`.

Known, not from this change: `tests/edge-cases.test.ts` "10 active keys" fails (expects 400, gets 201).

## 2026-07-08 — Ads goes live: real Properties tab, API version fix, nav-lag fixes (commits 3152879 → bc8dcbe)

Ads developer token approved by Google and added to vault + Railway. Debugging the "connected but still shows Coming Soon" report surfaced a chain of issues:

- **3152879** — Properties page Ads tab was hardcoded to an always-on `EmptyServicePane comingSoon`, ignoring entitlement/connection state entirely (unlike GTM, which already had real data wiring from the 2026-07-03 pass). Rewired to mirror the GTM tab exactly: entitlement-gated, `getAdsData()` loader, `AdsAccountsPane` component, proper no_credential/no_scope/error states.
- **e9c6e0c** — First real API call 404'd. Root cause: `GOOGLE_ADS_API_VERSION` default was `v19`, which Google has sunset (confirmed live: v19/v18/v17/v16 all 404, v20 400s, v21 200s with real data). Bumped default to `v21`.
- **395f0f7** — Names still weren't showing (bare customer IDs only). Root cause #2: `adsSearch()` sent `pageSize: 200` in the request body, which v21 rejects outright (`PAGE_SIZE_NOT_SUPPORTED`, fixed 10000-row pages now) — every per-customer GAQL lookup was silently failing and falling back to the bare ID. Removed the field.
- **bc8dcbe** — Separately, dashboard-wide nav-lag complaint ("clicking anywhere isn't instant"). Fable-model debug pass (read-only) found: zero `loading.tsx` files anywhere + `prefetch={false}` on every sidebar link (biggest factor — nothing paints until full server render + data resolve), serial per-account Google API loops in `properties/page.tsx` and `dashboard/page.tsx` (parallelized with `Promise.all`), 3 sequential DB queries in the dashboard layout (parallelized), and a plain `<a>` brand-logo link forcing full reloads (swapped for `next/link`).

Also surfaced: `listAccessibleCustomers` returns a flat, unfiltered list of every account the connected Google identity has direct access to (2 manager + 2 client accounts for the WODO MCC test), not just accounts under the dev-token-owning manager — documented in overview.md so it isn't mistaken for a bug again.

Two Railway builds hit a transient `P1001` (`prisma migrate deploy` couldn't reach `trolley.proxy.rlwy.net:30786` from the build container) unrelated to any of the above — both cleared on retry/next push.

## 2026-07-03 — Stability audit + alerting + gated GTM/Ads (commits e36a74b → ac8d8fd)

Full audit and overhaul in one session. Root causes found and fixed:

- **e36a74b** — Claude disconnects: Flow B refresh-token rotation raced (`invalid_grant` on retry) → rotation removed, 12h access tokens. GMB flapping: credential picked by `updatedAt` with no scope check + `updateMany` cross-writes → scope-aware selection, targeted updates, honest scope recording. Regression tests added.
- **c86f77e** — `/api/health` exposes serving commit SHA (deploy verification).
- **10dc436** — Admin alerting (Gmail API dispatcher + 60-min dedupe, credential health fields, MCP watchdog), `platform_access` entitlements + admin toggles, incremental-OAuth platform connect, gated GTM tools (6) + Ads scaffold (3). Migration `20260703074303` applied to prod.
- **e7fe40b** — Login no longer forces the Google consent screen every time (`select_account`/online for sign-in).
- **9a44778** — OAuth consent page overhaul: scrollable property panels + filter + ALL/NONE, sticky actions, account-level services strip with inline connects, hydration fix. Playwright-verified.
- **ac8d8fd** — Properties page GTM tab (live containers), live GBP/GTM counts on overview cards, scope union across credential rows.

Deployment truths established: Railway auto-deploys from `main` (github wododigital/gsc-connector); live domain bridge.theomg.ai (old gsc-connector-production.up.railway.app is dead); local `.env` DB = production. Vault entry `omg-bridge` created.

Awaiting user: Gmail alert env vars, Ads developer token, scope verification submission.
