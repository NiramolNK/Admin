import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT, createLocalJWKSet, exportJWK } from "jose";
import { authenticate, unauthorizedHeaders } from "./auth.js";

const supabaseUrl = "https://example.supabase.co";
const issuer = supabaseUrl + "/auth/v1";

async function setup() {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "k1"; jwk.alg = "ES256";
  const jwks = createLocalJWKSet({ keys: [jwk] });
  const sign = (claims = {}, key = privateKey, exp = "10m") =>
    new SignJWT({ email: "april@crea.asia", ...claims })
      .setProtectedHeader({ alg: "ES256", kid: "k1" })
      .setIssuer(issuer).setSubject("user-1").setIssuedAt().setExpirationTime(exp)
      .sign(key);
  return { jwks, sign, privateKey };
}
const req = (token) => new Request("https://nirmroster.vercel.app/api/mcp", {
  method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {},
});

test("rejects missing bearer with resource metadata header", async () => {
  const { jwks } = await setup();
  const r = await authenticate(req(null), { supabaseUrl, jwks, loadRole: async () => "manager" });
  assert.equal(r.ok, false);
  assert.equal(r.status, 401);
  assert.match(r.headers["WWW-Authenticate"], /resource_metadata="https:\/\/nirmroster\.vercel\.app\/\.well-known\/oauth-protected-resource"/);
});

test("rejects expired token", async () => {
  const { jwks, sign } = await setup();
  const r = await authenticate(req(await sign({}, undefined, "-1m")), { supabaseUrl, jwks, loadRole: async () => "manager" });
  assert.equal(r.status, 401);
});

test("rejects token signed by another key", async () => {
  const { jwks } = await setup();
  const other = await setup();
  const r = await authenticate(req(await other.sign()), { supabaseUrl, jwks, loadRole: async () => "manager" });
  assert.equal(r.status, 401);
});

test("rejects non-manager with 403 manager_only", async () => {
  const { jwks, sign } = await setup();
  let asked = null;
  const r = await authenticate(req(await sign()), { supabaseUrl, jwks, loadRole: async (id) => { asked = id; return "t1"; } });
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
  assert.deepEqual(r.body, { error: "manager_only" });
  assert.equal(asked, "user-1");
});

test("accepts manager", async () => {
  const { jwks, sign } = await setup();
  const r = await authenticate(req(await sign()), { supabaseUrl, jwks, loadRole: async () => "manager" });
  assert.deepEqual(r, { ok: true, user: { id: "user-1", email: "april@crea.asia", role: "manager" } });
});

test("unauthorizedHeaders builds the metadata pointer", () => {
  assert.deepEqual(unauthorizedHeaders("https://x.test"), {
    "WWW-Authenticate": 'Bearer resource_metadata="https://x.test/.well-known/oauth-protected-resource"',
  });
});
