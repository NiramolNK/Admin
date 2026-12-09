// Data readers for the NiRM connector. Every function is read-only and
// returns shaped rows with plain field names — never a raw kv blob, and
// never a personal field (bank, ID card, phone, personal email...).
//
// db interface (see makeDb below and fakeDb.js for tests):
//   kvState(key) → value | null                       (kv_state.value)
//   kvRecords(domain) → value[]                        (kv_records.value, live rows)
//   rows(table, { eq, gte, lte, in, order, limit, offset }) → { rows, count }
import { createClient } from "@supabase/supabase-js";

export const DEFAULT_LIMIT = 200;
export const MAX_LIMIT = 1000;

export function clampLimit(limit) {
  if (limit == null) return { limit: DEFAULT_LIMIT };
  if (limit > MAX_LIMIT) return { limit: MAX_LIMIT, note: `limit capped at ${MAX_LIMIT}` };
  return { limit: Math.max(1, Math.floor(limit)) };
}

const PAGE = 1000; // PostgREST max-rows on Supabase; larger reads are paged.

export function makeDb(supabaseUrl, serviceKey, { client } = {}) {
  const sb = client ?? createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const must = ({ data, error, count }) => { if (error) throw new Error(error.message); return { data, count }; };
  return {
    sb,
    async kvState(key) {
      const { data } = must(await sb.from("kv_state").select("value").eq("key", key).maybeSingle());
      return data ? data.value : null;
    },
    async kvRecords(domain) {
      const { data } = must(await sb.from("kv_records").select("value").eq("domain", domain).is("deleted_at", null));
      return (data ?? []).map((r) => r.value);
    },
    async rows(table, o = {}) {
      const build = () => {
        let q = sb.from(table).select(o.select ?? "*", { count: "exact" });
        for (const [c, v] of Object.entries(o.eq ?? {})) q = q.eq(c, v);
        for (const [c, v] of Object.entries(o.gte ?? {})) q = q.gte(c, v);
        for (const [c, v] of Object.entries(o.lte ?? {})) q = q.lte(c, v);
        for (const [c, v] of Object.entries(o.in ?? {})) q = q.in(c, v);
        if (o.order) q = q.order(o.order[0], { ascending: o.order[1] ?? true });
        return q;
      };
      const want = o.limit ?? PAGE;
      let from = o.offset ?? 0, out = [], count = null;
      while (out.length < want) {
        const size = Math.min(PAGE, want - out.length);
        const { data, count: c } = must(await build().range(from, from + size - 1));
        count ??= c;
        out = out.concat(data ?? []);
        if (!data || data.length < size) break;
        from += size;
      }
      return { rows: out, count: count ?? out.length };
    },
  };
}

/* ───────── helpers ───────── */
const monthOf = (d) => String(d).slice(0, 7);
const inMonthRange = (m, from, to) => (!from || m >= monthOf(from)) && (!to || m <= monthOf(to));
const sortBy = (rows, ...keys) => rows.sort((a, b) => { for (const k of keys) { if (a[k] < b[k]) return -1; if (a[k] > b[k]) return 1; } return 0; });

async function brandIndex(db) {
  const list = (await db.kvState("nirm-brands")) ?? [];
  return Object.fromEntries(list.map((b) => [b.id, b]));
}
async function agentIndex(db) {
  const list = await db.kvRecords("nirm-agents");
  return Object.fromEntries(list.map((a) => [String(a.pcode ?? a.id), a]));
}
const agentName = (idx, pcode) => idx[pcode]?.name ?? pcode;
async function lockedNote(db, month) {
  const locked = (await db.kvState("nirm-lockedMonths")) ?? {};
  return locked[month] ? `${month} is locked (finalised) in NiRM` : undefined;
}

