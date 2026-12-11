// ════════════════════════════════════════════════════════════════════════════
// Vercel Function — /api/mcp  (NiRM connector)
//
// Hosted MCP server (Streamable HTTP, stateless) that managers add in
// claude.ai → Settings → Connectors. Sign-in is the NiRM login via the
// Supabase OAuth 2.1 server; only `profiles.role = 'manager'` may call tools.
// All tools are read-only. See docs/superpowers/specs/2026-12-09-nirm-connector-design.md.
//
// Env (Vercel → Settings → Environment Variables, Preview + Production):
//   SUPABASE_URL                e.g. https://bequrilwgooesolepubv.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY   server-side only, never shipped to the client
// ════════════════════════════════════════════════════════════════════════════
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticate } from "./_lib/auth.js";
import { makeDb } from "./_lib/data.js";
import { registerTools } from "./_lib/tools.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, mcp-session-id, mcp-protocol-version",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version, www-authenticate",
};
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS, ...headers } });

// The project URL is public (it is in the client bundle too); only the key is secret.
const SUPABASE_URL = () => process.env.SUPABASE_URL || "https://bequrilwgooesolepubv.supabase.co";

let _db = null;
function db() {
  if (!_db) {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY not configured in Vercel");
    _db = makeDb(SUPABASE_URL(), key);
  }
  return _db;
}

// Per-user rate limit, 60 calls / 60 s, per warm instance.
const RATE = { max: 60, windowMs: 60_000 };
const buckets = new Map();
function rateLimited(userId) {
  const now = Date.now();
  const b = buckets.get(userId) ?? { start: now, n: 0 };
  if (now - b.start > RATE.windowMs) { b.start = now; b.n = 0; }
  b.n++;
  buckets.set(userId, b);
  return b.n > RATE.max;
}

async function loadRole(userId) {
  const { data, error } = await db().sb.from("profiles").select("role").eq("id", userId).maybeSingle();
  if (error) throw new Error(error.message);
  return data?.role ?? null;
}

async function handle(request) {
  const auth = await authenticate(request, { supabaseUrl: SUPABASE_URL(), loadRole });
  if (!auth.ok) return json(auth.status, auth.body, auth.headers);
  if (rateLimited(auth.user.id)) return json(429, { error: "rate_limited" });

  const server = new McpServer({ name: "nirm", version: "1.0.0" });
  registerTools(server, db(), {
    audit: async (e) => {
      try {
        await db().sb.from("mcp_audit").insert({ user_id: auth.user.id, email: auth.user.email, tool: e.tool, args: e.args, ms: e.ms, ok: e.ok });
      } catch (err) { console.error("[mcp] audit insert failed", err?.message ?? err); }
    },
  });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(request);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

export async function POST(request) {
  try { return await handle(request); }
  catch (e) { console.error("[mcp]", e); return json(500, { error: "server_error", message: e?.message ?? String(e) }); }
}
export const GET = POST;
export const DELETE = POST;
export async function OPTIONS() { return new Response(null, { status: 204, headers: CORS }); }
