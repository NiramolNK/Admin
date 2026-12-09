# NiRM Connector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A hosted, manager-only, read-only MCP connector for NiRM at `https://nirmroster.vercel.app/api/mcp`, signed in with the NiRM login.

**Architecture:** One Vercel web-handler function (`api/mcp.js`) serving MCP Streamable HTTP (stateless) plus OAuth protected-resource metadata; Supabase Auth's OAuth 2.1 server issues the tokens; the function verifies them via JWKS, checks `profiles.role = 'manager'`, then reads data with the service-role key through a small shaping layer. A consent route in the React app approves the OAuth grant.

**Tech Stack:** Node 22 (Vercel), `@modelcontextprotocol/sdk` ^1.32, `jose` ^6, `zod` ^3, `@supabase/supabase-js` (already present), `node:test` for tests.

**Spec:** `docs/superpowers/specs/2026-12-09-nirm-connector-design.md`

## Global Constraints

- Repo `NiramolNK/Admin`, branch `CREA-HQ`; work on branch `nirm-connector`, Vercel builds previews on push.
- Only `profiles.role === 'manager'` may call any tool; everyone else gets HTTP 403 `{"error":"manager_only"}`.
- No tool ever returns these fields: `profiles.bank_name, bank_account_no, id_card, line_id, emergency_contact, personal_email`; `nirm-agents` record keys `taxId, idCard, bankName, bankAccount, phone, signatures, thaiName, email`; `nirm-invoices` keys `taxId, pdfUrl`.
- Read-only: no Supabase write except inserts into `mcp_audit`.
- Default row limit 200, max 1000, with `offset` paging.
- Connector display name "NiRM"; tool names exactly as in the spec table.
- Secrets only from env: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`.

## Review Focus

1. A valid NiRM token for a `t1` user calling `tools/call` → 403, and nothing logged to data tables. (Task 3 test)
2. An expired or wrongly-signed token → 401 with `WWW-Authenticate: Bearer resource_metadata="https://nirmroster.vercel.app/.well-known/oauth-protected-resource"` so claude.ai restarts login instead of showing a dead error. (Task 3 test)
3. `get_roster` for a month with no data (e.g. `2027-03`) → empty `rows` plus `note: "no roster saved for 2027-03"`, not a crash. (Task 4 test)
4. `list_agents` must never leak `taxId`/`idCard` even if a record gains new keys — allowlist, not blocklist. (Task 4 test)
5. `list_tickets` with `limit: 5000` → clamped to 1000 and `note` says so. (Task 5 test)

---

### Task 1: Supabase side — OAuth server, JWKS, audit table

**Files:**
- Create: `supabase/migrations/20261209_mcp_audit.sql`

**Interfaces:**
- Produces: Supabase discovery at `https://bequrilwgooesolepubv.supabase.co/.well-known/oauth-authorization-server/auth/v1` returning JSON with `registration_endpoint`; JWKS at `https://bequrilwgooesolepubv.supabase.co/auth/v1/.well-known/jwks.json` with ≥1 key; table `public.mcp_audit(id bigserial pk, user_id uuid, email text, tool text, args jsonb, ms int, ok boolean, created_at timestamptz default now())`, RLS enabled, no policies (service role only).

- [ ] **Step 1:** In Supabase → Auth → JWT Signing Keys, confirm an asymmetric (ES256/RS256) current key exists; if the project is on the legacy HS256 secret, create a new ES256 key and rotate (app keeps working — supabase-js follows the JWKS).
- [ ] **Step 2:** Verify: `WebFetch https://bequrilwgooesolepubv.supabase.co/auth/v1/.well-known/jwks.json` → JSON `keys` array non-empty.
- [ ] **Step 3:** Auth → OAuth Server: enable, authorization path `/oauth/consent` (site URL `https://nirmroster.vercel.app` so the full URL is `https://nirmroster.vercel.app/oauth/consent`), enable dynamic client registration.
- [ ] **Step 4:** Verify: `WebFetch https://bequrilwgooesolepubv.supabase.co/.well-known/oauth-authorization-server/auth/v1` → JSON with `authorization_endpoint`, `token_endpoint`, `registration_endpoint`, and `code_challenge_methods_supported` includes `S256`.
- [ ] **Step 5:** Write the migration with the table above + `alter table public.mcp_audit enable row level security;` and apply it with `mcp__Supabase__apply_migration` (name `mcp_audit`).
- [ ] **Step 6:** Verify: `select count(*) from mcp_audit` → 0.
- [ ] **Step 7:** Commit the migration file.

### Task 2: Dependencies and test harness

