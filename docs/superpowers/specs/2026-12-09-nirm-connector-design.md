# NiRM Connector — design

**Date:** 9 Dec 2026 · **Owner:** April · **Status:** draft for approval

## Intent

A hosted NiRM connector that April and Prim add once in claude.ai (Settings → Connectors) and then use from any device to ask report questions about the CS roster and Service CRM — "ticket volume by brand last week", "who is over SLA", "extra hours this month", "chat volume trend for Nestlé brands", "allocation gaps next week". Today the only NiRM MCP is a local server on April's laptop (Oct 2026), usable only in Claude Desktop on that machine.

**Who:** NiRM managers only (the two `profiles.role = 'manager'` accounts). Nobody else can connect.

**Why:** manager reporting without the laptop, from claude.ai and this project, and without hand-exporting from NiRM tabs.

## Goals

- Sign in with the normal NiRM login from the connector prompt; no shared keys, no separate accounts.
- Read-only tools covering roster, brand allocation, chat volume, extra hours, agent performance, Service CRM tickets/SLA, and invoice totals.
- Same access rules as the app: manager-only; invoice data is manager-only in the app, so it's in scope here but still manager-gated.
- Lives in the existing Admin repo and deploys with the app (Vercel on push). Nothing new to host.

## Non-goals

- No writes: no shift edits, no ticket replies, no payroll/"Share to Finance", no Today Notes posting. v1 is reporting only.
- No agent/T1/T2 access. (Could be added later by relaxing the role check and scoping rows.)
- No Password Keeper / `brand_credentials` tool. Not reporting data.
- No personal fields from `profiles` (bank account, ID card, LINE, emergency contact, personal email) are ever returned by any tool.
- Not the DONE / NiRM One platform; this is NiRM Roster + Service CRM only.

## Anti-goals (what would make it a failure)

- A URL that works without a login, or that a T1 login can use. The anti-bot/lockdown work from October must not be undone by a side door.
- A connector that returns raw `kv_state` blobs and leaves Claude to guess the shape. Tools return shaped, labelled rows.
- Payroll figures that differ from the app's Invoice tab because the tool re-derived them differently. Invoice totals come from the same stored invoice records the app uses.

## Constraints

- Repo: `NiramolNK/Admin`, branch `CREA-HQ`. Vercel builds on push; April pushes from GitHub Desktop, or lets Claude push from the laptop working copy when she says so (Nov 9 precedent). Files are delivered into the working copy either way.
- Existing `api/` functions are plain Vercel Node serverless functions (not Next.js). The MCP endpoint follows the same shape.
- Roster data lives in `kv_state` JSON blobs (`nirm-brands`, `nirm-allAsgn`, `nirm-allBrandAsgn`, `nirm-allExtraHrs`, `nirm-monthlyVol`, `nirm-agentPerf`, `nirm-userProfiles`, `nirm-lockedMonths`, `nirm-fulltimeSalary`) and per-record rows in `kv_records` (domains `nirm-agents`, `nirm-invoices`). Service CRM lives in real tables (`tickets`, `messages`, `daily_tally`, `shift_submission`, `invoice_sends`, `daily_notices`, `mail_log`). The connector reads what the app reads.
- Supabase project `bequrilwgooesolepubv`. Supabase changes (enabling OAuth server, any helper SQL) are done by Claude via the Supabase connector, not handed to April.
- Supabase OAuth 2.1 server is in public beta (free on all plans). If it ever breaks, the fallback is a short-lived personal token issued from inside NiRM (manager-only page) — not a static key.

## Approaches considered

1. **Vercel route in the Admin repo + Supabase OAuth server — chosen.** `/api/mcp` beside the existing `cs-sync`/`cusp-sync`. Sign-in is the NiRM login via Supabase's built-in OAuth 2.1 server (dynamic client registration, which claude.ai's connector flow expects). Same repo, same deploy, no new service. Trade-off: one more thing in the app codebase; a small consent page added to the app.
2. **Supabase Edge Function.** Same auth, server next to the DB and the existing edge functions. Rejected for v1: Deno rather than the Node the `api/` folder already uses, slower cold starts for a chatty tool, and a second deploy path to manage.
3. **Token-in-URL, no login.** Fastest, but a leaked link is manager-level read access. Rejected — cuts against the October lockdown.

## Design

### Pieces

