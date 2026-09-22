# OMG Bridge — LLM Wiki

Multi-tenant SaaS bridging Google marketing data (GSC, GA4, GBP, GTM, Ads) to AI assistants via MCP. Next.js 14 App Router + Prisma/Postgres + a standalone Express MCP server, deployed on **Railway** at **https://bridge.theomg.ai** (repo `wododigital/gsc-connector`, auto-deploys on push to `main`). Verify what's serving via `GET /api/health` → `commit` field.

## Architecture

- **Web app** (port 3000): dashboard, admin panel, marketing pages, OAuth provider endpoints, `/api/mcp` proxy → MCP server.
- **MCP server** (`src/mcp/server.ts`, port 3001): Streamable HTTP, per-session `McpServer` instances, in-memory session map (reaped after 2h *idle*, not age). ~36 tools: GSC (13), GA4 (10), GBP (7), GTM (6, gated), Ads (3, gated).
- **Two OAuth systems** (critical to keep separate mentally):
  - **Flow A** — app is a *client* of Google: user connects Google account(s); tokens AES-256-GCM encrypted in `google_credentials` with a `scopes` column recording what was actually granted.
  - **Flow B** — app is an OAuth *provider* for Claude/ChatGPT (DCR + PKCE): `/api/oauth/{register,authorize,token,revoke}`, consent UI at `/oauth/consent`.

## Load-bearing decisions (July 2026 overhaul)

1. **Flow B refresh tokens are NOT rotated** (`src/app/api/oauth/token/route.ts`). Rotation with immediate invalidation caused `invalid_grant` races → Claude dropped connectors hourly. Access tokens live 12h; refresh tokens are stable, hashed at rest, revocable. Do not reintroduce rotation without a grace-window design.
2. **Credential selection is scope-aware.** GBP/GA4/GTM/Ads helpers (`src/lib/{gbp,gtm,ads}/access.ts`, `src/mcp/tools/ga4/ga4-context.ts`) pick the credential whose `scopes` contains their platform scope — NEVER by `updatedAt` recency (that caused GMB to flap whenever GSC refreshed a token). Refreshes update only the refreshed row; `updateMany({userId})` is banned here.
3. **Shared refresh with health tracking** (`src/lib/google-refresh.ts`): `invalid_grant` → credential `status="needs_reauth"` + one deduped admin alert; network/5xx → transient, no marking, no alert.
4. **Admin alerting** (`src/lib/admin-alert.ts`): writes `AdminNotification` + emails via Gmail API (env `GMAIL_ALERT_*`, **separate OAuth client** — `gmail.send` is a restricted scope, keep it off the verified app client). 60-min dedupe per `type+dedupeKey`. Watchdog (`src/mcp/watchdog.ts`, every 5 min): error spikes + `site_url='proxy'` (MCP unreachable) alerts. Mint sender token: `scripts/mint-gmail-token.mjs`.
5. **Per-user platform gating** (`platform_access` table, `src/lib/platform-access.ts`): Google Ads + GTM are admin-granted per user (toggles in `/admin/users`). Enforced at: consent page rows, dashboard cards, connect routes, MCP tool registration (`createMcpServer` is async), and per tool call. Fails closed.
6. **Incremental OAuth** (`/api/platform/connect?platform=gtm|google_ads`): platform scopes are added with `include_granted_scopes=true` so existing grants survive. Plain sign-in uses `prompt=select_account` + `access_type=online` (forcing consent on login caused the "You're signing back in" loop); connect flows keep `prompt=consent` to guarantee refresh tokens.
7. **GTM quota is brutal** (~15 req/min per GCP project, shared across ALL users): every GTM read goes through the 1h cache + 4.5s throttle in `src/lib/gtm/api.ts`; dashboard counts add a 10-min per-user cache. Don't add uncached GTM calls.
8. **Ads is live** (developer token approved and set in Railway 2026-07-08). API version env-tunable via `GOOGLE_ADS_API_VERSION`, default **v21** (was v19 — Google had sunset it; v19/v18/v17/v16 all 404 on the real API, confirmed live). `adsSearch()` in `src/lib/ads/api.ts` must NOT send a `pageSize` field in the request body — v21 rejects it with `PAGE_SIZE_NOT_SUPPORTED` ("fixed page size of 10000 rows"); this silently broke every GAQL call (caught per-account, so the Properties Ads tab fell back to bare customer IDs with no names) until removed.
9. **`listAccessibleCustomers` returns a flat list, not a hierarchy.** It's every customer ID the connected Google identity has *direct user access to* — manager (MCC) and client accounts mixed together, unfiltered by which MCC issued the developer token. Don't assume "N accounts back = N client accounts under our MCC"; check each result's `customer.manager` field. To render an actual MCC tree, query `customer_client` (not `customer`) with `login_customer_id` set to the manager, which isn't implemented yet.