**Files:**
- Modify: `package.json` (deps + `"test": "node --test api/_lib/"`), `package-lock.json`
- Create: `api/_lib/README.md` (3 lines: what lives here, how to run tests)

- [ ] **Step 1:** `npm i @modelcontextprotocol/sdk@^1.32 jose@^6 zod@^3`
- [ ] **Step 2:** Add script `"test": "node --test api/_lib/"`; run `npm test` → "no tests" / 0 fail.
- [ ] **Step 3:** Confirm `vite build` still passes (`npm run build`).
- [ ] **Step 4:** Commit.

### Task 3: Auth gate

**Files:**
- Create: `api/_lib/auth.js`, `api/_lib/auth.test.js`

**Interfaces:**
- Produces: `async function authenticate(request: Request, { supabaseUrl, jwks, loadRole }) → { ok: true, user: { id, email, role } } | { ok: false, status: 401|403, body: object, headers: object }`. `jwks` is a `jose` key-resolver (`createRemoteJWKSet(new URL(supabaseUrl + '/auth/v1/.well-known/jwks.json'))` by default); `loadRole(userId) → Promise<string|null>` reads `profiles.role` with the service client (`select('role').eq('id', userId)`).
- Produces: `function unauthorizedHeaders(resourceUrl) → { 'WWW-Authenticate': 'Bearer resource_metadata="<resourceUrl>/.well-known/oauth-protected-resource"' }`.

- [ ] **Step 1: Write failing tests** (generate an ES256 key pair with `jose.generateKeyPair`, sign tokens with `iss = <supabaseUrl>/auth/v1`, `sub`, `email`, `exp`):
  - `rejects missing bearer` → `{ok:false,status:401}` and `headers['WWW-Authenticate']` contains `resource_metadata=`.
  - `rejects expired token` → 401.
  - `rejects token signed by another key` → 401.
  - `rejects non-manager` (loadRole → `'t1'`) → `{ok:false,status:403, body:{error:'manager_only'}}`.
  - `accepts manager` (loadRole → `'manager'`) → `{ok:true, user:{id, email, role:'manager'}}`.
- [ ] **Step 2:** Run `npm test` → 5 failures (module missing).
- [ ] **Step 3:** Implement `authenticate` with `jose.jwtVerify(token, jwks, { issuer })`; wrap verification errors into the 401 shape.
- [ ] **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Commit.

### Task 4: Data layer — readers and shaping

**Files:**
- Create: `api/_lib/data.js`, `api/_lib/data.test.js`, `api/_lib/fixtures/kv.json` (trimmed real shapes: one brand, two agents incl. one with `taxId`, one month of `allAsgn`/`allBrandAsgn`/`allExtraHrs`/`monthlyVol`/`agentPerf`, two invoices)

**Interfaces:**
- Consumes: a `db` object with `kvState(key) → Promise<any|null>` (`kv_state.value`), `kvRecords(domain) → Promise<any[]>` (`kv_records.value` where `deleted_at is null`), `from(table)` (supabase-js query builder). `makeDb(supabaseUrl, serviceKey)` builds the real one; tests pass a fake.
- Produces (all `async (db, args) → { rows: object[], note?: string, total?: number }`):
  - `overview(db)` → `{ months: string[], lockedMonths: string[], brands: number, agents: number, tickets: number, lastRosterUpdate }`
  - `listBrands(db, { includeOffboarded=false })` → rows `{ id, name, group, warehouse, platforms, startDate, offboarded }`
  - `listAgents(db, { includeInactive=false })` → rows `{ pcode, name, team, type, shifts, days, startDate, active, costDay }` — **allowlist exactly these keys**
  - `getRoster(db, { month })` → rows `{ date, pcode, name, shift }` from `nirm-allAsgn[month]`
  - `getBrandAllocation(db, { month, brand?, agent? })` → rows `{ date, shift, brandId, brand, pcode, name }` from `nirm-allBrandAsgn[month]`
  - `getChatVolume(db, { from, to, brand? })` → rows `{ month, brandId, brand, platform, chats }` from `nirm-monthlyVol`
  - `getExtraHours(db, { month, agent? })` → rows `{ date, pcode, name, hours, multiplier }` from `nirm-allExtraHrs[month]` (key `"<pcode>_<date>"`, value `{h, x}`)
  - `getAgentPerformance(db, { month })` → rows `{ agent, replied }` from `nirm-agentPerf[month]`
  - `getDailyTally(db, { from, to, agent? })` → rows `{ date, shift, pcode, brandId, platform, count, confirmedTotal }` = `sum(delta)` grouped from `daily_tally` joined to `shift_submission`
  - `listTickets(db, { from, to, brand?, status?, channel?, limit=200, offset=0 })` → rows from `v_ticket_sla` `{ id, brand, channel, status, owner, subject, createdAt, firstResponseAt, resolvedAt, closedAt, slaTargetMin, frtElapsedMin, frtFlag, resFlag, slaFlag, isOpen }`, `total`
  - `getTicket(db, { id })` → `{ ticket: <same shape + category, priority, platform, orderRef, csat>, messages: [{ at, direction, author, channel, body }] }` (no `customer_email`, `customer_phone`, `meta`)
  - `getSlaReport(db, { from, to, brand? })` → rows per brand `{ brand, total, open, breached, atRisk, metFrt, missedFrt, frtAchievementPct }` from `v_ticket_sla` flags
  - `getInvoiceSummary(db, { month })` → rows `{ pcode, name, period, days, otDays, extraHours, amount, status, batchId, sentAt, confirmedAt }` from `kv_records nirm-invoices` + `invoice_sends`; `taxId`/`pdfUrl` dropped
  - `getTodayNotes(db, { from, to })` → rows `{ forDate, untilDate, brand, reason, body, author }`
  - `clampLimit(limit) → { limit, note? }` (default 200, max 1000)

