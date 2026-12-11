// Tool registry for the NiRM connector. 14 read-only tools, names fixed by
// docs/superpowers/specs/2026-12-09-nirm-connector-design.md.
import { z } from "zod";
import * as d from "./data.js";

const month = z.string().regex(/^\d{4}-\d{2}$/, "YYYY-MM").describe("Month, YYYY-MM (Asia/Bangkok)");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").describe("Date, YYYY-MM-DD");
const limit = z.number().int().min(1).optional().describe("Rows per page (default 200, max 1000)");
const offset = z.number().int().min(0).optional().describe("Rows to skip for paging");
const brand = z.string().optional().describe("Brand id (e.g. b01) or exact brand name");
const agent = z.string().optional().describe("Agent PCode, e.g. 01");

const TOOLS = [
  ["nirm_overview", "Call this first. Returns what NiRM data exists: brand and agent counts, which months have a roster, which months are locked (finalised), ticket count. Other tools: list_brands, list_agents, get_roster, get_brand_allocation, get_chat_volume, get_extra_hours, get_agent_performance, get_daily_tally, list_tickets, get_ticket, get_sla_report, get_invoice_summary, get_today_notes. All read-only, Asia/Bangkok dates.", {}, (db) => d.overview(db)],
  ["list_brands", "Brands under CS service: id, name, group, warehouse, platforms, start date. Offboarded brands excluded unless includeOffboarded.", { includeOffboarded: z.boolean().optional() }, d.listBrands],
  ["list_agents", "CS agents: PCode, name, team, type (PT/FT), shifts, working days, start date, active, cost per day. No personal data.", { includeInactive: z.boolean().optional() }, d.listAgents],
  ["get_roster", "Shift roster for a month: one row per agent per day with shift (M, E, Off...).", { month }, d.getRoster],
  ["get_brand_allocation", "Which agent covers which brand per date, shift and platform for a month. Filter by brand or agent name.", { month, brand, agent: z.string().optional().describe("Agent display name as used in allocation") }, d.getBrandAllocation],
  ["get_chat_volume", "Monthly chat volume per brand per platform (Shopee, Lazada, Tiktok, Amaze, Line, Call CC...). from/to are months YYYY-MM.", { from: month, to: month, brand }, d.getChatVolume],
  ["get_extra_hours", "Extra-hours entries for a month: date, agent, hours, pay multiplier.", { month, agent }, d.getExtraHours],
  ["get_agent_performance", "Replied-chat counts per agent for a month (from the Duoke store report).", { month }, d.getAgentPerformance],
  ["get_daily_tally", "Daily handled counts per agent, brand and platform from the Daily Count tool, with the agent's confirmed shift total.", { from: day, to: day, agent }, d.getDailyTally],
  ["list_tickets", "Service CRM tickets created in a date range with status, brand, channel, owner and SLA flags. Paged.", { from: day, to: day, brand, status: z.string().optional(), channel: z.string().optional(), limit, offset }, d.listTickets],
  ["get_ticket", "One Service CRM ticket with its message timeline (text only).", { id: z.number().int() }, d.getTicket],
  ["get_sla_report", "First-response SLA summary per brand for tickets created in a date range: open, breached, at risk, met/missed, achievement %. Uses the working-hours SLA clock.", { from: day, to: day, brand }, d.getSlaReport],
  ["get_invoice_summary", "Per-agent payroll invoice totals and batch status for a month (manager-only data). Amounts in THB.", { month }, d.getInvoiceSummary],
  ["get_today_notes", "Daily notices managers posted to the team, by date range.", { from: day, to: day }, d.getTodayNotes],
];

export const TOOL_NAMES = TOOLS.map((t) => t[0]);

export function registerTools(server, db, { audit = async () => {} } = {}) {
  for (const [name, description, shape, fn] of TOOLS) {
    server.registerTool(name, { description, inputSchema: shape }, async (args = {}) => {
      const t0 = Date.now();
      try {
        const result = await fn(db, args);
        await audit({ tool: name, args, ms: Date.now() - t0, ok: true });
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      } catch (e) {
        await audit({ tool: name, args, ms: Date.now() - t0, ok: false });
        return { isError: true, content: [{ type: "text", text: `${name} failed: ${e?.message ?? e}` }] };
      }
    });
  }
}