1. **`api/mcp.js`** — Vercel serverless function, MCP Streamable HTTP (stateless), built on `@modelcontextprotocol/sdk`. Also serves `/.well-known/oauth-protected-resource` (via `vercel.json` rewrite) pointing at the Supabase authorization server so claude.ai discovers the login flow automatically.
2. **Auth gate** — every request must carry a Supabase-issued access token (Bearer). The function verifies it against the project JWKS, loads `profiles.role` for that user, and rejects anything that isn't `manager` with 403. Data reads then use the service-role key (server-side only, Vercel env var `SUPABASE_SERVICE_ROLE_KEY`), because the manager check has already been made and RLS on `kv_state`/`kv_records` is written for the browser session shape.
3. **Consent page** — Supabase's OAuth server needs an authorization page inside the app. New hash route `#/oauth/consent` in `App.jsx` (small component): if not logged in, show the normal NiRM login; then "Claude wants to connect to your NiRM account — Allow / Deny", wired to `supabase.auth.oauth.getAuthorizationDetails()` / `approveAuthorization()` / `denyAuthorization()`. Non-managers see "Only managers can connect Claude to NiRM" and a Deny-only button.
4. **Supabase settings** — enable OAuth 2.1 server, set authorization path to the consent route, enable dynamic client registration (required for claude.ai). Done through the Supabase connector/dashboard by Claude; reversible.

### Tools (v1, all read-only)

| Tool | Returns |
|---|---|
| `nirm_overview` | What data exists, month range available, locked months, counts. Call first. |
| `list_brands` | Brands with id, name, group, warehouse, platforms, offboarded flag, start date. |
| `list_agents` | Agents with PCode, name, type (PT/FT), start date, active flag. No personal fields. |
| `get_roster` (month) | Shift assignments per day per agent for the month, from `nirm-allAsgn`. |
| `get_brand_allocation` (month, brand?, agent?) | Who covers which brand per shift, from `nirm-allBrandAsgn`. |
| `get_chat_volume` (month or range, brand?) | Chats per brand per platform, from `nirm-monthlyVol`. |
| `get_extra_hours` (month, agent?) | Extra-hours entries, from `nirm-allExtraHrs`. |
| `get_agent_performance` (month) | Replied counts per agent, from `nirm-agentPerf`. |
| `get_daily_tally` (date range, agent?) | Daily counts from `daily_tally` + `shift_submission`. |
| `list_tickets` (range, brand?, status?, channel?, limit) | Service CRM tickets with status, brand, channel, created/closed, SLA state. |
| `get_ticket` (id) | One ticket with its message timeline (text only, no attachments). |
| `get_sla_report` (range, brand?) | Open/overdue/closed-in-time counts using the app's working-hours SLA rule. |
| `get_invoice_summary` (month) | Per-agent invoice totals and batch status (`nirm-invoices` + `invoice_sends`). Manager-only like everything else. |
| `get_today_notes` (range) | Daily notices posted to the team. |

Each tool returns JSON rows with plain-English field names, plus a `note` when a month is locked or data is partial. Row limits default to 200 with paging. The SLA rule (working days/hours, not wall clock) is reused from the app's code, not reimplemented.

### Reporting from claude.ai

No "report" tool in v1: Claude composes reports from the tools above (that is what it's good at). If a recurring report emerges, it becomes a preset tool in v2.

### Security notes

- Service-role key only in Vercel env; never in the client bundle.
- `profiles` reads select only `id, username, role, display_name`.
- Every tool call logged to a new `mcp_audit` table (user, tool, args, ms) so manager usage is visible. (Claude's call — small, cheap, matches `mail_log` precedent.)
- Rate limit per user (60 calls/min) in the function.

### Calls made during the builder check (Claude's, flag if wrong)

- Token verification needs the project's asymmetric JWT signing key (JWKS). If the project is still on the legacy shared secret, the builder enables the new signing key in Supabase → Auth → JWT Keys first; the app keeps working through the rotation.
- The working-hours SLA rule currently lives in the React code. The builder moves it into `src/sla.js` (plain module, no React) and imports it from both the app and `api/mcp.js`, so there is one implementation.
- Vercel preview deployments get the same `SUPABASE_SERVICE_ROLE_KEY` env var as production (scoped to Preview + Production). The consent route is registered with Supabase once, using the production URL; preview testing of the MCP endpoint itself uses the preview URL.
- Connector display name: **NiRM**.

## Left to the builder

- Exact SDK transport wiring for a plain Vercel function (stateless `WebStandardStreamableHTTPServerTransport` or equivalent).
- Response shaping of the `kv_state` blobs into rows; pagination details.
- Whether `vercel.json` needs a function timeout bump for the larger blobs (`nirm-allBrandAsgn` ≈ 400 KB).
- Consent page styling (match the login card).

## Rollout

1. Enable Supabase OAuth server + DCR; deploy `api/mcp.js` + consent route to a Vercel preview.
2. April adds the connector in claude.ai, signs in as herself, runs `nirm_overview` and two or three report questions.
3. Confirm a T1 login is refused at the consent page.
4. Merge to CREA-HQ (production). Prim adds the connector.
5. Write the project doc `claude/nirm-connector-2026-12-09.md` with the connector URL and how to add it.