- [ ] **Step 1: Write failing tests** against the fixture fake:
  - `listAgents strips personal fields` — result keys ⊆ allowlist, `taxId` absent.
  - `getRoster unknown month` → `rows: []`, `note: 'no roster saved for 2027-03'`.
  - `getExtraHours parses "<pcode>_<date>" keys` → `{ pcode:'02', date:'2026-07-26', hours:3, multiplier:1 }`.
  - `getChatVolume filters by brand and range` (fixture has two months).
  - `clampLimit(5000)` → `{ limit: 1000, note: 'limit capped at 1000' }`.
  - `getInvoiceSummary drops taxId and pdfUrl`.
  - `getSlaReport counts flags` (fake `from('v_ticket_sla')` returns 4 rows: met, missed, open-breach, open-ok → `{ total:4, open:2, breached:1, metFrt:1, missedFrt:1, frtAchievementPct:50 }`).
- [ ] **Step 2:** `npm test` → fail.
- [ ] **Step 3:** Implement `data.js`. Agent names resolve via `nirm-agents` (`id` = pcode). Brand names via `nirm-brands`. Dates are `YYYY-MM-DD`, months `YYYY-MM`, Asia/Bangkok.
- [ ] **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Commit.

### Task 5: Tool registry

**Files:**
- Create: `api/_lib/tools.js`, `api/_lib/tools.test.js`

**Interfaces:**
- Consumes: every reader from Task 4.
- Produces: `function registerTools(server: McpServer, db, { audit(userId,email,tool,args,ms,ok) })` registering the 14 tools with exact spec names (`nirm_overview`, `list_brands`, `list_agents`, `get_roster`, `get_brand_allocation`, `get_chat_volume`, `get_extra_hours`, `get_agent_performance`, `get_daily_tally`, `list_tickets`, `get_ticket`, `get_sla_report`, `get_invoice_summary`, `get_today_notes`). Zod input schemas: `month: z.string().regex(/^\d{4}-\d{2}$/)`, dates `z.string().regex(/^\d{4}-\d{2}-\d{2}$/)`, `limit: z.number().int().min(1).optional()`, `offset: z.number().int().min(0).optional()`. Each tool returns `{ content: [{ type: 'text', text: JSON.stringify(result) }] }`; the `nirm_overview` description tells Claude to call it first and lists the other tools in one line each.

- [ ] **Step 1: Write failing tests**: build an `McpServer`, call `registerTools` with the fixture db and a recording `audit`; connect over an in-memory transport pair (`InMemoryTransport.createLinkedPair()`) with a `Client`; assert `listTools()` returns exactly the 14 names; `callTool({name:'list_tickets', arguments:{from:'2026-11-01', to:'2026-11-30', limit:5000}})` → parsed text has `note` containing `capped`; audit recorder received `tool:'list_tickets', ok:true`; `callTool({name:'get_roster', arguments:{month:'bad'}})` → `isError: true`.
- [ ] **Step 2:** `npm test` → fail.
- [ ] **Step 3:** Implement with `server.registerTool(name, { description, inputSchema }, handler)`; wrap handlers to time, audit, and convert thrown errors to `{ isError: true, content:[{type:'text', text: message}] }`.
- [ ] **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Commit.

### Task 6: HTTP endpoint, discovery, rate limit

**Files:**
- Create: `api/mcp.js`, `api/oauth-protected-resource.js`
- Modify: `vercel.json` (create if absent) — rewrite `/.well-known/oauth-protected-resource` → `/api/oauth-protected-resource`; `functions: { "api/mcp.js": { "maxDuration": 30 } }`

