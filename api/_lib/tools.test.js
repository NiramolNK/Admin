import { test } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { fakeDb } from "./fakeDb.js";
import { registerTools, TOOL_NAMES } from "./tools.js";

async function harness() {
  const audits = [];
  const server = new McpServer({ name: "nirm", version: "test" });
  registerTools(server, fakeDb(), { audit: async (e) => audits.push(e) });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "t", version: "0" });
  await client.connect(c);
  return { client, audits };
}
const parse = (r) => JSON.parse(r.content[0].text);

test("registers exactly the 14 spec tools", async () => {
  const { client } = await harness();
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, [...TOOL_NAMES].sort());
  assert.equal(names.length, 14);
});

test("list_tickets caps limit and audits the call", async () => {
  const { client, audits } = await harness();
  const r = await client.callTool({ name: "list_tickets", arguments: { from: "2026-11-01", to: "2026-11-30", limit: 5000 } });
  const body = parse(r);
  assert.match(body.note, /capped/);
  assert.equal(body.total, 4);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].tool, "list_tickets");
  assert.equal(audits[0].ok, true);
  assert.equal(typeof audits[0].ms, "number");
});

test("bad month argument is a tool error, not a crash", async () => {
  const { client, audits } = await harness();
  const r = await client.callTool({ name: "get_roster", arguments: { month: "bad" } });
  assert.equal(r.isError, true);
  assert.equal(audits.length, 0, "validation failures are not audited as calls");
});

test("nirm_overview returns counts", async () => {
  const { client } = await harness();
  const body = parse(await client.callTool({ name: "nirm_overview", arguments: {} }));
  assert.equal(body.brands, 2);
});
