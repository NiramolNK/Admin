// OAuth 2.0 Protected Resource Metadata (RFC 9728) for the NiRM connector.
// Served at /.well-known/oauth-protected-resource via the vercel.json rewrite.
// Tells claude.ai which authorization server (Supabase Auth) issues tokens
// for /api/mcp, so the connector login flow discovers itself.
const SUPABASE_URL = process.env.SUPABASE_URL || "https://bequrilwgooesolepubv.supabase.co";

export async function GET(request) {
  const u = new URL(request.url);
  const body = {
    resource: `${u.protocol}//${u.host}/api/mcp`,
    authorization_servers: [`${SUPABASE_URL}/auth/v1`],
    bearer_methods_supported: ["header"],
    scopes_supported: ["openid", "email"],
    resource_name: "NiRM",
  };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
  });
}
export const OPTIONS = async () => new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" } });
