// Auth gate for the NiRM connector.
//
// Every MCP request carries a Supabase-issued access token (OAuth 2.1 server,
// ES256). We verify it against the project JWKS, then look the user's role up
// in `profiles`. Only `manager` passes — the connector is manager-only by
// design (docs/superpowers/specs/2026-12-09-nirm-connector-design.md).
import { createRemoteJWKSet, jwtVerify } from "jose";

export function unauthorizedHeaders(resourceBase) {
  return {
    "WWW-Authenticate": `Bearer resource_metadata="${resourceBase}/.well-known/oauth-protected-resource"`,
  };
}

const jwksCache = new Map();
export function remoteJwks(supabaseUrl) {
  if (!jwksCache.has(supabaseUrl)) {
    jwksCache.set(supabaseUrl, createRemoteJWKSet(new URL(supabaseUrl + "/auth/v1/.well-known/jwks.json")));
  }
  return jwksCache.get(supabaseUrl);
}

function resourceBaseOf(request) {
  const u = new URL(request.url);
  return `${u.protocol}//${u.host}`;
}

export async function authenticate(request, { supabaseUrl, jwks = remoteJwks(supabaseUrl), loadRole }) {
  const base = resourceBaseOf(request);
  const deny401 = (error) => ({ ok: false, status: 401, body: { error }, headers: unauthorizedHeaders(base) });

  const auth = request.headers.get("authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  if (!m) return deny401("missing_token");

  let payload;
  try {
    ({ payload } = await jwtVerify(m[1], jwks, { issuer: supabaseUrl + "/auth/v1" }));
  } catch (e) {
    return deny401("invalid_token");
  }
  if (!payload.sub) return deny401("invalid_token");

  const role = await loadRole(payload.sub);
  if (role !== "manager") {
    return { ok: false, status: 403, body: { error: "manager_only" }, headers: {} };
  }
  return { ok: true, user: { id: payload.sub, email: payload.email ?? null, role } };
}