/* ───────── overview ───────── */
export async function overview(db) {
  const [brands, agents, asgn, locked, tk] = await Promise.all([
    db.kvState("nirm-brands"), db.kvRecords("nirm-agents"), db.kvState("nirm-allAsgn"),
    db.kvState("nirm-lockedMonths"), db.rows("v_ticket_sla", { limit: 1 }),
  ]);
  return {
    brands: (brands ?? []).length,
    agents: agents.length,
    rosterMonths: Object.keys(asgn ?? {}).sort(),
    lockedMonths: Object.entries(locked ?? {}).filter(([, v]) => v).map(([k]) => k).sort(),
    tickets: tk.count,
    timezone: "Asia/Bangkok",
  };
}

/* ───────── roster side ───────── */
export async function listBrands(db, { includeOffboarded = false } = {}) {
  const list = (await db.kvState("nirm-brands")) ?? [];
  const rows = list
    .filter((b) => includeOffboarded || !b.offboarded)
    .map((b) => ({ id: b.id, name: b.name, group: b.group ?? "", warehouse: b.wh ?? "", platforms: b.platforms ?? [], startDate: b.startDate ?? "", offboarded: !!b.offboarded }));
  return { rows: sortBy(rows, "name") };
}

const AGENT_TYPE = (a) => (a.team === "FT" || /fulltime|full/i.test(a.team ?? "") ? "FT" : "PT");
export async function listAgents(db, { includeInactive = false } = {}) {
  const list = await db.kvRecords("nirm-agents");
  const rows = list
    .filter((a) => includeInactive || a.active !== false)
    .map((a) => ({
      pcode: String(a.pcode ?? a.id), name: a.name ?? "", team: a.team ?? "", type: AGENT_TYPE(a),
      shifts: a.shifts ?? [], days: a.days ?? [], startDate: a.startDate ?? "", active: a.active !== false, costDay: a.costDay ?? null,
    }));
  return { rows: sortBy(rows, "pcode") };
}

export async function getRoster(db, { month }) {
  const all = (await db.kvState("nirm-allAsgn")) ?? {};
  const m = all[month];
  if (!m) return { rows: [], note: `no roster saved for ${month}` };
  const idx = await agentIndex(db);
  const rows = Object.entries(m).map(([k, shift]) => {
    const i = k.indexOf("_");
    const pcode = k.slice(0, i), date = k.slice(i + 1);
    return { date, pcode, name: agentName(idx, pcode), shift };
  });
  return { rows: sortBy(rows, "date", "pcode"), note: await lockedNote(db, month) };
}

export async function getBrandAllocation(db, { month, brand, agent }) {
  const all = (await db.kvState("nirm-allBrandAsgn")) ?? {};
  const m = all[month];
  if (!m) return { rows: [], note: `no brand allocation saved for ${month}` };
  const brands = await brandIndex(db);
  const rows = [];
  for (const [k, agents] of Object.entries(m)) {
    const [brandId, date, shift, platform] = k.split("_");
    if (brand && brandId !== brand && brands[brandId]?.name !== brand) continue;
    for (const a of agents ?? []) {
      if (agent && a !== agent) continue;
      rows.push({ date, shift, platform, brandId, brand: brands[brandId]?.name ?? brandId, agent: a });
    }
  }
  return { rows: sortBy(rows, "date", "brandId", "shift", "platform", "agent") };
}

export async function getChatVolume(db, { from, to, brand }) {
  const vol = (await db.kvState("nirm-monthlyVol")) ?? {};
  const brands = await brandIndex(db);
  const rows = [];
  for (const month of Object.keys(vol).sort()) {
    if (!inMonthRange(month, from, to)) continue;
    for (const [brandId, platforms] of Object.entries(vol[month])) {
      if (brand && brandId !== brand && brands[brandId]?.name !== brand) continue;
      for (const [platform, chats] of Object.entries(platforms)) {
        if (!chats) continue;
        rows.push({ month, brandId, brand: brands[brandId]?.name ?? brandId, platform, chats });
      }
    }
  }
  return { rows };
}