## UI notes

- `/oauth/consent`: compact scrollable property panels (count, ALL/NONE, filter), sticky Allow/Deny, "Account-Level Services" strip (GBP/GTM/Ads status + inline Connect that round-trips back via whitelisted relative `return_to`). Interactions ship via `next/script` — a raw injected `<script>` dies because of hydration; style tags must use `dangerouslySetInnerHTML` (text-content hydration mismatch otherwise).
- `/dashboard/properties`: tabs GA4 / GSC / GBP / GTM (entitlement-gated, live containers) / Ads (entitlement-gated, live customer accounts + descriptive names via per-customer GAQL — was hardcoded "Coming soon" until 2026-07-08, now mirrors the GTM tab's data-loader pattern exactly).
- Overview cards show live GBP location + GTM container counts (10-min in-process cache; null → descriptive fallback text).
- Every `/dashboard/*` route has a shared `loading.tsx` at the `dashboard/` segment (added 2026-07-08) — without it EVERY navigation blocks on full server render + data fetch before anything paints, since all dashboard pages are dynamically rendered (`getSession()` → `cookies()`). Sidebar links (`src/components/sidebar-link.tsx`) must NOT set `prefetch={false}` — that combined with the missing loading.tsx was the root cause of dashboard-wide "clicking anywhere isn't instant." Per-account Google API loops (GBP locations, GTM containers) in `properties/page.tsx` and `dashboard/page.tsx` must stay `Promise.all`, not serial `for` loops — that's the other major latency source on pages with multiple accounts.

## Gotchas (each cost real time)

- Some JSX strings contain **non-breaking spaces** (`GOOGLE\xa0ADS`, `TAG\xa0MANAGER`) — Edit-tool string matches fail; use Python for those replacements.
- **Local `.env` `DATABASE_URL` points at the PRODUCTION Railway Postgres.** Every `prisma migrate dev` / db command here touches prod. Additive migrations only; think twice.
- Scope truthfulness: the GSC callback records only scopes Google echoes (basic fallback if missing) — never over-claim `business.manage`/`analytics` or the dashboard lies while the API 403s.
- Pre-existing failing test: `tests/edge-cases.test.ts` API-key 10-key limit (route returns 201, test wants 400) — real missing guard, unrelated to the 2026-07 work.
- `mcp_debug_logs` + `usage_logs` capture every tool call; `/admin/errors` reads them. `usage_logs.service` ∈ gsc|ga4|gbp|gtm|ads.

## Pending / next

- End-to-end alert email test once `GMAIL_ALERT_*` env vars land in Railway.
- Google OAuth scope verification submission: `adwords` + 3 `tagmanager` scopes (users see "unverified" warning until then).
- Ads tab currently shows the flat `listAccessibleCustomers` result (managers + clients mixed). Consider a `customer_client` hierarchy query if the flat list confuses users with multiple MCCs.
- Retry/backoff in Google API wrappers (currently none anywhere).
- `scan_page_tags` runtime scanner (headless Chromium) — the "what actually fires on this URL" audit layer; GTM API only reads config.
- GTM edit tools: writes go to a new GTM workspace only, publish is a separate explicit tool.
- Flow B token/client cleanup needs a `refreshExpiresAt` column first (single `expiresAt` is the ACCESS token expiry — a naive cleanup would kill live refresh tokens).
