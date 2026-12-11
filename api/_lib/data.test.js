import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDb } from "./fakeDb.js";
import * as d from "./data.js";

const db = fakeDb();
const AGENT_KEYS = ["pcode", "name", "team", "type", "shifts", "days", "startDate", "active", "costDay"];

test("listAgents strips personal fields (allowlist)", async () => {
  const { rows } = await d.listAgents(db, { includeInactive: true });
  assert.equal(rows.length, 2);
  for (const r of rows) {
    for (const k of Object.keys(r)) assert.ok(AGENT_KEYS.includes(k), `unexpected key ${k}`);
    assert.equal(r.taxId, undefined);
    assert.equal(r.idCard, undefined);
  }
  assert.equal(rows[0].type, "PT");
});

test("listAgents hides inactive by default", async () => {
  const { rows } = await d.listAgents(db, {});
  assert.deepEqual(rows.map((r) => r.pcode), ["01"]);
});

test("listBrands hides offboarded by default", async () => {
  const { rows } = await d.listBrands(db, {});
  assert.deepEqual(rows.map((r) => r.id), ["b01"]);
  assert.deepEqual(rows[0], { id: "b01", name: "Brand One-IN", group: "", warehouse: "IN", platforms: ["Shopee", "Lazada"], startDate: "2026-01-01", offboarded: false });
});

test("getRoster unknown month returns empty rows with a note", async () => {
  const r = await d.getRoster(db, { month: "2027-03" });
  assert.deepEqual(r.rows, []);
  assert.equal(r.note, "no roster saved for 2027-03");
});

test("getRoster resolves names and flags locked months", async () => {
  const r = await d.getRoster(db, { month: "2026-07" });
  assert.deepEqual(r.rows[0], { date: "2026-07-01", pcode: "01", name: "Alfa", shift: "M" });
  assert.equal(r.rows.length, 3);
  assert.match(r.note, /locked/);
});

test("getBrandAllocation parses brand_date_shift_platform keys and filters by brand", async () => {
  const r = await d.getBrandAllocation(db, { month: "2026-07", brand: "b03" });
  assert.deepEqual(r.rows, [
    { date: "2026-07-01", shift: "M", platform: "Shopee", brandId: "b03", brand: "Brand Three-IN", agent: "Alfa" },
    { date: "2026-07-01", shift: "M", platform: "Shopee", brandId: "b03", brand: "Brand Three-IN", agent: "Bee" },
  ]);
});

test("getExtraHours parses pcode_date keys", async () => {
  const r = await d.getExtraHours(db, { month: "2026-07", agent: "02" });
  assert.deepEqual(r.rows, [{ date: "2026-07-26", pcode: "02", name: "Bee", hours: 3, multiplier: 1 }]);
});

test("getChatVolume filters by range and brand", async () => {
  const r = await d.getChatVolume(db, { from: "2026-07", to: "2026-07", brand: "b01" });
  assert.deepEqual(r.rows, [
    { month: "2026-07", brandId: "b01", brand: "Brand One-IN", platform: "Shopee", chats: 126 },
    { month: "2026-07", brandId: "b01", brand: "Brand One-IN", platform: "Lazada", chats: 16 },
  ]);
});

test("getAgentPerformance", async () => {
  const r = await d.getAgentPerformance(db, { month: "2026-07" });
  assert.deepEqual(r.rows[0], { agent: "Alfa PT", replied: 11910 });
});

test("clampLimit caps at 1000", () => {
  assert.deepEqual(d.clampLimit(5000), { limit: 1000, note: "limit capped at 1000" });
  assert.deepEqual(d.clampLimit(undefined), { limit: 200 });
});

test("getInvoiceSummary drops taxId and pdfUrl and joins sends", async () => {
  const r = await d.getInvoiceSummary(db, { month: "2026-07" });
  assert.equal(r.rows.length, 2);
  const a = r.rows.find((x) => x.pcode === "01");
  assert.equal(a.taxId, undefined);
  assert.equal(a.pdfUrl, undefined);
  assert.equal(a.bankAccount, undefined);
  assert.equal(a.netAmount, 9894);
  assert.equal(a.sentAt, "2026-08-20T09:20:06Z");
  assert.equal(r.totals.netAmount, 9894 + 5383.5);
});

test("getSlaReport counts flags per brand", async () => {
  const r = await d.getSlaReport(db, { from: "2026-11-01", to: "2026-11-30" });
  const b1 = r.rows.find((x) => x.brand === "Brand One-IN");
  assert.deepEqual(b1, { brand: "Brand One-IN", total: 3, open: 1, openBreached: 1, openAtRisk: 0, answered: 2, metFrt: 1, missedFrt: 1, frtAchievementPct: 50 });
  assert.equal(r.totals.total, 4);
});

test("listTickets maps view rows and pages", async () => {
  const r = await d.listTickets(db, { from: "2026-11-01", to: "2026-11-30", limit: 2, offset: 1 });
  assert.equal(r.total, 4);
  assert.equal(r.rows.length, 2);
  assert.deepEqual(Object.keys(r.rows[0]).sort(), ["brand", "channel", "closedAt", "createdAt", "firstResponseAt", "frtElapsedMin", "frtFlag", "id", "isOpen", "owner", "resFlag", "resolvedAt", "slaFlag", "slaTargetMin", "status", "subject"].sort());
});

test("getTicket omits customer contact and meta", async () => {
  const r = await d.getTicket(db, { id: 1 });
  assert.equal(r.ticket.customerEmail, undefined);
  assert.equal(r.ticket.meta, undefined);
  assert.equal(r.ticket.orderRef, "123");
  assert.deepEqual(r.messages, [{ at: "2026-11-03T03:00:00Z", direction: "in", channel: "email", author: "customer@example.test", body: "hello" }]);
});

test("getDailyTally sums deltas and joins confirmed totals", async () => {
  const r = await d.getDailyTally(db, { from: "2026-08-01", to: "2026-08-31" });
  assert.deepEqual(r.rows, [{ date: "2026-08-19", shift: "M", pcode: "02", name: "Bee", brandId: "b03", brand: "Brand Three-IN", platform: "Amaze", count: 2, confirmedTotal: 2 }]);
});

test("getTodayNotes", async () => {
  const r = await d.getTodayNotes(db, { from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual(r.rows, [{ forDate: "2026-12-01", untilDate: "2026-12-02", brand: "GroupX", reason: "promo", body: "Watch the 12.12 queue", author: "Manager" }]);
});

test("overview", async () => {
  const r = await d.overview(db);
  assert.deepEqual(r.lockedMonths, ["2026-06", "2026-07"]);
  assert.equal(r.brands, 2);
  assert.equal(r.agents, 2);
  assert.ok(r.rosterMonths.includes("2026-07"));
});