export async function getExtraHours(db, { month, agent }) {
  const all = (await db.kvState("nirm-allExtraHrs")) ?? {};
  const m = all[month];
  if (!m) return { rows: [], note: `no extra hours saved for ${month}` };
  const idx = await agentIndex(db);
  const rows = [];
  for (const [k, v] of Object.entries(m)) {
    const i = k.indexOf("_");
    const pcode = k.slice(0, i), date = k.slice(i + 1);
    if (agent && pcode !== agent) continue;
    rows.push({ date, pcode, name: agentName(idx, pcode), hours: v?.h ?? 0, multiplier: v?.x ?? 1 });
  }
  return { rows: sortBy(rows, "date", "pcode"), note: await lockedNote(db, month) };
}

export async function getAgentPerformance(db, { month }) {
  const all = (await db.kvState("nirm-agentPerf")) ?? {};
  const m = all[month];
  if (!m) return { rows: [], note: `no agent performance saved for ${month}` };
  const rows = Object.values(m).map((v) => ({ agent: v.name, replied: v.replied ?? 0 }));
  return { rows: rows.sort((a, b) => b.replied - a.replied) };
}

export async function getDailyTally(db, { from, to, agent }) {
  const [tally, subs, idx, brands] = await Promise.all([
    db.rows("daily_tally", { gte: { work_date: from }, lte: { work_date: to }, ...(agent ? { eq: { agent_id: agent } } : {}), limit: 50000 }),
    db.rows("shift_submission", { gte: { work_date: from }, lte: { work_date: to }, ...(agent ? { eq: { agent_id: agent } } : {}), limit: 50000 }),
    agentIndex(db), brandIndex(db),
  ]);
  const confirmed = {};
  for (const s of subs.rows) confirmed[`${s.work_date}|${s.shift}|${s.agent_id}`] = s.confirmed_total;
  const acc = {};
  for (const t of tally.rows) {
    const k = `${t.work_date}|${t.shift}|${t.agent_id}|${t.brand_id}|${t.platform}`;
    acc[k] = (acc[k] ?? 0) + (t.delta ?? 0);
  }
  const rows = Object.entries(acc).map(([k, count]) => {
    const [date, shift, pcode, brandId, platform] = k.split("|");
    return { date, shift, pcode, name: agentName(idx, pcode), brandId, brand: brands[brandId]?.name ?? brandId, platform, count, confirmedTotal: confirmed[`${date}|${shift}|${pcode}`] ?? null };
  });
  return { rows: sortBy(rows, "date", "pcode", "brandId", "platform") };
}

/* ───────── Service CRM ───────── */
const tkRow = (t) => ({
  id: t.id, brand: t.brand, channel: t.channel, status: t.status, owner: t.owner, subject: t.subject,
  createdAt: t.created_at, firstResponseAt: t.first_response_at, resolvedAt: t.resolved_at, closedAt: t.closed_at,
  slaTargetMin: t.sla_target_min, frtElapsedMin: t.frt_elapsed_min, frtFlag: t.frt_flag, resFlag: t.res_flag, slaFlag: t.sla_flag, isOpen: !!t.is_open,
});
const dayEnd = (d) => (d && d.length === 10 ? `${d}T23:59:59.999Z` : d);

export async function listTickets(db, { from, to, brand, status, channel, limit, offset = 0 }) {
  const c = clampLimit(limit);
  const eq = {};
  if (brand) eq.brand = brand;
  if (status) eq.status = status;
  if (channel) eq.channel = channel;
  const r = await db.rows("v_ticket_sla", { gte: { created_at: from }, lte: { created_at: dayEnd(to) }, eq, order: ["created_at", false], limit: c.limit, offset });
  return { rows: r.rows.map(tkRow), total: r.count, limit: c.limit, offset, note: c.note };
}

export async function getTicket(db, { id }) {
  const [t, sla, msgs] = await Promise.all([
    db.rows("tickets", { eq: { id }, limit: 1 }), db.rows("v_ticket_sla", { eq: { id }, limit: 1 }),
    db.rows("messages", { eq: { ticket_id: id }, order: ["created_at", true], limit: 500 }),
  ]);
  const tk = t.rows[0];
  if (!tk) return { ticket: null, messages: [], note: `no ticket ${id}` };
  const base = sla.rows[0] ? tkRow(sla.rows[0]) : tkRow({ ...tk, is_open: !tk.resolved_at && !tk.closed_at });
  return {
    ticket: { ...base, category: tk.category, priority: tk.priority, platform: tk.platform, orderRef: tk.order_ref, csat: tk.csat, customerName: tk.customer_name ?? null },
    messages: msgs.rows.map((m) => ({ at: m.created_at, direction: m.direction, channel: m.channel, author: m.author, body: m.body })),
  };
}