**Interfaces:**
- Consumes: `authenticate` (Task 3), `makeDb` (Task 4), `registerTools` (Task 5).
- Produces: `export async function POST(request)` / `GET` / `DELETE` in `api/mcp.js` using `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })` (stateless; new `McpServer` per request, name `nirm`, version from package.json). `OPTIONS` returns CORS headers `Access-Control-Allow-Origin: *`, `Allow-Headers: authorization, content-type, mcp-session-id, mcp-protocol-version`. `api/oauth-protected-resource.js` `GET` returns `{ resource: 'https://nirmroster.vercel.app/api/mcp', authorization_servers: ['https://bequrilwgooesolepubv.supabase.co/auth/v1'], bearer_methods_supported: ['header'], scopes_supported: ['openid','email'] }` (resource host taken from the request so previews work).
- Rate limit: in-memory map per `user.id`, 60 calls per 60 s → 429 `{ error: 'rate_limited' }`.
- Audit: `insert into mcp_audit` via service client; failures swallowed (logged to console).

- [ ] **Step 1:** Write `api/mcp.js` and `api/oauth-protected-resource.js` per the interface above (no unit test — covered by Task 7's live checks). 401 responses use `unauthorizedHeaders(resourceBase)`.
- [ ] **Step 2:** Local smoke: `node -e` script that imports `POST`, sends an `initialize` JSON-RPC body with no Authorization → expect 401 with `WWW-Authenticate` header; with a token minted from a local key (not Supabase) → 401.
- [ ] **Step 3:** `npm run build` passes (Vite must not try to bundle `api/`).
- [ ] **Step 4:** Commit.

### Task 7: Consent page in the app

**Files:**
- Create: `src/OAuthConsent.jsx`
- Modify: `src/App.jsx` — route: when `location.pathname === '/oauth/consent'` render `<OAuthConsent />` before anything else (it is a path, not a hash, because Supabase redirects to a path; Vercel's SPA fallback already serves `index.html` for unknown paths — confirm in `vercel.json` rewrites, add `{ "source": "/oauth/consent", "destination": "/index.html" }` if needed).

**Interfaces:**
- Consumes: `supabase` client from `src/supabase.js`; `getProfile()` (existing role resolver in `src/supabase.js` ~line 521).
- Produces: page states: (a) not signed in → existing login card, then back to (b); (b) loading `supabase.auth.oauth.getAuthorizationDetails(authorization_id from URL)`; (c) manager → card "Claude wants to connect to your NiRM account" with client name, **Allow** → `approveAuthorization(authorization_id)` then `window.location = redirect_url`, **Deny** → `denyAuthorization` then redirect; (d) non-manager → "Only managers can connect Claude to NiRM" + Deny only; (e) error text if `authorization_id` is missing.

- [ ] **Step 1:** Implement the component (match the login card's classes; wordmark from `public/nirm-wordmark.png`).
- [ ] **Step 2:** Wire the route in `App.jsx`; `npm run build` passes.
- [ ] **Step 3:** Commit.

### Task 8: Preview deploy and live verification

**Files:**
- Create: project doc `claude/nirm-connector-2026-12-09.md` (connector URL, how to add in claude.ai, what the tools are, how to revoke)

- [ ] **Step 1:** Add Vercel env vars `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` for Preview + Production (via Vercel dashboard; the service key from Supabase → API).
- [ ] **Step 2:** Push branch `nirm-connector` (Claude pushes if `add_repo` with push access succeeds; otherwise deliver the branch as a patch/zip for April's GitHub Desktop working copy). Note the preview URL.
- [ ] **Step 3:** Verify `GET <preview>/.well-known/oauth-protected-resource` → JSON with `authorization_servers`; `POST <preview>/api/mcp` without auth → 401 + `WWW-Authenticate`.
- [ ] **Step 4:** April adds connector `NiRM` with URL `<preview>/api/mcp` in claude.ai → Supabase login → consent → runs `nirm_overview`, `get_sla_report` for last month, `get_extra_hours` for the current month. Confirm numbers match the app.
- [ ] **Step 5:** A T1 login at the consent page sees "Only managers…" and cannot Allow; a T1 token at `/api/mcp` gets 403 (check with a token from a test T1 session).
- [ ] **Step 6:** `select tool, count(*) from mcp_audit group by 1` shows the calls.
- [ ] **Step 7:** Merge `nirm-connector` → `CREA-HQ`; re-add the connector with the production URL `https://nirmroster.vercel.app/api/mcp`; Prim adds it.
- [ ] **Step 8:** Write the project doc and update memory (`nirm-roster.md`): connector live, URL, scope.
