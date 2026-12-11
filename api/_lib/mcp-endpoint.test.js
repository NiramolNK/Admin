import { test } from "node:test";
import assert from "node:assert/strict";

test("POST /api/mcp without a token is 401 even when env is unset", async () => {
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const { POST } = await import("../mcp.js");
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  const r = await POST(new Request("https://nirmroster.vercel.app/api/mcp", { method: "POST", headers: { "content-type": "application/json" }, body }));
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate"), /resource_metadata=/);
});