export async function getSlaReport(db, { from, to, brand }) {
  const r = await db.rows("v_ticket_sla", { gte: { created_at: from }, lte: { created_at: dayEnd(to) }, ...(brand ? { eq: { brand } } : {}), limit: 50000 });
  const per = {};
  const blank = () => ({ total: 0, open: 0, openBreached: 0, openAtRisk: 0, answered: 0, metFrt: 0, missedFrt: 0 });
  const totals = blank();
  const bump = (o, t) => {
    o.total++;
    if (t.is_open) { o.open++; if (t.frt_flag === "breached") o.openBreached++; else if (t.frt_flag === "critical") o.openAtRisk++; }
    if (t.first_response_at) { o.answered++; if (t.frt_flag === "breached") o.missedFrt++; else o.metFrt++; }
  };
  for (const t of r.rows) { per[t.brand] ??= blank(); bump(per[t.brand], t); bump(totals, t); }
  const pct = (o) => ({ ...o, frtAchievementPct: o.answered ? Math.round((o.metFrt / o.answered) * 100) : null });
  const rows = Object.entries(per).map(([b, o]) => ({ brand: b, ...pct(o) })).sort((a, b) => b.total - a.total);
  return { rows, totals: pct(totals), note: "frt flags from v_ticket_sla: ok | critical (≥75% of target used) | breached; clock counts service hours only" };
}

export async function getInvoiceSummary(db, { month }) {
  const [inv, sends, idx] = await Promise.all([db.kvRecords("nirm-invoices"), db.rows("invoice_sends", { eq: { period: month }, limit: 1000 }), agentIndex(db)]);
  const sendByNo = Object.fromEntries(sends.rows.map((s) => [s.invoice_number, s]));
  const rows = inv.filter((i) => i.period === month).map((i) => {
    const s = i.invoiceNumber ? sendByNo[i.invoiceNumber] : null;
    return {
      pcode: String(i.pcode ?? i.agentId), name: i.agentName ?? agentName(idx, String(i.pcode ?? i.agentId)), period: i.period,
      invoiceNumber: i.invoiceNumber ?? null, workDays: i.workDays ?? null, normalDays: i.normalDays ?? null, otDays: i.otDays ?? 0,
      extraHours: i.extraHours ?? 0, extraPay: i.extraPay ?? 0, subtotal: i.subtotal ?? null, whtPct: i.whtPct ?? null,
      withholding: i.withholding ?? null, netAmount: i.netAmount ?? null, status: i.status ?? null, batchId: i.batchId ?? null,
      submittedAt: i.submittedAt ?? null, managerAt: i.managerAt ?? null, sharedAt: i.sharedAt ?? null, financeAt: i.financeAt ?? null,
      paidAt: i.paidAt ?? null, rejectedAt: i.rejectedAt ?? null, rejectReason: i.rejectReason ?? null,
      sentAt: s?.sent_at ?? null, confirmedAt: s?.confirmed_at ?? null,
    };
  });
  const sum = (k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const totals = { invoices: rows.length, subtotal: sum("subtotal"), withholding: sum("withholding"), netAmount: sum("netAmount") };
  return { rows: sortBy(rows, "pcode"), totals, note: await lockedNote(db, month) };
}

export async function getTodayNotes(db, { from, to }) {
  const r = await db.rows("daily_notices", { gte: { for_date: from }, lte: { for_date: to }, order: ["for_date", true], limit: 1000 });
  return { rows: r.rows.map((n) => ({ forDate: n.for_date, untilDate: n.until_date, brand: n.brand, reason: n.reason, body: n.body, author: n.author_name ?? n.author_email })) };
}
