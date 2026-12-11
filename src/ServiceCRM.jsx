import React, { useState, useEffect, useMemo, useRef, useContext, createContext } from "react";
import {
  LayoutDashboard, Inbox, Ticket, Users, BookOpen, BarChart3, UserCog, Settings,
  Bell, Search, Plus, Download, LogOut, Phone, X, Clock, CheckCircle2, AlertTriangle,
  Send, StickyNote, Star, ChevronRight, ChevronLeft, Save, UserPlus, Zap, Timer, Languages,
  MessageSquare, Mail, ShoppingBag, Smartphone, Tag, ArrowUpRight, Copy, Edit3,
  ShieldCheck, Repeat, ThumbsUp, Paperclip, Globe, BookMarked,
  PhoneCall, PhoneOff, PhoneIncoming, PhoneOutgoing, PhoneMissed, Mic, MicOff,
  Pause, Play, Delete, Grid3x3, Radio, Server, Headphones, Link2,
  Eye, EyeOff, KeyRound, AtSign,
} from "lucide-react";
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  PieChart, Pie, Cell, BarChart, Bar, Legend, AreaChart, Area,
} from "recharts";
import * as XLSX from "xlsx";
import { supabase } from "./supabase.js";
import CrmManual from "./CrmManual.jsx";
import { PasswordKeeper, EmailGroupsView, useBrandGroups, GroupPicker } from "./CrmVault.jsx";

/* ── live-channel wiring (P1: email) ─────────────────────────────
   Real cases live in Supabase (tickets + messages, fed by the
   `email` edge function). They merge in front of the demo seeds,
   refresh every 20s, and replies go out through /email/send.     */
const FN_BASE = "https://bequrilwgooesolepubv.supabase.co/functions/v1";
const EMAIL_FROM = "cs.solution@crea.asia";        // SendGrid-verified single sender
const EMAIL_FROM_NAME = "CREA Customer Care";
const biText = (s) => ({ en: s ?? "", th: s ?? "" });
const ATT_BUCKET = "ticket-attachments";

/* ── paste-to-attach (20 Oct 2026): screenshots pasted with Ctrl+V into a
   composer become pending attachments, same list the paperclip feeds.
   Returns the image files found on the clipboard (named so two pastes in
   the same minute don't collide). Non-image paste is left to the browser. */
function pastedImages(e) {
  const items = Array.from((e.clipboardData && e.clipboardData.items) || []);
  const out = [];
  for (const it of items) {
    if (it.kind !== "file" || !/^image\//.test(it.type)) continue;
    const f = it.getAsFile(); if (!f) continue;
    const ext = (it.type.split("/")[1] || "png").replace("jpeg", "jpg");
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "").slice(2);
    out.push(new File([f], `pasted-${stamp}-${out.length + 1}.${ext}`, { type: it.type }));
  }
  return out;
}
// our own support mailboxes — used to pick the right From address and signature
// out of a To/Cc line that may also list a dozen colleagues
const SUPPORT_MAILBOXES = ["cs.solution@crea.asia", "enfa.cs@crea.asia", "nestlepro.cs@crea.asia"];

/* ── attachment renderer: images show inline as thumbnails, other files as chips ── */
function AttThumb({ a, onOpen }) {
  const [url, setUrl] = useState(null);
  const isImg = /^image\//i.test(a.type || "") || /\.(png|jpe?g|gif|webp|bmp)$/i.test(a.name || "");
  useEffect(() => {
    let live = true;
    if (isImg && a.path) supabase.storage.from(ATT_BUCKET).createSignedUrl(a.path, 3600)
      .then(({ data }) => { if (live && data?.signedUrl) setUrl(data.signedUrl); }).catch(() => {});
    return () => { live = false; };
  }, [a.path]);
  if (isImg && url) return (
    <img src={url} alt={a.name} title={a.name} onClick={onOpen} loading="lazy"
         style={{ maxWidth: 240, maxHeight: 180, borderRadius: 10, cursor: "pointer", display: "block", border: "1px solid rgba(127,127,127,.25)" }} />
  );
  return (
    <button onClick={onOpen} className="flex items-center gap-1.5 text-[11px] font-semibold px-2 py-1 rounded-lg" style={{ background: "rgba(127,127,127,.14)", cursor: "pointer" }}>
      <Paperclip size={10} />{a.name}
    </button>
  );
}

/* ── new-message chime (WebAudio, no asset needed) ── */
let _chimeCtx;
function playChime() {
  try {
    _chimeCtx = _chimeCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (_chimeCtx.state === "suspended") _chimeCtx.resume();
    const t0 = _chimeCtx.currentTime;
    [[880, 0], [1318.5, 0.12]].forEach(([f, d]) => {
      const o = _chimeCtx.createOscillator(), g = _chimeCtx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + d);
      g.gain.exponentialRampToValueAtTime(0.18, t0 + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.5);
      o.connect(g); g.connect(_chimeCtx.destination);
      o.start(t0 + d); o.stop(t0 + d + 0.55);
    });
  } catch (e) { /* audio blocked — badge + toast still show */ }
}

/* ── native browser notification (shows even when the tab is in background) ── */
function notifyDesktop(title, body) {
  try {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const n = new Notification(title, { body, icon: "/favicon.ico", tag: "crm-inbox" });
    n.onclick = () => { window.focus(); n.close(); };
  } catch (e) { /* ignore */ }
}

/* ══════════ 3CX telephony bridge ══════════
   The `telephony` edge function receives call events from 3CX and stores them in
   public.call_events. The CRM polls that table every 3s and pops the incoming-call
   card. Until the 3CX PRO licence is active you can drive it with the
   "Simulate incoming call" button in the Calls tab. */
const TEL_BASE = FN_BASE + "/telephony";
const TEL_TOKEN = "nirm3cx_7fk2p9qzx4m8vc1ade6b";

/* 0922634562 / +66922634562 / 66-92-263-4562 all compare equal */
const phoneKey = (v) => {
  if (!v) return "";
  let n = String(v).replace(/[^0-9+]/g, "").replace(/^\+/, "");
  if (n.startsWith("66") && n.length >= 11) n = "0" + n.slice(2);
  return n;
};

/* soft two-tone ring, repeats while the card is up */
function ringTone() {
  try {
    _chimeCtx = _chimeCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t0 = _chimeCtx.currentTime;
    [0, 0.42].forEach((d) => {
      const o = _chimeCtx.createOscillator(), g = _chimeCtx.createGain();
      o.type = "sine"; o.frequency.value = 620;
      g.gain.setValueAtTime(0.0001, t0 + d);
      g.gain.exponentialRampToValueAtTime(0.16, t0 + d + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.34);
      o.connect(g); g.connect(_chimeCtx.destination);
      o.start(t0 + d); o.stop(t0 + d + 0.36);
    });
  } catch (e) { /* autoplay blocked — the card still shows */ }
}

/* ══════════ collision prevention ══════════
   Every agent with a case open heartbeats into public.case_viewers every 10s and
   flips to "typing" while the reply box has text. Rows self-expire after 45s, so
   a closed laptop clears itself. Returns the OTHER people in this case. */
function useCaseViewers(ticketKey, me, typing) {
  const [others, setOthers] = useState([]);

  useEffect(() => {
    if (!ticketKey || !me) return;
    let dead = false;

    const beat = async () => {
      if (dead) return;
      try {
        await supabase.rpc("touch_case_viewer", {
          p_ticket: String(ticketKey), p_agent: String(me.id),
          p_name: tv(me.n), p_action: typing ? "typing" : "viewing",
        });
      } catch (e) { /* offline — next beat retries */ }
    };
    const read = async () => {
      if (dead) return;
      try {
        const cutoff = new Date(Date.now() - 45000).toISOString();
        const { data } = await supabase.from("case_viewers")
          .select("*").eq("ticket_key", String(ticketKey)).gte("updated_at", cutoff);
        if (!dead) setOthers((data || []).filter((v) => String(v.agent_id) !== String(me.id)));
      } catch (e) { /* ignore */ }
    };

    beat(); read();
    const bIv = setInterval(beat, 10000);
    const rIv = setInterval(read, 5000);

    // live push so the banner appears the moment someone else opens the case
    const ch = supabase.channel(`viewers:${ticketKey}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "case_viewers", filter: `ticket_key=eq.${ticketKey}` }, read)
      .subscribe();

    const leave = () => { supabase.rpc("clear_case_viewer", { p_ticket: String(ticketKey), p_agent: String(me.id) }); };
    window.addEventListener("beforeunload", leave);

    return () => {
      dead = true;
      clearInterval(bIv); clearInterval(rIv);
      window.removeEventListener("beforeunload", leave);
      supabase.removeChannel(ch);
      leave();
    };
  }, [ticketKey, me && me.id, typing]);

  return others;
}

/* ══════════ Twilio softphone ══════════
   Real calls, no PBX. The `twilio` edge function issues the access token and
   serves the TwiML; this hook owns the browser Device. The SDK is imported
   lazily so NiRM still builds and runs normally when Twilio isn't set up. */
const TW_BASE = FN_BASE + "/twilio";

function useSoftphone(toast) {
  const [state, setState] = useState("off");     // off | connecting | ready | oncall | error
  const [conn, setConn] = useState(null);        // active Twilio Call
  const [muted, setMuted] = useState(false);
  const [problem, setProblem] = useState("");
  const devRef = useRef(null);

  const goOnline = async () => {
    if (devRef.current) return;
    setState("connecting"); setProblem("");
    try {
      const health = await fetch(`${TW_BASE}/health`).then((r) => r.json());
      if (!health.ready) { setState("error"); setProblem(t("sfNotSetup")); return; }

      // mic permission first — the SDK fails opaquely without it
      try { await navigator.mediaDevices.getUserMedia({ audio: true }); }
      catch { setState("error"); setProblem(t("sfMicNeeded")); return; }

      const { data: s } = await supabase.auth.getSession();
      const r = await fetch(`${TW_BASE}/token`, {
        headers: { Authorization: `Bearer ${s?.session?.access_token ?? ""}` },
      });
      const j = await r.json();
      if (!r.ok || !j.token) { setState("error"); setProblem(j.error || "token failed"); return; }

      const { Device } = await import("@twilio/voice-sdk");
      const dev = new Device(j.token, { codecPreferences: ["opus", "pcmu"], logLevel: "error" });

      dev.on("registered", () => setState("ready"));
      dev.on("error", (e) => { setState("error"); setProblem(e?.message || "device error"); });
      dev.on("incoming", (call) => {
        // the screen-pop card drives accept/reject, so just hold the call here
        setConn(call);
        call.on("disconnect", () => { setConn(null); setState("ready"); setMuted(false); });
        call.on("cancel", () => { setConn(null); setState("ready"); });
        call.on("accept", () => setState("oncall"));
      });
      dev.on("tokenWillExpire", async () => {
        const { data: s2 } = await supabase.auth.getSession();
        const rr = await fetch(`${TW_BASE}/token`, { headers: { Authorization: `Bearer ${s2?.session?.access_token ?? ""}` } });
        const jj = await rr.json();
        if (jj.token) dev.updateToken(jj.token);
      });

      await dev.register();
      devRef.current = dev;
    } catch (e) {
      setState("error"); setProblem(String(e?.message || e));
    }
  };

  const goOffline = () => {
    try { devRef.current?.destroy(); } catch (e) { /* already gone */ }
    devRef.current = null; setConn(null); setMuted(false); setState("off");
  };

  const accept = () => { conn?.accept(); setState("oncall"); };
  const reject = () => { try { conn?.reject(); } catch (e) { /* ignore */ } setConn(null); setState("ready"); };
  const hangup = () => { try { conn ? conn.disconnect() : devRef.current?.disconnectAll(); } catch (e) { /* ignore */ } };
  const toggleMute = () => { if (!conn) return; const m = !muted; conn.mute(m); setMuted(m); };

  const dial = async (number) => {
    if (!devRef.current) { toast(t("sfOff"), "error"); return; }
    try {
      const call = await devRef.current.connect({ params: { To: number } });
      setConn(call); setState("oncall");
      call.on("disconnect", () => { setConn(null); setState("ready"); setMuted(false); });
      toast(t("sfDialing", number));
    } catch (e) { toast(String(e?.message || e), "error"); }
  };

  useEffect(() => () => { try { devRef.current?.destroy(); } catch (e) { /* unmount */ } }, []);

  return { state, problem, conn, muted, goOnline, goOffline, accept, reject, hangup, toggleMute, dial };
}

/* Bottom-left status pill + in-call controls */
function SoftphoneBar({ sf }) {
  // phones (2026-10-06): collapsed to a status dot until tapped, or while a
  // call is live - the full bar was sitting on top of list rows and buttons.
  const [sfOpen, setSfOpen] = useState(false);
  const open = sfOpen || sf.state === "oncall" || sf.state === "connecting";
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (sf.state !== "oncall") { setSecs(0); return; }
    const iv = setInterval(() => setSecs((s) => s + 1), 1000);
    return () => clearInterval(iv);
  }, [sf.state]);

  const tint = sf.state === "oncall" ? "var(--green)" : sf.state === "ready" ? "var(--blue)"
    : sf.state === "error" ? "var(--red)" : "var(--muted)";
  const label = sf.state === "oncall" ? `${t("sfOnCall")} · ${mmss(secs)}`
    : sf.state === "ready" ? t("sfReady")
    : sf.state === "connecting" ? t("sfConnecting")
    : sf.state === "error" ? (sf.problem || t("sfOff")) : t("sfOff");

  return (
    <div className={`fixed z-[70] svc-softphone ${open ? "open" : ""}`} style={{ left: 18, bottom: 18 }} onClick={() => { if (!open) setSfOpen(true); }}>
      <div className="card flex items-center gap-2.5 px-3 py-2.5" style={{ maxWidth: 330 }}>
        <span className="dot" style={{ background: tint }} />
        <span className="text-[12.5px] font-semibold truncate" style={{ color: tint }}>{label}</span>
        {sfOpen && sf.state !== "oncall" && (
          <button className="svc-softphone-close" aria-label="Collapse" onClick={(e) => { e.stopPropagation(); setSfOpen(false); }}
                  style={{ display: "none", opacity: .6, padding: "0 2px" }}><X size={13} /></button>
        )}
        {sf.state === "oncall" ? (
          <>
            <button className="btn btn-g" style={{ padding: "4px 9px", fontSize: 12 }} onClick={sf.toggleMute}>
              {sf.muted ? t("sfUnmute") : t("sfMute")}
            </button>
            <button className="btn" style={{ padding: "4px 9px", fontSize: 12, background: "var(--red)", color: "#fff" }} onClick={sf.hangup}>
              {t("sfHangup")}
            </button>
          </>
        ) : (
          <button className="btn btn-g ml-1" style={{ padding: "4px 10px", fontSize: 12 }}
                  onClick={sf.state === "off" || sf.state === "error" ? sf.goOnline : sf.goOffline}>
            {sf.state === "off" || sf.state === "error" ? t("sfStart") : t("sfStop")}
          </button>
        )}
      </div>
    </div>
  );
}

/* Supervisor live monitor — every agent currently inside a case, pushed live. */
function LiveMonitor({ tickets, open }) {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    let dead = false;
    const read = async () => {
      if (dead) return;
      try {
        const cutoff = new Date(Date.now() - 45000).toISOString();
        const { data } = await supabase.from("case_viewers")
          .select("*").gte("updated_at", cutoff).order("updated_at", { ascending: false });
        if (!dead) setRows(data || []);
      } catch (e) { /* ignore */ }
    };
    read();
    const iv = setInterval(read, 5000);
    const ch = supabase.channel("live-monitor")
      .on("postgres_changes", { event: "*", schema: "public", table: "case_viewers" }, read)
      .subscribe();
    return () => { dead = true; clearInterval(iv); supabase.removeChannel(ch); };
  }, []);

  return (
    <div className="card overflow-hidden">
      <div className="px-5 py-4 border-b flex items-center justify-between" style={{ borderColor: "var(--line)" }}>
        <div>
          <h3 className="font-bold text-[15px]">{t("liveNow")}</h3>
          <p className="text-[12px] mt-0.5" style={{ color: "var(--muted)" }}>{t("liveSub")}</p>
        </div>
        <span className="pill" style={{ background: "var(--green-bg)", color: "var(--green)" }}>
          <span className="dot live" style={{ background: "var(--green)" }} />{t("liveOn")}
        </span>
      </div>
      {rows.length === 0
        ? <p className="text-[13px] text-center py-7" style={{ color: "var(--muted)" }}>{t("liveNobody")}</p>
        : (
          <div className="max-h-64 overflow-auto scroll">
            {rows.map((r) => {
              const tk = tickets.find((x) => x.id === r.ticket_key);
              const typing = r.action === "typing";
              return (
                <button key={r.ticket_key + r.agent_id} onClick={() => tk && open(tk)}
                        className="w-full text-left px-5 py-3 border-b hover:bg-slate-50 flex items-center gap-3" style={{ borderColor: "var(--line)" }}>
                  <span className="rounded-full grid place-items-center flex-none font-bold text-[11px]"
                        style={{ width: 28, height: 28, background: typing ? "var(--red-bg)" : "var(--sky)", color: typing ? "var(--red)" : "var(--blue)" }}>
                    {(r.agent_name || "?").charAt(0)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold truncate">{r.agent_name || r.agent_id}</span>
                    <span className="block text-[11.5px] truncate" style={{ color: "var(--muted)" }}>
                      {r.ticket_key}{tk ? ` — ${subjectOf(tk)}` : ""}
                    </span>
                  </span>
                  <span className="pill flex-none" style={{ background: typing ? "var(--red-bg)" : "var(--slate-bg)", color: typing ? "var(--red)" : "var(--muted)" }}>
                    {typing ? t("colTyping", "").replace("%s", "").trim() || "typing" : "viewing"}
                  </span>
                </button>
              );
            })}
          </div>
        )}
    </div>
  );
}

/* amber strip above the reply box — who else is in here right now */
function CollisionBar({ others }) {
  if (!others.length) return null;
  const typer = others.find((o) => o.action === "typing");
  const msg = typer ? t("colTyping", typer.agent_name || "—")
    : others.length === 1 ? t("colViewing", others[0].agent_name || "—")
    : t("colBoth", others.length);
  return (
    <div className="flex items-center gap-2 px-4 py-2 text-[12.5px] font-semibold"
         style={{ background: typer ? "var(--red-bg)" : "var(--amber-bg)", color: typer ? "var(--red)" : "var(--amber)", borderTop: "1px solid var(--line)" }}>
      <span className="dot" style={{ background: "currentColor" }} />
      {msg}
    </div>
  );
}

/* Incoming-call screen-pop. Mirrors the 3CX client card but adds the CRM context
   3CX can't know: who the caller is and what they already have open with us. */
function IncomingCall({ ev, match, onAnswer, onDecline }) {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    ringTone();
    const tick = setInterval(() => setSecs((s) => s + 1), 1000);
    const ring = setInterval(ringTone, 3000);
    return () => { clearInterval(tick); clearInterval(ring); };
  }, [ev.id]);

  const name = match.customer ? tv(match.customer) : (ev.caller_name || t("incUnknown"));
  return (
    <div className="fixed z-[95]" style={{ right: 22, bottom: 22, width: 340 }}>
      <div className="card overflow-hidden" style={{ borderColor: "var(--blue)", boxShadow: "0 18px 48px -12px rgba(15,23,42,.45)" }}>
        <div className="px-4 py-3 flex items-center gap-3" style={{ background: "var(--navy)" }}>
          <span className="rounded-full grid place-items-center flex-none ringing" style={{ width: 38, height: 38, background: "rgba(255,255,255,.16)" }}>
            <Phone size={17} color="#fff" />
          </span>
          <div className="min-w-0">
            <div className="text-[13px] font-bold text-white leading-tight">{t("incCall")}</div>
            <div className="text-[11px]" style={{ color: "#99F6E4" }}>{t("incVia", ev.to_number || "—")} · {mmss(secs)}</div>
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-[15px] font-bold truncate">{name}</div>
          <div className="text-[12.5px] mt-0.5" style={{ color: "var(--muted)" }}>{ev.from_number || "—"}</div>
          <div className="text-[12px] mt-2 pill" style={{ background: match.open.length ? "var(--amber-bg)" : "var(--sky)", color: match.open.length ? "var(--amber)" : "var(--blue)" }}>
            {match.open.length ? t("incHasCase", match.open.length) : t("incNewCust")}
          </div>
          {match.open.slice(0, 2).map((x) => (
            <p key={x.id} className="text-[11.5px] mt-1.5 truncate" style={{ color: "var(--muted)" }}>• {x.id} — {subjectOf(x)}</p>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2 px-4 pb-4">
          <button className="btn btn-d justify-center" onClick={onAnswer}><Phone size={15} />{t("incAnswer")}</button>
          <button className="btn justify-center" style={{ background: "var(--red)", color: "#fff" }} onClick={onDecline}><X size={15} />{t("incDecline")}</button>
        </div>
      </div>
    </div>
  );
}
/* Storage KEYS must be ASCII \u2014 Supabase Storage refuses anything else with
   "Invalid key", so a Thai-named file (\u0E02\u0E2D\u0E07\u0E41\u0E16\u0E21\u0E0A\u0E33\u0E23\u0E38\u0E14.docx) failed to upload and
   the agent just saw "attachment upload failed". The pretty name is kept
   separately on the message, so nothing is lost by flattening it here: this
   string only has to be unique and safe inside a path. */
const safeAttName = (s) => (s || "file").replace(/[^\w.\- ]+/g, "_").slice(0, 120);

function mapDbTicket(t, msgs) {
  return {
    id: "TK-E" + t.id, dbId: t.id,
    // no category in the DB = genuinely uncategorized — show "—", don't
    // pretend it's a product question (the old "inquiry" fallback made every
    // unclassified case display as "Product Information")
    catKey: t.category || null, product: null,
    subject: t.subject || null,
    customer: biText(t.customer_name || t.customer_email || "Customer"),
    phone: t.customer_phone || "", email: t.customer_email || "",
    order: t.order_ref || (t.meta && t.meta.order) || null,
    channel: t.channel, priority: t.priority, status: t.status,
    // Which brand the case belongs to and which platform it came from. Both
    // columns already existed on `tickets`; nothing read them, so the panel
    // could not show them and reporting by brand had nothing to group on.
    brand: t.brand || null, platform: t.platform || null,
    owner: t.owner || null,
    createdAt: new Date(t.created_at).getTime(),
    firstResponseMin: t.first_response_at ? Math.max(1, Math.round((new Date(t.first_response_at) - new Date(t.created_at)) / 60000)) : null,
    resolveMin: t.resolved_at ? Math.max(1, Math.round((new Date(t.resolved_at) - new Date(t.created_at)) / 60000)) : null,
    csat: t.csat ?? null, reopened: !!t.reopened, tags: [],
    // ── SLA contract, snapshotted onto the case when it was created ──
    // Editing a brand's contract later never rewrites an old case's clock.
    brandId: t.brand_id || null,
    slaTargetMin: t.sla_target_min ?? null,
    slaResTargetHrs: t.sla_resolution_target_hrs ?? null,
    slaHoursStart: t.sla_hours_start || null,
    slaHoursEnd: t.sla_hours_end || null,
    slaPausedMin: t._sla?.sla_paused_min ?? t.sla_paused_min ?? 0,
    frtElapsedMin: t._sla?.frt_elapsed_min ?? null,
    resElapsedMin: t._sla?.res_elapsed_min ?? null,
    resPct: t._sla?.res_pct ?? null,
    slaFlag: t._sla?.sla_flag ?? null,
    // Which of OUR support addresses the customer wrote to. Big Nestlé/Enfa
    // threads list a dozen colleagues in To/Cc, so we can't just take the first
    // address — scan the whole line for a known mailbox instead.
    emailTo: (() => {
      const m = (msgs || []).find((x) => x.direction === "in" && x.meta && (x.meta.ourBox || x.meta.to));
      // the edge function records the resolved shop mailbox on new mail
      if (m?.meta?.ourBox) return String(m.meta.ourBox).toLowerCase();
      // older messages: find the first @crea.asia address that isn't a colleague
      const line = `${m?.meta?.to || ""} , ${m?.meta?.cc || ""}`.toLowerCase();
      const hit = (line.match(/[a-z0-9._%+-]+@crea\.asia/g) || [])
        .map((a) => a.replace(/\+[^@]*@/, "@"))
        .find((a) => !/^[a-z]+\.[a-z]{1,2}@/.test(a) || ["cs.solution@crea.asia", "enfa.cs@crea.asia", "nestlepro.cs@crea.asia"].includes(a));
      if (hit) return hit;
      const to = m?.meta?.to || "";
      return (to.match(/<([^>]+)>/)?.[1] ?? to).trim().toLowerCase() || null;
    })(),
    messages: (msgs || []).map((m) => ({
      from: m.direction === "in" ? "customer" : m.direction === "note" ? "note" : "agent",
      at: new Date(m.created_at).getTime(),
      text: biText(m.body || ""),
      by: m.author || undefined,
      att: (m.meta && m.meta.attachments) || undefined,
    })),
  };
}

/* TikTok video comments and DMs are cases like any other now — the Service Desk
   page is no longer a second inbox to check. Asking the server to sync before
   reading is cheap: tiktok-crm throttles itself to one real pull per account per
   45s, so ten agents refreshing at once still costs TikTok one call. It never
   blocks or breaks the inbox — if it fails, the existing cases still load. */
let _ttSyncAt = 0;
/* SECURITY (2026-09-16): the two tiktok-crm calls below used to go out with no
   Authorization header, which is why that function had to accept anonymous
   callers — and /reply publishes text PUBLICLY as the brand, addressed by a
   sequential integer ticket id anyone could walk. Sending the signed-in user's
   token lets the function require a real NiRM session, and lets the server log
   who published a given reply. */
async function crmAuthHeaders(extra = {}) {
  const { data: { session } = {} } = await supabase.auth.getSession();
  const token = session?.access_token;
  if (!token) throw new Error("not signed in");
  return { ...extra, Authorization: `Bearer ${token}` };
}

async function syncTikTok() {
  /* The inbox reloads every 20s for every signed-in agent. The server already
     throttles the real TikTok call, but the request itself still costs a
     database round trip per agent per reload, so skip it here too. */
  if (Date.now() - _ttSyncAt < 60000) return;
  _ttSyncAt = Date.now();
  try {
    const r = await fetch(`${FN_BASE}/tiktok-crm/sync`, {
      method: "POST", headers: await crmAuthHeaders({ "Content-Type": "application/json" }), body: "{}",
    });
    if (!r.ok) throw new Error(`sync ${r.status}`);
  } catch (e) {
    console.warn("[CRM] TikTok sync skipped", e);
  }
}

async function fetchRealTickets() {
  await syncTikTok();
  const { data: tks, error } = await supabase.from("tickets").select("*")
    .in("channel", ["email", "webchat", "tiktok_biz"]).order("created_at", { ascending: false }).limit(200);
  if (error || !tks || !tks.length) return [];
  const ids = tks.map((t) => t.id);
  const [{ data: msgs }, { data: slas }] = await Promise.all([
    supabase.from("messages").select("*").in("ticket_id", ids).order("created_at", { ascending: true }),
    // v_ticket_sla computes the live clock server-side: business minutes inside
    // the brand's service window, minus accumulated pause time
    supabase.from("v_ticket_sla").select("*").in("id", ids),
  ]);
  const by = {};
  (msgs || []).forEach((m) => { (by[m.ticket_id] = by[m.ticket_id] || []).push(m); });
  const slaBy = {};
  (slas || []).forEach((s) => { slaBy[s.id] = s; });
  return tks.map((t) => mapDbTicket({ ...t, _sla: slaBy[t.id] || null }, by[t.id]));
}

/* ═══════════════════════ i18n ═══════════════════════ */
/* Dictionary format:  key: ["English", "ไทย"]  — index 0 = en, 1 = th */

const D = {
  /* login */
  brand: ["Service Desk", "Service Desk"],
  loginBadge: ["All-in-one customer service", "ศูนย์บริการลูกค้าครบวงจร"],
  loginH1: ["Service Desk\n& CRM", "ระบบ Service Desk\n& CRM"],
  loginSub: ["Take every request, reply on any channel, hit your SLA, measure satisfaction.", "รับเรื่อง ตอบทุกช่องทาง คุม SLA วัดความพึงพอใจ"],
  f1t: ["Unified inbox", "กล่องข้อความรวม"], f1d: ["LINE, Facebook, TikTok, Shopee, Lazada, email", "LINE, Facebook, TikTok, Shopee, Lazada, อีเมล"],
  f2t: ["Automatic SLA clock", "คุม SLA อัตโนมัติ"], f2d: ["Tracks response and resolution time per case", "นับเวลาตอบกลับและเวลาปิดงานรายเคส"],
  f3t: ["Knowledge base", "คลังความรู้"], f3d: ["Articles and canned replies ready to use", "บทความและข้อความสำเร็จรูปพร้อมใช้"],
  f4t: ["CSAT scoring", "วัด CSAT"], f4d: ["Satisfaction ratings per case and per agent", "คะแนนความพึงพอใจรายเคสและรายพนักงาน"],
  signIn: ["Sign in", "เข้าสู่ระบบ"],
  signInSub: ["Use your work email to start taking cases", "ใช้อีเมลบริษัทของคุณเพื่อเริ่มรับเคส"],
  email: ["Email", "อีเมล"], password: ["Password", "รหัสผ่าน"],
  demoAccounts: ["Demo accounts — click to switch role", "บัญชีตัวอย่าง — คลิกเพื่อสลับสิทธิ์"],
  errNoAccount: ["No account found. Try one of the demo accounts below.", "ไม่พบบัญชีนี้ในระบบ ลองเลือกจากบัญชีตัวอย่างด้านล่าง"],
  errDisabled: ["This account is disabled. Contact your administrator.", "บัญชีนี้ถูกปิดใช้งาน ติดต่อผู้ดูแลระบบ"],
  errPw: ["Password must be at least 4 characters.", "รหัสผ่านต้องมีอย่างน้อย 4 ตัวอักษร"],

  /* roles */
  rAdmin: ["Admin", "Admin"], rSup: ["Supervisor", "Supervisor"], rAgent: ["Agent", "Agent"],
  rAdminFull: ["Administrator", "ผู้ดูแลระบบ"], rSupFull: ["Team supervisor", "หัวหน้าทีม"], rAgentFull: ["Support agent", "เจ้าหน้าที่บริการลูกค้า"],
  rAdminDesc: ["Full control of the system", "จัดการทุกอย่างในระบบ"],
  rSupDesc: ["See every case and assign work", "ดูทุกเคสและมอบหมายงาน"],
  rAgentDesc: ["Only sees their own cases", "ดูเฉพาะเคสของตัวเอง"],

  /* nav */
  navDash: ["Overview", "ภาพรวม"], navInbox: ["Inbox", "กล่องข้อความ"], navTickets: ["All cases", "เคสทั้งหมด"],
  navCustomers: ["Customers", "ลูกค้า"], navKb: ["Knowledge", "คลังความรู้"], navReports: ["Reports", "รายงาน"],
  navUsers: ["People", "ผู้ใช้งาน"], navSettings: ["Settings", "ตั้งค่า"],
  navManual: ["Manual", "คู่มือ"],
  navVault: ["Passwords", "รหัสผ่าน"], navGroups: ["Email groups", "กลุ่มอีเมล"],
  grpApplied: ["%s — To and Cc filled in", "%s — ใส่ To และ Cc แล้ว"],
  grpCc: ["group Cc", "Cc จากกลุ่ม"],
  toRemove: ["Remove this recipient", "นำผู้รับนี้ออก"],
  toNone: ["no recipient — add one", "ไม่มีผู้รับ — กรุณาเพิ่ม"],
  toAddHint: ["Add another recipient", "เพิ่มผู้รับ"],
  toAddPh: ["name@company.com", "name@company.com"],
  toSuggestHint: ["This is who wrote last on this case", "คนล่าสุดที่ติดต่อเข้ามาในเคสนี้"],
  toReset: ["reset", "คืนค่าเดิม"],
  replyFrom: ["From", "ส่งจาก"],
  replyFromHint: ["Which mailbox this reply is sent from — the signature follows it",
                  "กล่องจดหมายที่ใช้ส่ง — ลายเซ็นจะเปลี่ยนตามกล่องนี้"],

  /* shell */
  chansConnected: ["%s channels connected", "%s ช่องทางเชื่อมต่อ"],
  slaRisk: ["%s cases near SLA breach", "%s เคสเสี่ยงเกิน SLA"],
  allWithin: ["All cases within SLA", "ทุกเคสอยู่ในกรอบเวลา"],
  yourOpen: ["%s open cases assigned to you", "งานค้างของคุณ %s เคส"],
  notifTitle: ["Needs attention now", "เคสที่ต้องรีบดู"],
  notifEmpty: ["Nothing near SLA breach", "ไม่มีเคสเสี่ยงเกิน SLA"],
  items: ["%s items", "%s รายการ"],
  notifications: ["Notifications", "การแจ้งเตือน"],
  logout: ["Sign out", "ออกจากระบบ"],
  langLabel: ["Language", "ภาษา"],

  /* dashboard */
  kToday: ["Cases opened today", "เคสเข้าวันนี้"], kTodaySub: ["%s already closed", "ปิดไปแล้ว %s เคส"],
  /* management dashboard */
  secVolume: ["Volume", "ปริมาณงาน"], secCases: ["Cases", "เคส"], secQuality: ["Service quality", "คุณภาพบริการ"],
  vTotal: ["Total cases", "เคสทั้งหมด"],
  vPrev: ["%s vs prev 30d", "%s เทียบ 30 วันก่อนหน้า"],
  vShare: ["%s of volume", "%s ของทั้งหมด"],
  vDaily: ["Daily cases by channel", "เคสรายวันแยกตามช่องทาง"],
  vDailySub: ["Last 30 days", "30 วันล่าสุด"],
  vMix: ["Channel mix", "สัดส่วนช่องทาง"],
  vMixSub: ["Share of cases this period", "สัดส่วนเคสในช่วงนี้"],
  convEsc: ["Case → escalation", "เคส → ส่งต่อแบรนด์"],
  convEscSub: ["%s escalations raised", "ส่งต่อแบรนด์ %s งาน"],
  convReopen: ["Reopen rate", "อัตราเปิดเคสซ้ำ"],
  convReopenSub: ["%s cases reopened", "เปิดซ้ำ %s เคส"],
  kResolved30: ["Resolved cases", "เคสที่ปิดแล้ว"],
  kClosure: ["%s closure rate", "อัตราปิดงาน %s"],
  kEscTile: ["Escalated", "ส่งต่อแบรนด์"],
  kEscSub: ["%s still open", "ค้างอยู่ %s งาน"],
  kPastSla: ["Open cases past SLA", "เคสค้างเกิน SLA"],
  gSla: ["SLA achievement", "ทำตาม SLA"],
  gSlaSub: ["%s of %s replies in target", "ตอบทัน %s จาก %s เคส"],
  gFcr: ["First contact resolution", "จบในการตอบครั้งเดียว"],
  gFcrSub: ["resolved with a single reply", "ปิดได้ด้วยการตอบครั้งเดียว"],
  gCsatSub: ["average %s / 5", "เฉลี่ย %s / 5"],
  gRr: ["Response & resolution", "เวลาตอบและปิดงาน"],
  gBlend: ["Blended across channels", "รวมทุกช่องทาง"],
  gFrt: ["First response time", "เวลาตอบครั้งแรก"],
  gRes: ["Resolution time", "เวลาปิดงาน"],
  tOpenSub: ["%s at risk · %s breached", "เสี่ยง %s · เกิน SLA %s"],
  tSlaAch: ["SLA %s achieved", "ทำตาม SLA %s"],
  tAvgFrt: ["Avg first response", "ตอบครั้งแรกเฉลี่ย"],
  tAvgRes: ["Avg resolution", "ปิดงานเฉลี่ย"],
  tPipe: ["Case pipeline by status", "สถานะเคสในระบบ"],
  tPipeSub: ["Live workload distribution", "การกระจายงานปัจจุบัน"],
  kBacklog: ["Open backlog", "งานค้างในระบบ"], kBacklogSub: ["%s still unassigned", "ยังไม่มีผู้รับผิดชอบ %s เคส"],
  kSla: ["Replied within SLA", "ตอบกลับทัน SLA"], kSlaSub: ["Average %s", "เฉลี่ย %s"],
  kCsat: ["Satisfaction score", "คะแนนความพึงพอใจ"], kCsatSub: ["From %s responses", "จาก %s คำตอบ"],
  chVolume: ["Daily case volume", "ปริมาณเคสรายวัน"], last14: ["Last 14 days", "14 วันล่าสุด"],
  chChannel: ["Cases by channel", "เคสแยกตามช่องทาง"], totalCases: ["%s cases in total", "ทั้งหมด %s เคส"],
  sNew: ["New", "เข้าใหม่"], sClosed: ["Closed", "ปิดงาน"],
  needAtt: ["Cases to reply first", "เคสที่ต้องรีบตอบ"],
  needAttSub: ["Sorted by least SLA time remaining", "เรียงตามเวลา SLA ที่เหลือน้อยที่สุด"],
  viewAll: ["View all", "ดูทั้งหมด"],
  noRisk: ["No case is near breach", "ไม่มีเคสเสี่ยงเกิน SLA"], noRiskSub: ["Every open case is still inside its response window", "ทุกเคสยังอยู่ในกรอบเวลาตอบกลับ"],
  topCats: ["Most common request types", "ประเภทเรื่องที่พบบ่อย"],
  teamLoad: ["Team workload right now", "ภาระงานของทีมตอนนี้"],
  openCase: ["Open case", "เปิดเคส"],

  /* columns */
  cCase: ["Case", "เคส"], cSubject: ["Subject", "เรื่อง"], cChannel: ["Channel", "ช่องทาง"],
  cCategory: ["Type", "ประเภท"], cPriority: ["Priority", "ความเร่งด่วน"], cStatus: ["Status", "สถานะ"],
  cSla: ["SLA", "SLA"], cSlaFirst: ["First-reply SLA", "SLA ตอบกลับ"], cOwner: ["Assigned to", "ผู้รับผิดชอบ"],
  cCreated: ["Received", "เข้าเมื่อ"], cTeam: ["Team", "ทีม"], cOpen: ["Open", "งานค้าง"],
  cBreach: ["Breached", "เกิน SLA"], cCsat: ["CSAT", "CSAT"], cLoad: ["Load", "ภาระงาน"],
  cAgent: ["Agent", "พนักงาน"], cCustomer: ["Customer", "ลูกค้า"], cPhone: ["Phone", "เบอร์โทร"],
  cName: ["Name", "ชื่อ"], cEmail: ["Email", "อีเมล"], cRole: ["Role", "สิทธิ์การใช้งาน"],
  cTotal: ["Total cases", "เคสทั้งหมด"], cLast: ["Last contact", "ติดต่อล่าสุด"],

  /* ticket list */
  searchCases: ["Search case ID, customer, or order number", "ค้นหารหัสเคส ชื่อลูกค้า เลขคำสั่งซื้อ"],
  fOpenOnly: ["Open cases only", "เฉพาะงานค้าง"], fAllStatus: ["All statuses", "ทุกสถานะ"],
  fAllPri: ["All priorities", "ทุกความเร่งด่วน"], fAllChan: ["All channels", "ทุกช่องทาง"],
  fAllOwner: ["All assignees", "ผู้รับผิดชอบทั้งหมด"], unassigned: ["Unassigned", "ยังไม่มอบหมาย"],
  exportBtn: ["Export", "ส่งออก"], newCase: ["New case", "เปิดเคสใหม่"],
  selectedN: ["%s cases selected", "เลือกไว้ %s เคส"],
  takeSelf: ["Assign to me", "รับเคสเอง"], assignTo: ["Assign to…", "มอบหมายให้…"],
  setPri: ["Change priority…", "ปรับความเร่งด่วน…"], closeCases: ["Resolve cases", "ปิดงาน (แก้ไขแล้ว)"],
  clearSel: ["Clear selection", "ยกเลิกการเลือก"],
  showingOf: ["Showing %s of %s cases", "แสดง %s จาก %s เคส"],
  breachedN: ["%s past SLA", "เกิน SLA %s เคส"],
  noCases: ["No cases match these filters", "ไม่พบเคสตามเงื่อนไข"],
  noCasesSub: ["Try clearing the filters or searching for something else", "ลองล้างตัวกรอง หรือเปลี่ยนคำค้นหา"],
  clearFilters: ["Clear filters", "ล้างตัวกรอง"],
  reopenedTag: ["Reopened", "เปิดซ้ำ"],
  tookSelf: ["Assigned to you —", "รับเคสเอง"], assignedTo: ["Assigned to %s —", "มอบหมายให้ %s"],
  priChanged: ["Priority changed —", "ปรับความเร่งด่วน"], closedN: ["Closed", "ปิดงาน"],
  nCases: ["%s cases", "%s เคส"],

  /* new ticket */
  ntTitle: ["Open a new case", "เปิดเคสใหม่"],
  ntSub: ["Log what the customer reported to start the SLA clock", "บันทึกเรื่องที่ลูกค้าแจ้งเข้ามา เพื่อเริ่มจับเวลา SLA"],
  fName: ["Customer name", "ชื่อลูกค้า"], fPhone: ["Contact number", "เบอร์ติดต่อ"],
  fOrder: ["Order number", "เลขที่คำสั่งซื้อ"], fChanIn: ["Channel it came in on", "ช่องทางที่ติดต่อเข้ามา"],
  fCat: ["Request type", "ประเภทเรื่อง"], fPri: ["Priority", "ความเร่งด่วน"],
  fBrand: ["Brand", "แบรนด์"], fPlatform: ["Platform", "แพลตฟอร์ม"],
  brandSaved: ["Brand updated", "อัปเดตแบรนด์แล้ว"],
  platformSaved: ["Platform updated", "อัปเดตแพลตฟอร์มแล้ว"],
  fCustEmail: ["Customer email", "อีเมลลูกค้า"], fFromBox: ["Send from mailbox", "ส่งจากอีเมล"],
  errCustEmail: ["Enter a valid customer email address", "กรอกอีเมลลูกค้าให้ถูกต้อง"],
  errSubjReq: ["Subject is required for an email case", "ต้องระบุหัวข้ออีเมล"],
  createSend: ["Create & send email", "สร้างเคสและส่งอีเมล"],
  fSubject: ["Subject", "หัวเรื่อง"], fSubjectPh: ["Leave blank and we'll write one", "เว้นว่างไว้ ระบบจะตั้งให้อัตโนมัติ"],
  fDetail: ["What the customer said", "รายละเอียดที่ลูกค้าแจ้ง"],
  fDetailPh: ["Capture it in the customer's own words as much as possible", "สรุปสิ่งที่ลูกค้าบอก ตามคำพูดของลูกค้าให้มากที่สุด"],
  respondIn: ["reply within %s", "ตอบใน %s"],
  errName: ["Enter the customer's name", "กรอกชื่อลูกค้า"],
  errDetail: ["Describe what the customer reported", "กรอกรายละเอียดเรื่องที่ลูกค้าแจ้ง"],
  cancel: ["Cancel", "ยกเลิก"], create: ["Open case", "เปิดเคส"], save: ["Save", "บันทึก"],
  caseOpened: ["Case %s is open", "เปิดเคส %s แล้ว"],
  viaChannel: ["reported via %s", "แจ้งผ่าน %s"],

  /* inbox */
  searchInbox: ["Search the inbox", "ค้นหาในกล่องงาน"],
  inboxCount: ["%s open · new mail first, by SLA remaining", "งานค้าง %s เคส · เคสใหม่ขึ้นก่อน เรียงตาม SLA ที่เหลือ"],
  inboxEmpty: ["Inbox is clear", "กล่องงานว่าง"], inboxEmptySub: ["Nothing waiting on you right now", "ไม่มีเคสค้างในตอนนี้"],
  pickCase: ["Pick a case from the left", "เลือกเคสจากรายการด้านซ้าย"],
  pickCaseSub: ["Messages and customer history appear here", "ข้อความและประวัติลูกค้าจะแสดงที่นี่"],
  youPrefix: ["You: ", "คุณ: "],
  receivedAgo: ["received %s", "เข้าเมื่อ %s"],
  noteBanner: ["Internal note — the customer cannot see this", "โน้ตภายใน — ลูกค้าไม่เห็นข้อความนี้"],
  supportTeam: ["Support team", "ทีมบริการ"],
  cannedBtn: ["Canned replies", "ข้อความสำเร็จรูป"],
  noteBtn: ["Internal note", "โน้ตภายใน"], noteBtnOn: ["Writing an internal note", "กำลังเขียนโน้ตภายใน"],
  replyPh: ["Reply to %s on %s…", "ตอบกลับ %s ผ่าน %s…"],
  notePh: ["Write a note for the team. The customer will not see it.", "เขียนโน้ตให้ทีมอ่าน ลูกค้าจะไม่เห็นข้อความนี้"],
  ctrlEnter: ["Press Ctrl + Enter to send", "กด Ctrl + Enter เพื่อส่ง"],
  sendBtn: ["Send reply", "ส่งข้อความ"], saveNote: ["Save note", "บันทึกโน้ต"],
  attachOff: ["Attachments are off in this demo", "แนบไฟล์ยังไม่เปิดใช้งานในเดโม"],
  attTooBig: ["Some files were skipped — max 10 MB per file for email", "บางไฟล์ถูกข้าม — อีเมลแนบได้สูงสุด 10 MB ต่อไฟล์"],
  callBack: ["Call back", "โทรกลับ"], calling: ["Calling %s", "กำลังต่อสายหา %s"],
  copied: ["Number copied", "คัดลอกเบอร์แล้ว"], copiedText: ["Copied to clipboard", "คัดลอกเนื้อหาแล้ว"],
  firstReplyIn: ["First reply in", "ตอบครั้งแรกใน"],
  custHistory: ["This customer's history", "ประวัติเคสของลูกค้ารายนี้"],
  caseActions: ["Case actions", "การจัดการเคส"],
  delCase: ["Delete case", "ลบเคส"],
  delConfirm: ["Delete case %s permanently? All messages and history will be removed. This cannot be undone.", "ลบเคส %s ถาวร? ข้อความและประวัติทั้งหมดจะถูกลบ ไม่สามารถกู้คืนได้"],
  delDone: ["Case deleted", "ลบเคสแล้ว"],
  escalate: ["Escalate to another team", "ส่งต่อทีมอื่น"],
  waitCust: ["Waiting on customer", "รอลูกค้าตอบกลับ"],
  resolveClose: ["Resolve and close", "แก้ไขเสร็จ ปิดเคส"],
  msgSent: ["Reply sent to the customer", "ส่งข้อความถึงลูกค้าแล้ว"],
  /* Amaze is manual-logging — see the CH entry. The wording has to make the
     difference obvious, or an agent reads "sent" and never opens Amaze. */
  amazeLogged: ["Reply recorded — now send it in Amaze yourself", "บันทึกข้อความแล้ว กรุณาส่งข้อความนี้ในระบบ Amaze ด้วยตนเอง"],
  noteSaved: ["Internal note saved", "บันทึกโน้ตภายในแล้ว"],
  statusTo: ["Status changed to \"%s\"", "เปลี่ยนสถานะเป็น \"%s\""],
  priSaved: ["Priority updated", "ปรับความเร่งด่วนแล้ว"],
  ownerSaved: ["Case assigned", "มอบหมายเคสแล้ว"],
  escalated: ["Escalated to another team", "ส่งต่อทีมอื่นแล้ว"],
  pendingSet: ["Marked as waiting on customer", "ตั้งเป็นรอลูกค้าตอบ"],
  resolvedMsg: ["Case resolved. Satisfaction survey sent.", "ปิดเคสเรียบร้อย ส่งแบบสอบถาม CSAT แล้ว"],
  /* Shown when Resolve is pressed on a case the database has no outbound
     message for. See the note on the Resolve button — the reply box reports
     success optimistically, so an agent can believe a reply went out when the
     server never received one. This is the last check before the case is
     filed as answered. */
  resolveNoReply: [
    "No reply has been sent to the customer on this case.\n\nThe database has no outbound message for it, so if you did reply, the send never reached the server — check the reply box before closing.\n\nResolve anyway?",
    "เคสนี้ยังไม่มีการส่งข้อความตอบกลับลูกค้า\n\nระบบไม่พบข้อความขาออกในฐานข้อมูล หากคุณตอบไปแล้ว แสดงว่าการส่งไม่ถึงเซิร์ฟเวอร์ กรุณาตรวจสอบกล่องตอบกลับก่อนปิดเคส\n\nต้องการปิดเคสหรือไม่?",
  ],

  /* customers */
  searchCust: ["Search by name or phone number", "ค้นหาชื่อลูกค้าหรือเบอร์โทร"],
  custCount: ["%s customers · %s contacted more than once", "%s ราย · ติดต่อซ้ำ %s ราย"],
  channelsUsed: ["Channels used", "ช่องทางที่ใช้"],
  viewHistory: ["View 360", "ดูข้อมูล 360"],
  custModalSub: ["%s · %s contacts in total", "%s · ติดต่อเข้ามาทั้งหมด %s ครั้ง"],
  /* customer 360 */
  c360Back: ["All customers", "ลูกค้าทั้งหมด"],
  c360Record: ["Customer record", "ข้อมูลลูกค้า"],
  c360Returning: ["Returning", "ลูกค้าเดิม"],
  c360Email: ["Email", "อีเมล"], c360Phone: ["Phone", "โทรศัพท์"],
  c360Boxes: ["Wrote to", "ติดต่อผ่านกล่องเมล"],
  c360First: ["First contact", "ติดต่อครั้งแรก"], c360Last: ["Last contact", "ติดต่อล่าสุด"],
  mResolved: ["Resolved", "ปิดแล้ว"], mReopened: ["Reopened", "เปิดซ้ำ"], mEscalated: ["Escalated", "ส่งต่อแบรนด์"],
  c360OpenCases: ["Open cases", "เคสที่ค้างอยู่"],
  c360NoOpen: ["No open case — everything is resolved", "ไม่มีเคสค้าง ทุกเคสปิดเรียบร้อย"],
  c360History: ["Case history", "ประวัติเคสทั้งหมด"],
  c360SavedCc: ["Saved Cc", "สำเนาอีเมลที่บันทึกไว้"],
  c360SavedCcSub: ["These addresses are Cc'd on every email reply to this customer", "อีเมลเหล่านี้จะถูกใส่สำเนาในทุกการตอบอีเมลถึงลูกค้ารายนี้"],
  c360NoCc: ["Nothing saved yet", "ยังไม่มีสำเนาที่บันทึกไว้"],
  c360NoEmail: ["Available for email customers only", "ใช้ได้เฉพาะลูกค้าช่องทางอีเมล"],
  c360CcSaved: ["Saved Cc updated", "อัปเดตสำเนาที่บันทึกแล้ว"],
  c360CcErr: ["Couldn't save — try again", "บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง"],
  /* case record popup */
  crRecord: ["Case record", "ข้อมูลเคส"],
  crConvo: ["Conversation", "บทสนทนา"],
  crChannel: ["Channel", "ช่องทาง"],
  crFirst: ["First response", "ตอบกลับครั้งแรก"],
  crRes: ["Resolution", "เวลาปิดงาน"],
  crTargetMin: ["target %s min", "เป้า %s นาที"],
  crTargetHr: ["target %s hrs", "เป้า %s ชม."],
  crInProgress: ["still open", "ยังไม่ปิดงาน"],
  crNoMsg: ["No messages on this case yet", "ยังไม่มีข้อความในเคสนี้"],
  crCreated: ["Created", "สร้างเมื่อ"],
  crOpenInbox: ["Open in Inbox", "เปิดในกล่องข้อความ"],
  crOpen360: ["Customer 360", "ข้อมูลลูกค้า 360"],
  crNotRated: ["not rated", "ยังไม่ให้คะแนน"],
  /* escalations */
  navEsc: ["Escalations", "ส่งต่อแบรนด์"],
  escRaiseTitle: ["Escalate to brand", "ส่งต่อให้แบรนด์"],
  escRaiseSub: ["Hands this case to the brand team and starts the response clock", "ส่งเคสให้ทีมแบรนด์ พร้อมเริ่มจับเวลารอคำตอบ"],
  escSeverity: ["Severity", "ระดับความรุนแรง"],
  escSevLow: ["Low", "ต่ำ"], escSevMed: ["Medium", "กลาง"], escSevHigh: ["High", "สูง"], escSevCrit: ["Critical", "วิกฤต"],
  escContact: ["Brand contact", "ผู้ติดต่อฝั่งแบรนด์"],
  escContactPh: ["name or email at the brand", "ชื่อหรืออีเมลฝั่งแบรนด์"],
  escNote: ["What do you need from the brand?", "ต้องการอะไรจากแบรนด์?"],
  escNotePh: ["e.g. approve replacement for order #12345", "เช่น ขออนุมัติส่งสินค้าใหม่ ออเดอร์ #12345"],
  escDueIn: ["Brand response due in %s", "แบรนด์ควรตอบภายใน %s"],
  escRaised: ["Escalated %s to the brand", "ส่งต่อ %s ให้แบรนด์แล้ว"],
  escRaiseBtn: ["Escalate", "ส่งต่อ"],
  escOpenN: ["Open escalations", "งานส่งต่อค้างอยู่"],
  escAwaiting: ["Awaiting brand", "รอแบรนด์ตอบ"],
  escOverdue: ["Overdue", "เกินกำหนด"],
  escAvgResp: ["Avg brand response", "แบรนด์ตอบเฉลี่ย"],
  escStOpen: ["Awaiting brand", "รอแบรนด์"],
  escStResponded: ["Brand responded", "แบรนด์ตอบแล้ว"],
  escStResolved: ["Resolved", "ปิดแล้ว"],
  escCase: ["Case", "เคส"], escBrand: ["Brand", "แบรนด์"], escAge: ["Age", "อายุงาน"], escDue: ["Due", "กำหนดตอบ"],
  escRaisedBy: ["Raised by", "ผู้ส่งต่อ"],
  escMarkResp: ["Mark brand responded", "บันทึกว่าแบรนด์ตอบแล้ว"],
  escMarkRes: ["Mark resolved", "ปิดงานส่งต่อ"],
  escReopenBtn: ["Reopen", "เปิดใหม่"],
  escResolution: ["Resolution", "ผลสรุป"],
  escResolutionPh: ["what the brand agreed / did", "สิ่งที่แบรนด์ตกลงหรือดำเนินการ"],
  escRootCause: ["Root cause", "สาเหตุ"],
  escPreventive: ["Preventive action", "การป้องกันซ้ำ"],
  escComp: ["Compensation (฿)", "ค่าชดเชย (฿)"],
  escBrandCmt: ["Brand comment", "ความเห็นฝั่งแบรนด์"],
  escCreaCmt: ["CREA comment", "ความเห็นฝั่ง CREA"],
  escSaved: ["Escalation updated", "อัปเดตงานส่งต่อแล้ว"],
  escNone: ["No escalations yet", "ยังไม่มีงานส่งต่อแบรนด์"],
  escNoneSub: ["Escalate a case from the Inbox when you need the brand team to act", "กดส่งต่อจากกล่องข้อความเมื่อจำเป็นต้องให้ทีมแบรนด์ดำเนินการ"],
  escRespondedIn: ["responded in %s", "ตอบใน %s"],
  escSaveBtn: ["Save", "บันทึก"],
  crSlaClock: ["SLA clock", "นาฬิกา SLA"],
  crSlaTarget: ["SLA target", "เป้า SLA"], crElapsed: ["Elapsed", "ใช้ไปแล้ว"], crRemaining: ["Remaining", "เหลืออีก"],
  crTimeline: ["Case timeline", "ไทม์ไลน์เคส"],
  crEvCreated: ["Case received — %s", "รับเคสเข้าระบบ — %s"],
  crEvFirst: ["First response sent", "ตอบกลับลูกค้าครั้งแรก"],
  crEvReopen: ["Customer reopened the case", "ลูกค้าเปิดเคสซ้ำ"],
  crEvResolved: ["Case resolved", "ปิดเคสเรียบร้อย"],
  crEvNow: ["now", "ขณะนี้"],
  crEvStatus: ["Status: %s", "สถานะ: %s"],
  crPaused: ["Clock paused %s waiting on customer", "หยุดนับ %s ระหว่างรอลูกค้า"],
  mTotal: ["Total cases", "เคสทั้งหมด"], mOpen: ["Open now", "งานค้าง"], mCsat: ["Average CSAT", "CSAT เฉลี่ย"],
  timeline: ["Contact timeline", "ไทม์ไลน์การติดต่อ"],

  /* knowledge */
  tabArticles: ["Articles", "บทความคู่มือ"], tabCanned: ["Canned replies", "ข้อความสำเร็จรูป"],
  searchKb: ["Search the knowledge base", "ค้นหาในคลังความรู้"],
  addArticle: ["New article", "เพิ่มบทความ"], addCanned: ["New reply", "เพิ่มข้อความ"],
  viewsN: ["Opened %s times", "เปิดอ่าน %s ครั้ง"],
  copyBtn: ["Copy", "คัดลอก"], editBtn: ["Edit", "แก้ไข"],
  kbEmpty: ["No articles found", "ไม่พบบทความ"], kbEmptySub: ["Try a different search term", "ลองค้นด้วยคำอื่น"],
  cannedEmpty: ["No canned replies found", "ไม่พบข้อความสำเร็จรูป"],
  cTitle2: ["Title", "ชื่อข้อความ"], cContent: ["Content", "เนื้อหา"], cCat2: ["Category", "หมวด"],
  mTitleLbl: ["Title", "ชื่อเรื่อง"], mCatLbl: ["Category", "หมวด"], mBodyLbl: ["Content", "เนื้อหา"],
  savedOk: ["Saved", "บันทึกแล้ว"],
  editItem: ["Edit", "แก้ไข"],

  /* reports */
  daily: ["Daily", "รายวัน"], monthly: ["Monthly", "รายเดือน"],
  rangeIs: ["Range: %s", "ช่วงข้อมูล: %s"],
  thisMonth: ["current month", "เดือนปัจจุบัน"],
  exportExcel: ["Export to Excel", "ส่งออก Excel"],
  rTotal: ["Total cases", "เคสทั้งหมด"], rFirstAvg: ["Average first reply", "เวลาตอบแรกเฉลี่ย"],
  rResAvg: ["Average time to close", "เวลาปิดงานเฉลี่ย"], rReopen: ["Reopen rate", "อัตราเปิดเคสซ้ำ"],
  csatTrend: ["Satisfaction trend", "แนวโน้มคะแนนความพึงพอใจ"],
  csatDist: ["Rating distribution", "การกระจายคะแนน"],
  csatFoot: ["%s of %s closed cases were rated", "ตอบแบบสอบถาม %s จาก %s เคสที่ปิดแล้ว"],
  agentPerf: ["Agent performance", "รายงานประสิทธิภาพพนักงาน"],
  agentPerfSub: ["Ranked by satisfaction score", "เรียงตามคะแนนความพึงพอใจ"],
  cClosedN: ["Closed", "ปิดงาน"], cFirstAvg: ["Avg first reply", "ตอบแรกเฉลี่ย"],
  cResAvg: ["Avg to close", "ปิดงานเฉลี่ย"], cSlaMet: ["SLA met", "ทัน SLA"], cReopen: ["Reopened", "เปิดซ้ำ"],
  byCategory: ["Breakdown by request type", "สรุปตามประเภทเรื่อง"],
  cCount: ["Cases", "จำนวนเคส"], cShare: ["Share", "สัดส่วน"], cAvgRes: ["Avg time to close", "เวลาปิดเฉลี่ย"],
  reportExported: ["Report exported to Excel", "ส่งออกรายงานเป็นไฟล์ Excel แล้ว"],
  casesExported: ["Exported %s cases to Excel", "ส่งออก %s เคสเป็นไฟล์ Excel แล้ว"],
  /* new outbound message */
  nmNew: ["New message", "เขียนอีเมลใหม่"],
  nmTitle: ["New email", "อีเมลใหม่"],
  nmSub: ["Starts a new case and sends it straight away", "เปิดเคสใหม่และส่งอีเมลทันที"],
  nmFrom: ["From", "ส่งจาก"],
  nmTo: ["To", "ถึง"],
  nmCc: ["Cc", "สำเนาถึง"],
  nmCcAdd: ["Add Cc", "เพิ่มสำเนาถึง"],
  /* Said out loud when the server removes recipients — see the v27 filter */
  ccDropped: ["%s Cc recipient(s) were NOT emailed — they have a NiRM login and read the case here", "ไม่ได้ส่งสำเนาถึง %s คน เพราะมีบัญชี NiRM และอ่านเคสนี้ในระบบอยู่แล้ว"],
  attDropped: ["%s attachment(s) could NOT be sent", "แนบไฟล์ไม่สำเร็จ %s ไฟล์"],
  nmSubject: ["Subject", "หัวข้อ"],
  nmBody: ["Message", "ข้อความ"],
  nmCustomer: ["Customer name", "ชื่อลูกค้า"],
  nmSend: ["Send email", "ส่งอีเมล"],
  nmSending: ["Sending…", "กำลังส่ง…"],
  nmSent: ["Email sent · case %s opened", "ส่งอีเมลแล้ว · เปิดเคส %s"],
  nmErrTo: ["Enter a valid recipient email", "กรอกอีเมลผู้รับให้ถูกต้อง"],
  nmErrSubj: ["Enter a subject", "กรอกหัวข้อ"],
  nmErrBody: ["Write a message", "เขียนข้อความ"],
  nmErrCc: ["%s is not a valid email", "%s ไม่ใช่อีเมลที่ถูกต้อง"],
  nmSearchBox: ["Search mailbox…", "ค้นหากล่องอีเมล…"],
  nmActiveOnly: ["Active mailboxes only", "เฉพาะกล่องที่ใช้งานอยู่"],
  nmShowAll: ["Show all %s", "แสดงทั้งหมด %s"],
  nmLastSeen: ["last mail %s", "อีเมลล่าสุด %s"],
  nmEditSig: ["Edit", "แก้ไข"],
  nmSigDone: ["Done", "เสร็จ"],
  nmSigOnce: ["Edited for this email only", "แก้เฉพาะอีเมลฉบับนี้"],
  catSaved: ["Request type updated", "อัปเดตประเภทเรื่องแล้ว"],
  crashTitle: ["Something went wrong", "เกิดข้อผิดพลาด"],
  crashSub: ["The page hit an error. Your data is safe — reload to continue.", "หน้าจอเกิดข้อผิดพลาด ข้อมูลไม่หาย กดโหลดใหม่เพื่อทำงานต่อ"],
  crashReload: ["Reload", "โหลดใหม่"],
  trimShow: ["Show quoted text", "แสดงข้อความที่อ้างอิง"],
  trimHide: ["Hide quoted text", "ซ่อนข้อความที่อ้างอิง"],
  /* email signature */
  sigTitle: ["Email signature", "ลายเซ็นอีเมล"],
  sigSub: ["Added to the end of every reply sent from that mailbox", "ระบบจะต่อท้ายอีเมลทุกฉบับที่ส่งจากกล่องนั้น"],
  sigOn: ["Signatures on", "เปิดใช้ลายเซ็น"],
  sigVars: ["Use {{agent}} for the sender's name", "ใช้ {{agent}} แทนชื่อผู้ส่ง"],
  sigSaved: ["Signature saved", "บันทึกลายเซ็นแล้ว"],
  sigSave: ["Save signature", "บันทึกลายเซ็น"],
  sigLogoTitle: ["Signature logo", "โลโก้ในลายเซ็น"],
  sigLogoSub: ["Each brand mailbox can carry its own logo — the default covers the rest", "แต่ละกล่องเมลแบรนด์ใช้โลโก้ของตัวเองได้ — ค่าเริ่มต้นใช้กับที่เหลือ"],
  sigLogoScope: ["Logo for", "โลโก้สำหรับ"],
  sigLogoDefault: ["Default — every mailbox", "ค่าเริ่มต้น — ทุกกล่องเมล"],
  sigLogoInherit: ["Using the default logo — upload one to give this brand its own", "ใช้โลโก้เริ่มต้นอยู่ — อัปโหลดเพื่อกำหนดของแบรนด์นี้เอง"],
  sigLogoUseDefault: ["Use default logo", "กลับไปใช้โลโก้เริ่มต้น"],
  sigLogoNone: ["No logo yet — emails send with text only", "ยังไม่มีโลโก้ — อีเมลจะมีเฉพาะข้อความ"],
  sigLogoUpload: ["Upload logo", "อัปโหลดโลโก้"],
  sigLogoWidth: ["Width", "ความกว้าง"],
  sigLogoRemove: ["Remove logo", "ลบโลโก้"],
  sigLogoSaved: ["Logo updated — the next email uses it", "อัปเดตโลโก้แล้ว อีเมลฉบับถัดไปจะใช้ทันที"],
  sigLogoType: ["Please choose a PNG, JPG or WebP image", "กรุณาเลือกไฟล์ PNG, JPG หรือ WebP"],
  sigLogoBig: ["Keep the logo under 1 MB", "ไฟล์โลโก้ต้องไม่เกิน 1 MB"],
  sigLogoNote: ["A PNG with a transparent background looks best. The email layout adds the teal divider line automatically.", "แนะนำ PNG พื้นหลังโปร่งใส เลย์เอาต์อีเมลจะใส่เส้นคั่นสีเขียวให้อัตโนมัติ"],
  sigMine: ["My signature", "ลายเซ็นของฉัน"],
  sigMineSub: ["Your details, used in every email you send", "ข้อมูลของคุณ ใช้กับอีเมลทุกฉบับที่คุณส่ง"],
  sigTemplate: ["Template", "รูปแบบ"],
  sigCustom: ["Write my own", "เขียนเอง"],
  sigName: ["Display name", "ชื่อที่แสดง"],
  sigRole: ["Role", "ตำแหน่ง"],
  sigPhone: ["Phone (optional)", "เบอร์โทร (ถ้ามี)"],
  sigPreviewAs: ["Preview as %s", "ตัวอย่างจาก %s"],
  sigCompany: ["Company line", "ชื่อบริษัท"],
  sigAddress: ["Address", "ที่อยู่"],
  sigWeb: ["Website", "เว็บไซต์"],
  sigLayout: ["Layout", "รูปแบบ"],
  sigFull: ["Full", "เต็ม"],
  sigCompact: ["Compact", "สั้น"],
  sigOwn: ["Only you can change your own signature", "ลายเซ็นนี้แก้ไขได้เฉพาะเจ้าของ"],
  sigWillAdd: ["Signature will be added", "จะต่อท้ายด้วยลายเซ็น"],
  sigSkip: ["Don't sign this one", "ไม่ต้องใส่ลายเซ็นฉบับนี้"],
  sigShow: ["Preview", "ดูตัวอย่าง"],
  sigHide: ["Hide", "ซ่อน"],
  /* per-mailbox signatures */
  sigScope: ["Signature for", "ลายเซ็นสำหรับ"],
  sigScopeAll: ["All mailboxes — my default", "ทุกกล่องอีเมล — ค่าเริ่มต้น"],
  sigOverride: ["Different details for this mailbox", "ใช้ข้อมูลต่างจากค่าเริ่มต้นสำหรับกล่องนี้"],
  sigInherit: ["Using your default details. Tick the box to write something different for %s.", "กำลังใช้ค่าเริ่มต้น ติ๊กช่องด้านบนเพื่อกำหนดข้อมูลเฉพาะของ %s"],
  sigCustomised: ["Customised for %s", "กำหนดเองสำหรับ %s"],
  sigDefaultNote: ["Used for every mailbox that has no details of its own", "ใช้กับทุกกล่องที่ไม่ได้กำหนดข้อมูลเฉพาะไว้"],
  /* taxonomy settings */
  taxTitle: ["Case taxonomy", "หมวดหมู่และสถานะเคส"],
  taxSub: ["Request types and case statuses. Changes apply everywhere immediately.", "ประเภทเรื่องและสถานะเคส มีผลทันทีทั้งระบบ"],
  taxCats: ["Request types", "ประเภทเรื่อง"],
  taxStatuses: ["Case statuses", "สถานะเคส"],
  taxAdd: ["Add", "เพิ่ม"],
  taxLabelEn: ["Name (EN)", "ชื่อ (อังกฤษ)"],
  taxLabelTh: ["Name (TH)", "ชื่อ (ไทย)"],
  taxRetire: ["Retire", "เลิกใช้"],
  taxRestore: ["Restore", "กลับมาใช้"],
  taxRetired: ["Retired", "เลิกใช้แล้ว"],
  taxSystem: ["Standard", "มาตรฐาน"],
  taxSaved: ["Taxonomy updated", "อัปเดตแล้ว"],
  taxRetiredNote: ["Retired items stay on old cases — they just aren't offered on new ones.", "รายการที่เลิกใช้ยังแสดงในเคสเก่า แต่จะไม่ให้เลือกในเคสใหม่"],
  taxSystemWarn: ["This is one of the 16 standard types. Cross-brand reporting depends on it — retire it only if you're sure.", "นี่คือประเภทมาตรฐาน 1 ใน 16 รายงานข้ามแบรนด์ใช้ข้อมูลนี้ กรุณาตรวจสอบก่อนเลิกใช้"],
  taxPauses: ["Pauses SLA", "หยุดนับ SLA"],
  taxOpen: ["Counts as open", "นับเป็นงานค้าง"],
  taxNeedName: ["Enter a name", "กรอกชื่อ"],
  /* Shown when a manually-logged case cannot be written to the database.
     Saying it plainly matters: the old behaviour was to keep the case in this
     browser only and say nothing, which is how a logged call could quietly
     never exist. */
  errSaveCase: ["Could not save the case — check your connection and try again. Nothing was created.", "ไม่สามารถบันทึกเคสได้ กรุณาตรวจสอบการเชื่อมต่อแล้วลองใหม่ ระบบยังไม่ได้สร้างเคสนี้"],
  taxDelete: ["Delete", "ลบ"],
  taxDeleted: ["Deleted", "ลบแล้ว"],
  taxInUse: ["%s in use", "ใช้อยู่ %s เคส"],
  taxDeleteConfirm: ["Delete \"%s\" permanently?\n\nNo case is using it, so nothing will be affected. This cannot be undone.", "ลบ \"%s\" ถาวรหรือไม่?\n\nยังไม่มีเคสใดใช้รายการนี้ จึงไม่กระทบข้อมูลเดิม การลบไม่สามารถย้อนกลับได้"],
  taxDeleteWhy: [
    "Delete only appears on entries you added that no case is using yet. Anything with cases on it, and every standard entry, can be retired instead — retiring keeps old cases readable.",
    "ปุ่มลบจะแสดงเฉพาะรายการที่คุณเพิ่มเองและยังไม่มีเคสใดใช้งาน ส่วนรายการที่มีเคสใช้อยู่และรายการมาตรฐานจะเลิกใช้ได้เท่านั้น การเลิกใช้จะยังคงแสดงผลในเคสเก่าได้ตามปกติ",
  ],
  taxStatusNote: [
    "New statuses appear at the end of the list. \"Counts as open\" keeps the case in the Open filter and on the team's workload; \"Pauses SLA\" stops the response clock while the case sits there — use it only when you are waiting on someone outside the team.",
    "สถานะที่เพิ่มใหม่จะอยู่ท้ายรายการ \"นับเป็นงานค้าง\" หมายถึงเคสยังอยู่ในตัวกรองงานค้างและนับเป็นภาระงานของทีม ส่วน \"หยุดนับ SLA\" จะหยุดเวลาตอบกลับระหว่างที่เคสอยู่ในสถานะนี้ ควรใช้เฉพาะกรณีที่ต้องรอบุคคลภายนอกทีมเท่านั้น",
  ],
  /* Twilio softphone */
  sfTitle: ["Softphone", "โทรศัพท์ในระบบ"],
  sfReady: ["Ready for calls", "พร้อมรับสาย"],
  sfOff: ["Softphone off", "ปิดอยู่"],
  sfConnecting: ["Connecting…", "กำลังเชื่อมต่อ…"],
  sfNotSetup: ["Twilio not configured yet", "ยังไม่ได้ตั้งค่า Twilio"],
  sfStart: ["Go online", "เปิดรับสาย"],
  sfStop: ["Go offline", "ปิดรับสาย"],
  sfMicNeeded: ["Allow microphone access to take calls", "อนุญาตใช้ไมโครโฟนเพื่อรับสาย"],
  sfOnCall: ["On call", "กำลังสนทนา"],
  sfMute: ["Mute", "ปิดไมค์"],
  sfUnmute: ["Unmute", "เปิดไมค์"],
  sfHangup: ["Hang up", "วางสาย"],
  sfCallEnded: ["Call ended · %s", "จบสาย · %s"],
  sfDialing: ["Calling %s…", "กำลังโทรหา %s…"],
  sfCallBtn: ["Call", "โทร"],
  /* reply all */
  replyAllOn: ["Reply all", "ตอบกลับทุกคน"],
  replyAllTo: ["To", "ถึง"],
  replyAllCc: ["Cc", "สำเนาถึง"],
  replyAllNone: ["No one else on this thread", "ไม่มีผู้รับอื่นในอีเมลนี้"],
  replyAllSent: ["Replied to %s people", "ตอบกลับ %s คนแล้ว"],
  ccAddBtn: ["+ Cc", "+ สำเนา"],
  ccAddPh: ["add email, press Enter", "พิมพ์อีเมลแล้วกด Enter"],
  ccBadAddr: ["That doesn't look like an email address", "รูปแบบอีเมลไม่ถูกต้อง"],
  ccPinned: ["Cc'd on every case from this customer — ✕ skips this reply only", "ใส่สำเนาทุกเคสของลูกค้ารายนี้ — กด ✕ เพื่อข้ามเฉพาะครั้งนี้"],
  ccCountN: ["%s recipients", "%s คน"],
  ccHideBtn: ["hide", "ซ่อน"],
  ccSkipped: ["Skipped for this reply — back on the next one", "ข้ามเฉพาะการตอบครั้งนี้ — ครั้งหน้ากลับมาเหมือนเดิม"],
  ccRestore: ["Put back on this reply", "ใส่กลับในการตอบครั้งนี้"],
  ccForever: ["Stop Cc'ing on future cases too", "หยุดใส่สำเนาในเคสต่อ ๆ ไปด้วย"],
  /* collision prevention + live monitor */
  colViewing: ["%s is viewing this case", "%s กำลังดูเคสนี้อยู่"],
  colTyping: ["%s is replying now", "%s กำลังพิมพ์ตอบอยู่"],
  colBoth: ["%s others are in this case", "มีอีก %s คนอยู่ในเคสนี้"],
  colWarnTitle: ["Someone else is replying", "มีคนอื่นกำลังตอบอยู่"],
  colWarnBody: ["%s is typing a reply to this case. Send anyway?", "%s กำลังพิมพ์ตอบเคสนี้อยู่ ต้องการส่งเลยหรือไม่?"],
  colSendAnyway: ["Send anyway", "ยืนยันส่ง"],
  liveNow: ["Live now", "กำลังทำงานอยู่"],
  liveNobody: ["No one is in a case right now", "ยังไม่มีใครเปิดเคสอยู่"],
  liveSub: ["Who is in which case, updated live", "ใครอยู่เคสไหน อัปเดตแบบเรียลไทม์"],
  liveOn: ["Live", "เรียลไทม์"],
  /* incoming call screen-pop (3CX) */
  incCall: ["Incoming call", "สายเรียกเข้า"],
  incAnswer: ["Answer", "รับสาย"],
  incDecline: ["Decline", "ปฏิเสธ"],
  incUnknown: ["Unknown caller", "ไม่ทราบผู้โทร"],
  incNewCust: ["New customer — no case yet", "ลูกค้าใหม่ — ยังไม่มีเคส"],
  incHasCase: ["%s open case(s)", "มีเคสค้าง %s เคส"],
  incVia: ["via 3CX · to %s", "ผ่าน 3CX · เข้า %s"],
  incAnswered: ["Call answered — case opened", "รับสายแล้ว — เปิดเคสให้แล้ว"],
  incDeclined: ["Call declined", "ปฏิเสธสายแล้ว"],
  simCall: ["Simulate incoming call", "ทดสอบสายเรียกเข้า"],
  simSent: ["Test call sent — ringing shortly", "ส่งสายทดสอบแล้ว — จะดังในอีกสักครู่"],
  demoData: ["Demo data", "ข้อมูลตัวอย่าง"],
  last30: ["last 30 days", "30 วันล่าสุด"],
  byChannel2: ["Breakdown by channel", "สรุปตามช่องทาง"],
  cChannel2: ["Channel", "ช่องทาง"],
  demoDataNote: ["Showing sample data for demo — real cases are not affected", "กำลังแสดงข้อมูลตัวอย่างสำหรับเดโม — ไม่กระทบเคสจริง"],

  /* users */
  usersTitle: ["People in your organisation", "ผู้ใช้งานในองค์กร"],
  usersFromRoster: ["Team 2, Call centre and managers are listed by default; managers can add anyone else from the NiRM roster", "ทีม 2 คอลเซ็นเตอร์ และผู้จัดการแสดงเป็นค่าเริ่มต้น — ผู้จัดการเพิ่มคนอื่นจากทะเบียน NiRM ได้"],
  usersDefault: ["Default", "ค่าเริ่มต้น"], usersAdded: ["Added", "เพิ่มโดยผู้จัดการ"],
  usersAddPick: ["Choose from the NiRM roster", "เลือกจากทะเบียน NiRM"],
  usersAddNone: ["Everyone on the roster is already listed", "ทุกคนในทะเบียนอยู่ในรายชื่อแล้ว"],
  usersRemove: ["Remove from Service Desk", "เอาออกจาก Service Desk"],
  usersRemoved: ["%s removed from the Service Desk list", "เอา %s ออกจากรายชื่อแล้ว"],
  usersRestore: ["Show again", "แสดงอีกครั้ง"],
  usersNameLbl: ["Name shown in Service Desk", "ชื่อที่แสดงใน Service Desk"],
  usersNameHint: ["Leave blank to use the NiRM roster name", "เว้นว่างเพื่อใช้ชื่อจากทะเบียน NiRM"],
  usersSaved: ["Saved", "บันทึกแล้ว"],
  usersHiddenN: ["%s hidden by a manager", "ซ่อนโดยผู้จัดการ %s คน"],
  usersLoading: ["Loading people from NiRM…", "กำลังโหลดรายชื่อจาก NiRM…"],
  usersSub: ["%s active · %s total", "%s คนใช้งานอยู่ · ทั้งหมด %s คน"],
  addUser: ["Add person", "เพิ่มผู้ใช้งาน"],
  addUserSub: ["We'll email them a link to set their password", "ระบบจะส่งอีเมลตั้งรหัสผ่านให้ผู้ใช้งานใหม่"],
  activeSt: ["Active", "ใช้งานอยู่"], inactiveSt: ["Disabled", "ปิดใช้งาน"],
  disable: ["Disable", "ปิดใช้งาน"], enable: ["Enable", "เปิดใช้งาน"],
  youTag: ["You", "คุณ"],
  errUserName: ["Enter a name", "กรอกชื่อผู้ใช้งาน"], errEmail: ["That email address isn't valid", "อีเมลไม่ถูกต้อง"],
  errDup: ["That email is already in use", "อีเมลนี้ถูกใช้งานแล้ว"],
  userAdded: ["Person added", "เพิ่มผู้ใช้งานแล้ว"],
  roleUpdated: ["Updated %s's role", "ปรับสิทธิ์ %s แล้ว"],
  userDisabled: ["Disabled %s", "ปิดใช้งาน %s"], userEnabled: ["Enabled %s", "เปิดใช้งาน %s"],

  /* settings */
  chansTitle: ["Connected channels", "ช่องทางที่เชื่อมต่อ"],
  chansSub: ["Turn on the channels that should feed the inbox", "เปิดช่องทางที่ต้องการให้เคสไหลเข้ากล่องงาน"],
  /* TikTok brand-account connections — an admin screen, so adding the
     twentieth brand never needs a developer */
  ttTitle: ["TikTok accounts", "บัญชี TikTok ของแบรนด์"],
  ttSub: ["Connect each brand's TikTok account once — comments and DMs then arrive as cases", "เชื่อมบัญชี TikTok ของแต่ละแบรนด์ครั้งเดียว คอมเมนต์และแชทจะเข้ามาเป็นเคส"],
  ttIdPh: ["TikTok Business Account ID", "TikTok Business Account ID"],
  ttConnect: ["Connect", "เชื่อมต่อ"],
  ttReconnect: ["Reconnect", "เชื่อมต่อใหม่"],
  ttDisconnect: ["Disconnect", "ยกเลิกการเชื่อมต่อ"],
  ttLive: ["Connected", "เชื่อมต่อแล้ว"],
  ttOff: ["Not connected", "ยังไม่เชื่อมต่อ"],
  ttNeedId: ["Enter the account ID first", "กรอก Account ID ก่อน"],
  ttOpened: ["TikTok opened in a new tab — approve there, then press Refresh", "เปิด TikTok ในแท็บใหม่แล้ว กดอนุมัติ แล้วกลับมากด Refresh"],
  ttRefresh: ["Refresh", "รีเฟรช"],
  ttDropped: ["%s disconnected", "ยกเลิกการเชื่อมต่อ %s แล้ว"],
  ttAppMissing: ["The TikTok app keys are not set in Supabase yet — Connect will not work until they are", "ยังไม่ได้ตั้งค่า TikTok app ใน Supabase ปุ่มเชื่อมต่อจะยังใช้ไม่ได้"],
  ttShopNote: ["This is the brand's own TikTok account (video comments + DMs). TikTok Shop buyer chat is separate and still handled in Duoke.", "ช่องทางนี้คือบัญชี TikTok ของแบรนด์ (คอมเมนต์และแชทเพจ) ส่วนแชทผู้ซื้อใน TikTok Shop ยังใช้ Duoke ตามเดิม"],
  ttSaveFail: ["Could not save — %s", "บันทึกไม่สำเร็จ — %s"],
  /* LINE login codes — admin only */
  otpTitle: ["OTP codes", "รหัส OTP"],
  otpSub: ["One-time codes emailed by LINE, Amaze and other platforms when someone signs in", "รหัสใช้ครั้งเดียวที่ LINE, Amaze และแพลตฟอร์มอื่นส่งมาตอนเข้าสู่ระบบ"],
  otpNone: ["No OTP codes in the last 24 hours", "ไม่มีรหัส OTP ใน 24 ชั่วโมงที่ผ่านมา"],
  otpNever: ["No OTP email has ever reached NiRM. The address the platform sends to must forward into a CREA mailbox first.", "ยังไม่เคยมีอีเมล OTP เข้ามาที่ NiRM ต้องตั้งฟอร์เวิร์ดอีเมลที่แพลตฟอร์มส่งไปยังเมลบ็อกซ์ CREA ก่อน"],
  otpCopy: ["Copy", "คัดลอก"],
  otpCopied: ["Code copied", "คัดลอกรหัสแล้ว"],
  otpMins: ["%s min ago", "%s นาทีที่แล้ว"],
  otpStale: ["probably expired", "น่าจะหมดอายุแล้ว"],
  otpNoCode: ["no code found in this email", "ไม่พบรหัสในอีเมลนี้"],
  otpLiveHint: ["just arrived — expires in a few minutes", "เพิ่งเข้ามา หมดอายุในไม่กี่นาที"],
  otpLogTitle: ["Recently copied", "ประวัติการคัดลอกล่าสุด"],
  otpWaiting: ["No code right now — one appears here the moment a platform (LINE, Amaze…) emails a sign-in code", "ยังไม่มีรหัส จะขึ้นทันทีที่แพลตฟอร์ม (LINE, Amaze…) ส่งรหัสเข้าสู่ระบบมา"],
  /* The one switch that hides the dashboard card (Settings, admin only) */
  otpCardTitle: ["Show the code card on the dashboard", "แสดงการ์ดรหัสบนแดชบอร์ด"],
  otpCardOnHint: ["Everyone can see a live code on their dashboard", "ทุกคนเห็นรหัสที่ยังใช้ได้บนแดชบอร์ด"],
  otpCardOffHint: ["Hidden for everyone. Codes are still here in Settings.", "ซ่อนสำหรับทุกคน รหัสยังดูได้ที่หน้าตั้งค่านี้"],
  otpCardOffDone: ["Code card hidden for everyone", "ซ่อนการ์ดรหัสสำหรับทุกคนแล้ว"],
  otpCardOnDone: ["Code card is showing again", "แสดงการ์ดรหัสอีกครั้งแล้ว"],
  otpCardSaveFail: ["Could not save — the card is unchanged", "บันทึกไม่สำเร็จ การ์ดยังเหมือนเดิม"],
  chanOn: ["Connected · cases arrive automatically", "เชื่อมต่อแล้ว · รับเคสอัตโนมัติ"],
  chanOff: ["Not connected", "ยังไม่เปิดใช้งาน"],
  chanTurnedOn: ["Now receiving cases from %s", "เปิดรับเคสจาก %s"],
  chanTurnedOff: ["Stopped receiving cases from %s", "ปิดรับเคสจาก %s"],
  autoAssign: ["Automatic assignment", "การมอบหมายงานอัตโนมัติ"],
  autoAssignSub: ["How new cases get handed to the team", "ระบบจะกระจายเคสใหม่ให้ทีมตามกติกานี้"],
  asRound: ["Round robin", "วนตามลำดับ"], asRoundD: ["Split evenly in queue order", "แบ่งเท่ากันเรียงคิว"],
  asLoad: ["By workload", "ตามภาระงาน"], asLoadD: ["Goes to whoever has fewest open", "ให้คนที่งานค้างน้อยสุด"],
  asManual: ["Assign manually", "มอบหมายเอง"], asManualD: ["A supervisor picks every time", "หัวหน้าเลือกเองทุกเคส"],
  ruleChanged: ["Assignment rule set to \"%s\"", "เปลี่ยนกติกาเป็น \"%s\""],
  slaTitle: ["Service level agreement", "ข้อตกลงระดับบริการ (SLA)"],
  slaSub: ["Reply and resolution targets by priority", "กรอบเวลาตอบกลับและปิดงานตามความเร่งด่วน"],
  cFirstIn: ["First reply within", "ตอบครั้งแรกภายใน"], cCloseIn: ["Close within", "ปิดงานภายใน"],
  slaNote: ["The clock only runs during service hours — 09:30–18:30, Monday to Friday, excluding bank holidays. Cases that arrive outside the window start counting at the next working day's open.", "นับเฉพาะเวลาทำการ 09:30–18:30 น. จันทร์–ศุกร์ ยกเว้นวันหยุดธนาคาร เคสที่เข้ามานอกเวลาจะเริ่มนับเมื่อเปิดทำการวันทำงานถัดไป"],
  notifSettings: ["Notifications", "การแจ้งเตือน"],
  notifSettingsSub: ["Choose what the system should alert you about", "เลือกสิ่งที่อยากให้ระบบเตือน"],
  nRisk: ["Warn before SLA breach", "เตือนก่อนเกิน SLA"], nRiskD: ["Alerts when under 30% of the reply window is left", "แจ้งเมื่อเหลือเวลาตอบไม่ถึง 30%"],
  nUnassigned: ["Unassigned cases", "เคสยังไม่มีคนรับ"], nUnassignedD: ["Tells a supervisor after 10 minutes", "แจ้งหัวหน้าเมื่อค้างเกิน 10 นาที"],
  nDaily: ["Daily summary", "สรุปรายวัน"], nDailyD: ["Sends a performance recap at 09:00", "ส่งสรุปผลงานทุกเช้า 09:00 น."],
  nLowCsat: ["Ratings under 3 stars", "คะแนนต่ำกว่า 3 ดาว"], nLowCsatD: ["Alerts the moment a low score lands", "แจ้งทันทีเมื่อได้รับคะแนนต่ำ"],
  bizHours: ["Business hours", "เวลาทำการ"], openAt: ["Opens", "เปิด"], closeAt: ["Closes", "ปิด"],

  /* calls */
  navCalls: ["Calls", "การโทร"],
  dialpad: ["Dial pad", "แป้นโทรออก"],
  sipOn: ["%s ready", "%s พร้อมใช้งาน"], sipOff: ["Phone line not connected", "ยังไม่ได้เชื่อมต่อสาย"],
  numberPh: ["0X-XXXX-XXXX", "0X-XXXX-XXXX"],
  callBtn: ["Call", "โทรออก"],
  matchingCust: ["Customers on this number", "ลูกค้าที่ตรงกับเบอร์นี้"],
  simInbound: ["Simulate an incoming call", "จำลองสายเรียกเข้า"],
  openCasesN: ["%s open cases", "งานค้าง %s เคส"],
  callLog: ["Call history", "ประวัติการโทร"],
  callLogEmpty: ["No calls yet", "ยังไม่มีประวัติการโทร"],
  callLogEmptySub: ["Start from the dial pad, or hit call back on any case", "เริ่มโทรจากแป้นด้านซ้าย หรือกดโทรกลับจากเคสใดก็ได้"],
  cTime: ["Time", "เวลา"], cDirection: ["Direction", "ทิศทาง"], cDuration: ["Talk time", "ระยะเวลา"],
  cOutcome: ["Outcome", "ผลการโทร"], cLinked: ["Linked case", "เคสที่เกี่ยวข้อง"], cNotes: ["Notes", "โน้ต"],
  dirOut: ["Outbound", "โทรออก"], dirIn: ["Inbound", "สายเข้า"], dirMissed: ["Missed", "สายไม่ได้รับ"],
  kCallsToday: ["Calls today", "สายวันนี้"], kTalkTime: ["Average talk time", "เวลาคุยเฉลี่ย"],
  kInbound: ["Inbound share", "สัดส่วนสายเข้า"], kMissed: ["Missed calls", "สายไม่ได้รับ"],
  uCalls: ["calls", "สาย"],
  incoming: ["Incoming call", "สายเรียกเข้า"],
  ringing: ["Ringing…", "กำลังต่อสาย…"],
  accept: ["Answer", "รับสาย"], decline: ["Decline", "ปฏิเสธ"],
  unknownCaller: ["Unknown number", "เบอร์ที่ไม่รู้จัก"],
  manualDial: ["Manual dial", "เบอร์โทรออกเอง"],
  hasOpenCase: ["Has an open case", "มีเคสค้างอยู่"],
  muteOn: ["Unmute", "เปิดไมค์"], muteOff: ["Mute", "ปิดไมค์"],
  holdOn: ["Resume", "ต่อสาย"], holdOff: ["Hold", "พักสาย"],
  onHold: ["On hold", "พักสาย"],
  recOn: ["Recording", "กำลังบันทึกเสียง"], recOff: ["Not recording", "ไม่บันทึกเสียง"],
  recStop: ["Stop rec.", "หยุดอัด"], recStart: ["Record", "อัดเสียง"],
  keypadBtn: ["Keypad", "แป้นกด"], transferBtn: ["Transfer", "โอนสาย"],
  transferTo: ["Transfer this call to", "โอนสายให้"],
  transferred: ["Call transferred to %s", "โอนสายให้ %s แล้ว"],
  hangUp: ["End call", "วางสาย"],
  callEnded: ["Call ended · talked for %s", "วางสายแล้ว · คุยไป %s"],
  wrapTitle: ["Wrap up the call", "สรุปผลการโทร"],
  outcomeLbl: ["How did it end?", "ผลการโทร"],
  oResolved: ["Issue resolved", "แก้ไขจบในสาย"], oFollowup: ["Needs follow-up", "ต้องติดตามต่อ"],
  oCallback: ["Call back later", "นัดโทรกลับ"], oNoAnswer: ["No answer", "ไม่รับสาย"],
  oWrong: ["Wrong number", "เบอร์ผิด"],
  linkCase: ["Attach to a case", "ผูกกับเคส"],
  noCase: ["Don't attach", "ไม่ผูกกับเคส"],
  newCaseFromCall: ["Open a new case from this call", "เปิดเคสใหม่จากสายนี้"],
  callNotes: ["Call notes", "โน้ตการสนทนา"],
  callNotesPh: ["What was discussed and what happens next", "สรุปสิ่งที่คุยและขั้นตอนถัดไป"],
  saveCall: ["Save call record", "บันทึกผลการโทร"],
  callSaved: ["Call logged · %s", "บันทึกผลการโทรแล้ว · %s"],
  callEntry: ["%s call · %s · %s", "%s · %s · %s"],
  recAvailable: ["Recording saved", "มีไฟล์บันทึกเสียง"],
  /* presence + queue routing */
  myStatus: ["My status", "สถานะของฉัน"],
  pAvailable: ["Available", "พร้อมรับสาย"], pRinging: ["Ringing", "สายกำลังเรียก"],
  pOnCall: ["On a call", "กำลังคุยสาย"], pBreak: ["On break", "พักเบรก"], pOffline: ["Offline", "ออฟไลน์"],
  statusSet: ["Status set to %s", "เปลี่ยนสถานะเป็น %s"],
  availToTake: ["Incoming calls will be offered to you", "ระบบจะส่งสายเรียกเข้าให้คุณ"],
  notTakingCalls: ["You won't be offered calls", "ระบบจะไม่ส่งสายให้คุณ"],
  agentBoard: ["Who's on the phones", "สถานะทีมรับสาย"],
  idleFor: ["Free for %s", "ว่างมา %s"],
  lastCallWas: ["Last call %s", "สายล่าสุด %s"],
  noCallsYet: ["No calls yet today", "ยังไม่มีสายวันนี้"],
  liveQueue: ["Calls waiting", "สายที่รออยู่"],
  queueEmpty: ["Nobody is waiting", "ไม่มีสายรออยู่"],
  queueEmptySub: ["Incoming calls appear here and route to whoever is free", "สายเรียกเข้าจะแสดงที่นี่ และส่งให้คนที่ว่างอัตโนมัติ"],
  waitedFor: ["Waiting %s", "รอมา %s"],
  posInQueue: ["Position %s", "คิวที่ %s"],
  ringingAt: ["Ringing %s", "กำลังเรียก %s"],
  lookingForAgent: ["Looking for a free agent", "กำลังหาพนักงานที่ว่าง"],
  pullNext: ["Take next call", "รับสายถัดไป"],
  takeThis: ["Take it", "รับสายนี้"],
  routedToYou: ["Call routed to you", "ส่งสายมาที่คุณ"],
  answeredByX: ["%s answered the call from %s", "%s รับสายจาก %s"],
  noAgentFree: ["No agent free — the call is queued", "ไม่มีพนักงานว่าง สายเข้าคิวรอ"],
  abandonedMsg: ["Caller hung up after waiting %s", "ผู้โทรวางสายหลังรอ %s"],
  cbAlert: ["Abandoned call added to the call-back list", "สายหลุดถูกเพิ่มในรายการโทรกลับ"],
  cbTitle: ["Call back", "รายการโทรกลับ"],
  cbSub: ["Abandoned callers waiting for a return call", "ลูกค้าที่สายหลุด รอการโทรกลับ"],
  cbEmpty: ["No callbacks owed", "ไม่มีสายค้างโทรกลับ"],
  cbEmptySub: ["Every abandoned caller has been called back", "โทรกลับลูกค้าสายหลุดครบทุกรายแล้ว"],
  cbWaited: ["waited %s", "รอไป %s"],
  cbCall: ["Call back", "โทรกลับ"],
  cbDone: ["Callback completed · %s", "โทรกลับสำเร็จ · %s"],
  cbDismiss: ["Dismissed from call-back list", "นำออกจากรายการโทรกลับแล้ว"],
  rerouted: ["No answer — passing to the next agent", "ไม่รับสาย ส่งต่อให้คนถัดไป"],
  answerIn: ["Answer within %ss", "รับสายภายใน %s วิ"],
  kAvgWait: ["Average wait", "เวลารอเฉลี่ย"], kAbandoned: ["Abandoned", "สายหลุดคิว"],
  cWaited: ["Queue wait", "รอคิว"], cHandledBy: ["Handled by", "ผู้รับสาย"],
  routingTitle: ["Call routing", "การกระจายสายเรียกเข้า"],
  routingSub: ["How a waiting call picks an agent", "ระบบเลือกพนักงานรับสายอย่างไร"],
  rIdle: ["Longest idle", "ว่างนานสุด"], rIdleD: ["Goes to whoever has been free longest", "ให้คนที่ว่างมานานที่สุด"],
  rLoad2: ["Fewest open cases", "งานค้างน้อยสุด"], rLoadD2: ["Balances the case backlog", "ถ่วงดุลปริมาณงานค้าง"],
  rRound2: ["Round robin", "วนตามลำดับ"], rRoundD2: ["Straight rotation through the team", "วนคิวเรียงตามลำดับ"],
  rManual2: ["Agents pull", "ให้พนักงานกดรับเอง"], rManualD2: ["Nothing rings until someone takes it", "สายรอจนกว่าจะมีคนกดรับ"],
  ringFor: ["Ring each agent for", "เรียกแต่ละคนนาน"],
  maxWaitLbl: ["Give up after", "ยกเลิกสายหลังรอเกิน"],
  secs: ["seconds", "วินาที"],

  /* recording player */
  playRec: ["Play recording", "ฟังบันทึกเสียง"],
  recOf: ["Recording · %s", "บันทึกเสียง · %s"],
  transcript: ["Transcript", "ถอดเสียงสนทนา"],
  transcriptNote: ["Auto-transcribed — may contain errors", "ถอดเสียงอัตโนมัติ อาจมีข้อผิดพลาด"],
  speedLbl: ["Speed", "ความเร็ว"],
  closePlayer: ["Close player", "ปิดเครื่องเล่น"],
  demoAudio: ["Demo tone — real audio arrives with the 3CX integration", "เสียงตัวอย่าง — เสียงจริงจะมาพร้อมการเชื่อมต่อ 3CX"],
  playbackLogged: ["Playback is logged for audit", "ระบบบันทึกทุกการเปิดฟังเพื่อการตรวจสอบ"],

  /* telephony settings */
  telTitle: ["Phone system", "ระบบโทรศัพท์"],
  telSub: ["Connect your PBX so agents can call from the browser", "เชื่อมต่อระบบโทรศัพท์ เพื่อให้โทรออกจากหน้าเว็บได้"],
  telConnected: ["Connected", "เชื่อมต่อแล้ว"], telPending: ["Not connected", "รอเชื่อมต่อ"],
  provider: ["Provider", "ผู้ให้บริการ"],
  sipServer: ["SIP server", "SIP Server"], sipPort: ["Port", "พอร์ต"], sipProto: ["Protocol", "โปรโตคอล"],
  sipExt: ["Your extension", "คู่สายของคุณ"], sipSecret: ["SIP password", "รหัสผ่าน SIP"],
  callerId: ["Number shown to customers", "เบอร์ที่แสดงปลายทาง"],
  recNote: ["Every call is recorded automatically and kept for 90 days under company policy.", "บันทึกเสียงสนทนาอัตโนมัติทุกสาย และเก็บไฟล์ไว้ 90 วันตามนโยบายองค์กร"],
  testSave: ["Test and save", "ทดสอบและบันทึก"], disconnect: ["Disconnect", "ตัดการเชื่อมต่อ"],
  sipNeedHost: ["Enter a SIP server before testing", "กรอก SIP Server ก่อนทดสอบการเชื่อมต่อ"],
  sipConnected: ["Connected to %s at %s", "เชื่อมต่อ %s ที่ %s สำเร็จ"],
  sipDropped: ["Phone line disconnected", "ตัดการเชื่อมต่อแล้ว"],
  lineReady: ["Line ready", "สายพร้อมใช้งาน"], lineDown: ["Line unavailable", "สายไม่พร้อม"],

  /* time */
  justNow: ["just now", "เมื่อครู่"],
  minAgo: ["%s min ago", "%s นาทีที่แล้ว"], hrAgo: ["%s hr ago", "%s ชม.ที่แล้ว"], dayAgo: ["%s d ago", "%s วันที่แล้ว"],
  uMin: ["%s min", "%s นาที"], uHr: ["%s hr", "%s ชม."], uDay: ["%s d", "%s วัน"],
  slaMet: ["Replied in time", "ตอบทันเวลา"], slaMissed: ["Replied late", "ตอบช้ากว่ากำหนด"],
  slaOver: ["%s over SLA", "เกิน SLA %s"], slaLeft: ["%s left", "เหลือ %s"],
  slaContract: ["Service level", "ระดับการให้บริการ"],
  slaTargetLbl: ["Reply target", "เป้าเวลาตอบกลับ"],
  slaResTargetLbl: ["Close target", "เป้าเวลาปิดงาน"],
  slaWindowLbl: ["Service hours", "เวลาให้บริการ"],
  slaAlwaysOn: ["24 hours", "ตลอด 24 ชม."],
  slaPausedLbl: ["Clock paused for", "หยุดนับเวลาไปแล้ว"],
  slaResUsed: ["Close clock used", "เวลาปิดงานที่ใช้ไป"],
  slaHouseDefault: ["House default — no brand contract linked yet", "ค่าเริ่มต้นของบริษัท — ยังไม่ผูกสัญญาแบรนด์"],
  orderSaved: ["Order number saved", "บันทึกเลขคำสั่งซื้อแล้ว"],

  /* brands directory */
  navBrands: ["Brands", "แบรนด์"],
  brSearch: ["Search brands…", "ค้นหาแบรนด์…"],
  brCount: ["%s brands", "%s แบรนด์"],
  brCsat: ["CSAT target", "เป้า CSAT"],
  brPic: ["Brand PIC", "ผู้ติดต่อฝั่งแบรนด์"],
  brEsc: ["Escalation contacts", "ผู้รับเรื่อง Escalation"],
  brSince: ["Client since", "เริ่มสัญญา"],
  brNoContract: ["No contract details yet — set SLA targets to activate the clock", "ยังไม่มีข้อมูลสัญญา — ตั้งเป้า SLA เพื่อเริ่มนับเวลา"],

  /* misc units */
  uCases: ["cases", "เคส"], uOf5: ["/ 5", "/ 5"], uPct: ["%", "%"],
};

const LANG = { cur: "en" };
const idx = () => (LANG.cur === "th" ? 1 : 0);
const t = (k, ...a) => {
  const s = D[k] ? D[k][idx()] : k;
  return a.reduce((acc, v) => acc.replace("%s", v), s);
};
const tv = (o) => (o && typeof o === "object" ? o[LANG.cur] ?? o.en : o);
const locale = () => (LANG.cur === "th" ? "th-TH" : "en-GB");

/* ═══════════════════════ TOKENS ═══════════════════════ */

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Thai:wght@400;500;600;700&family=IBM+Plex+Sans:wght@400;500;600;700&display=swap');

.svc, .svc * { box-sizing:border-box; font-family:'Galano Grotesque','IBM Plex Sans','IBM Plex Sans Thai',system-ui,-apple-system,sans-serif; }
.svc {
  /* NiRM palette — teal #0D9488 primary, slate neutrals */
  --navy:#0F766E; --navy-2:#115E59; --blue:#0D9488; --blue-2:#14B8A6;
  --sky:#F0FDFA; --ink:#0F172A; --muted:#64748B; --line:#E2E8F0; --bg:#F8FAFC;
  --green:#12A150; --green-bg:#E4F7EC; --amber:#D97706; --amber-bg:#FEF3C7;
  --red:#B91C1C; --red-bg:#FEE2E2; --cyan:#0891B2; --cyan-bg:#E0F4F8;
  --violet:#4F46E5; --violet-bg:#EEF2FF; --slate-bg:#F1F5F9;
  --shadow:0 1px 2px rgba(15,23,42,.06), 0 8px 24px -12px rgba(15,23,42,.16);
  /* FIX (dead scroll space below the desk): min-height:100vh made the CRM
     demand a full viewport of height BELOW NiRM's 61px sticky header, so the
     page always overflowed and scrolling down revealed an empty band (which
     reads as a black region in full-page screenshots). The CRM is embedded —
     NiRM's root already guarantees full-page height — so size to content. */
  background:var(--bg); color:var(--ink); min-height:0; -webkit-font-smoothing:antialiased;
}
.svc.th, .svc.th * { font-family:'IBM Plex Sans Thai','Galano Grotesque','IBM Plex Sans',system-ui,sans-serif; }
.svc button { font-family:inherit; cursor:pointer; border:none; background:none; color:inherit; }
.svc input, .svc select, .svc textarea { font-family:inherit; font-size:14px; color:var(--ink); }
.svc :focus-visible { outline:2px solid var(--blue); outline-offset:2px; border-radius:6px; }
@media (prefers-reduced-motion:reduce){ .svc *{ animation:none!important; transition:none!important; } }

/* Inbox on a phone (2026-10-04): the three panes become one screen at a time.
   The list fills the screen until a case is tapped; the thread then takes
   over with a back arrow; the customer side panel is folded away. */
.svc-inbox-back { display:none; }
@media (min-width:768px) and (max-width:1099px){
  /* tablet portrait: three panes do not fit next to the icon rail - fold the
     customer side panel away and narrow the list so the thread stays readable */
  .svc-inbox-side { display:none; }
  .svc-inbox-list { width:250px !important; }
}
.svc-reply-summary { display:none; }
@media (max-width:767px){
  .svc-inbox { height:calc(100dvh - 118px) !important; }
  /* 2026-10-06 phone pass — an open case is a full-screen view: list → thread
     → composer, no side panel, no tab bar (hidden by NiRM's shell CSS). */
  .svc-inbox[data-has-case="1"] .svc-inbox-thread { position:fixed; inset:0; z-index:60; background:#F8F6FB; }
  .svc-inbox[data-has-case="1"] .svc-inbox-head { padding-top:calc(10px + env(safe-area-inset-top, 0px)); }
  .svc-inbox-head .font-bold.truncate { white-space:normal; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; line-height:1.3; }
  .svc-inbox-head .min-w-0 > div:last-child span[title] { display:none; }   /* mailbox address - already on the From pill */
  .svc-inbox .svc-inbox-head select { width:auto !important; flex:1 1 0; min-width:0; }
  .svc-inbox-thread > .overflow-auto.p-5 { padding:12px !important; }
  .bub { max-width:90%; }
  .svc-reply-summary { display:flex; align-items:center; gap:8px; padding-bottom:6px; }
  .svc-reply-meta:not(.open) .svc-reply-full { display:none; }
  .svc-compose-tools { flex-wrap:wrap; }
  .svc-hint { display:none; }
  .svc-inbox-thread .border-t.p-3 { padding-bottom:calc(12px + env(safe-area-inset-bottom, 0px)) !important; }
  /* softphone: a compact pill tucked above the tab bar, right-aligned, so it
     stops sitting on top of the case list */
  .svc-softphone { left:auto !important; right:12px !important; bottom:calc(68px + env(safe-area-inset-bottom, 0px)) !important; }
  .svc-softphone .card { max-width:min(300px, calc(100vw - 24px)) !important; padding:6px 10px !important; border-radius:999px !important; }
  .svc-softphone:not(.open) .card { width:40px; height:40px; padding:0 !important; justify-content:center; cursor:pointer; }
  .svc-softphone:not(.open) .card > *:not(.dot) { display:none !important; }
  .svc-softphone:not(.open) .card .dot { width:12px; height:12px; }
  .svc-softphone.open .svc-softphone-close { display:flex !important; }
  /* dashboards / KPI rows: six tiles across 390px became unreadable slivers */
  .svc main .grid[style*="repeat("]:not([style*="auto-"]) { grid-template-columns:repeat(2, minmax(0,1fr)) !important; }
  .svc main .grid[style*="grid-template-columns"]:not([style*="repeat("]) { grid-template-columns:minmax(0,1fr) !important; }
  .svc main .grid.grid-cols-3, .svc main .grid.grid-cols-5 { grid-template-columns:repeat(2, minmax(0,1fr)) !important; }
  .svc main .grid[style*="max-width"] { max-width:none !important; }
  .svc main { padding-bottom:72px !important; }
  body:has(.svc-inbox[data-has-case="1"]) .svc-softphone { display:none; }
  .svc-inbox-list { width:100% !important; border-right:0 !important; }
  .svc-inbox[data-has-case="1"] .svc-inbox-list { display:none; }
  .svc-inbox[data-has-case="0"] > .flex-1 { display:none; }   /* "pick a case" placeholder - the list is the screen */
  .svc-inbox-side { display:none; }
  .svc-inbox-back { display:inline-flex; align-items:center; justify-content:center; width:34px; height:34px; border-radius:9px; border:1px solid var(--line); background:#fff; flex:none; }
  .svc-inbox .svc-inbox-head { padding-left:12px; padding-right:12px; }
}
@media (max-width:1099px){
  /* narrow thread pane: title on its own line, SLA chip + status below it */
  .svc-inbox .svc-inbox-head { flex-wrap:wrap; row-gap:8px; }
  .svc-inbox .svc-inbox-head > div.min-w-0 { flex:1 1 0; min-width:0; }
  .svc-inbox .svc-inbox-head > .ml-auto { flex:1 1 100%; margin-left:0 !important; justify-content:flex-end; }
  .svc-inbox .svc-inbox-head select { width:140px !important; }
}

.card { background:#fff; border:1px solid var(--line); border-radius:14px; box-shadow:var(--shadow); }
.fld { width:100%; padding:9px 12px; border:1px solid var(--line); border-radius:9px; background:#fff; outline:none; transition:.15s; }
.fld:focus { border-color:var(--blue); box-shadow:0 0 0 3px rgba(13,148,136,.14); }
.lbl { display:block; font-size:12px; font-weight:600; color:var(--muted); margin-bottom:5px; }

.btn { display:inline-flex; align-items:center; gap:7px; padding:9px 15px; border-radius:9px; font-size:13.5px; font-weight:600; transition:.15s; white-space:nowrap; }
.btn-p { background:var(--blue); color:#fff; } .btn-p:hover { background:#0F766E; }
.btn-g { background:#fff; color:var(--ink); border:1px solid var(--line); } .btn-g:hover { background:var(--sky); border-color:var(--blue-2); }
.btn-d { background:var(--green); color:#fff; } .btn-d:hover { background:#0E8642; }
.btn:disabled { opacity:.45; cursor:not-allowed; }

.pill { display:inline-flex; align-items:center; gap:5px; padding:3px 10px; border-radius:999px; font-size:11.5px; font-weight:600; white-space:nowrap; }
.dot { width:6px; height:6px; border-radius:50%; flex:none; }

table.tbl { width:100%; border-collapse:collapse; }
.tbl th { text-align:left; font-size:11.5px; font-weight:700; color:var(--muted); padding:11px 14px; border-bottom:1px solid var(--line); background:#FBFAFD; white-space:nowrap; }
.tbl td { padding:12px 14px; border-bottom:1px solid #E2E8F0; font-size:13.5px; vertical-align:middle; }
.tbl tbody tr:hover { background:#F8FAFC; }
.tbl tbody tr:last-child td { border-bottom:none; }

.nav-i { display:flex; align-items:center; gap:11px; padding:10px 13px; border-radius:10px; font-size:14px; font-weight:500; color:#E2E8F0; width:100%; text-align:left; transition:.15s; }
.nav-i:hover { background:rgba(255,255,255,.08); color:#fff; }
.nav-i.on { background:var(--blue); color:#fff; font-weight:600; box-shadow:0 4px 14px -4px rgba(13,148,136,.65); }

.kpi-ic { width:46px; height:46px; border-radius:12px; display:grid; place-items:center; flex:none; }
.ovl { position:fixed; inset:0; background:rgba(30,26,46,.55); backdrop-filter:blur(3px); z-index:60; display:flex; align-items:center; justify-content:center; padding:18px; }
.sheet { background:#fff; border-radius:16px; width:100%; max-height:90vh; overflow:auto; box-shadow:0 24px 64px -12px rgba(15,23,42,.4); }

.conv { width:100%; text-align:left; padding:12px 14px; border-bottom:1px solid #E2E8F0; transition:.12s; border-left:3px solid transparent; }
.conv:hover { background:#F8FAFC; }
.conv.on { background:var(--sky); border-left-color:var(--blue); }

.bub { overflow-wrap:anywhere; word-break:break-word; max-width:74%; padding:10px 13px; border-radius:14px; font-size:13.5px; line-height:1.55; white-space:pre-wrap; }
.bub-c { background:#fff; border:1px solid var(--line); border-bottom-left-radius:4px; }
.bub-a { background:var(--blue); color:#fff; border-bottom-right-radius:4px; }
.bub-n { background:var(--amber-bg); border:1px dashed #E9C384; color:#7A5410; border-radius:10px; }
.bub-call { background:#F1F5F9; border:1px solid var(--line); color:#3D5675; border-radius:10px; font-size:12.5px; }

.kp { height:46px; border-radius:10px; border:1px solid var(--line); background:#fff; font-size:17px; font-weight:600; display:grid; place-items:center; transition:.1s; }
.kp:hover { background:var(--sky); border-color:var(--blue-2); }
.kp:active { transform:scale(.95); }
.kp small { display:block; font-size:8.5px; letter-spacing:.08em; color:var(--muted); font-weight:600; }

@keyframes ringPulse { 0%,100%{ box-shadow:0 0 0 0 rgba(18,161,80,.5);} 50%{ box-shadow:0 0 0 9px rgba(18,161,80,0);} }
.live { animation:ringPulse 1.6s infinite; }
@keyframes ringRed { 0%,100%{ box-shadow:0 0 0 0 rgba(220,53,69,.55);} 50%{ box-shadow:0 0 0 10px rgba(220,53,69,0);} }
.ringing { animation:ringRed 1.1s infinite; }
@keyframes barBounce { 0%,100%{ transform:scaleY(.25);} 50%{ transform:scaleY(1);} }
.wv span { display:block; width:3px; height:20px; border-radius:2px; background:#7EE2AC; transform-origin:center; animation:barBounce .9s ease-in-out infinite; }

.lang { display:inline-flex; padding:2px; border-radius:9px; background:#F1F5F9; }
.lang button { padding:5px 11px; border-radius:7px; font-size:12px; font-weight:700; color:var(--muted); transition:.15s; }
.lang button.on { background:#fff; color:var(--blue); box-shadow:0 1px 3px rgba(15,23,42,.12); }

.scroll::-webkit-scrollbar { width:8px; height:8px; }
.scroll::-webkit-scrollbar-thumb { background:#CFCBE3; border-radius:8px; }
.scroll::-webkit-scrollbar-track { background:transparent; }

@keyframes pulseRed { 0%,100%{ opacity:1 } 50%{ opacity:.4 } }
.breach { animation:pulseRed 1.8s infinite; }
`;

/* ═══════════════════════ DOMAIN ═══════════════════════ */

const CH = {
  webchat:{ n: { en: "Webchat", th: "เว็บแชท" },       c: "#6366F1", bg: "#EDEDFC", ic: Globe },
  line:   { n: { en: "LINE OA", th: "LINE OA" },      c: "#06C755", bg: "#E3F9EC", ic: MessageSquare },
  fb:     { n: { en: "Facebook", th: "Facebook" },    c: "#1877F2", bg: "#E7F0FE", ic: MessageSquare },
  /* Two different TikToks, and calling them both "TikTok" is how an agent ends
     up answering a shop buyer on a video comment.
       tiktok      = TikTok Shop buyer chat. Reserved, NOT connected: the Shop
                     Customer Service API sits behind a partner-scale gate
                     (~1,000 authorised sellers or 1M calls/day), so these cases
                     still come through Duoke by hand.
       tiktok_biz  = the brand's own TikTok account — video comments and account
                     DMs. This is the one NiRM actually reads and replies to. */
  tiktok: { n: { en: "TikTok Shop", th: "แชท TikTok Shop" }, c: "#111827", bg: "#EEF0F3", ic: ShoppingBag },
  tiktok_biz: { n: { en: "TikTok Account", th: "TikTok บัญชีแบรนด์" }, c: "#0F766E", bg: "#E3F5F3", ic: Smartphone },
  shopee: { n: { en: "Shopee", th: "Shopee" },        c: "#EE4D2D", bg: "#FDECE8", ic: ShoppingBag },
  lazada: { n: { en: "Lazada", th: "Lazada" },        c: "#7C4DBF", bg: "#F1EAFB", ic: ShoppingBag },
  email:  { n: { en: "Email", th: "อีเมล" },           c: "#0891B2", bg: "#E0F4F8", ic: Mail },
  phone:  { n: { en: "Phone", th: "โทรศัพท์" },        c: "#0F172A", bg: "#F1F5F9", ic: Phone },
  /* Amaze — Ascend Commerce's seller platform (CP Group, Thailand). No API
     yet, so this is a MANUAL-LOGGING channel: the agent answers in the Amaze
     console and records what they said here, the way TikTok Shop already
     works. Having the key at all is the point — until now an Amaze case could
     not even be tagged as one, so it landed under some other channel and
     vanished from every per-channel count. */
  amaze:  { n: { en: "Amaze", th: "Amaze" },          c: "#9F1239", bg: "#FFE4E6", ic: ShoppingBag },
};
const CH_KEYS = ["email", "webchat", "phone", "line", "fb", "tiktok_biz", "tiktok", "shopee", "lazada", "amaze"];
const P1_CHANNELS = ["email", "webchat", "phone"]; // Phase 1 scope

/* ── taxonomy ──────────────────────────────────────────────────────────────
   Statuses and categories live in Supabase (`case_statuses`, `case_categories`)
   so they can be added to and retired without a deploy. What follows is the
   seed the app boots with; loadTaxonomy() replaces it once the tables answer.
   Kept as `let` under the original names so the ~40 call sites are unchanged.

   Colours stay in code — they're presentation, not taxonomy, and picking one
   per row in a settings screen is a worse job than choosing a sensible palette
   once. A status added in Settings has no entry here — see stColor below. */
const ST_COLORS = {
  new:              { c: "var(--blue)",   bg: "var(--sky)" },
  open:             { c: "var(--cyan)",   bg: "var(--cyan-bg)" },
  pending:          { c: "var(--amber)",  bg: "var(--amber-bg)" },
  waiting_brand:    { c: "var(--violet)", bg: "var(--violet-bg)" },
  waiting_internal: { c: "var(--muted)",  bg: "var(--slate-bg)" },
  escalated:        { c: "var(--red)",    bg: "var(--red-bg)" },
  resolved:         { c: "var(--green)",  bg: "var(--green-bg)" },
  closed:           { c: "var(--muted)",  bg: "var(--slate-bg)" },
};
/* A status added in Settings has no entry above. Rendering all of them the same
   grey would defeat the point of a coloured chip, so pick one from the key
   instead — deterministic, so a status keeps its colour across reloads and
   between agents, and no one has to choose a colour in a settings form. */
const ST_EXTRA_COLORS = [
  { c: "var(--cyan)",   bg: "var(--cyan-bg)" },
  { c: "var(--violet)", bg: "var(--violet-bg)" },
  { c: "var(--amber)",  bg: "var(--amber-bg)" },
  { c: "var(--blue)",   bg: "var(--sky)" },
];
const stColor = (key) => ST_COLORS[key] ?? ST_EXTRA_COLORS[
  [...String(key)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % ST_EXTRA_COLORS.length];

let ST = {
  new:       { n: { en: "New", th: "งานใหม่" },                 c: "var(--blue)",   bg: "var(--sky)" },
  open:      { n: { en: "In progress", th: "กำลังดำเนินการ" },   c: "var(--cyan)",   bg: "var(--cyan-bg)" },
  pending:   { n: { en: "Waiting on customer", th: "รอลูกค้าตอบ" }, c: "var(--amber)", bg: "var(--amber-bg)" },
  escalated: { n: { en: "Escalated", th: "ส่งต่อทีมอื่น" },       c: "var(--violet)", bg: "var(--violet-bg)" },
  resolved:  { n: { en: "Resolved", th: "แก้ไขแล้ว" },           c: "var(--green)",  bg: "var(--green-bg)" },
  closed:    { n: { en: "Closed", th: "ปิดงาน" },                c: "var(--muted)",  bg: "var(--slate-bg)" },
};
let ST_KEYS = Object.keys(ST);
let OPEN_ST = ["new", "open", "pending", "escalated"];
// which statuses stop the SLA clock (§5.2). Waiting Customer does; Waiting
// Brand deliberately does NOT — brand-side delay is our exposure to surface.
let PAUSE_ST = ["pending"];

const PRI = {
  urgent: { n: { en: "Urgent", th: "ด่วนมาก" }, c: "var(--red)",   bg: "var(--red-bg)",   fr: 15,  res: 120 },
  high:   { n: { en: "High", th: "สูง" },       c: "var(--amber)", bg: "var(--amber-bg)", fr: 30,  res: 240 },
  normal: { n: { en: "Normal", th: "ปกติ" },    c: "var(--blue)",  bg: "var(--sky)",      fr: 60,  res: 1440 },
  low:    { n: { en: "Low", th: "ต่ำ" },        c: "var(--muted)", bg: "var(--slate-bg)", fr: 240, res: 4320 },
};
const PRI_KEYS = ["urgent", "high", "normal", "low"];

// Where the conversation actually came from. Kept separate from `channel`:
// channel is HOW it reached us (email, webchat, phone), platform is the
// marketplace or social account the customer was on, which is what Duoke
// shows the agents and what the brands ask us to report by.
const PLATFORMS = ["TikTok", "Shopee", "Lazada", "Line", "Facebook", "Instagram", "Website", "Phone", "Email"];

let CAT = {
  delay:     { en: "Delivery delay", th: "จัดส่งล่าช้า" },
  damaged:   { en: "Damaged on arrival", th: "สินค้าชำรุด/เสียหาย" },
  refund:    { en: "Refund request", th: "ขอคืนเงิน" },
  inquiry:   { en: "Product question", th: "สอบถามสินค้า" },
  exchange:  { en: "Return or exchange", th: "เปลี่ยน/คืนสินค้า" },
  payment:   { en: "Payment problem", th: "ปัญหาการชำระเงิน" },
  complaint: { en: "Service complaint", th: "ร้องเรียนบริการ" },
  tracking:  { en: "Parcel tracking", th: "ติดตามพัสดุ" },
};
let CAT_KEYS = Object.keys(CAT);
/* Old NiRM keys → the category that replaced them, built from `legacy_keys`.
   A case tagged `delay` years ago still resolves to Delivery instead of
   rendering blank, which is the whole reason retiring a category is a soft
   delete rather than a row disappearing. */
let CAT_ALIAS = {};
const catKeyOf = (k) => (k && CAT[k] ? k : (CAT_ALIAS[k] ?? k));
const catLabel = (k) => { const c = CAT[catKeyOf(k)]; return c ? tv(c) : (k || "—"); };

/* Load the taxonomy from Supabase. Falls back to the seeds above if the tables
   are unreachable, so a network blip degrades to "slightly stale labels"
   rather than an empty inbox. Returns true when it replaced anything. */
async function loadTaxonomy() {
  try {
    const [cats, sts] = await Promise.all([
      supabase.from("case_categories").select("*").order("sort_order"),
      supabase.from("case_statuses").select("*").order("sort_order"),
    ]);

    if (Array.isArray(cats.data) && cats.data.length) {
      const nextCat = {}, alias = {};
      for (const r of cats.data) {
        // inactive categories stay resolvable for history, just not offered
        nextCat[r.key] = { en: r.label_en, th: r.label_th || r.label_en, active: r.active !== false };
        for (const old of (Array.isArray(r.legacy_keys) ? r.legacy_keys : [])) {
          if (old && old !== r.key) alias[old] = r.key;
        }
      }
      CAT = nextCat;
      CAT_ALIAS = alias;
      CAT_KEYS = cats.data.filter((r) => r.active !== false).map((r) => r.key);
    }

    if (Array.isArray(sts.data) && sts.data.length) {
      const nextSt = {};
      for (const r of sts.data) {
        const col = stColor(r.key);
        nextSt[r.key] = { n: { en: r.label_en, th: r.label_th || r.label_en }, ...col, active: r.active !== false };
      }
      ST = nextSt;
      ST_KEYS = sts.data.filter((r) => r.active !== false).map((r) => r.key);
      OPEN_ST = sts.data.filter((r) => r.is_open).map((r) => r.key);
      PAUSE_ST = sts.data.filter((r) => r.pauses_sla).map((r) => r.key);
    }
    return true;
  } catch { return false; }
}

const PRODUCTS = [
  { en: "Facial moisturiser 50ml", th: "ครีมบำรุงผิว 50ml" },
  { en: "Vitamin C serum", th: "เซรั่มวิตามินซี" },
  { en: "Formula 3 milk powder 1.2kg", th: "นมผงสูตร 3 ขนาด 1.2kg" },
  { en: "Coffee capsules, 30 pack", th: "กาแฟแคปซูล 30 แคปซูล" },
  { en: "Coffee machine model S", th: "เครื่องชงกาแฟรุ่น S" },
  { en: "Cat food 3kg", th: "อาหารแมว 3kg" },
  { en: "Multivitamin, 60 tablets", th: "วิตามินรวม 60 เม็ด" },
  { en: "Wireless earbuds", th: "หูฟังไร้สาย" },
];

const OPENING = {
  delay: [
    { en: "I ordered on the 12th and still haven't received anything. Could you check for me?", th: "สั่งของไปตั้งแต่วันที่ 12 ตอนนี้ยังไม่ได้เลยค่ะ เช็คให้หน่อยได้ไหมคะ" },
    { en: "The parcel has been sitting at the sorting centre for four days. Please chase it up.", th: "พัสดุค้างที่ศูนย์คัดแยกมา 4 วันแล้วครับ ช่วยตามให้หน่อย" }],
  damaged: [
    { en: "It arrived but the box was crushed and the contents are broken. Can I get a replacement?", th: "ของมาถึงแล้วแต่กล่องบุบ ข้างในแตกเลยค่ะ ขอเปลี่ยนได้ไหม" },
    { en: "The cap was loose and it leaked all over the inside of the box.", th: "ฝาขวดหลวม น้ำหกเลอะทั้งกล่องครับ" }],
  refund: [
    { en: "I cancelled the order a week ago and still have no refund.", th: "ยกเลิกออเดอร์ไปแล้วแต่ยังไม่ได้เงินคืนเลยค่ะ ผ่านมา 7 วันแล้ว" },
    { en: "I was charged twice. Please refund the duplicate payment.", th: "โอนซ้ำ 2 รอบ ขอคืนรอบที่เกินด้วยครับ" }],
  inquiry: [
    { en: "Is this suitable for sensitive skin?", th: "สินค้าตัวนี้ใช้กับผิวแพ้ง่ายได้ไหมคะ" },
    { en: "Do you have a larger size, and what's the difference?", th: "มีขนาดใหญ่กว่านี้ไหมครับ แล้วต่างกันยังไง" }],
  exchange: [
    { en: "I ordered the wrong colour. Can I exchange it? It's still sealed.", th: "สั่งผิดสี ขอเปลี่ยนเป็นสีอื่นได้ไหมคะ ยังไม่ได้แกะ" },
    { en: "I'd like to return this. It doesn't match the description.", th: "ขอคืนสินค้าครับ ไม่ตรงกับที่อธิบายไว้" }],
  payment: [
    { en: "My card was charged but the order still shows as unpaid.", th: "จ่ายผ่านบัตรแล้วเงินตัดแต่ออเดอร์ขึ้นว่ายังไม่จ่ายค่ะ" },
    { en: "I entered the discount code but the price didn't change.", th: "ใส่โค้ดส่วนลดแล้วระบบไม่ลดราคาให้ครับ" }],
  complaint: [
    { en: "I messaged yesterday and nobody has replied. I've been waiting a long time.", th: "ทักไปเมื่อวานยังไม่มีใครตอบเลยค่ะ รอนานมาก" },
    { en: "The agent was very curt with me. I'm not happy about it.", th: "แอดมินตอบห้วนมาก รู้สึกไม่โอเคครับ" }],
  tracking: [
    { en: "Could I get the tracking number? Nothing has arrived.", th: "ขอเลขพัสดุหน่อยค่ะ ยังไม่ได้รับเลย" },
    { en: "The tracking number you gave me doesn't come up anywhere.", th: "เลขแทร็คที่ให้มาเช็กไม่เจอครับ" }],
};

/* ══════════ the real people, straight out of NiRM ══════════
   These used to be a hardcoded demo list of eight invented staff on
   "Support team A/B" — nothing to do with CREA. They now load from the same
   two keys the Roster module owns: `nirm-agents` (who exists, which team,
   active or not) and `nirm-userAccounts` (their NiRM login role). Roster
   stays the single source of truth; the Service Desk only reads it.

   `let`, not `const`, so loadOrgPeople() can fill them in once Supabase
   answers without every call site having to thread state through. */
let TEAMS = {};
let USERS = [];     // the people the Service Desk shows and can assign to
let AGENTS = [];
let ROSTER = [];    // everyone in NiRM, before the Service Desk membership rule
/* Who the Service Desk lists by default (April, 27 Nov 2026): every NiRM
   LOGIN whose role is T2 ("fulltime"), Call centre or Manager. Most T2
   logins have no roster record, so the list is built from the accounts and
   the roster only lends a name where it has one. Managers can add other
   people (roster-only names or other logins), hide default ones, and set
   the display name — those overrides live in crm_settings.people. */
const DEFAULT_ROLES = new Set(["fulltime", "cc", "manager"]);
const ROLE_TEAM = { fulltime: "t2", cc: "cc", manager: "mgmt", t1: "t1", return: "return" };
let PEOPLE_OVR = { include: [], exclude: [], names: {} };
const isDefaultMember = (u) => u.hasAccount && DEFAULT_ROLES.has(u.nirmRole);
const isMember = (u) => !PEOPLE_OVR.exclude.includes(u.id) && (isDefaultMember(u) || PEOPLE_OVR.include.includes(u.id));
function applyPeopleRule() {
  USERS = ROSTER.filter(isMember).map((u) => {
    const nm = PEOPLE_OVR.names[u.id];
    return nm ? { ...u, n: biText(nm) } : u;
  });
  AGENTS = USERS.filter((u) => u.active);   // anyone still working can own a case
}
async function savePeopleOverrides(next, who) {
  const { error } = await supabase.from("crm_settings")
    .upsert({ key: "people", value: next, updated_at: new Date().toISOString(), updated_by: who || null });
  if (error) throw error;
  PEOPLE_OVR = next; applyPeopleRule();
}

const TEAM_LABELS = {
  t1:     { en: "Team 1", th: "ทีม 1" },
  t2:     { en: "Team 2", th: "ทีม 2" },
  cc:     { en: "Call centre", th: "คอลเซ็นเตอร์" },
  return: { en: "Returns & refunds", th: "คืน / เปลี่ยนสินค้า" },
  mgmt:   { en: "Management", th: "ผู้บริหาร" },
};
const ROLE_LABELS = {
  manager:  { en: "Manager", th: "ผู้จัดการ" },
  t1:       { en: "T1 agent", th: "เจ้าหน้าที่ T1" },
  fulltime: { en: "T2 agent", th: "เจ้าหน้าที่ T2" },
  return:   { en: "Returns", th: "ฝ่ายคืนสินค้า" },
  cc:       { en: "Call centre", th: "คอลเซ็นเตอร์" },
};
/* NiRM role → what the Service Desk lets you do. Managers get the supervisor
   views; everyone else works their own queue. Display keeps the NiRM role. */
const PERM_OF = { manager: "admin" };

async function loadOrgPeople() {
  try {
    /* FIX (April, 2026-08-27 — "Service Desk › People is missing T2").
       The roster was read from kv_state's `nirm-agents` array. That array is a
       LEGACY copy: agents moved to kv_records (one row per agent, retirement
       via a deleted_at tombstone) and the old blob stopped being written. It
       has been frozen at 23 people while kv_records carries 27, so five agents
       were invisible here — Apple, Markhom, Veer, Aorr and Cream T2 — and
       four of those five are T2, which is why a whole team looked missing.

       kv_records is the live store, so read that. `deleted_at is null` is what
       keeps the retired duplicates (A06, A08–A15) out; they are tombstones,
       not people. kv_state is still the right home for nirm-userAccounts, so
       that one is unchanged, and the old array stays as a fallback in case the
       records read is empty or refused. */
    const [recRes, stateRes, ovrRes] = await Promise.all([
      supabase.from("kv_records").select("id,value")
        .eq("domain", "nirm-agents").is("deleted_at", null),
      supabase.from("kv_state").select("key,value")
        .in("key", ["nirm-agents", "nirm-userAccounts"]),
      supabase.from("crm_settings").select("value").eq("key", "people").maybeSingle(),
    ]);
    const ov = ovrRes?.data?.value;
    if (ov && typeof ov === "object") {
      PEOPLE_OVR = { include: Array.isArray(ov.include) ? ov.include : [], exclude: Array.isArray(ov.exclude) ? ov.exclude : [], names: ov.names && typeof ov.names === "object" ? ov.names : {} };
    }
    const byKey = Object.fromEntries((stateRes.data ?? []).map((r) => [r.key, r.value]));
    const fromRecords = (recRes.data ?? [])
      // the row's primary key is the agent id — it wins over anything stale
      // that may still be sitting inside the stored value
      .map((r) => (r.value && typeof r.value === "object" ? { ...r.value, id: r.id } : null))
      .filter(Boolean);
    const roster = fromRecords.length
      ? fromRecords
      : (Array.isArray(byKey["nirm-agents"]) ? byKey["nirm-agents"] : []);
    const accounts = Array.isArray(byKey["nirm-userAccounts"]) ? byKey["nirm-userAccounts"] : [];
    if (!roster.length) return false;

    const roleByEmail = {};
    for (const a of accounts) {
      const e = String(a?.username ?? "").toLowerCase().trim();
      if (e) roleByEmail[e] = String(a?.role ?? "").toLowerCase().trim();
    }

    const teams = {};
    const seenEmail = new Set();
    const users = roster.map((a) => {
      const email = String(a?.email ?? "").toLowerCase().trim();
      const teamKey = String(a?.team ?? "").toLowerCase().trim() || "other";
      if (!teams[teamKey]) teams[teamKey] = TEAM_LABELS[teamKey] ?? biText(a?.team || "—");
      const nirmRole = roleByEmail[email] || "t1";
      if (email) seenEmail.add(email);
      return {
        id: String(a?.id ?? email),
        n: biText(a?.name || a?.fullName || email),
        fullName: a?.fullName || "",
        email,
        team: teamKey,
        nirmRole,
        role: PERM_OF[nirmRole] ?? "agent",
        active: a?.active !== false,
        hasAccount: !!(email && roleByEmail[email]),
      };
    }).filter((u) => u.id);
    /* logins with no roster record — the T2 team, mostly. Shown by the
       part before the @ until a manager gives them a proper name. */
    for (const [email, nirmRole] of Object.entries(roleByEmail)) {
      if (seenEmail.has(email)) continue;
      const teamKey = ROLE_TEAM[nirmRole] || "other";
      if (!teams[teamKey]) teams[teamKey] = TEAM_LABELS[teamKey] ?? biText(teamKey);
      users.push({
        id: "acct:" + email,
        n: biText(email.replace(/@.*/, "")),
        fullName: "",
        email, team: teamKey, nirmRole,
        role: PERM_OF[nirmRole] ?? "agent",
        active: true, hasAccount: true,
      });
    }

    TEAMS = teams;
    ROSTER = users;
    applyPeopleRule();
    return true;
  } catch { return false; }
}

const FIRST = [["Somying","สมหญิง"],["Wirat","วิรัตน์"],["Nuttapon","ณัฐพล"],["Piyada","ปิยะดา"],["Chalida","ชลิดา"],["Teeradech","ธีรเดช"],["Kamonchanok","กมลชนก"],["Suriya","สุริยา"],["Pattra","ภัทรา"],["Anucha","อนุชา"],["Jiraporn","จิราพร"],["Sirichai","ศิริชัย"],["Benjamas","เบญจมาศ"],["Todsapon","ทศพล"],["Napatsorn","นภัสสร"],["Worawut","วรวุฒิ"],["Preeya","ปรียา"],["Kittipong","กิตติพงศ์"],["Orathai","อรทัย"],["Chanathip","ชนาธิป"]];
const LAST = [["Thongdee","ทองดี"],["Sangthong","แสงทอง"],["Wattanakul","วัฒนกุล"],["Srisuk","ศรีสุข"],["Phandee","พันธุ์ดี"],["Insee","อินทรีย์"],["Boonma","บุญมา"],["Rattanachot","รัตนโชติ"],["Charoensuk","เจริญสุข"],["Maneewong","มณีวงศ์"],["Sakulthong","สกุลทอง"],["Pinkaew","ปิ่นแก้ว"],["Thanakit","ธนกิจ"],["Wongsawang","วงศ์สว่าง"],["Areerak","อารีรักษ์"]];

const TAGS = [{ en: "VIP", th: "VIP" }, { en: "Repeat buyer", th: "ซื้อซ้ำ" }, { en: "Escalation risk", th: "เสี่ยงร้องเรียน" }, { en: "Under warranty", th: "ประกันสินค้า" }];

const now = Date.now();
const MIN = 60000;
const rnd = (a) => a[Math.floor(Math.random() * a.length)];
const ri = (n) => Math.floor(Math.random() * n);

function seedTickets() {
  const out = [];
  for (let i = 0; i < 54; i++) {
    const catK = rnd(CAT_KEYS);
    const pri = ["urgent", "high", "normal", "normal", "normal", "low"][ri(6)];
    const created = now - ri(6000) * MIN;
    const closedish = Math.random() < 0.52;
    const status = closedish ? "resolved" : rnd(["new", "open", "open", "pending", "escalated"]); // "closed" retired — merged into resolved
    const responded = status !== "new" && Math.random() < 0.92;
    const frMin = responded ? Math.round(PRI[pri].fr * (0.25 + Math.random() * 1.9)) : null;
    const resMin = ["resolved", "closed"].includes(status) ? Math.round(PRI[pri].res * (0.2 + Math.random() * 1.6)) : null;
    const f = rnd(FIRST), l = rnd(LAST);
    const product = rnd(PRODUCTS);
    // OPENING is keyed by the ORIGINAL seed categories — the live taxonomy is
    // editable, so a custom category has no entry here. Fall back instead of
    // crashing the whole tab (this took down Reports for every custom category).
    const msgs = [{ from: "customer", text: rnd(OPENING[catK] || [{ en: "Hello, I need help with my order.", th: "สวัสดีค่ะ ต้องการสอบถามเกี่ยวกับคำสั่งซื้อค่ะ" }]), at: created }];
    if (responded) msgs.push({ from: "agent", at: created + frMin * MIN, text: { en: "Hello, thank you for getting in touch. Could you share your order number so I can look into this right away?", th: "สวัสดีค่ะ ขอบคุณที่แจ้งเข้ามานะคะ ขอรบกวนเลขที่คำสั่งซื้อเพื่อตรวจสอบให้ทันทีค่ะ" } });
    if (responded && Math.random() < 0.6) {
      const so = `SO${240000 + ri(9999)}`;
      msgs.push({ from: "customer", at: created + (frMin + 5 + ri(40)) * MIN, text: { en: `It's ${so}.`, th: `เลขออเดอร์ ${so} ค่ะ` } });
    }
    out.push({
      id: "TK-" + String(4200 + i),
      catKey: catK, product,
      customer: { en: `${f[0]} ${l[0]}`, th: `${f[1]} ${l[1]}` },
      phone: `08${ri(10)}-${1000 + ri(9000)}-${1000 + ri(9000)}`,
      email: `cust${1000 + i}@mail.com`,
      order: Math.random() < 0.78 ? `SO${240000 + ri(9999)}` : null,
      channel: rnd(P1_CHANNELS), priority: pri, status,
      owner: status === "new" && Math.random() < 0.5 ? null : (rnd(AGENTS)?.id ?? null),
      createdAt: created, firstResponseMin: frMin, resolveMin: resMin,
      csat: ["resolved", "closed"].includes(status) && Math.random() < 0.62 ? [5, 5, 5, 4, 4, 3, 2, 1][ri(8)] : null,
      reopened: Math.random() < 0.07,
      tags: Math.random() < 0.3 ? [rnd(TAGS)] : [],
      messages: msgs,
    });
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

/* Richer demo dataset for the Reports tab only — never written to Supabase.
   Spreads cases over `days` days with a weekday/weekend rhythm and a light
   month-end spike so the charts look like a real service desk. */
function seedDemoTickets(count = 420, days = 90) {
  const out = [];
  const day0 = new Date(); day0.setHours(0, 0, 0, 0);
  for (let i = 0; i < count; i++) {
    const catK = rnd(CAT_KEYS);
    const pri = ["urgent", "high", "normal", "normal", "normal", "normal", "low"][ri(7)];
    // pick a day, weighted: weekends quieter, days 25-31 busier
    let back = ri(days);
    const d = new Date(day0.getTime() - back * 86400000);
    const wd = d.getDay();
    if ((wd === 0 || wd === 6) && Math.random() < 0.45) back = ri(days);
    const dd = new Date(day0.getTime() - back * 86400000);
    const created = dd.getTime() + (8 + ri(11)) * 60 * MIN + ri(60) * MIN;
    const age = (Date.now() - created) / 86400000;
    // older cases are almost always finished; recent ones are still moving
    const closedish = age > 5 ? Math.random() < 0.94 : Math.random() < 0.45;
    const status = closedish ? "resolved" // "closed" retired — merged into resolved
      : rnd(["new", "open", "open", "pending", "escalated"]);
    const responded = status !== "new" && Math.random() < 0.95;
    // SLA attainment ~86%
    const frMin = responded
      ? Math.round(PRI[pri].fr * (Math.random() < 0.86 ? (0.15 + Math.random() * 0.8) : (1.05 + Math.random() * 1.4)))
      : null;
    const resMin = ["resolved", "closed"].includes(status) ? Math.round(PRI[pri].res * (0.2 + Math.random() * 1.5)) : null;
    const f = rnd(FIRST), l = rnd(LAST);
    // OPENING is keyed by the ORIGINAL seed categories — the live taxonomy is
    // editable, so a custom category has no entry here. Fall back instead of
    // crashing the whole tab (this took down Reports for every custom category).
    const msgs = [{ from: "customer", text: rnd(OPENING[catK] || [{ en: "Hello, I need help with my order.", th: "สวัสดีค่ะ ต้องการสอบถามเกี่ยวกับคำสั่งซื้อค่ะ" }]), at: created }];
    if (responded) msgs.push({ from: "agent", at: created + frMin * MIN, text: { en: "Thank you for getting in touch — checking this for you now.", th: "ขอบคุณที่แจ้งเข้ามานะคะ กำลังตรวจสอบให้ค่ะ" } });
    out.push({
      id: "DEMO-" + String(1000 + i),
      demo: true,
      catKey: catK, product: rnd(PRODUCTS),
      customer: { en: `${f[0]} ${l[0]}`, th: `${f[1]} ${l[1]}` },
      phone: `08${ri(10)}-${1000 + ri(9000)}-${1000 + ri(9000)}`,
      email: `demo${1000 + i}@mail.com`,
      order: Math.random() < 0.8 ? `SO${240000 + ri(9999)}` : null,
      channel: ["email", "email", "email", "webchat", "webchat", "phone", "line", "shopee", "lazada", "tiktok"][ri(10)],
      priority: pri, status,
      owner: status === "new" && Math.random() < 0.35 ? null : (rnd(AGENTS)?.id ?? null),
      createdAt: created, firstResponseMin: frMin, resolveMin: resMin,
      csat: ["resolved", "closed"].includes(status) && Math.random() < 0.68 ? [5, 5, 5, 5, 4, 4, 4, 3, 2, 1][ri(10)] : null,
      reopened: Math.random() < 0.06,
      tags: Math.random() < 0.3 ? [rnd(TAGS)] : [],
      messages: msgs,
    });
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

function computeTrend(tickets, days = 14) {
  // real volume from actual cases (replaces the demo seedTrend)
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000);
    const day0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const day1 = day0 + 86400000;
    const opened = tickets.filter((x) => x.createdAt >= day0 && x.createdAt < day1);
    const closed = tickets.filter((x) => ["resolved", "closed"].includes(x.status) && x.resolveMin != null
      && (x.createdAt + x.resolveMin * MIN) >= day0 && (x.createdAt + x.resolveMin * MIN) < day1);
    const rated = closed.filter((x) => x.csat);
    out.push({
      day: `${d.getDate()}/${d.getMonth() + 1}`,
      opened: opened.length, closed: closed.length,
      csat: rated.length ? +(rated.reduce((s, x) => s + x.csat, 0) / rated.length).toFixed(2) : null,
    });
  }
  return out;
}

function seedTrend() {
  const out = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now - i * 86400000);
    const inn = 70 + ri(70);
    out.push({ day: `${d.getDate()}/${d.getMonth() + 1}`, opened: inn, closed: inn - 14 + ri(28), csat: +(3.9 + Math.random() * 0.95).toFixed(2) });
  }
  return out;
}

const CANNED_SEED = [
  { id: "c1", cat: { en: "General", th: "ทั่วไป" }, title: { en: "Opening greeting", th: "ทักทายเปิดเคส" },
    body: { en: "Hello, thanks for reaching out. 🙏\nCould you send me your order number and a contact number so I can look into this straight away?", th: "สวัสดีค่ะ ขอบคุณที่ติดต่อเข้ามานะคะ 🙏\nรบกวนขอเลขที่คำสั่งซื้อและเบอร์ติดต่อกลับ เพื่อให้เราตรวจสอบให้ทันทีค่ะ" } },
  { id: "c2", cat: { en: "Delivery", th: "จัดส่ง" }, title: { en: "Chasing a late parcel", th: "ตามพัสดุล่าช้า" },
    body: { en: "I've checked with the courier. Your parcel is out for delivery and should arrive within 1–2 working days.\nIf it hasn't reached you by then, message me back and I'll open a trace immediately.", th: "เราตรวจสอบกับขนส่งให้แล้วนะคะ พัสดุอยู่ระหว่างนำจ่าย คาดว่าจะถึงภายใน 1–2 วันทำการค่ะ\nหากเลยกำหนดนี้ รบกวนแจ้งกลับมาได้เลย เราจะเปิดเรื่องตามให้ทันทีค่ะ" } },
  { id: "c3", cat: { en: "Product", th: "สินค้า" }, title: { en: "Damaged item — request photos", th: "สินค้าชำรุด ขอรูป" },
    body: { en: "I'm really sorry this happened. 🙏\nCould you send three photos — the outer box, the inside, and the damage itself? I'll open a claim as soon as they come through.", th: "ต้องขออภัยอย่างสูงกับสิ่งที่เกิดขึ้นค่ะ 🙏\nรบกวนขอรูปสินค้าและกล่องพัสดุ 3 รูป (ด้านนอก ด้านใน และจุดที่เสียหาย) เพื่อเปิดเคสเคลมให้ทันทีค่ะ" } },
  { id: "c4", cat: { en: "Finance", th: "การเงิน" }, title: { en: "Refund confirmation", th: "แจ้งผลคืนเงิน" },
    body: { en: "Your refund has been processed. ✅\nIt should reach your account within 3–7 working days, depending on your bank's cycle.", th: "ดำเนินการคืนเงินเรียบร้อยแล้วค่ะ ✅\nยอดจะเข้าบัญชีภายใน 3–7 วันทำการ ขึ้นอยู่กับรอบของธนาคารนะคะ" } },
  { id: "c5", cat: { en: "General", th: "ทั่วไป" }, title: { en: "Closing thank-you", th: "ปิดเคส ขอบคุณ" },
    body: { en: "Thank you for letting us help. 🙏\nMessage us any time if anything else comes up. If you have a moment, a quick rating helps us improve.", th: "ขอบคุณที่ให้เราได้ดูแลนะคะ 🙏\nหากมีข้อสงสัยเพิ่มเติมทักกลับมาได้ตลอดเลยค่ะ รบกวนให้คะแนนความพึงพอใจเพื่อพัฒนาบริการด้วยนะคะ" } },
];

const KB_SEED = [
  { id: "k1", views: 412, cat: { en: "Product", th: "สินค้า" }, title: { en: "Claiming transit damage", th: "ขั้นตอนเคลมสินค้าชำรุดจากการขนส่ง" },
    body: { en: "1. Ask for three photos within 7 days of delivery\n2. Check the tracking number against the courier's record\n3. Open a claim in the system and attach the photos\n4. Tell the customer within 24 hours whether the claim passed\n5. If it passed, ship the replacement within 3 working days", th: "1. ขอรูปถ่าย 3 มุม ภายใน 7 วันนับจากวันรับของ\n2. ตรวจสอบเลขพัสดุกับระบบขนส่ง\n3. เปิดเคสเคลมในระบบ พร้อมแนบรูป\n4. แจ้งลูกค้าภายใน 24 ชม. ว่าเคลมผ่านหรือไม่\n5. หากผ่าน ส่งของทดแทนภายใน 3 วันทำการ" } },
  { id: "k2", views: 388, cat: { en: "Finance", th: "การเงิน" }, title: { en: "Refund policy and timing", th: "นโยบายคืนเงินและระยะเวลา" },
    body: { en: "Refunds always go back to the original payment method.\n• Credit card — 7 to 14 working days\n• PromptPay or bank transfer — 3 to 5 working days\n• Platform wallet — within 24 hours\nWe must receive the item back first, unless it never reached the customer.", th: "คืนเงินเข้าช่องทางเดิมเสมอ\n• บัตรเครดิต 7–14 วันทำการ\n• พร้อมเพย์/โอน 3–5 วันทำการ\n• กระเป๋าเงินแพลตฟอร์ม ภายใน 24 ชม.\nต้องได้รับสินค้าคืนก่อน ยกเว้นกรณีของไม่ถึงมือลูกค้า" } },
  { id: "k3", views: 265, cat: { en: "General", th: "ทั่วไป" }, title: { en: "How to set case priority", th: "เกณฑ์จัดระดับความเร่งด่วนของเคส" },
    body: { en: "Urgent — the customer is out of pocket, or there's a real risk of a public complaint\nHigh — wrong or broken item that needs reshipping\nNormal — general questions, parcel tracking\nLow — suggestions and feedback", th: "ด่วนมาก — ลูกค้าเสียหายทางการเงิน หรือมีความเสี่ยงถูกร้องเรียนสาธารณะ\nสูง — ของชำรุด/ผิดรุ่น ที่ต้องส่งใหม่\nปกติ — สอบถามทั่วไป ติดตามพัสดุ\nต่ำ — ข้อเสนอแนะ ความคิดเห็น" } },
  { id: "k4", views: 501, cat: { en: "Skills", th: "ทักษะ" }, title: { en: "Handling an angry customer", th: "วิธีรับมือลูกค้าที่ไม่พอใจ" },
    body: { en: "1. Let them finish. Don't cut in.\n2. Apologise for the experience, not for fault you haven't established.\n3. Repeat the problem back in your own words and let them confirm it.\n4. Offer something you can actually deliver, with a date.\n5. Follow up yourself. Don't hand the case off.", th: "1. รับฟังจนจบ อย่าตัดบท\n2. ขอโทษต่อ 'ประสบการณ์' ไม่ใช่ยอมรับความผิดทันที\n3. ทวนปัญหาด้วยคำของเราเอง ให้ลูกค้ายืนยัน\n4. เสนอทางออกที่ทำได้จริง พร้อมกรอบเวลา\n5. ติดตามผลกลับด้วยตัวเอง อย่าโยนเคส" } },
];

/* helpers */
const days0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
const ago = (ms) => {
  const m = Math.floor((Date.now() - ms) / MIN);
  if (m < 1) return t("justNow");
  if (m < 60) return t("minAgo", m);
  if (m < 1440) return t("hrAgo", Math.floor(m / 60));
  return t("dayAgo", Math.floor(m / 1440));
};
const clock = (ms) => new Date(ms).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
/* v3.7 (April, 9 Oct): a thread spans days, so every message shows its date
   as well as its time — "7 Oct 13:11", with the year once it is not this year. */
const dayTime = (ms) => {
  const d = new Date(ms);
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(locale(), { day: "numeric", month: "short", ...(thisYear ? {} : { year: "numeric" }) }) + " " + clock(ms);
};
const dur = (m) => m == null ? "—" : m < 60 ? t("uMin", m) : m < 1440 ? t("uHr", (m / 60).toFixed(1)) : t("uDay", (m / 1440).toFixed(1));
const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
const fmt = (n) => new Intl.NumberFormat(locale()).format(n);
const user = (id) => USERS.find((u) => u.id === id);
const uname = (id) => (user(id) ? tv(user(id).n) : t("unassigned"));
const subjectOf = (tk) => tk.subject ? tv(tk.subject) : `${catLabel(tk.catKey)} · ${tv(tk.product)}`;

/* ── SLA clock ──────────────────────────────────────────────────────────────
   Mirrors public.business_minutes() in Postgres so the pill keeps ticking
   between polls. The database stays the authority for the *targets* and for
   accumulated pause time; this only recomputes "how long has it been".
   Thailand has no DST, so a fixed +07:00 offset is exact.                     */
const TZ_OFF_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 86400000;

/* Thai bank holidays — the SLA clock skips them (and weekends) whenever a
   brand has a service window on file. Loaded once from the `holidays` table,
   which the business_minutes() SQL function reads server-side; falling back
   to an empty set only costs accuracy until the fetch lands. */
const HOLIDAYS = new Set();
supabase.from("holidays").select("day").then(({ data }) => {
  (data || []).forEach((h) => HOLIDAYS.add(h.day));
}).catch(() => {});
const isWorkDay = (dayIdx) => {                       // dayIdx = days since epoch, TZ-shifted
  const dow = (dayIdx + 4) % 7;                        // epoch day 0 = Thursday(4); Sat=6, Sun=0
  if (dow === 6 || dow === 0) return false;
  const iso = new Date(dayIdx * DAY_MS).toISOString().slice(0, 10);
  return !HOLIDAYS.has(iso);
};
const hhmmMin = (s) => {
  if (!s) return null;
  const [h, m] = String(s).split(":");
  const v = (+h) * 60 + (+m || 0);
  return Number.isFinite(v) ? v : null;
};
function businessMinutes(fromMs, toMs, startT, endT) {
  if (!(toMs > fromMs)) return 0;
  const s = hhmmMin(startT), e = hhmmMin(endT);
  // no service window on file, or a 24h window → wall clock
  if (s == null || e == null || s === e) return (toMs - fromMs) / 60000;
  const f = fromMs + TZ_OFF_MS, u = toMs + TZ_OFF_MS;
  const d0 = Math.floor(f / DAY_MS) - 1, d1 = Math.floor(u / DAY_MS);
  if (d1 - d0 > 400) return (toMs - fromMs) / 60000;   // runaway guard
  let total = 0;
  for (let d = d0; d <= d1; d++) {
    if (!isWorkDay(d)) continue;                       // Mon–Fri only, skip bank holidays
    const ws = d * DAY_MS + s * 60000;
    // a window like AESTURA's 07:00–01:00 closes on the following day
    const we = d * DAY_MS + e * 60000 + (e <= s ? DAY_MS : 0);
    total += Math.max(0, Math.min(u, we) - Math.max(f, ws)) / 60000;
  }
  return total;
}

/* Reported first-response / resolution durations, in business minutes.

   v_ticket_sla already does this properly server-side: the service window only,
   weekends and Thai bank holidays skipped, paused time deducted. The wall-clock
   values on the case (firstResponseMin / resolveMin) are only a fallback for
   demo seeds and for optimistic local updates the view has not caught up with.

   Both return null until the case has actually been answered / resolved, so
   `x.firstResponseMin != null` stays the "has this been answered?" test
   everywhere else - do not swap that for these. */
const frtOf = (x) => (x.firstResponseMin == null ? null : x.frtElapsedMin ?? x.firstResponseMin);
const resOf = (x) => (x.resolveMin == null ? null : x.resElapsedMin ?? x.resolveMin);

function sla(tk) {
  // Real cases carry their brand's contracted first-response target and
  // service window. Demo seeds have neither, so they fall back to the
  // priority table they were generated against.
  const target = tk.slaTargetMin ?? PRI[tk.priority].fr;
  if (tk.firstResponseMin != null) {
    const used = tk.frtElapsedMin ?? tk.firstResponseMin;
    const ok = used <= target;
    return { state: ok ? "met" : "missed", label: ok ? t("slaMet") : t("slaMissed"), left: null };
  }
  const elapsed = Math.floor(
    businessMinutes(tk.createdAt, Date.now(), tk.slaHoursStart, tk.slaHoursEnd)
  );
  const left = target - elapsed;
  if (left < 0) return { state: "breach", label: t("slaOver", dur(-left)), left };
  // §5.2 ladder: At Risk at 75% of target consumed
  if (elapsed >= target * 0.75) return { state: "risk", label: t("slaLeft", dur(left)), left };
  return { state: "ok", label: t("slaLeft", dur(left)), left };
}
const SLA_C = { met: "var(--green)", missed: "var(--red)", breach: "var(--red)", risk: "var(--amber)", ok: "var(--muted)" };
const SLA_BG = { met: "var(--green-bg)", missed: "var(--red-bg)", breach: "var(--red-bg)", risk: "var(--amber-bg)", ok: "var(--slate-bg)" };

/* ═══════════════════════ ATOMS ═══════════════════════ */

// tolerant of a key that is no longer in the map — the taxonomy is editable
// now, so a retired status must degrade to a grey pill, not a white screen
const Chip = ({ map, k }) => <span className="pill" style={{ background: (map[k] ?? {}).bg ?? "var(--slate-bg)", color: (map[k] ?? {}).c ?? "var(--muted)" }}><span className="dot" style={{ background: (map[k] ?? {}).c ?? "var(--muted)" }} />{map[k] ? tv(map[k].n) : (k || "—")}</span>;
const ChanChip = ({ k }) => { const c = CH[k]; const I = c.ic; return <span className="pill" style={{ background: c.bg, color: c.c }}><I size={11} />{tv(c.n)}</span>; };
const SlaChip = ({ t: tk }) => { const s = sla(tk); return <span className={`pill ${s.state === "breach" ? "breach" : ""}`} style={{ background: SLA_BG[s.state], color: SLA_C[s.state] }}><Timer size={11} />{s.label}</span>; };

const Stars = ({ n, size = 13 }) => (
  <span className="inline-flex gap-0.5">{[1, 2, 3, 4, 5].map((i) => <Star key={i} size={size} fill={i <= n ? "#E8940C" : "none"} style={{ color: i <= n ? "#E8940C" : "#CBD5E1" }} />)}</span>
);

const LangToggle = ({ lang, setLang }) => (
  <div className="lang" role="group" aria-label={t("langLabel")}>
    <button className={lang === "en" ? "on" : ""} onClick={() => setLang("en")}>EN</button>
    <button className={lang === "th" ? "on" : ""} onClick={() => setLang("th")}>ไทย</button>
  </div>
);

const Empty = ({ icon: Ic, title, sub, action }) => (
  <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
    <div className="kpi-ic mb-3" style={{ background: "var(--sky)" }}><Ic size={22} style={{ color: "var(--blue)" }} /></div>
    <p className="font-semibold text-[15px]">{title}</p>
    <p className="text-[13px] mt-1" style={{ color: "var(--muted)" }}>{sub}</p>
    {action && <div className="mt-4">{action}</div>}
  </div>
);

function Modal({ title, sub, onClose, children, w = 580 }) {
  useEffect(() => { const h = (e) => e.key === "Escape" && onClose(); window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, [onClose]);
  return (
    <div className="ovl" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet scroll" style={{ maxWidth: w }}>
        <div className="flex items-start justify-between px-6 py-5 border-b" style={{ borderColor: "var(--line)" }}>
          <div><h3 className="text-[17px] font-bold">{title}</h3>{sub && <p className="text-[12.5px] mt-0.5" style={{ color: "var(--muted)" }}>{sub}</p>}</div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100"><X size={18} /></button>
        </div>
        <div className="px-6 py-5">{children}</div>
      </div>
    </div>
  );
}

const Kpi = ({ icon: Ic, label, value, unit, sub, tint, bg }) => (
  <div className="card p-5 flex items-center gap-4">
    <div className="kpi-ic" style={{ background: bg }}><Ic size={21} style={{ color: tint }} /></div>
    <div className="min-w-0">
      <p className="text-[12.5px] font-medium" style={{ color: "var(--muted)" }}>{label}</p>
      <p className="text-[26px] font-bold leading-tight tracking-tight">{value}{unit && <span className="text-[13px] font-semibold ml-1" style={{ color: "var(--muted)" }}>{unit}</span>}</p>
      {sub && <p className="text-[11.5px] mt-0.5" style={{ color: "var(--muted)" }}>{sub}</p>}
    </div>
  </div>
);

/* flat stat tile — the management-dashboard style (label over number) */
const Tile = ({ label, value, sub, subC, accent }) => (
  <div className="card p-4" style={accent ? { borderLeft: `3px solid ${accent}` } : {}}>
    <p className="text-[10.5px] font-bold uppercase" style={{ color: "var(--muted)", letterSpacing: .5 }}>{label}</p>
    <p className="text-[24px] font-bold leading-tight mt-1 tracking-tight">{value}</p>
    {sub != null && <p className="text-[11.5px] mt-0.5" style={{ color: subC || "var(--muted)" }}>{sub}</p>}
  </div>
);

/* donut gauge for the Service-quality row */
const Gauge = ({ pct, label, sub, color = "var(--green)" }) => {
  const C = 2 * Math.PI * 46;
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  return (
    <div className="card p-4 text-center">
      <p className="text-[12.5px] font-bold mb-1.5">{label}</p>
      <svg viewBox="0 0 110 110" style={{ width: 104, height: 104, margin: "0 auto", display: "block" }}>
        <circle cx="55" cy="55" r="46" fill="none" stroke="var(--slate-bg)" strokeWidth="9" />
        <circle cx="55" cy="55" r="46" fill="none" stroke={color} strokeWidth="9" strokeLinecap="round"
                strokeDasharray={`${C * p / 100} ${C}`} transform="rotate(-90 55 55)" />
        <text x="55" y="61" textAnchor="middle" style={{ fontSize: 19, fontWeight: 700, fill: "var(--ink)" }}>{Math.round(p)}%</text>
      </svg>
      {sub && <p className="text-[11.5px] mt-1.5" style={{ color: "var(--muted)" }}>{sub}</p>}
    </div>
  );
};

const SecHead = ({ children }) => (
  <p className="text-[11px] font-bold uppercase" style={{ color: "var(--muted)", letterSpacing: .8 }}>{children}</p>
);

/* ═══════════════════════ LOGIN ═══════════════════════ */

function Login({ onLogin, lang, setLang }) {
  const [email, setEmail] = useState("niramol@company.co.th");
  const [pw, setPw] = useState("demo1234");
  const [err, setErr] = useState("");
  const go = () => {
    const u = USERS.find((x) => x.email.toLowerCase() === email.trim().toLowerCase());
    if (!u) return setErr(t("errNoAccount"));
    if (!u.active) return setErr(t("errDisabled"));
    if (pw.length < 4) return setErr(t("errPw"));
    onLogin(u);
  };
  const roleLbl = { admin: t("rAdmin"), manager: t("rSup"), agent: t("rAgent") };
  return (
    <div className={`svc ${lang}`} style={{ display: "grid", placeItems: "center", padding: 20 }}>
      <style>{CSS}</style>
      <div className="w-full grid gap-5" style={{ maxWidth: 940, gridTemplateColumns: "1.05fr .95fr" }}>
        <div className="card p-9 hidden md:flex flex-col justify-between" style={{ background: "linear-gradient(150deg,var(--navy),var(--navy-2) 55%,var(--blue))", border: "none", color: "#fff" }}>
          <div>
            <span className="pill" style={{ background: "rgba(255,255,255,.16)", color: "#fff" }}><Zap size={12} />{t("loginBadge")}</span>
            <h1 className="text-[34px] font-bold leading-tight mt-5 whitespace-pre-line">{t("loginH1")}</h1>
            <p className="text-[14px] mt-2" style={{ color: "#CCFBF1" }}>{t("loginSub")}</p>
          </div>
          <ul className="space-y-3 mt-8">
            {[[Inbox, "f1t", "f1d"], [Timer, "f2t", "f2d"], [BookOpen, "f3t", "f3d"], [ThumbsUp, "f4t", "f4d"]].map(([Ic, a, b]) => (
              <li key={a} className="flex gap-3 items-start">
                <span className="rounded-lg p-2 flex-none" style={{ background: "rgba(255,255,255,.12)" }}><Ic size={16} /></span>
                <span><b className="text-[14px]">{t(a)}</b><br /><span className="text-[12.5px]" style={{ color: "#99F6E4" }}>{t(b)}</span></span>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2 mt-8">
            {CH_KEYS.map((k) => <span key={k} className="pill" style={{ background: "rgba(255,255,255,.14)", color: "#fff" }}>{tv(CH[k].n)}</span>)}
          </div>
        </div>

        <div className="card p-8">
          <div className="flex items-start justify-between">
            <div><h2 className="text-[21px] font-bold">{t("signIn")}</h2>
              <p className="text-[13px] mt-1" style={{ color: "var(--muted)" }}>{t("signInSub")}</p></div>
            <LangToggle lang={lang} setLang={setLang} />
          </div>
          <label className="lbl mt-6">{t("email")}</label>
          <input className="fld" value={email} onChange={(e) => { setEmail(e.target.value); setErr(""); }} onKeyDown={(e) => e.key === "Enter" && go()} />
          <label className="lbl mt-4">{t("password")}</label>
          <input className="fld" type="password" value={pw} onChange={(e) => { setPw(e.target.value); setErr(""); }} onKeyDown={(e) => e.key === "Enter" && go()} />
          {err && <div className="flex gap-2 items-start mt-4 p-3 rounded-lg text-[12.5px]" style={{ background: "var(--red-bg)", color: "var(--red)" }}><AlertTriangle size={15} className="flex-none mt-px" />{err}</div>}
          <button className="btn btn-p w-full justify-center mt-5" style={{ padding: 11 }} onClick={go}>{t("signIn")}</button>
          <p className="lbl mt-7 mb-2">{t("demoAccounts")}</p>
          <div className="space-y-1.5">
            {[USERS[0], USERS[1], USERS[3]].map((u) => (
              <button key={u.id} onClick={() => { setEmail(u.email); setErr(""); }} className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg border text-left"
                      style={{ borderColor: email === u.email ? "var(--blue)" : "var(--line)", background: email === u.email ? "var(--sky)" : "#fff" }}>
                <span className="text-[13px] font-semibold">{tv(u.n)}</span>
                <span className="pill" style={{ background: "var(--sky)", color: "var(--blue)" }}>{roleLbl[u.role]}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ═══════════════════════ DASHBOARD ═══════════════════════ */

function Dashboard({ tickets, trend, scope, go, open, me, toast }) {
  const rows = scope(tickets);
  const todayIn = rows.filter((x) => x.createdAt >= days0());
  const backlog = rows.filter((x) => OPEN_ST.includes(x.status));
  const answered = rows.filter((x) => x.firstResponseMin != null);
  const met = answered.filter((x) => frtOf(x) <= (x.slaTargetMin ?? PRI[x.priority].fr));
  const slaPct = answered.length ? Math.round((met.length / answered.length) * 100) : 0;
  const rated = rows.filter((x) => x.csat);
  const csat = rated.length ? (rated.reduce((s, x) => s + x.csat, 0) / rated.length).toFixed(2) : "—";
  const atRisk = backlog.filter((x) => ["breach", "risk"].includes(sla(x).state)).sort((a, b) => sla(a).left - sla(b).left);

  /* ── management view: 30-day window ── */
  const nowMs = Date.now();
  const last30 = rows.filter((x) => x.createdAt >= nowMs - 30 * DAY_MS);
  const prev30 = rows.filter((x) => x.createdAt >= nowMs - 60 * DAY_MS && x.createdAt < nowMs - 30 * DAY_MS);
  const delta30 = prev30.length ? Math.round(((last30.length - prev30.length) / prev30.length) * 100) : null;
  const chanTiles = CH_KEYS.map((k) => ({ k, n: last30.filter((x) => x.channel === k).length }))
    .filter((c) => c.n > 0).sort((a, b) => b.n - a.n).slice(0, 3);
  const daily = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(nowMs - (29 - i) * DAY_MS);
    return { day: `${d.getDate()}/${d.getMonth() + 1}`, ...Object.fromEntries(CH_KEYS.map((k) => [k, 0])) };
  });
  last30.forEach((x) => {
    const idx = 29 - Math.floor((nowMs - x.createdAt) / DAY_MS);
    if (daily[idx]) daily[idx][x.channel] = (daily[idx][x.channel] || 0) + 1;
  });
  const resolved30 = last30.filter((x) => ["resolved", "closed"].includes(x.status));
  const reopen30 = last30.filter((x) => x.reopened);
  const pastSla = backlog.filter((x) => sla(x).state === "breach");
  const resTimes = resolved30.filter((x) => x.resolveMin != null);
  const avgRes = resTimes.length ? Math.round(resTimes.reduce((s, x) => s + resOf(x), 0) / resTimes.length) : null;
  const avgFrt = answered.length ? Math.round(answered.reduce((s, x) => s + frtOf(x), 0) / answered.length) : null;
  const fcrBase = resolved30.filter((x) => x.messages);
  const fcr = fcrBase.length ? Math.round(fcrBase.filter((x) => !x.reopened && x.messages.filter((m) => m.from === "agent").length <= 1).length / fcrBase.length * 100) : 0;
  const [escStat, setEscStat] = useState({ n: 0, open: 0 });
  useEffect(() => {
    let dead = false;
    supabase.from("escalations").select("id,status,raised_at").then(({ data }) => {
      if (dead) return;
      const es = (data || []).filter((e) => new Date(e.raised_at).getTime() >= nowMs - 30 * DAY_MS);
      setEscStat({ n: es.length, open: (data || []).filter((e) => e.status === "open").length });
    });
    return () => { dead = true; };
  }, []);
  const escRate = last30.length ? ((escStat.n / last30.length) * 100).toFixed(1) : "0.0";
  const reopenRate = last30.length ? ((reopen30.length / last30.length) * 100).toFixed(1) : "0.0";
  const csatPct = rated.length ? (rated.reduce((s, x) => s + x.csat, 0) / rated.length) / 5 * 100 : 0;

  const byCat = CAT_KEYS.map((k) => ({ name: tv(CAT[k]), v: rows.filter((x) => x.catKey === k).length })).sort((a, b) => b.v - a.v);
  const load = AGENTS.map((a) => {
    const ts = tickets.filter((x) => x.owner === a.id);
    const opn = ts.filter((x) => OPEN_ST.includes(x.status));
    const r = ts.filter((x) => x.csat);
    return { id: a.id, name: tv(a.n), team: tv(TEAMS[a.team]), open: opn.length,
             breach: opn.filter((x) => sla(x).state === "breach").length,
             csat: r.length ? (r.reduce((s, x) => s + x.csat, 0) / r.length).toFixed(1) : "—" };
  }).sort((a, b) => b.open - a.open);

  return (
    <div className="space-y-5">
      {/* ── VOLUME ── */}
      <SecHead>{t("secVolume")}</SecHead>
      <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${2 + chanTiles.length}, minmax(0,1fr))`, marginTop: 8 }}>
        <Tile label={t("vTotal")} value={last30.length} accent="var(--blue)"
              sub={delta30 != null ? t("vPrev", `${delta30 >= 0 ? "▲ +" : "▼ "}${delta30}%`) : t("vDailySub")}
              subC={delta30 != null && delta30 > 0 ? "var(--green)" : undefined} />
        {chanTiles.map(({ k, n }) => (
          <Tile key={k} label={tv(CH[k].n)} value={n} sub={t("vShare", `${last30.length ? Math.round(n / last30.length * 100) : 0}%`)} />
        ))}
        <Tile label={t("kEscTile")} value={escStat.n} sub={t("kEscSub", escStat.open)} subC={escStat.open > 0 ? "var(--amber)" : undefined} />
      </div>

      <div className="grid gap-4" style={{ gridTemplateColumns: "1.55fr 1fr" }}>
        <div className="card p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-bold text-[15px]">{t("vDaily")}</h3>
            <span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("vDailySub")}</span>
          </div>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={daily} margin={{ top: 4, right: 6, left: -22, bottom: 0 }} barCategoryGap="22%">
              <CartesianGrid strokeDasharray="3 4" stroke="#E2E8F0" vertical={false} />
              <XAxis dataKey="day" tick={{ fontSize: 10.5, fill: "#94A3B8" }} axisLine={false} tickLine={false} interval={4} />
              <YAxis tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} allowDecimals={false} />
              <Tooltip contentStyle={{ borderRadius: 10, border: "1px solid #E2E8F0", fontSize: 12.5 }} />
              <Legend wrapperStyle={{ fontSize: 12 }} iconType="circle" iconSize={7} />
              {CH_KEYS.filter((k) => last30.some((x) => x.channel === k)).map((k) => (
                <Bar key={k} dataKey={k} name={tv(CH[k].n)} stackId="a" fill={CH[k].c} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>

        <div className="card p-5">
          <h3 className="font-bold text-[15px] mb-0.5">{t("vMix")}</h3>
          <p className="text-[12px] mb-3" style={{ color: "var(--muted)" }}>{t("vMixSub")}</p>
          <div className="flex rounded-lg overflow-hidden mb-2" style={{ height: 26 }}>
            {CH_KEYS.filter((k) => last30.some((x) => x.channel === k)).map((k) => {
              const n = last30.filter((x) => x.channel === k).length;
              return <div key={k} style={{ width: `${n / (last30.length || 1) * 100}%`, background: CH[k].c }} title={`${tv(CH[k].n)} ${n}`} />;
            })}
          </div>
          <div className="flex gap-3 flex-wrap mb-4">
            {CH_KEYS.filter((k) => last30.some((x) => x.channel === k)).map((k) => {
              const n = last30.filter((x) => x.channel === k).length;
              return <span key={k} className="flex items-center gap-1.5 text-[11.5px]" style={{ color: "var(--muted)" }}><span className="dot" style={{ background: CH[k].c }} />{tv(CH[k].n)} · {Math.round(n / (last30.length || 1) * 100)}%</span>;
            })}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="card p-3.5">
              <p className="text-[10.5px] font-bold uppercase" style={{ color: "var(--muted)", letterSpacing: .5 }}>{t("convEsc")}</p>
              <p className="text-[21px] font-bold mt-0.5">{escRate}%</p>
              <p className="text-[11px]" style={{ color: "var(--muted)" }}>{t("convEscSub", escStat.n)}</p>
            </div>
            <div className="card p-3.5">
              <p className="text-[10.5px] font-bold uppercase" style={{ color: "var(--muted)", letterSpacing: .5 }}>{t("convReopen")}</p>
              <p className="text-[21px] font-bold mt-0.5">{reopenRate}%</p>
              <p className="text-[11px]" style={{ color: "var(--muted)" }}>{t("convReopenSub", reopen30.length)}</p>
            </div>
          </div>
        </div>
      </div>

      {/* ── CASES ── */}
      <SecHead>{t("secCases")}</SecHead>
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(5, minmax(0,1fr))", marginTop: 8 }}>
        <Tile label={t("kToday")} value={todayIn.length} sub={t("kTodaySub", todayIn.filter((x) => ["resolved", "closed"].includes(x.status)).length)} />
        <Tile label={t("kBacklog")} value={backlog.length} sub={t("kBacklogSub", backlog.filter((x) => !x.owner).length)} subC={backlog.some((x) => !x.owner) ? "var(--amber)" : undefined} />
        <Tile label={t("kResolved30")} value={resolved30.length} sub={t("kClosure", `${last30.length ? Math.round(resolved30.length / last30.length * 100) : 0}%`)} />
        <Tile label={t("kEscTile")} value={escStat.n} sub={t("kEscSub", escStat.open)} />
        <Tile label={t("kPastSla")} value={pastSla.length} accent={pastSla.length > 0 ? "var(--red)" : undefined} sub={pastSla.length > 0 ? "■" : "—"} subC="var(--red)" />
      </div>

      {/* ── SERVICE QUALITY ── */}
      <SecHead>{t("secQuality")}</SecHead>
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(4, minmax(0,1fr))", marginTop: 8 }}>
        <Gauge pct={slaPct} label={t("gSla")} sub={t("gSlaSub", met.length, answered.length)} color={slaPct >= 85 ? "var(--green)" : slaPct >= 60 ? "var(--amber)" : "var(--red)"} />
        <Gauge pct={fcr} label={t("gFcr")} sub={t("gFcrSub")} color={fcr >= 70 ? "var(--green)" : "var(--amber)"} />
        <Gauge pct={csatPct} label={t("gCsat")} sub={t("gCsatSub", csat)} color={csatPct >= 80 ? "var(--green)" : "var(--amber)"} />
        <div className="card p-4">
          <p className="text-[12.5px] font-bold">{t("gRr")}</p>
          <p className="text-[11.5px] mb-3" style={{ color: "var(--muted)" }}>{t("gBlend")}</p>
          <div className="card p-3 mb-2">
            <p className="text-[10.5px] font-bold uppercase" style={{ color: "var(--muted)", letterSpacing: .5 }}>{t("gFrt")}</p>
            <p className="text-[19px] font-bold">{avgFrt != null ? dur(avgFrt) : "—"}</p>
          </div>
          <div className="card p-3">
            <p className="text-[10.5px] font-bold uppercase" style={{ color: "var(--muted)", letterSpacing: .5 }}>{t("gRes")}</p>
            <p className="text-[19px] font-bold">{avgRes != null ? dur(avgRes) : "—"}</p>
          </div>
        </div>
      </div>

        <div className="card overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b" style={{ borderColor: "var(--line)" }}>
            <div><h3 className="font-bold text-[15px]">{t("needAtt")}</h3>
              <p className="text-[12px] mt-0.5" style={{ color: "var(--muted)" }}>{t("needAttSub")}</p></div>
            <button className="btn btn-g" style={{ padding: "6px 12px" }} onClick={() => go("tickets")}>{t("viewAll")} <ChevronRight size={14} /></button>
          </div>
          {atRisk.length === 0 ? <Empty icon={CheckCircle2} title={t("noRisk")} sub={t("noRiskSub")} /> : (
            <table className="tbl">
              <thead><tr><th>{t("cCase")}</th><th>{t("cChannel")}</th><th>{t("cPriority")}</th><th>{t("cSla")}</th><th>{t("cOwner")}</th><th></th></tr></thead>
              <tbody>
                {atRisk.slice(0, 6).map((x) => (
                  <tr key={x.id}>
                    <td><div className="font-semibold truncate" style={{ maxWidth: 460 }}>{subjectOf(x)}</div>
                        <div className="text-[11.5px]" style={{ color: "var(--muted)" }}>{x.id} · {tv(x.customer)}</div></td>
                    <td><ChanChip k={x.channel} /></td>
                    <td><Chip map={PRI} k={x.priority} /></td>
                    <td><SlaChip t={x} /></td>
                    <td style={{ color: x.owner ? "var(--ink)" : "var(--amber)" }}>{uname(x.owner)}</td>
                    <td><button className="btn btn-p" style={{ padding: "6px 12px" }} onClick={() => open(x)}>{t("openCase")}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

      {me && ["admin", "manager"].includes(me.role) && <LiveMonitor tickets={tickets} open={open} />}

      <div className="grid gap-4" style={{ gridTemplateColumns: "1.55fr 1fr" }}>
      <div className="card overflow-hidden">
        <div className="px-5 py-4 border-b" style={{ borderColor: "var(--line)" }}><h3 className="font-bold text-[15px]">{t("teamLoad")}</h3></div>
        <table className="tbl">
          <thead><tr><th>{t("cAgent")}</th><th>{t("cTeam")}</th><th className="text-right">{t("cOpen")}</th><th className="text-right">{t("cBreach")}</th><th className="text-right">{t("cCsat")}</th><th style={{ width: 190 }}>{t("cLoad")}</th></tr></thead>
          <tbody>
            {load.map((a) => (
              <tr key={a.id}>
                <td className="font-semibold">{a.name}</td>
                <td style={{ color: "var(--muted)" }}>{a.team}</td>
                <td className="text-right font-semibold">{a.open}</td>
                <td className="text-right">{a.breach > 0 ? <span className="pill" style={{ background: "var(--red-bg)", color: "var(--red)" }}>{a.breach}</span> : <span style={{ color: "var(--muted)" }}>—</span>}</td>
                <td className="text-right">{a.csat}</td>
                <td><div className="rounded-full overflow-hidden" style={{ height: 6, background: "#E2E8F0" }}>
                  <div style={{ width: `${Math.min(100, a.open * 9)}%`, height: "100%", background: a.open > 9 ? "var(--red)" : a.open > 5 ? "var(--amber)" : "var(--green)" }} /></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

        <div className="card p-5">
          <h3 className="font-bold text-[15px] mb-3">{t("topCats")}</h3>
          <ResponsiveContainer width="100%" height={252}>
            <BarChart data={byCat} layout="vertical" margin={{ left: 14, right: 12 }}>
              <CartesianGrid strokeDasharray="3 4" stroke="#E2E8F0" horizontal={false} />
              <XAxis type="number" tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
              <YAxis type="category" dataKey="name" width={104} tick={{ fontSize: 10.5, fill: "#5D6188" }} axisLine={false} tickLine={false} />
              <Tooltip contentStyle={{ borderRadius: 10, border: "1px solid #E2E8F0", fontSize: 12.5 }} cursor={{ fill: "#F5F3FA" }} />
              <Bar dataKey="v" name={t("cCount")} fill="#0D9488" radius={[0, 4, 4, 0]} barSize={11} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

/* ═══════════════════════ TICKETS ═══════════════════════ */

/* ── Case record popup — Tickets row click. Layout mirrors the CX-Ops
   prototype: KPI tiles, case record, live SLA clock, case timeline. ── */
function CaseRecord({ x, onClose, open, openCustomer }) {
  const s = sla(x);
  const frTarget = x.slaTargetMin ?? PRI[x.priority].fr;
  const frUsed = x.frtElapsedMin ?? x.firstResponseMin;
  const frDone = x.firstResponseMin != null;
  const frOk = frDone && frUsed <= frTarget;
  const resDone = x.resolveMin != null;
  const resTargetMin = x.slaResTargetHrs != null ? x.slaResTargetHrs * 60 : null;
  const resUsed = x.resElapsedMin ?? (resDone ? x.resolveMin : Math.floor(businessMinutes(x.createdAt, Date.now(), x.slaHoursStart, x.slaHoursEnd)));
  const dts = (ms) => new Date(ms).toLocaleDateString(LANG.cur === "th" ? "th-TH" : "en-GB", { day: "numeric", month: "short" }) + " " + clock(ms);
  const isOpen = OPEN_ST.includes(x.status);

  /* which clock is live: FRT until first reply, then resolution */
  const clkTarget = frDone ? resTargetMin : frTarget;
  const clkUsed = frDone ? resUsed : frUsed ?? Math.floor(businessMinutes(x.createdAt, Date.now(), x.slaHoursStart, x.slaHoursEnd));
  const clkLeft = clkTarget != null ? clkTarget - clkUsed : null;
  const clkPct = clkTarget ? Math.min(100, Math.round((clkUsed / clkTarget) * 100)) : null;
  const clkState = !isOpen ? "met" : clkLeft == null ? "ok" : clkLeft < 0 ? "breach" : clkUsed >= clkTarget * 0.75 ? "risk" : "ok";

  const events = [
    { at: x.createdAt, txt: t("crEvCreated", tv(CH[x.channel].n)), who: tv(x.customer), c: "var(--blue)" },
    ...(frDone ? [{ at: x.createdAt + x.firstResponseMin * MIN, off: frtOf(x), txt: t("crEvFirst"), who: uname(x.owner), c: frOk ? "var(--green)" : "var(--red)" }] : []),
    ...(x.reopened ? [{ at: null, txt: t("crEvReopen"), who: tv(x.customer), c: "var(--red)" }] : []),
    ...(resDone ? [{ at: x.createdAt + x.resolveMin * MIN, off: resOf(x), txt: t("crEvResolved"), who: uname(x.owner), c: "var(--green)" }] : []),
    ...(isOpen ? [{ at: null, now: true, txt: t("crEvStatus", ST[x.status] ? tv(ST[x.status].n) : x.status), who: uname(x.owner), c: "var(--muted)" }] : []),
  ];

  const recRows = [
    ["ID", x.id],
    [t("cCustomer"), `${tv(x.customer)}${x.email ? " · " + x.email : ""}${x.phone ? " · " + x.phone : ""}`],
    [t("fOrder"), x.order || "—"],
    ...(x.channel === "email" && x.emailTo ? [[t("c360Boxes"), x.emailTo]] : []),
    [t("cCategory"), catLabel(x.catKey)],
    [t("cOwner"), uname(x.owner)],
    [t("crCreated"), dts(x.createdAt)],
    [t("crFirst"), frDone ? dur(frtOf(x)) : "—"],
    [t("crRes"), resDone ? dur(resOf(x)) : "—"],
  ];

  return (
    <Modal title={`${subjectOf(x)} — ${tv(x.customer)}`} sub={`${x.id} · ${tv(CH[x.channel].n)} · ${t("crCreated").toLowerCase()} ${dts(x.createdAt)}`} onClose={onClose} w={880}>
      <div className="grid gap-3 mb-4" style={{ gridTemplateColumns: "repeat(4, minmax(0,1fr))" }}>
        <div className="card p-3.5">
          <p className="text-[10.5px] font-bold uppercase mb-1.5" style={{ color: "var(--muted)", letterSpacing: .4 }}>{t("cStatus")}</p>
          <div className="flex flex-col gap-1.5 items-start"><Chip map={ST} k={x.status} /><Chip map={PRI} k={x.priority} /></div>
        </div>
        <div className="card p-3.5">
          <p className="text-[10.5px] font-bold uppercase mb-1.5" style={{ color: "var(--muted)", letterSpacing: .4 }}>{t("crFirst")}</p>
          <p className="text-[19px] font-bold" style={{ color: frDone ? (frOk ? "var(--green)" : "var(--red)") : "var(--ink)" }}>{frDone ? dur(frtOf(x)) : "—"}</p>
          <p className="text-[11px]" style={{ color: "var(--muted)" }}>{t("crTargetMin", frTarget)} {frDone && (frOk ? "✓" : "✗")}</p>
        </div>
        <div className="card p-3.5">
          <p className="text-[10.5px] font-bold uppercase mb-1.5" style={{ color: "var(--muted)", letterSpacing: .4 }}>{t("crRes")}</p>
          <p className="text-[19px] font-bold">{resDone ? dur(resOf(x)) : t("crInProgress")}</p>
          {x.slaResTargetHrs != null && <p className="text-[11px]" style={{ color: "var(--muted)" }}>{t("crTargetHr", x.slaResTargetHrs)}</p>}
        </div>
        <div className="card p-3.5">
          <p className="text-[10.5px] font-bold uppercase mb-1.5" style={{ color: "var(--muted)", letterSpacing: .4 }}>SLA · CSAT</p>
          <div className="flex flex-col gap-1.5 items-start">
            <SlaChip t={x} />
            {x.csat ? <Stars n={x.csat} size={13} /> : <span className="text-[11px]" style={{ color: "var(--muted)" }}>{t("crNotRated")}</span>}
          </div>
        </div>
      </div>

      <div className="grid gap-4" style={{ gridTemplateColumns: "1fr 1fr", alignItems: "start" }}>
        <div>
          <p className="lbl mb-2">{t("crRecord")}</p>
          {recRows.map(([l, v]) => (
            <div key={l} className="flex justify-between gap-3 py-1.5 border-b text-[12.5px]" style={{ borderColor: "var(--line)" }}>
              <span className="flex-none" style={{ color: "var(--muted)" }}>{l}</span>
              <span className="font-semibold text-right break-all">{v}</span>
            </div>
          ))}
          {x.reopened && <div className="mt-2"><span className="pill" style={{ background: "var(--red-bg)", color: "var(--red)" }}><Repeat size={10} />{t("reopenedTag")}</span></div>}
        </div>

        <div>
          <p className="lbl mb-2">{t("crSlaClock")}</p>
          <div className="card p-3.5 mb-4">
            {[
              [t("crSlaTarget"), clkTarget != null ? dur(clkTarget) : "—"],
              [t("crElapsed"), dur(clkUsed)],
              ...(isOpen && clkLeft != null ? [[t("crRemaining"), (clkLeft < 0 ? "-" : "") + dur(Math.abs(clkLeft))]] : []),
            ].map(([l, v]) => (
              <div key={l} className="flex justify-between py-1 text-[12.5px]">
                <span style={{ color: "var(--muted)" }}>{l}</span>
                <b style={{ color: l === t("crRemaining") && clkLeft < 0 ? "var(--red)" : "var(--ink)" }}>{v}</b>
              </div>
            ))}
            {clkPct != null && (
              <div className="mt-2 rounded-full overflow-hidden" style={{ height: 6, background: "var(--slate-bg)" }}>
                <div style={{ width: `${clkPct}%`, height: "100%", background: SLA_C[clkState], transition: "width .3s" }} />
              </div>
            )}
            {x.slaPausedMin > 0 && <p className="text-[11px] mt-2" style={{ color: "var(--muted)" }}>{t("crPaused", dur(x.slaPausedMin))}</p>}
          </div>

          <p className="lbl mb-2">{t("crTimeline")}</p>
          <div className="space-y-0">
            {events.map((e, i) => (
              <div key={i} className="flex gap-2.5 pb-3 relative">
                {i < events.length - 1 && <div className="absolute" style={{ left: 4.5, top: 14, bottom: 0, width: 1.5, background: "var(--line)" }} />}
                <span className="flex-none rounded-full mt-1" style={{ width: 10, height: 10, border: `2.5px solid ${e.c}`, background: "#fff", zIndex: 1 }} />
                <div className="min-w-0">
                  <p className="text-[11px]" style={{ color: "var(--muted)" }}>{e.now ? t("crEvNow") : e.off != null ? `+${dur(e.off)}` : e.at ? dts(e.at) : "—"}</p>
                  <p className="text-[12.5px] font-semibold">{e.txt}</p>
                  <p className="text-[11px]" style={{ color: "var(--muted)" }}>{e.who}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="flex gap-2 mt-5 pt-4 border-t" style={{ borderColor: "var(--line)" }}>
        <button className="btn btn-p" onClick={() => { onClose(); open(x); }}>{t("crOpenInbox")}</button>
        <button className="btn btn-g" onClick={() => { onClose(); openCustomer((x.email || x.phone || tv(x.customer)).toLowerCase()); }}>{t("crOpen360")}</button>
        <button className="btn btn-g ml-auto" onClick={onClose}>✕</button>
      </div>
    </Modal>
  );
}

function Tickets({ tickets, setTickets, me, scope, open, toast, openCustomer }) {
  const [q, setQ] = useState("");
  const [fs, setFs] = useState("all");   // default: all statuses (was open-only)
  const [fp, setFp] = useState("all");
  const [fc, setFc] = useState("all");
  const [fo, setFo] = useState("all");
  const [sel, setSel] = useState([]);
  const [nw, setNw] = useState(false);
  const [rec, setRec] = useState(null);   // case-record popup
  const canAssign = me.role !== "agent";

  /* ── management strip + pipeline, over the whole scope (unfiltered) ── */
  const all = scope(tickets);
  const openAll = all.filter((x) => OPEN_ST.includes(x.status));
  const resolvedAll = all.filter((x) => ["resolved", "closed"].includes(x.status));
  const answeredAll = all.filter((x) => x.firstResponseMin != null);
  const avgF = answeredAll.length ? Math.round(answeredAll.reduce((s, x) => s + frtOf(x), 0) / answeredAll.length) : null;
  const slaAch = answeredAll.length ? Math.round(answeredAll.filter((x) => frtOf(x) <= (x.slaTargetMin ?? PRI[x.priority].fr)).length / answeredAll.length * 100) : 0;
  const resT = resolvedAll.filter((x) => x.resolveMin != null);
  const avgR = resT.length ? Math.round(resT.reduce((s, x) => s + resOf(x), 0) / resT.length) : null;
  const [escN, setEscN] = useState({ n: 0, open: 0 });
  useEffect(() => {
    let dead = false;
    supabase.from("escalations").select("id,status").then(({ data }) => {
      if (!dead) setEscN({ n: (data || []).length, open: (data || []).filter((e) => e.status === "open").length });
    });
    return () => { dead = true; };
  }, []);
  const pipe = ST_KEYS.map((k) => ({ k, n: all.filter((x) => x.status === k).length })).filter((p) => p.n > 0);
  const pipeMax = Math.max(...pipe.map((p) => p.n), 1);

  const rows = useMemo(() => scope(tickets).filter((x) => {
    const s = q.trim().toLowerCase();
    if (s && !`${subjectOf(x)} ${tv(x.customer)} ${x.id} ${x.order || ""} ${x.phone}`.toLowerCase().includes(s)) return false;
    if (fs === "open" ? !OPEN_ST.includes(x.status) : fs !== "all" && x.status !== fs) return false;
    if (fp !== "all" && x.priority !== fp) return false;
    if (fc !== "all" && x.channel !== fc) return false;
    if (fo !== "all" && (fo === "none" ? x.owner : x.owner !== fo)) return false;
    return true;
  }), [tickets, q, fs, fp, fc, fo, me]);

  const bulk = (patch, msg) => { setTickets((p) => p.map((x) => sel.includes(x.id) ? { ...x, ...patch } : x)); toast(`${msg} ${t("nCases", sel.length)}`); setSel([]); };

  const exportX = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.map((x) => ({
      [t("cCase")]: x.id, [t("cSubject")]: subjectOf(x), [t("cCustomer")]: tv(x.customer), [t("cPhone")]: x.phone,
      [t("fOrder")]: x.order || "", [t("cChannel")]: tv(CH[x.channel].n), [t("cCategory")]: catLabel(x.catKey),
      [t("cPriority")]: tv(PRI[x.priority].n), [t("cStatus")]: ST[x.status] ? tv(ST[x.status].n) : x.status, [t("cOwner")]: uname(x.owner),
      [t("cFirstAvg")]: frtOf(x) ?? "", [t("cResAvg")]: resOf(x) ?? "", CSAT: x.csat ?? "",
      [t("cReopen")]: x.reopened ? "Y" : "N",
    }))), "Cases");
    XLSX.writeFile(wb, `cases-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast(t("casesExported", rows.length));
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(6, minmax(0,1fr))" }}>
        <Tile label={t("vTotal")} value={all.length} accent="var(--blue)" />
        <Tile label={t("kBacklog")} value={openAll.length}
              sub={t("tOpenSub", openAll.filter((x) => sla(x).state === "risk").length, openAll.filter((x) => sla(x).state === "breach").length)}
              subC={openAll.some((x) => sla(x).state === "breach") ? "var(--red)" : "var(--amber)"} />
        <Tile label={t("kResolved30")} value={resolvedAll.length} sub={t("kClosure", `${all.length ? Math.round(resolvedAll.length / all.length * 100) : 0}%`)} />
        <Tile label={t("kEscTile")} value={escN.n} sub={t("kEscSub", escN.open)} subC={escN.open > 0 ? "var(--amber)" : undefined} />
        <Tile label={t("tAvgFrt")} value={avgF != null ? dur(avgF) : "—"} sub={t("tSlaAch", `${slaAch}%`)} subC={slaAch >= 85 ? "var(--green)" : "var(--amber)"} />
        <Tile label={t("tAvgRes")} value={avgR != null ? dur(avgR) : "—"} />
      </div>

      <div className="card p-5">
        <h3 className="font-bold text-[15px] mb-0.5">{t("tPipe")}</h3>
        <p className="text-[12px] mb-3" style={{ color: "var(--muted)" }}>{t("tPipeSub")}</p>
        <div className="space-y-1.5">
          {pipe.map(({ k, n }) => (
            <div key={k} className="flex items-center gap-3 text-[12.5px]">
              <span className="flex-none text-right" style={{ width: 150, color: "var(--muted)" }}>{ST[k] ? tv(ST[k].n) : k}</span>
              <div className="flex-1 rounded-full overflow-hidden" style={{ height: 10, background: "var(--slate-bg)" }}>
                <div style={{ width: `${n / pipeMax * 100}%`, height: "100%", background: (ST[k] || {}).c || "var(--blue)" }} />
              </div>
              <b className="flex-none text-right" style={{ width: 36 }}>{n}</b>
            </div>
          ))}
        </div>
      </div>

      <div className="card p-4 flex flex-wrap gap-2.5 items-center">
        <div className="relative flex-1" style={{ minWidth: 220 }}>
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--muted)" }} />
          <input className="fld pl-9" placeholder={t("searchCases")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select className="fld" style={{ width: 168 }} value={fs} onChange={(e) => setFs(e.target.value)}>
          <option value="open">{t("fOpenOnly")}</option><option value="all">{t("fAllStatus")}</option>
          {ST_KEYS.map((k) => <option key={k} value={k}>{tv(ST[k].n)}</option>)}
        </select>
        <select className="fld" style={{ width: 142 }} value={fp} onChange={(e) => setFp(e.target.value)}>
          <option value="all">{t("fAllPri")}</option>{PRI_KEYS.map((k) => <option key={k} value={k}>{tv(PRI[k].n)}</option>)}
        </select>
        <select className="fld" style={{ width: 142 }} value={fc} onChange={(e) => setFc(e.target.value)}>
          <option value="all">{t("fAllChan")}</option>{CH_KEYS.map((k) => <option key={k} value={k}>{tv(CH[k].n)}</option>)}
        </select>
        {canAssign && (
          <select className="fld" style={{ width: 168 }} value={fo} onChange={(e) => setFo(e.target.value)}>
            <option value="all">{t("fAllOwner")}</option><option value="none">{t("unassigned")}</option>
            {AGENTS.map((a) => <option key={a.id} value={a.id}>{tv(a.n)}</option>)}
          </select>
        )}
        <button className="btn btn-g" onClick={exportX}><Download size={15} />{t("exportBtn")}</button>
        <button className="btn btn-p" onClick={() => setNw(true)}><Plus size={15} />{t("newCase")}</button>
      </div>

      {sel.length > 0 && (
        <div className="card px-4 py-3 flex flex-wrap items-center gap-2.5" style={{ borderColor: "var(--blue)", background: "var(--sky)" }}>
          <b className="text-[13.5px]">{t("selectedN", sel.length)}</b>
          <button className="btn btn-g" style={{ padding: "7px 13px" }} onClick={() => bulk({ owner: me.id, status: "open" }, t("tookSelf"))}>{t("takeSelf")}</button>
          {canAssign && (
            <select className="fld" style={{ width: 186, padding: "7px 11px" }} defaultValue=""
                    onChange={(e) => e.target.value && bulk({ owner: e.target.value, status: "open" }, t("assignedTo", uname(e.target.value)))}>
              <option value="">{t("assignTo")}</option>{AGENTS.filter((a) => a.active).map((a) => <option key={a.id} value={a.id}>{tv(a.n)}</option>)}
            </select>
          )}
          <select className="fld" style={{ width: 176, padding: "7px 11px" }} defaultValue=""
                  onChange={(e) => e.target.value && bulk({ priority: e.target.value }, t("priChanged"))}>
            <option value="">{t("setPri")}</option>{PRI_KEYS.map((k) => <option key={k} value={k}>{tv(PRI[k].n)}</option>)}
          </select>
          {/* FIX (merge Closed into Resolved): "closed" is retired — one
              finished state only. Bulk-close now lands on "resolved", same
              as the single-case flow, so reports/CSAT count one bucket. */}
          <button className="btn btn-d" style={{ padding: "7px 13px" }} onClick={() => bulk({ status: "resolved" }, tv(ST.resolved.n))}>{t("closeCases")}</button>
          <button className="btn btn-g" style={{ padding: "7px 13px" }} onClick={() => setSel([])}>{t("clearSel")}</button>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="overflow-x-auto scroll">
          {rows.length === 0
            ? <Empty icon={Inbox} title={t("noCases")} sub={t("noCasesSub")}
                     action={<button className="btn btn-g" onClick={() => { setQ(""); setFs("all"); setFp("all"); setFc("all"); setFo("all"); }}>{t("clearFilters")}</button>} />
            : (
              <table className="tbl">
                <thead><tr>
                  <th style={{ width: 40 }}><input type="checkbox" checked={sel.length === rows.length && rows.length > 0} onChange={(e) => setSel(e.target.checked ? rows.map((r) => r.id) : [])} /></th>
                  <th>{t("cSubject")}</th><th>{t("cChannel")}</th><th>{t("cCategory")}</th><th>{t("cPriority")}</th>
                  <th>{t("cStatus")}</th><th>{t("cSlaFirst")}</th><th>{t("cOwner")}</th><th style={{ width: 92 }}></th>
                </tr></thead>
                <tbody>
                  {rows.map((x) => (
                    <tr key={x.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setRec(x)}>
                      <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.includes(x.id)} onChange={(e) => setSel((p) => e.target.checked ? [...p, x.id] : p.filter((y) => y !== x.id))} /></td>
                      <td>
                        <div className="font-semibold truncate" style={{ maxWidth: 280 }}>{subjectOf(x)}</div>
                        <div className="text-[11.5px] flex items-center gap-1.5" style={{ color: "var(--muted)" }}>
                          {x.id} · {tv(x.customer)}{x.order && ` · ${x.order}`} · {ago(x.createdAt)}
                          {x.reopened && <span className="pill" style={{ background: "var(--red-bg)", color: "var(--red)", padding: "1px 7px" }}><Repeat size={9} />{t("reopenedTag")}</span>}
                          {x.tags.map((g, i) => <span key={i} className="pill" style={{ background: "var(--slate-bg)", color: "var(--muted)", padding: "1px 7px" }}>{tv(g)}</span>)}
                        </div>
                      </td>
                      <td><ChanChip k={x.channel} /></td>
                      <td style={{ color: "var(--muted)" }}>{catLabel(x.catKey)}</td>
                      <td><Chip map={PRI} k={x.priority} /></td>
                      <td><Chip map={ST} k={x.status} /></td>
                      <td><SlaChip t={x} /></td>
                      <td style={{ color: x.owner ? "var(--ink)" : "var(--amber)" }}>{uname(x.owner)}</td>
                      <td onClick={(e) => e.stopPropagation()}><button className="btn btn-g" style={{ padding: "6px 12px" }} onClick={() => open(x)}>{t("openCase")}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
        </div>
        {rows.length > 0 && (
          <div className="px-5 py-3 text-[12.5px] border-t flex justify-between" style={{ borderColor: "var(--line)", color: "var(--muted)" }}>
            <span>{t("showingOf", rows.length, scope(tickets).length)}</span>
            <span>{t("breachedN", rows.filter((x) => sla(x).state === "breach").length)}</span>
          </div>
        )}
      </div>

      {nw && <NewTicket me={me} onClose={() => setNw(false)} onSave={(x) => { setTickets((p) => [x, ...p]); setNw(false); toast(t("caseOpened", x.id)); }} />}
      {rec && <CaseRecord x={tickets.find((y) => y.id === rec.id) || rec} onClose={() => setRec(null)} open={open} openCustomer={openCustomer} />}
    </div>
  );
}

// only mailboxes that are BOTH a verified SendGrid sender AND have M365
// forwarding into parse.crea.asia (Outlook > Settings > Mail > Forwarding,
// "keep a copy" on). All three verified 7 Aug 2026.
const OUTBOUND_MAILBOXES = ["cs.solution@crea.asia", "enfa.cs@crea.asia", "nestlepro.cs@crea.asia"];
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || "").trim());

/* ══════════ trim quoted history off an email ══════════
   A CS reply usually carries the whole thread plus a signature block below it.
   Agents only need the newest part, so we cut at the first quote marker and
   keep the rest behind a toggle — nothing is lost, just folded away. */
const QUOTE_MARKERS = [
  /^-{2,}\s*original message\s*-{2,}/im,
  /^_{5,}\s*$/im,
  /^\s*on .{0,120}\bwrote:\s*$/im,
  /^\s*จาก:\s/im,                                   // Thai Outlook header block
  /^\s*from:\s.*$\n^\s*(sent|date):\s/im,           // Outlook From:/Sent: block
  /^\s*>{1,}\s?/m,                                  // classic quote prefix
  /^\s*-{2,}\s*$/m,                                 // signature separator "--"
];
function trimQuoted(raw) {
  const full = String(raw ?? "")
    .replace(/\[cid:[^\]]*\]/gi, "")                // inline-image markers
    .replace(/<cid:[^>]*>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  let cut = -1;
  for (const re of QUOTE_MARKERS) {
    const m = full.match(re);
    if (m && m.index != null && (cut < 0 || m.index < cut)) cut = m.index;
  }
  // a marker in the first couple of lines is usually a false positive
  if (cut >= 0 && full.slice(0, cut).trim().length < 12) cut = -1;
  if (cut < 0) return { visible: full, hidden: "" };
  return { visible: full.slice(0, cut).trim(), hidden: full.slice(cut).trim() };
}

/* message body with the quoted tail folded behind a "…" chip */
/* Bare URLs become links (April, 12 Nov — pasted SharePoint links in internal
   notes were plain text). Colour is inherited so it reads on every bubble;
   trailing punctuation stays outside the link. */
const URL_RE = /(https?:\/\/[^\s<>"']+)/g;
function Linkify({ text }) {
  const parts = String(text ?? "").split(URL_RE);
  if (parts.length === 1) return parts[0];
  return parts.map((p, i) => {
    if (i % 2 === 0) return p;
    const m = p.match(/^(.*?)([.,;:!?)\]]*)$/);
    const url = m ? m[1] : p, tail = m ? m[2] : "";
    let label = url;
    try { const u = new URL(url); label = u.host.replace(/^www\./, "") + (u.pathname.length > 1 ? u.pathname.slice(0, 40) + (u.pathname.length > 41 ? "…" : "") : ""); } catch {}
    return (
      <React.Fragment key={i}>
        <a href={url} target="_blank" rel="noopener noreferrer" title={url}
           style={{ color: "inherit", fontWeight: 700, textDecoration: "underline", textUnderlineOffset: 2, wordBreak: "break-all" }}>{label}</a>{tail}
      </React.Fragment>
    );
  });
}

function MsgBody({ text }) {
  const [open, setOpen] = useState(false);
  const { visible, hidden } = trimQuoted(text);
  if (!hidden) return <Linkify text={visible} />;
  return (
    <>
      <Linkify text={visible} />
      <button onClick={() => setOpen((v) => !v)} className="block mt-1.5 px-2 py-0.5 rounded-md text-[11px] font-bold"
              style={{ background: "rgba(100,116,139,.18)", color: "inherit", opacity: .8 }}
              title={open ? t("trimHide") : t("trimShow")}>· · ·</button>
      {open && (
        <span className="block mt-1.5 pl-2.5 whitespace-pre-wrap" style={{ borderLeft: "2px solid rgba(100,116,139,.35)", opacity: .7, fontSize: "0.95em" }}>
          <Linkify text={hidden} />
        </span>
      )}
    </>
  );
}

/* A React error anywhere below this unmounts the whole tree and leaves a white
   page. Catch it, show what broke, and keep a reload button in reach. */
class CrmBoundary extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err, info) { console.error("[crm] crashed:", err, info?.componentStack); }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="p-8">
        <div className="card p-6" style={{ maxWidth: 640, margin: "40px auto" }}>
          <div className="flex items-center gap-2.5 mb-2">
            <AlertTriangle size={20} style={{ color: "var(--red)" }} />
            <b className="text-[16px]">{t("crashTitle")}</b>
          </div>
          <p className="text-[13.5px]" style={{ color: "var(--muted)" }}>{t("crashSub")}</p>
          <pre className="mt-3 px-3 py-2 rounded-lg text-[11.5px] whitespace-pre-wrap"
               style={{ background: "var(--slate-bg)", color: "var(--red)", fontFamily: "inherit" }}>
            {String(this.state.err?.message || this.state.err)}
          </pre>
          <button className="btn btn-p mt-4" onClick={() => window.location.reload()}>{t("crashReload")}</button>
        </div>
      </div>
    );
  }
}

/* ══════════ New outbound email ══════════
   A proper compose window: pick which brand mailbox it comes from, To + Cc,
   subject, body, attachments. Creates the case and sends in one step; the
   signature is appended server-side exactly as it is on a reply. */
function NewMessage({ me, onClose, onSent, toast }) {
  const [boxes, setBoxes] = useState({});            // mailbox -> brand name
  const [sendFrom, setSendFrom] = useState([]);      // mailboxes we may send from
  const [sigEdit, setSigEdit] = useState(false);     // tweak the sign-off for this email
  const [sigOverride, setSigOverride] = useState(null);
  const [f, setF] = useState({ from: OUTBOUND_MAILBOXES[0], to: "", cc: "", customer: "", subject: "", body: "" });
  /* FIX (April, 2026-09-04 — "cc email not being sent" on TK-E10545).
     Cc used to be hidden behind a "+ Add Cc" link. On a REPLY the Cc chips are
     already on screen, so an empty Cc is obvious; on a brand-new compose there
     is nothing to look at, and the agent sent to Nestlé with the field still
     collapsed. The data says the field itself works — the same agent Cc'd six
     Nestlé addresses from this same form the next day — so the fault was that
     Cc was invisible at the moment it mattered. It now starts open. */
  const [showCc, setShowCc] = useState(true);
  const [files, setFiles] = useState([]);
  const [sig, setSig] = useState("");
  /* Brand email groups (Nov 2026): the saved To + Cc for a brand. Picking one
     fills both fields and tags the new case with that brand — the agent can
     still edit every address before sending. */
  const [groups] = useBrandGroups();
  const [groupBrand, setGroupBrand] = useState(null);
  const applyGroup = (g) => {
    setF((p) => ({
      ...p,
      to: (g.to_emails || []).join(", "),
      cc: [...new Set([...p.cc.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean), ...(g.cc_emails || [])])].join(", "),
      customer: p.customer || g.brand || "",
    }));
    setGroupBrand(g.brand || null); setShowCc(true); setErr("");
    toast(t("grpApplied", g.name));
  };
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  const set = (k, v) => { setF((p) => ({ ...p, [k]: v })); setErr(""); };

  // all brand mailboxes, so a JDE mail can go out from jde@
  useEffect(() => {
    fetch(`${FN_BASE}/email/sig-config`).then((r) => r.json())
      .then((c) => {
        if (c?.brandByMailbox) setBoxes(c.brandByMailbox);
        const allowed = Array.isArray(c?.sendFrom) && c.sendFrom.length ? c.sendFrom : [EMAIL_FROM];
        setSendFrom(allowed);
        setF((p) => ({ ...p, from: allowed[0] }));
      })
      .catch(() => {});
  }, []);

  // preview the signature for the chosen mailbox
  useEffect(() => {
    let dead = false;
    fetch(`${FN_BASE}/email/signature?mailbox=${encodeURIComponent(f.from)}&agent=${encodeURIComponent(tv(me.n))}&agentKey=${encodeURIComponent((me.email || me.id || "").toLowerCase())}`)
      .then((r) => r.json()).then((d) => { if (!dead) { setSig(d.signature || ""); setSigOverride(null); setSigEdit(false); } }).catch(() => {});
    return () => { dead = true; };
  }, [f.from]);

  // only mailboxes we can actually send from (SendGrid sender + forwarding set up)
  const boxKeys = sendFrom.length ? sendFrom : [EMAIL_FROM];

  const ccList = f.cc.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
  /* several To addresses are allowed (a brand group usually has 2–3); the
     first one becomes the case's customer_email, the whole list goes to send */
  const toList = [...new Set(f.to.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))];

  const send = async () => {
    if (!toList.length || toList.some((a) => !isEmail(a))) return setErr(t("nmErrTo"));
    const bad = ccList.find((a) => !isEmail(a));
    if (bad) return setErr(t("nmErrCc", bad));
    if (!f.subject.trim()) return setErr(t("nmErrSubj"));
    if (!f.body.trim()) return setErr(t("nmErrBody"));
    setBusy(true);
    /* FIX (April, 2026-11-09 — TK-E10931, an empty "new" case beside the real
       TK-E10932). This form creates the case row FIRST, then uploads the
       attachments, then sends. On 9 Nov the database was overloaded: the row
       was created at 10:53:42, the first attachment upload came back 544 at
       10:54:27, and we returned with the error — leaving a case with no
       owner, no message and the default brand sitting in the New queue. The
       agent retried a minute later and that one went through as TK-E10932.
       NewTicket below already removes its row when the send fails; this
       form never did. Now it does: any failure after the insert deletes the
       case row again and removes whatever attachments did get uploaded, so a
       retry starts clean instead of leaving a shell behind. */
    let tkId = null;
    let uploaded = [];
    const undo = async () => {
      if (!tkId) return;
      try {
        // If the server already wrote the outbound message (e.g. the network
        // dropped AFTER the email went out), the case is real — keep it.
        const { count } = await supabase.from("messages").select("id", { count: "exact", head: true }).eq("ticket_id", tkId);
        if (count > 0) { tkId = null; uploaded = []; return; }
        if (uploaded.length) await supabase.storage.from(ATT_BUCKET).remove(uploaded);
        await supabase.from("tickets").delete().eq("id", tkId);
      } catch {}
      tkId = null; uploaded = [];
    };
    const fail = async (msg) => { await undo(); setBusy(false); setErr(msg); };
    try {
      const { data: tkRow, error } = await supabase.from("tickets").insert({
        brand: groupBrand || boxes[f.from] || "CREA", channel: "email",
        customer_name: f.customer.trim() || toList[0],
        customer_email: toList[0],
        subject: f.subject.trim(),
      }).select("id").single();
      if (error) { setBusy(false); return setErr(error.message); }
      tkId = tkRow.id;

      // upload attachments first so the send function can pull them
      const at = Date.now();
      /* FIX (attachments overwriting each other): the path was ticket + timestamp
         + filename, and the upload uses upsert. Two files with the SAME name in
         one message — Outlook names every pasted image "image.png" — resolved to
         the same path, so the second silently replaced the first and both
         attachment entries pointed at one file. The index makes each unique. */
      const atts = files.map((x, i) => ({ name: x.name, path: `${tkRow.id}/out-${at}/${i + 1}-${safeAttName(x.name)}`, size: x.size, type: x.type || "" }));
      for (let i = 0; i < files.length; i++) {
        const up = await supabase.storage.from(ATT_BUCKET).upload(atts[i].path, files[i], { contentType: atts[i].type || "application/octet-stream", upsert: true });
        if (up.error) return fail("✉ " + up.error.message);
        uploaded.push(atts[i].path);
      }

      const { data: s } = await supabase.auth.getSession();
      const r = await fetch(`${FN_BASE}/email/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${s?.session?.access_token ?? ""}` },
        body: JSON.stringify({
          ticketId: tkRow.id,
          body: sigOverride != null ? `${f.body.replace(/\s+$/, "")}\n\n${sigOverride}` : f.body,
          fromAddress: f.from,
          fromName: (boxes[f.from] || "CREA") + " Customer Care",
          agentName: tv(me.n), agentKey: (me.email || me.id || "").toLowerCase(),
          cc: ccList, attachments: atts,
          ...(toList.length > 1 ? { to: toList } : {}),
          // an edited sign-off is sent inline and the server one suppressed
          ...(sigOverride != null ? { noSignature: true } : {}),
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return fail("✉ " + (j.error || `send failed (${r.status})`));

      /* The server already told us how many Cc addresses it removed (v27 drops
         colleagues who hold a NiRM login, to save SendGrid quota) — we simply
         threw the number away and toasted a flat "sent". That is how a Cc can
         vanish with nobody any the wiser. Say it out loud instead. */
      if (j.ccDroppedCrmUsers > 0) toast(t("ccDropped", String(j.ccDroppedCrmUsers)), "error");
      if (Array.isArray(j.att_errors) && j.att_errors.length) toast(t("attDropped", String(j.att_errors.length)), "error");

      onSent({
        id: "TK-E" + tkRow.id, dbId: tkRow.id,
        subject: biText(f.subject.trim()), catKey: "inquiry", product: null,
        customer: biText(f.customer.trim() || f.to.trim()),
        phone: "", email: toList[0], order: null,
        channel: "email", priority: "normal", status: "pending", emailTo: f.from,
        owner: me.id, createdAt: Date.now(),
        firstResponseMin: null, resolveMin: null, csat: null, reopened: false, tags: [],
        messages: [{ from: "agent", text: biText(f.body), at: Date.now(), by: tv(me.n) }],
      });
      toast(t("nmSent", "TK-E" + tkRow.id));
    } catch (e) { await fail("✉ " + String(e.message || e)); }
  };

  return (
    <div className="ovl" onClick={onClose}>
      <div className="sheet" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-4 border-b flex items-center justify-between" style={{ borderColor: "var(--line)" }}>
          <div>
            <h3 className="font-bold text-[16px]">{t("nmTitle")}</h3>
            <p className="text-[12.5px] mt-0.5" style={{ color: "var(--muted)" }}>{t("nmSub")}</p>
          </div>
          <button onClick={onClose} className="p-2"><X size={18} /></button>
        </div>

        <div className="p-6 space-y-3">
          <div>
            <div className="flex items-center justify-between">
              <label className="lbl">{t("nmFrom")}</label>
              <GroupPicker groups={groups} lang={LANG.cur} onPick={applyGroup} brandHint={boxes[f.from]} />
            </div>
            <select className="fld" value={f.from} onChange={(e) => set("from", e.target.value)}
                    disabled={boxKeys.length < 2}>
              {boxKeys.map((m) => (
                <option key={m} value={m}>
                  {(boxes[m] || m.split("@")[0])} — {m}
                </option>
              ))}
            </select>
          </div>

          <div className="grid gap-3" style={{ gridTemplateColumns: "1.3fr 1fr" }}>
            <div>
              <label className="lbl">{t("nmTo")}</label>
              <input className="fld" value={f.to} onChange={(e) => set("to", e.target.value)} placeholder="customer@example.com, another@brand.com" />
            </div>
            <div>
              <label className="lbl">{t("nmCustomer")}</label>
              <input className="fld" value={f.customer} onChange={(e) => set("customer", e.target.value)} />
            </div>
          </div>

          {showCc ? (
            <div>
              <label className="lbl">{t("nmCc")}</label>
              <input className="fld" value={f.cc} onChange={(e) => set("cc", e.target.value)} placeholder="a@x.com, b@y.com" />
            </div>
          ) : (
            <button className="text-[12.5px] font-semibold" style={{ color: "var(--blue)" }} onClick={() => setShowCc(true)}>+ {t("nmCcAdd")}</button>
          )}

          <div>
            <label className="lbl">{t("nmSubject")}</label>
            <input className="fld" value={f.subject} onChange={(e) => set("subject", e.target.value)} />
          </div>

          <div>
            <label className="lbl">{t("nmBody")}</label>
            <textarea className="fld" rows={7} value={f.body} onChange={(e) => set("body", e.target.value)}
                      onPaste={(e) => {
                        const imgs = pastedImages(e); if (!imgs.length) return;
                        e.preventDefault();
                        const ok = imgs.filter((x) => x.size <= 10 * 1024 * 1024);
                        if (ok.length < imgs.length) toast("✉ " + t("attTooBig"), "error");
                        setFiles((p) => [...p, ...ok].slice(0, 10));
                      }} />
          </div>

          {sig && (
            <div>
              <div className="flex items-center gap-2 mb-1 text-[11.5px]">
                <span style={{ color: "var(--muted)" }}>{sigOverride != null ? t("nmSigOnce") : t("sigWillAdd")}</span>
                <button className="font-semibold" style={{ color: "var(--blue)" }}
                        onClick={() => { if (!sigEdit && sigOverride == null) setSigOverride(sig); setSigEdit((v) => !v); }}>
                  {sigEdit ? t("nmSigDone") : t("nmEditSig")}
                </button>
              </div>
              {sigEdit ? (
                <textarea className="fld" rows={5} style={{ fontFamily: "inherit", fontSize: 12 }}
                          value={sigOverride ?? sig}
                          onChange={(e) => setSigOverride(e.target.value)} />
              ) : (
                <pre className="px-3 py-2 rounded-lg whitespace-pre-wrap"
                     style={{ background: "var(--slate-bg)", color: "var(--muted)", fontFamily: "inherit", fontSize: 11.5 }}>{sigOverride ?? sig}</pre>
              )}
            </div>
          )}

          <div className="flex items-center gap-2 flex-wrap">
            <input ref={fileRef} type="file" multiple style={{ display: "none" }} onChange={(e) => {
              const picked = Array.from(e.target.files || []);
              const ok = picked.filter((x) => x.size <= 10 * 1024 * 1024);
              if (ok.length < picked.length) toast("✉ " + t("attTooBig"), "error");
              setFiles((p) => [...p, ...ok].slice(0, 10)); e.target.value = "";
            }} />
            <button className="btn btn-g" style={{ padding: "5px 11px", fontSize: 12.5 }} onClick={() => fileRef.current?.click()}>
              <Paperclip size={13} />{files.length > 0 && <b className="ml-1">{files.length}</b>}
            </button>
            {files.map((x, i) => (
              <span key={i} className="flex items-center gap-1.5 text-[11.5px] px-2 py-1 rounded-lg" style={{ background: "var(--sky)", color: "var(--blue)", fontWeight: 600 }}>
                <Paperclip size={10} />{x.name}
                <button onClick={() => setFiles((p) => p.filter((_, j) => j !== i))} style={{ display: "flex" }}><X size={11} /></button>
              </span>
            ))}
          </div>

          {err && <p className="text-[12.5px]" style={{ color: "var(--red)" }}>{err}</p>}
        </div>

        <div className="px-6 py-4 border-t flex gap-2 justify-end" style={{ borderColor: "var(--line)" }}>
          <button className="btn btn-g" onClick={onClose}>{t("cancel")}</button>
          <button className="btn btn-p" disabled={busy} onClick={send}><Mail size={15} />{busy ? t("nmSending") : t("nmSend")}</button>
        </div>
      </div>
    </div>
  );
}

function NewTicket({ me, onClose, onSave }) {
  const [f, setF] = useState({ customer: "", phone: "", order: "", channel: "line", catKey: CAT_KEYS[0], priority: "normal", subject: "", detail: "", email: "", fromBox: OUTBOUND_MAILBOXES[0] });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k, v) => { setF((p) => ({ ...p, [k]: v })); setErr(""); };
  const submit = async () => {
    if (!f.customer.trim()) return setErr(t("errName"));
    if (!f.detail.trim()) return setErr(t("errDetail"));
    // ── outbound-first EMAIL case: create a real DB case and actually send the email ──
    if (f.channel === "email") {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) return setErr(t("errCustEmail"));
      if (!f.subject.trim()) return setErr(t("errSubjReq"));
      setBusy(true);
      // if the send fails after the case row exists, remove the row again —
      // an orphan case with zero messages used to crash every list that
      // previews "the first message" (the recurring error-reload)
      let tkId = null;
      const undo = () => { if (tkId) supabase.from("tickets").delete().eq("id", tkId).then(() => {}); };
      try {
        const { data: tkRow, error } = await supabase.from("tickets").insert({
          brand: "CREA", channel: "email",
          customer_name: f.customer.trim(), customer_email: f.email.trim().toLowerCase(),
          subject: f.subject.trim(),
          ...(f.order ? { meta: { order: f.order } } : {}),
        }).select("id").single();
        if (error) { setBusy(false); return setErr(error.message); }
        tkId = tkRow.id;
        const { data: s } = await supabase.auth.getSession();
        const r = await fetch(`${FN_BASE}/email/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${s?.session?.access_token ?? ""}` },
          // agentKey → the sender's own signature, same as a reply
          body: JSON.stringify({ ticketId: tkRow.id, body: f.detail, fromAddress: f.fromBox, fromName: EMAIL_FROM_NAME, agentName: tv(me.n), agentKey: (me.email || me.id || "").toLowerCase() }),
        });
        if (!r.ok) { const j = await r.json().catch(() => ({})); undo(); setBusy(false); return setErr("✉ " + (j.error || `send failed (${r.status})`)); }
        onSave({
          id: "TK-E" + tkRow.id, dbId: tkRow.id,
          subject: { en: f.subject.trim(), th: f.subject.trim() },
          catKey: f.catKey, product: null,
          customer: { en: f.customer, th: f.customer }, phone: f.phone || "-", email: f.email.trim(), order: f.order || null,
          channel: "email", priority: f.priority, status: "pending", emailTo: f.fromBox,
          owner: me.id, createdAt: Date.now(),
          firstResponseMin: null, resolveMin: null, csat: null, reopened: false, tags: [],
          messages: [{ from: "agent", text: biText(f.detail), at: Date.now(), by: tv(me.n) }],
        });
      } catch (e) { undo(); setBusy(false); return setErr("✉ network error"); }
      return;
    }
    /* FIX (April, 2026-08-27 — logging an Amaze chat). A case opened on any
       channel EXCEPT email was never written to the database. It was handed a
       "TK-<timestamp>" id, lived in one browser's memory, and was gone on
       refresh: no colleague ever saw it, no report counted it, and replying to
       it did nothing, because the reply path needs a dbId to deliver anything.

       Three weeks of real use says so plainly — 75 email cases, 1 webchat, and
       not a single phone, LINE, Shopee, Lazada or TikTok case, on a desk that
       demonstrably handles all of them. Amaze was about to become the next
       entry on that list of nothing.

       So a manually-logged case is now a real row, exactly like an emailed
       one, and everything downstream — replies, the SLA clock, per-channel
       counts, the no-reply check on Resolve — finally has something to act
       on. */
    const sub = f.subject.trim();
    setBusy(true);
    let newId = null;
    try {
      const { data: tkRow, error } = await supabase.from("tickets").insert({
        brand: "CREA", channel: f.channel,
        customer_name: f.customer.trim(),
        customer_phone: f.phone.trim() || null,
        subject: sub || null,
        category: f.catKey || null,
        priority: f.priority,
        status: "new",
        ...(f.order.trim() ? { order_ref: f.order.trim() } : {}),
        ...(me.role === "agent" ? { owner: me.id } : {}),
      }).select("id").single();
      if (error || !tkRow) { setBusy(false); return setErr(error?.message || t("errSaveCase")); }
      newId = tkRow.id;
      /* What the agent typed in Detail is what the CUSTOMER said, so it is an
         inbound message. A case with no messages breaks every list that
         previews the first one, so if this insert fails the case row goes with
         it rather than being left behind as a shell. */
      const { error: mErr } = await supabase.from("messages").insert({
        ticket_id: newId, direction: "in", channel: f.channel, body: f.detail.trim(),
      });
      if (mErr) {
        await supabase.from("tickets").delete().eq("id", newId);
        setBusy(false);
        return setErr(mErr.message);
      }
    } catch (e) {
      if (newId) supabase.from("tickets").delete().eq("id", newId).then(() => {});
      setBusy(false);
      return setErr(t("errSaveCase"));
    }
    setBusy(false);
    onSave({
      id: "TK-E" + newId, dbId: newId,
      subject: sub ? { en: sub, th: sub } : null,
      catKey: f.catKey, product: { en: t("viaChannel", tv(CH[f.channel].n)), th: t("viaChannel", tv(CH[f.channel].n)) },
      customer: { en: f.customer, th: f.customer }, phone: f.phone || "-", email: "-", order: f.order || null,
      channel: f.channel, priority: f.priority, status: "new",
      owner: me.role === "agent" ? me.id : null, createdAt: Date.now(),
      firstResponseMin: null, resolveMin: null, csat: null, reopened: false, tags: [],
      messages: [{ from: "customer", text: f.detail, at: Date.now() }],
    });
  };
  return (
    <Modal title={t("ntTitle")} sub={t("ntSub")} onClose={onClose}>
      <div className="grid grid-cols-2 gap-4">
        <div><label className="lbl">{t("fName")} *</label><input className="fld" value={f.customer} onChange={(e) => set("customer", e.target.value)} /></div>
        <div><label className="lbl">{t("fPhone")}</label><input className="fld" value={f.phone} onChange={(e) => set("phone", e.target.value)} placeholder="081-234-5678" /></div>
        <div><label className="lbl">{t("fOrder")}</label><input className="fld" value={f.order} onChange={(e) => set("order", e.target.value)} placeholder="SO240123" /></div>
        <div><label className="lbl">{t("fChanIn")}</label>
          <select className="fld" value={f.channel} onChange={(e) => set("channel", e.target.value)}>{CH_KEYS.map((k) => <option key={k} value={k}>{tv(CH[k].n)}</option>)}</select></div>
        {f.channel === "email" && (
          <>
            <div><label className="lbl">{t("fCustEmail")} *</label><input className="fld" type="email" value={f.email} onChange={(e) => set("email", e.target.value)} placeholder="customer@example.com" /></div>
            <div><label className="lbl">{t("fFromBox")}</label>
              <select className="fld" value={f.fromBox} onChange={(e) => set("fromBox", e.target.value)}>{OUTBOUND_MAILBOXES.map((m) => <option key={m} value={m}>{m}</option>)}</select></div>
          </>
        )}
        <div><label className="lbl">{t("fCat")}</label>
          <select className="fld" value={f.catKey} onChange={(e) => set("catKey", e.target.value)}>{CAT_KEYS.map((k) => <option key={k} value={k}>{tv(CAT[k])}</option>)}</select></div>
        <div><label className="lbl">{t("fPri")}</label>
          <select className="fld" value={f.priority} onChange={(e) => set("priority", e.target.value)}>
            {PRI_KEYS.map((k) => <option key={k} value={k}>{tv(PRI[k].n)} · {t("respondIn", dur(PRI[k].fr))}</option>)}
          </select></div>
        <div className="col-span-2"><label className="lbl">{t("fSubject")}</label><input className="fld" value={f.subject} onChange={(e) => set("subject", e.target.value)} placeholder={t("fSubjectPh")} /></div>
        <div className="col-span-2"><label className="lbl">{t("fDetail")} *</label>
          <textarea className="fld" rows={4} value={f.detail} onChange={(e) => set("detail", e.target.value)} placeholder={t("fDetailPh")} /></div>
      </div>
      {err && <p className="text-[12.5px] mt-3 font-medium" style={{ color: "var(--red)" }}>{err}</p>}
      <div className="flex gap-2 justify-end mt-6">
        <button className="btn btn-g" onClick={onClose}>{t("cancel")}</button>
        <button className="btn btn-p" disabled={busy} onClick={submit}>{f.channel === "email" ? <Send size={15} /> : <Save size={15} />}{busy ? "…" : f.channel === "email" ? t("createSend") : t("create")}</button>
      </div>
    </Modal>
  );
}

/* ═══════════════════════ INBOX ═══════════════════════ */

function InboxView({ tickets, setTickets, me, scope, canned, toast, focus, clearFocus, startCall, unread = {}, markRead = () => {} }) {
  /* new mail first: cases still waiting for a first reply outrank replied
     ones (sla().left is null once replied, which used to float answered cases
     above fresh unanswered mail). Within the waiting group, least SLA time
     left wins; replied cases follow, freshest activity first. */
  const lastAt = (x) => x.messages.length ? x.messages[x.messages.length - 1].at : x.createdAt;
  const rows = scope(tickets).filter((x) => OPEN_ST.includes(x.status)).sort((a, b) => {
    const aw = a.firstResponseMin == null, bw = b.firstResponseMin == null;
    if (aw !== bw) return aw ? -1 : 1;
    if (aw) return (sla(a).left ?? 0) - (sla(b).left ?? 0);
    return lastAt(b) - lastAt(a);
  });
  // Desktop opens on the first case; a phone opens on the list (the thread
  // pane replaces the list there, so auto-selecting would hide the inbox).
  const [sel, setSel] = useState(focus?.id || (typeof window !== "undefined" && window.innerWidth < 768 ? null : rows[0]?.id) || null);
  const [text, setText] = useState("");
  const [files, setFiles] = useState([]);          // pending attachments (real email cases)
  const fileRef = useRef(null);
  const [isNote, setIsNote] = useState(false);
  const [showCanned, setShowCanned] = useState(false);
  const [q, setQ] = useState("");
  const endRef = useRef(null);

  useEffect(() => { if (focus) { setSel(focus.id); clearFocus(); } }, [focus]);
  useEffect(() => { setFiles([]); if (sel) markRead(sel); }, [sel]);   // switching cases drops pending attachments + clears unread
  useEffect(() => { if (sel && unread[sel]) markRead(sel); }, [unread]); // new msg lands in the open case → already reading it
  const tk = tickets.find((x) => x.id === sel);
  // scroll ONLY the thread pane to the newest message — scrollIntoView scrolls
  // the whole page (the "jumping" bug), so set scrollTop on the pane directly
  useEffect(() => {
    const pane = endRef.current?.parentElement;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [sel, tk?.messages.length]);

  const list = rows.filter((x) => !q.trim() || `${subjectOf(x)} ${tv(x.customer)} ${x.id}`.toLowerCase().includes(q.toLowerCase()));

  /* collision prevention — who else has this case open, and are they typing? */
  const others = useCaseViewers(sel, me, text.trim().length > 0);
  const otherTyping = others.find((o) => o.action === "typing");

  /* reply-all: who else is on this email thread (To + Cc of the last inbound),
     minus the customer and our own support mailboxes — computed server-side */
  const [replyAll, setReplyAll] = useState(true);
  const [rcpt, setRcpt] = useState({ to: "", cc: [], pinned: [], senders: [] });
  const [dropCc, setDropCc] = useState([]);        // thread-Cc chips the agent removed
  const [dropPin, setDropPin] = useState([]);      // saved Cc skipped for THIS reply only
  const [dropForever, setDropForever] = useState([]); // saved Cc retired for future cases too
  const [addCc, setAddCc] = useState([]);          // extra Cc the agent typed in
  /* Cc that came from a saved brand group (Nov 2026). Sent like addCc, but
     NOT pinned to the customer — the group is the brand's standing list and
     lives in Email groups, not on the customer record. */
  const [groupCc, setGroupCc] = useState([]);
  const [groups] = useBrandGroups();
  const [ccDraft, setCcDraft] = useState(null);    // null = input closed, "" = open
  const [ccOpen, setCcOpen] = useState(false);     // big Cc lists collapse to a count
  useEffect(() => {
    setDropCc([]); setDropPin([]); setDropForever([]); setAddCc([]); setGroupCc([]); setCcDraft(null); setCcOpen(false);
    setToList(null); setToDraft(null);
    setFromBox(null);
    const tkNow = tickets.find((x) => x.id === sel);
    if (!tkNow?.dbId || tkNow.channel !== "email") { setRcpt({ to: "", cc: [], pinned: [], senders: [] }); return; }
    let dead = false;
    fetch(`${FN_BASE}/email/recipients?ticketId=${tkNow.dbId}`)
      .then((r) => r.json())
      .then((d) => { if (!dead) setRcpt({ to: d.to || "", cc: d.cc || [], pinned: d.pinned || [], senders: d.senders || [] }); })
      .catch(() => {});
    return () => { dead = true; };
  }, [sel]);
  /* v31 outbox: which of our mailboxes this reply leaves from. Left on auto
     it stays the box the case arrived at, which is right almost always — the
     dropdown is for the cases that arrive on one desk and belong to another
     (a Nestlé thread landing on cs.solution). Changing it re-resolves the
     signature, because the sign-off belongs to the mailbox, not the agent. */
  const [fromBox, setFromBox] = useState(null);
  const fromAuto = (tk?.emailTo && !String(tk.emailTo).includes("@parse.") && OUTBOUND_MAILBOXES.includes(String(tk.emailTo).toLowerCase()))
    ? String(tk.emailTo).toLowerCase() : EMAIL_FROM;
  const fromActive = fromBox ?? fromAuto;

  /* v30 To: the reply address is whatever opened the case, which on a thread
     WE started is our own mailbox — so replies went back to us and the real
     correspondent could not be reached without starting a new thread. toList
     is null until an agent touches it; the server keeps the ticket's own
     address untouched either way, so this is a per-message override. */
  const [toList, setToList] = useState(null);
  const [toDraft, setToDraft] = useState(null);
  const toBase = (rcpt.to || tk?.email || "").toLowerCase();
  const toActive = toList ?? (toBase ? [toBase] : []);
  const toChanged = toList !== null;
  /* an email reply with an empty To would be refused by the server anyway —
     stopping it here means the agent sees why instead of losing the draft. */
  const noRecipient = tk?.channel === "email" && !!tk?.dbId && toActive.length === 0;
  const commitToDraft = () => {
    const parts = String(toDraft || "").split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (!parts.length) { setToDraft(null); return; }
    const good = parts.filter((a) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a));
    if (good.length < parts.length) { toast("\u2709 " + t("ccBadAddr")); return; }
    setToList([...new Set([...toActive, ...good])]);
    setToDraft(null);
  };
  const ccFinal = rcpt.cc.filter((a) => !dropCc.includes(a));
  const pinnedKept = rcpt.pinned.filter((a) => !dropForever.includes(a));    // still saved for the customer
  const pinnedActive = pinnedKept.filter((a) => !dropPin.includes(a));       // actually going out on this reply
  /* saved + manual Cc go out even with reply-all off — they're explicit choices */
  const ccOutgoing = [...new Set([...(replyAll ? ccFinal : []), ...pinnedActive, ...addCc, ...groupCc])];
  const groupCcShown = groupCc.filter((a) => !(replyAll && ccFinal.includes(a)) && !pinnedKept.includes(a) && !addCc.includes(a));
  const applyGroup = (g) => {
    const to = [...new Set([...toActive, ...(g.to_emails || []).map((a) => a.toLowerCase())])];
    setToList(to);
    setGroupCc((p) => [...new Set([...p, ...(g.cc_emails || []).map((a) => a.toLowerCase())])].filter((a) => !to.includes(a)));
    setCcOpen(true);
    toast("✉ " + t("grpApplied", g.name));
  };
  /* what stays remembered for the customer's future cases: skip-once chips
     stay in this list; only "stop for future cases" takes them out */
  const ccPinList = [...new Set([...pinnedKept, ...addCc])];
  const ccChipCount = (replyAll ? ccFinal.length : 0)
    + pinnedKept.filter((a) => !(replyAll && ccFinal.includes(a))).length
    + addCc.filter((a) => !(replyAll && ccFinal.includes(a)) && !pinnedKept.includes(a)).length
    + groupCcShown.length;
  const commitCcDraft = () => {
    const parts = String(ccDraft || "").split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!parts.length) { setCcDraft(null); return; }
    const good = parts.filter((a) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a));
    if (good.length < parts.length) { toast("✉ " + t("ccBadAddr")); return; }
    const toNow = (rcpt.to || tk?.email || "").toLowerCase();
    setAddCc((p) => [...new Set([...p, ...good.filter((a) => a !== toNow && !rcpt.pinned.includes(a))])]);
    setDropCc((p) => p.filter((a) => !good.includes(a)));   // re-typing a removed chip revives it
    setDropPin((p) => p.filter((a) => !good.includes(a)));
    setDropForever((p) => p.filter((a) => !good.includes(a)));
    setCcDraft("");
  };

  /* signature — resolved server-side so the preview matches what actually sends */
  const [sig, setSig] = useState("");
  const [noSig, setNoSig] = useState(false);
  const [showSig, setShowSig] = useState(false);
  // phones (2026-10-06): Reply-all / From / To / Cc / signature collapse to a
  // one-line summary so the composer is reachable without scrolling; "Edit"
  // expands the full controls. Desktop ignores this (CSS).
  const [metaOpen, setMetaOpen] = useState(false);
  const [sigHtmlPv, setSigHtmlPv] = useState("");   // the exact HTML the email carries — logo included
  useEffect(() => {
    setNoSig(false); setShowSig(false);
    const tkNow = tickets.find((x) => x.id === sel);
    if (!tkNow?.dbId || tkNow.channel !== "email") { setSig(""); setSigHtmlPv(""); return; }
    /* v31: the mailbox the agent actually picked — the sign-off has to match
       the address the customer will see in the From line. */
    const box = fromActive;
    let dead = false;
    fetch(`${FN_BASE}/email/signature?mailbox=${encodeURIComponent(box)}&agent=${encodeURIComponent(tv(me.n))}&agentKey=${encodeURIComponent((me.email || me.id || "").toLowerCase())}`)
      .then((r) => r.json())
      .then((d) => { if (!dead) { setSig(d.signature || ""); setSigHtmlPv(d.html || ""); } })
      .catch(() => {});
    return () => { dead = true; };
  }, [sel, fromActive]);

  const [preview, setPreview] = useState(null); // { url, name, kind: "img" | "pdf" }
  const openAtt = async (a) => {
    if (!a.path) return;
    const { data } = await supabase.storage.from(ATT_BUCKET).createSignedUrl(a.path, 3600);
    if (!data?.signedUrl) return;
    const isImg = /^image\//i.test(a.type || "") || /\.(png|jpe?g|gif|webp|bmp)$/i.test(a.name || "");
    const isPdf = /pdf/i.test(a.type || "") || /\.pdf$/i.test(a.name || "");
    const isVid = /^video\//i.test(a.type || "") || /\.(mp4|webm|mov|m4v)$/i.test(a.name || "");
    if (isImg || isPdf || isVid) setPreview({ url: data.signedUrl, name: a.name, kind: isImg ? "img" : isPdf ? "pdf" : "vid" });
    else window.open(data.signedUrl, "_blank"); // other file types → download
  };

  const [compose, setCompose] = useState(false);  // New message window
  const [escOpen, setEscOpen] = useState(false);  // escalate-to-brand modal

  // The brand directory, for the Brand picker on the case panel. Read straight
  // from the brands table so adding a brand there makes it selectable here -
  // no second list to keep in step. Offboarded brands stay out of the picker
  // but an old case tagged with one still shows it (see the panel).
  const [brandList, setBrandList] = useState([]);
  useEffect(() => {
    let dead = false;
    supabase.from("brands").select("id,name").eq("offboarded", false).order("name")
      .then(({ data }) => { if (!dead) setBrandList(data || []); });
    return () => { dead = true; };
  }, []);
  const [collide, setCollide] = useState(null);   // { name } — confirm before double-replying

  const send = (force) => {
    if ((!text.trim() && !files.length) || !tk) return;
    // someone else is mid-reply on this same case — make the agent confirm
    if (!force && !isNote && otherTyping) { setCollide({ name: otherTyping.agent_name || "—" }); return; }
    /* FIX (TK-E10515 Nestlé, TK-E10478 Mars — two cases in two days, Aug 2026):
       everything below is optimistic. The reply is pushed into the thread and
       "Reply sent" is toasted synchronously, and only then does a fire-and-
       forget branch try to deliver it. Each of those branches reports its own
       failure, but a case whose channel matches NO branch fell through the
       whole chain in silence: the agent saw their reply in the thread, saw the
       success toast, and closed the case — while nothing had been sent.

       Checked here, before the optimistic write, so there is nothing to undo.
       Notes never leave the building, and a seeded demo case (no dbId) is
       expected to go nowhere; both are legitimately exempt. */
    if (tk.dbId && !isNote && !["webchat", "tiktok_biz", "email", "amaze"].includes(tk.channel)) {
      toast(`REPLY NOT SENT — this case came in on "${tk.channel || "unknown"}", which the app has no way to send to · your draft was kept`, "error");
      return;
    }
    const msgText = text.trim() || "(attachment)";
    const at = Date.now();
    const canAttach = tk.dbId && tk.channel === "email" && !isNote;
    // index keeps same-named files apart — see the note on the compose path above
    const atts = canAttach ? files.map((f, i) => ({ name: f.name, path: `${tk.dbId}/out-${at}/${i + 1}-${safeAttName(f.name)}`, size: f.size, type: f.type || "" })) : [];
    const fileObjs = canAttach ? [...files] : [];
    setTickets((p) => p.map((x) => {
      if (x.id !== tk.id) return x;
      const msgs = [...x.messages, { from: isNote ? "note" : "agent", text: msgText, at, by: tv(me.n), ...(atts.length ? { att: atts } : {}) }];
      const first = !isNote && x.firstResponseMin == null ? Math.max(1, Math.round((at - x.createdAt) / MIN)) : x.firstResponseMin;
      return { ...x, messages: msgs, firstResponseMin: first, status: isNote ? x.status : "pending", owner: x.owner || me.id };
    }));
    // real case → deliver through the channel backend
    if (tk.dbId) {
      // replying claims an unassigned case — persist it, or the next poll
      // snaps it back to Unassigned. `.is(owner, null)` means if a colleague
      // claimed it a second earlier, their claim wins.
      if (!isNote && !tk.owner) {
        supabase.from("tickets").update({ owner: me.id }).eq("id", tk.dbId).is("owner", null).then(() => {});
      }
      if (isNote) {
        supabase.from("messages").insert({ ticket_id: tk.dbId, direction: "note", channel: tk.channel, author: tv(me.n), body: msgText }).then(() => {});
      } else if (tk.channel === "webchat") {
        // agent reply → messages table; the storefront widget picks it up on its next poll
        (async () => {
          const { error } = await supabase.from("messages").insert({ ticket_id: tk.dbId, direction: "out", channel: "webchat", author: tv(me.n), body: msgText });
          if (error) toast("💬 chat send failed — " + error.message);
          else supabase.from("tickets").update({ status: "pending" }).eq("id", tk.dbId).then(() => {});
        })();
      } else if (tk.channel === "amaze") {
        /* Amaze has no API, so nothing is delivered from here — this RECORDS
           what the agent said after they said it in the Amaze console. The row
           is a real outbound message because that is what it represents: a
           reply that reached the customer. It therefore also satisfies the
           no-reply check on Resolve, which is correct, and does rest on the
           agent having actually sent it — the one thing code cannot verify.
           The toast says so plainly rather than claiming "Reply sent". */
        (async () => {
          const { error } = await supabase.from("messages").insert({
            ticket_id: tk.dbId, direction: "out", channel: "amaze", author: tv(me.n), body: msgText,
          });
          if (error) {
            setText((cur) => cur ? cur : msgText);
            toast("AMAZE — could not record your reply: " + error.message + " · your draft was restored", "error");
          } else {
            supabase.from("tickets").update({ status: "pending" }).eq("id", tk.dbId).then(() => {});
          }
        })();
      } else if (tk.channel === "tiktok_biz") {
        /* One reply box, two TikTok surfaces. The server knows from the case
           whether this is a video comment or a DM and posts to the right
           endpoint — the agent never has to know or care. Same failure
           handling as email: a refused send puts the draft back rather than
           quietly swallowing what was typed. */
        (async () => {
          try {
            const r = await fetch(`${FN_BASE}/tiktok-crm/reply`, {
              method: "POST", headers: await crmAuthHeaders({ "Content-Type": "application/json" }),
              body: JSON.stringify({ ticketId: tk.dbId, body: msgText, agentName: tv(me.n) }),
            });
            if (!r.ok) {
              const j = await r.json().catch(() => ({}));
              let why = j.error || `error ${r.status}`;
              if (r.status === 428) why = "this brand's TikTok account is not connected — Service Desk → Settings → Connect TikTok";
              else if (j.detail?.message) why = j.detail.message;
              setText((cur) => cur ? cur : msgText);
              toast("TIKTOK REPLY NOT SENT — " + why + " · your draft was restored", "error");
            }
          } catch (e) {
            setText((cur) => cur ? cur : msgText);
            toast("TIKTOK REPLY NOT SENT — network error · your draft was restored", "error");
          }
        })();
      } else if (tk.channel === "email") {
        (async () => {
          try {
            for (let i = 0; i < fileObjs.length; i++) {
              const up = await supabase.storage.from(ATT_BUCKET).upload(atts[i].path, fileObjs[i], { contentType: atts[i].type || "application/octet-stream", upsert: true });
              if (up.error) { toast("✉ attachment upload failed: " + atts[i].name); return; }
            }
            const { data: s } = await supabase.auth.getSession();
            const r = await fetch(`${FN_BASE}/email/send`, {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${s?.session?.access_token ?? ""}` },
              body: JSON.stringify({ ticketId: tk.dbId, body: msgText, fromAddress: fromActive, fromName: EMAIL_FROM_NAME, agentName: tv(me.n), agentKey: (me.email || me.id || "").toLowerCase(), attachments: atts, replyAll: replyAll && !rcpt.to, cc: ccOutgoing, pinCc: ccPinList, noSignature: noSig, ...(toChanged ? { to: toActive } : {}) }),
            });
            /* FIX (silent lost emails): the reply box is cleared and "Message
               sent" toasted optimistically BEFORE this async send finishes.
               When SendGrid rejects (502), the follow-up error toast was easy
               to miss and the typed reply was already wiped — the email
               simply "disappeared". Now a failed send restores the draft
               into the reply box (unless the agent already typed something
               new) and shows a long, explicit error with SendGrid's reason. */
            if (!r.ok) {
              const j = await r.json().catch(() => ({}));
              /* SendGrid returns its reason as JSON inside `detail`, e.g.
                 {"errors":[{"message":"You have exceeded your messaging limits"}]}
                 — pull the human sentence out instead of showing raw JSON. */
              let why = j.detail || j.error || `error ${r.status}`;
              try { const d = JSON.parse(j.detail); if (d?.errors?.[0]?.message) why = d.errors[0].message; } catch { /* keep raw */ }
              // the daily send quota is the one an agent can act on, so name it plainly
              if (/messaging limits|maximum credits|rate limit/i.test(why)) {
                why = "daily email limit reached (each Cc counts as one email) — tell your admin to raise the SendGrid plan, or send again tomorrow";
              }
              setText((cur) => cur ? cur : msgText);
              toast("✉ EMAIL NOT SENT — " + why + " · your draft was restored", "error");
            }
            else {
              setRcpt((p) => ({ ...p, pinned: ccPinList })); setAddCc([]); setDropPin([]); setDropForever([]); // manual chips are now saved; skip-once was for that reply
              /* Same silence as the compose window had: the server reports what
                 it removed and nobody was listening. */
              const j = await r.json().catch(() => ({}));
              if (j.ccDroppedCrmUsers > 0) toast(t("ccDropped", String(j.ccDroppedCrmUsers)), "error");
              if (Array.isArray(j.att_errors) && j.att_errors.length) toast(t("attDropped", String(j.att_errors.length)), "error");
            }
          } catch (e) {
            setText((cur) => cur ? cur : msgText);
            toast("✉ EMAIL NOT SENT — network error · your draft was restored", "error");
          }
        })();
      }
    }
    setText(""); setIsNote(false); setFiles([]);
    // "Reply sent to the customer" would be a lie on a manual-logging channel:
    // nothing left the building, the reply was written down.
    toast(isNote ? t("noteSaved")
      : (tk.dbId && tk.channel === "amaze") ? t("amazeLogged")
      : t("msgSent"));
  };
  const patch = (p, msg) => {
    setTickets((q2) => q2.map((x) => x.id === tk.id ? { ...x, ...p } : x)); toast(msg);
    if (tk?.dbId) {
      const upd = {};
      if (p.status) { upd.status = p.status;
        if (p.status === "resolved") upd.resolved_at = new Date().toISOString();
        if (p.status === "closed") upd.closed_at = new Date().toISOString(); }
      if ("owner" in p) upd.owner = p.owner;
      if (p.priority) upd.priority = p.priority;
      if ("catKey" in p) upd.category = p.catKey || null;   // was never persisted — type reset on every refresh
      if ("order" in p) upd.order_ref = p.order || null;
      if ("brand" in p) upd.brand = p.brand || null;
      // brand_id is what the SLA contract was snapshotted from. Re-tagging the
      // brand points the case at the right one for reporting; it deliberately
      // does NOT rewrite this case's already-running clock.
      if ("brandId" in p) upd.brand_id = p.brandId || null;
      if ("platform" in p) upd.platform = p.platform || null;
      if (Object.keys(upd).length) supabase.from("tickets").update(upd).eq("id", tk.dbId).then(() => {});
    }
  };

  return (
    <div className="card overflow-hidden flex svc-inbox" data-has-case={tk ? "1" : "0"} style={{ height: "calc(100vh - 132px)" }}>
      <div className="flex-none flex flex-col border-r svc-inbox-list" style={{ width: 308, borderColor: "var(--line)" }}>
        <div className="p-3 border-b" style={{ borderColor: "var(--line)" }}>
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--muted)" }} />
            <input className="fld" style={{ padding: "8px 12px 8px 32px", fontSize: 13 }} placeholder={t("searchInbox")} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <button className="btn btn-p w-full justify-center mt-2" style={{ padding: "7px 12px", fontSize: 13 }} onClick={() => setCompose(true)}>
            <Mail size={14} />{t("nmNew")}
          </button>
          <p className="text-[11.5px] mt-2" style={{ color: "var(--muted)" }}>{t("inboxCount", list.length)}</p>
        </div>
        <div className="flex-1 overflow-auto scroll">
          {list.length === 0 && <Empty icon={CheckCircle2} title={t("inboxEmpty")} sub={t("inboxEmptySub")} />}
          {list.map((x) => {
            // a case can exist without messages (outbound send failed mid-create,
            // or realtime delivered the ticket before its first message row) —
            // fall back to the subject instead of crashing the whole inbox
            const s = sla(x); const last = x.messages[x.messages.length - 1] || { from: "customer", text: subjectOf(x) || "" };
            return (
              <button key={x.id} className={`conv ${sel === x.id ? "on" : ""}`} onClick={() => setSel(x.id)}>
                <div className="flex items-center gap-2 mb-1">
                  <ChanChip k={x.channel} />
                  {x.emailTo && <span className="text-[10.5px] truncate" style={{ color: "var(--muted)", maxWidth: 140 }} title={`Sent to ${x.emailTo}`}>→ {x.emailTo}</span>}
                  <span className="ml-auto text-[10.5px]" style={{ color: SLA_C[s.state], fontWeight: 600 }}>{s.label}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="font-semibold text-[13px] truncate">{tv(x.customer)}</div>
                  {unread[x.id] > 0 && <span className="ml-auto flex-none rounded-full text-[10px] font-bold grid place-items-center" style={{ minWidth: 17, height: 17, padding: "0 5px", background: "var(--amber)", color: "#0F172A" }}>{unread[x.id]}</span>}
                </div>
                <div className="text-[12px] truncate mt-0.5" style={{ color: "var(--muted)", fontWeight: unread[x.id] ? 700 : 400 }}>
                  {last.from === "customer" ? "" : t("youPrefix")}{trimQuoted(tv(last.text)).visible.replace(/\s+/g, " ")}
                </div>
                <div className="flex items-center gap-1.5 mt-1.5">
                  <span className="dot" style={{ background: PRI[x.priority].c }} />
                  <span className="text-[10.5px]" style={{ color: "var(--muted)" }}>{x.id} · {ago(x.createdAt)}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {!tk ? <div className="flex-1"><Empty icon={Inbox} title={t("pickCase")} sub={t("pickCaseSub")} /></div> : (
        <>
          <div className="flex-1 min-w-0 flex flex-col svc-inbox-thread" style={{ background: "#F8F6FB" }}>
            <div className="px-5 py-3 bg-white border-b flex items-center gap-3 svc-inbox-head" style={{ borderColor: "var(--line)" }}>
              {/* phone only (CSS): back to the case list */}
              <button className="svc-inbox-back" onClick={() => setSel(null)} aria-label="Back to inbox" title="Back to inbox"><ChevronLeft size={18} /></button>
              <div className="min-w-0">
                <div className="font-bold text-[14.5px] truncate">{subjectOf(tk)}</div>
                <div className="text-[11.5px]" style={{ color: "var(--muted)" }}>{tk.id} · {tv(tk.customer)} · {t("receivedAgo", ago(tk.createdAt))}{tk.emailTo ? <> · <span title="Mailbox this email was sent to">✉ {tk.emailTo}</span></> : null}</div>
              </div>
              <div className="ml-auto flex items-center gap-2">
                <SlaChip t={tk} />
                <select className="fld" style={{ width: 166, padding: "6px 10px", fontSize: 12.5 }} value={tk.status}
                        onChange={(e) => patch({ status: e.target.value }, t("statusTo", tv(ST[e.target.value].n)))}>
                  {ST_KEYS.map((k) => <option key={k} value={k}>{tv(ST[k].n)}</option>)}
                </select>
              </div>
            </div>

            <div className="flex-1 overflow-auto scroll p-5 space-y-3">
              {/* Show every distinct file ONCE per case. Replying quotes the
                  previous mail, so its inline images ride along on each
                  follow-up — without this the agent scrolls past the same
                  picture again and again. Keyed on path, else name+size, so it
                  also covers older records saved before the server-side hash
                  check existed. First appearance wins. */}
              {(() => { const shownAtt = new Set();
              return tk.messages.map((m, i) => (
                <div key={i} className={`flex ${m.from === "agent" ? "justify-end" : ["note", "call"].includes(m.from) ? "justify-center" : "justify-start"}`}>
                  <div>
                    <div className={`bub ${m.from === "agent" ? "bub-a" : m.from === "note" ? "bub-n" : m.from === "call" ? "bub-call" : "bub-c"}`}>
                      {m.from === "note" && <div className="flex items-center gap-1.5 text-[11px] font-bold mb-1"><StickyNote size={11} />{t("noteBanner")}</div>}
                      {m.from === "call" && <div className="flex items-center gap-1.5 text-[11px] font-bold mb-1"><PhoneCall size={11} />{t("navCalls")}</div>}
                      <MsgBody text={tv(m.text)} />
                      {(() => {
                        const uniq = (m.att || []).filter((a) => {
                          if (!a) return false;
                          const k = a.path || `${a.name}:${a.size}`;
                          const c = a.name != null && a.size != null ? `${a.name}:${a.size}` : k;
                          if (shownAtt.has(k) || shownAtt.has(c)) return false;
                          shownAtt.add(k); shownAtt.add(c); return true;
                        });
                        return uniq.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 mt-2">
                            {uniq.map((a, j) => <AttThumb key={a.path || j} a={a} onOpen={() => openAtt(a)} />)}
                          </div>
                        );
                      })()}
                    </div>
                    <div className="text-[10.5px] mt-1 px-1" style={{ color: "var(--muted)", textAlign: m.from === "agent" ? "right" : "left" }}>
                      {m.from === "customer" ? tv(tk.customer) : m.by || t("supportTeam")} · <span title={new Date(m.at).toLocaleString(locale())}>{dayTime(m.at)}</span>
                    </div>
                  </div>
                </div>
              )); })()}
              <div ref={endRef} />
            </div>

            <CollisionBar others={others} />

            {/* reply-all: everyone already on this email thread */}
            {tk.channel === "email" && tk.dbId && !isNote && (
              <div className={`px-4 pt-2.5 pb-0.5 border-t svc-reply-meta ${metaOpen ? "open" : ""}`} style={{ borderColor: "var(--line)" }}>
                {/* phone-only summary of the block below (CSS shows one or the other) */}
                <div className="svc-reply-summary text-[11.5px]" style={{ color: "var(--muted)" }}>
                  <span className="truncate" style={{ minWidth: 0, flex: 1 }}>
                    <b style={{ color: toActive.length ? "var(--blue)" : "var(--red)" }}>
                      {toActive.length ? toActive[0] : t("toNone")}
                    </b>
                    {toActive.length > 1 && <> +{toActive.length - 1}</>}
                    {(() => { const n = (replyAll ? ccFinal.length : 0) + pinnedKept.filter((a) => !(replyAll && ccFinal.includes(a))).length + addCc.filter((a) => !(replyAll && ccFinal.includes(a)) && !pinnedKept.includes(a)).length + groupCcShown.length;
                              return n > 0 ? <> · Cc {n}</> : null; })()}
                    <> · {fromActive.split("@")[0]}</>
                    {sig && !noSig && <> · ✓ {t("sigWillAdd").split(" ")[0]}</>}
                  </span>
                  <button onClick={() => setMetaOpen((v) => !v)} className="font-semibold flex-none" style={{ color: "var(--blue)" }}>
                    {metaOpen ? "▴" : "Edit"}
                  </button>
                </div>
                <div className="flex items-center gap-2 flex-wrap text-[11.5px] svc-reply-full">
                  <label className="flex items-center gap-1.5 font-semibold cursor-pointer select-none"
                         style={{ color: replyAll ? "var(--blue)" : "var(--muted)" }}>
                    <input type="checkbox" checked={replyAll} onChange={(e) => setReplyAll(e.target.checked)} style={{ accentColor: "var(--blue)" }} />
                    {t("replyAllOn")}
                  </label>
                  <span style={{ color: "var(--muted)" }}>{t("replyFrom")}:</span>
                  <select value={fromActive} onChange={(e) => setFromBox(e.target.value)}
                          title={t("replyFromHint")}
                          style={{ fontSize: 11.5, fontWeight: 600, color: "var(--blue)", background: "var(--sky)",
                                   border: "1px solid transparent", borderRadius: 999, padding: "2px 8px", cursor: "pointer" }}>
                    {[...new Set([fromActive, ...OUTBOUND_MAILBOXES])].map((b) => (
                      <option key={b} value={b}>{b}</option>
                    ))}
                  </select>
                  {fromBox && fromBox !== fromAuto && (
                    <button onClick={() => setFromBox(null)} style={{ color: "var(--muted)", textDecoration: "underline" }}>
                      {t("toReset")}
                    </button>
                  )}
                  <GroupPicker groups={groups} lang={LANG.cur} onPick={applyGroup} brandHint={tk.brand} />
                  <span style={{ color: "var(--muted)" }}>{t("replyAllTo")}:</span>
                  {toActive.map((a) => (
                    <span key={a} className="pill" style={{ background: "var(--sky)", color: "var(--blue)" }}>
                      {a}
                      {/* removable down to none — clearing the wrong address before
                          typing the right one is the whole point. Send is blocked
                          while the list is empty, so an empty To cannot go out. */}
                      <button onClick={() => setToList(toActive.filter((x) => x !== a))}
                              title={t("toRemove")} style={{ marginLeft: 5, opacity: .65 }}>&times;</button>
                    </span>
                  ))}
                  {toActive.length === 0 && <span style={{ color: "var(--red)" }}>{t("toNone")}</span>}
                  {/* whoever actually wrote last — on a thread we opened, this is
                      the only place the real correspondent can be picked up */}
                  {(rcpt.senders || []).filter((a) => !toActive.includes(a)).slice(0, 3).map((a) => (
                    <button key={a} className="pill" onClick={() => setToList([...toActive, a])}
                            title={t("toSuggestHint")}
                            style={{ background: "var(--amber-bg)", color: "var(--amber)", cursor: "pointer", fontWeight: 600 }}>
                      + {a}
                    </button>
                  ))}
                  {toDraft === null ? (
                    <button onClick={() => setToDraft("")} title={t("toAddHint")}
                            style={{ color: "var(--muted)", fontWeight: 700, padding: "0 4px" }}>+</button>
                  ) : (
                    <input autoFocus className="fld" style={{ width: 210, height: 26, fontSize: 11.5, padding: "0 8px" }}
                           placeholder={t("toAddPh")} value={toDraft}
                           onChange={(e) => setToDraft(e.target.value)}
                           onBlur={commitToDraft}
                           onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitToDraft(); } if (e.key === "Escape") setToDraft(null); }} />
                  )}
                  {toChanged && (
                    <button onClick={() => setToList(null)} style={{ color: "var(--muted)", textDecoration: "underline" }}>
                      {t("toReset")}
                    </button>
                  )}
                  {replyAll && ccFinal.length === 0 && pinnedKept.length === 0 && addCc.length === 0 && groupCcShown.length === 0 && (
                    <span style={{ color: "var(--muted)" }}>· {t("replyAllNone")}</span>
                  )}
                  {((replyAll && ccFinal.length > 0) || pinnedKept.length > 0 || addCc.length > 0 || groupCcShown.length > 0) && (
                    <span style={{ color: "var(--muted)" }}>{t("replyAllCc")}:</span>
                  )}
                  {/* big Nestlé threads carry 15+ Cc — collapsed to a count by
                      default, click to manage individual chips */}
                  {!ccOpen && ccChipCount > 3 && (
                    <button className="pill" onClick={() => setCcOpen(true)}
                            style={{ background: "var(--slate-bg)", color: "var(--ink)", cursor: "pointer", fontWeight: 600 }}>
                      {t("ccCountN", ccChipCount)} ▾
                    </button>
                  )}
                  {(ccOpen || ccChipCount <= 3) && (<>
                  {replyAll && ccFinal.map((a) => (
                    <span key={a} className="pill" style={{ background: "var(--slate-bg)", color: "var(--ink)" }}>
                      {a}
                      <button onClick={() => setDropCc((p) => [...p, a])} style={{ display: "flex", opacity: .55 }}><X size={10} /></button>
                    </span>
                  ))}
                  {/* Cc saved for this customer — ✕ skips this reply; skipped chips offer ↩ or stop-forever */}
                  {pinnedKept.filter((a) => !(replyAll && ccFinal.includes(a))).map((a) => (
                    dropPin.includes(a)
                      ? (
                        <span key={"pin-" + a} className="pill" title={t("ccSkipped")}
                              style={{ background: "var(--slate-bg)", color: "var(--muted)", textDecoration: "line-through" }}>
                          {a}
                          <button onClick={() => setDropPin((p) => p.filter((x) => x !== a))} title={t("ccRestore")}
                                  style={{ display: "flex", fontWeight: 700, textDecoration: "none" }}>↩</button>
                          <button onClick={() => { setDropForever((p) => [...p, a]); setDropPin((p) => p.filter((x) => x !== a)); }} title={t("ccForever")}
                                  style={{ display: "flex", color: "var(--red)", opacity: .8 }}><X size={10} /></button>
                        </span>
                      )
                      : (
                        <span key={"pin-" + a} className="pill" title={t("ccPinned")} style={{ background: "var(--sky)", color: "var(--blue)" }}>
                          {a}
                          <button onClick={() => setDropPin((p) => [...p, a])} style={{ display: "flex", opacity: .55 }}><X size={10} /></button>
                        </span>
                      )
                  ))}
                  {/* manually added Cc — sent even when reply-all is off, saved for future cases on send */}
                  {addCc.filter((a) => !(replyAll && ccFinal.includes(a)) && !pinnedKept.includes(a)).map((a) => (
                    <span key={a} className="pill" title={t("ccPinned")} style={{ background: "var(--sky)", color: "var(--blue)" }}>
                      {a}
                      <button onClick={() => setAddCc((p) => p.filter((x) => x !== a))} style={{ display: "flex", opacity: .55 }}><X size={10} /></button>
                    </span>
                  ))}
                  {/* Cc from a brand group — sent, not saved to the customer */}
                  {groupCcShown.map((a) => (
                    <span key={"grp-" + a} className="pill" title={t("grpCc")} style={{ background: "var(--violet-bg)", color: "var(--violet)" }}>
                      {a}
                      <button onClick={() => setGroupCc((p) => p.filter((x) => x !== a))} style={{ display: "flex", opacity: .55 }}><X size={10} /></button>
                    </span>
                  ))}
                  {ccOpen && ccChipCount > 3 && (
                    <button className="font-semibold" style={{ color: "var(--muted)" }} onClick={() => setCcOpen(false)}>{t("ccHideBtn")} ▴</button>
                  )}
                  </>)}
                  {ccDraft == null ? (
                    <button onClick={() => setCcDraft("")} className="font-semibold" style={{ color: "var(--blue)" }}>
                      {t("ccAddBtn")}
                    </button>
                  ) : (
                    <input autoFocus value={ccDraft} placeholder={t("ccAddPh")}
                           onChange={(e) => setCcDraft(e.target.value)}
                           onKeyDown={(e) => {
                             if (e.key === "Enter") { e.preventDefault(); commitCcDraft(); }
                             if (e.key === "Escape") setCcDraft(null);
                           }}
                           onBlur={() => { if (String(ccDraft).trim()) commitCcDraft(); else setCcDraft(null); }}
                           className="px-2 py-0.5 rounded-md border outline-none"
                           style={{ borderColor: "var(--line)", fontSize: 11.5, width: 210, background: "#fff" }} />
                  )}
                </div>

                {/* signature — what the customer will actually see at the bottom */}
                {sig && (
                  <div className="mt-1.5 text-[11.5px] svc-reply-full">
                    <div className="flex items-center gap-2 flex-wrap">
                      <label className="flex items-center gap-1.5 cursor-pointer select-none" style={{ color: "var(--muted)" }}>
                        <input type="checkbox" checked={!noSig} onChange={(e) => setNoSig(!e.target.checked)} style={{ accentColor: "var(--blue)" }} />
                        {noSig ? t("sigSkip") : t("sigWillAdd")}
                      </label>
                      {!noSig && (
                        <button onClick={() => setShowSig((v) => !v)} className="font-semibold" style={{ color: "var(--blue)" }}>
                          {showSig ? t("sigHide") : t("sigShow")}
                        </button>
                      )}
                    </div>
                    {showSig && !noSig && (
                      sigHtmlPv
                        // exact render of what the customer receives — logo, divider, links
                        ? <div className="mt-1.5 px-3 py-2 rounded-lg" style={{ background: "#fff", border: "1px solid var(--line)", overflowX: "auto" }}
                               dangerouslySetInnerHTML={{ __html: sigHtmlPv }} />
                        : <pre className="mt-1.5 px-3 py-2 rounded-lg whitespace-pre-wrap"
                               style={{ background: "var(--slate-bg)", color: "var(--muted)", fontFamily: "inherit", fontSize: 11.5 }}>{sig}</pre>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="border-t p-3" style={{ borderColor: isNote ? "#EAD9A6" : "var(--line)", background: isNote ? "var(--amber-bg)" : "#fff", transition: "background .15s" }}>
              {showCanned && (
                <div className="card mb-2 overflow-hidden">
                  <div className="px-3 py-2 border-b flex items-center justify-between" style={{ borderColor: "var(--line)" }}>
                    <b className="text-[12.5px]">{t("cannedBtn")}</b>
                    <button onClick={() => setShowCanned(false)} className="p-1"><X size={14} /></button>
                  </div>
                  <div className="max-h-44 overflow-auto scroll">
                    {canned.map((c) => (
                      <button key={c.id} onClick={() => { setText((p) => (p ? p + "\n" : "") + tv(c.body)); setShowCanned(false); }}
                              className="w-full text-left px-3 py-2.5 border-b hover:bg-slate-50" style={{ borderColor: "#E2E8F0" }}>
                        <b className="text-[12.5px]">{tv(c.title)}</b>
                        <p className="text-[11.5px] mt-0.5 truncate" style={{ color: "var(--muted)" }}>{tv(c.body).replace(/\n/g, " ")}</p>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex gap-1.5 mb-2 svc-compose-tools">
                <button className="btn btn-g" style={{ padding: "5px 11px", fontSize: 12.5 }} onClick={() => setShowCanned(!showCanned)}><Zap size={13} />{t("cannedBtn")}</button>
                <button className="btn btn-g" style={{ padding: "5px 11px", fontSize: 12.5, borderColor: isNote ? "var(--amber)" : "var(--line)", background: isNote ? "var(--amber-bg)" : "#fff", color: isNote ? "var(--amber)" : "var(--ink)" }}
                        onClick={() => setIsNote(!isNote)}><StickyNote size={13} />{isNote ? t("noteBtnOn") : t("noteBtn")}</button>
                <input ref={fileRef} type="file" multiple style={{ display: "none" }} onChange={(e) => {
                  const picked = Array.from(e.target.files || []);
                  const ok = picked.filter((f) => f.size <= 10 * 1024 * 1024);
                  if (ok.length < picked.length) toast("✉ " + t("attTooBig"), "error");
                  setFiles((p) => [...p, ...ok].slice(0, 10)); e.target.value = "";
                }} />
                <button className="btn btn-g" style={{ padding: "5px 11px", fontSize: 12.5 }} onClick={() => { if (tk?.dbId && tk.channel === "email" && !isNote) fileRef.current?.click(); else toast(t("attachOff"), "error"); }}><Paperclip size={13} />{files.length > 0 && <span className="ml-1 font-bold">{files.length}</span>}</button>
              </div>
              {files.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {files.map((f, i) => (
                    <span key={i} className="flex items-center gap-1.5 text-[11.5px] px-2 py-1 rounded-lg" style={{ background: "var(--sky)", color: "var(--blue)", fontWeight: 600 }}>
                      <Paperclip size={10} />{f.name} <span style={{ opacity: .6 }}>({Math.max(1, Math.round(f.size / 1024))} KB)</span>
                      <button onClick={() => setFiles((p) => p.filter((_, j) => j !== i))} style={{ display: "flex" }}><X size={11} /></button>
                    </span>
                  ))}
                </div>
              )}
              <textarea className="fld" rows={3} value={text} onChange={(e) => setText(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(); }}
                        onPaste={(e) => {
                          const imgs = pastedImages(e); if (!imgs.length) return;
                          e.preventDefault();
                          if (!(tk?.dbId && tk.channel === "email" && !isNote)) { toast(t("attachOff"), "error"); return; }
                          const ok = imgs.filter((x) => x.size <= 10 * 1024 * 1024);
                          if (ok.length < imgs.length) toast("✉ " + t("attTooBig"), "error");
                          setFiles((p) => [...p, ...ok].slice(0, 10));
                          toast("🖼 " + ok.length + (ok.length === 1 ? " image" : " images") + " attached");
                        }}
                        placeholder={isNote ? t("notePh") : t("replyPh", tv(tk.customer), tv(CH[tk.channel].n))}
                        style={{ background: isNote ? "#FFFBF2" : "#fff" }} />
              <div className="flex items-center gap-2 mt-2">
                <span className="text-[11.5px] svc-hint" style={{ color: "var(--muted)" }}>{t("ctrlEnter")}</span>
                <button className="btn btn-p ml-auto"
                        title={noRecipient ? t("toNone") : undefined}
                        disabled={(!text.trim() && !files.length) || noRecipient} onClick={send}>
                  {isNote ? <><StickyNote size={15} />{t("saveNote")}</> : <><Send size={15} />{t("sendBtn")}</>}
                </button>
              </div>
            </div>
          </div>

          <div className="flex-none border-l overflow-auto scroll svc-inbox-side" style={{ width: 288, borderColor: "var(--line)", background: "#fff" }}>
            <div className="p-4 border-b text-center" style={{ borderColor: "var(--line)" }}>
              <div className="rounded-full grid place-items-center mx-auto text-white font-bold text-[19px]" style={{ width: 54, height: 54, background: "var(--navy)" }}>{tv(tk.customer).charAt(0)}</div>
              <div className="font-bold text-[14.5px] mt-2">{tv(tk.customer)}</div>
              <div className="text-[12px]" style={{ color: "var(--muted)" }}>{tk.phone}</div>
              <div className="flex gap-1.5 justify-center mt-3">
                <button className="btn btn-d" style={{ padding: "6px 12px" }}
                        onClick={() => startCall({ dir: "out", phone: tk.phone, customer: tk.customer, ticketId: tk.id })}><Phone size={13} />{t("callBack")}</button>
                <button className="btn btn-g" style={{ padding: "6px 12px" }} onClick={() => { navigator.clipboard?.writeText(tk.phone); toast(t("copied")); }}><Copy size={13} /></button>
              </div>
            </div>

            <div className="p-4 border-b space-y-2.5" style={{ borderColor: "var(--line)" }}>
              <div className="flex items-center justify-between"><span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("fBrand")}</span>
                {/* Values are brand NAMES, because that is what tickets.brand holds
                    and what the brands group their reports by. brand_id is set too
                    when the name matches a row in the directory. A case already
                    tagged with something outside the directory (an offboarded brand,
                    or an inbox default like "CREA") keeps showing it instead of
                    going blank. */}
                <select className="fld" style={{ width: 160, padding: "4px 8px", fontSize: 12 }} value={tk.brand || ""}
                        onChange={(e) => {
                          const name = e.target.value || null;
                          const hit = brandList.find((b) => b.name === name);
                          patch({ brand: name, brandId: hit ? hit.id : tk.brandId || null }, t("brandSaved"));
                        }}>
                  <option value="">&mdash;</option>
                  {tk.brand && !brandList.some((b) => b.name === tk.brand) && <option value={tk.brand}>{tk.brand}</option>}
                  {brandList.map((b) => <option key={b.id} value={b.name}>{b.name}</option>)}
                </select></div>
              <div className="flex items-center justify-between"><span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("fPlatform")}</span>
                <select className="fld" style={{ width: 160, padding: "4px 8px", fontSize: 12 }} value={tk.platform || ""}
                        onChange={(e) => patch({ platform: e.target.value || null }, t("platformSaved"))}>
                  <option value="">&mdash;</option>
                  {tk.platform && !PLATFORMS.includes(tk.platform) && <option value={tk.platform}>{tk.platform}</option>}
                  {PLATFORMS.map((k) => <option key={k} value={k}>{k}</option>)}
                </select></div>
              <div className="flex items-center justify-between"><span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("fOrder")}</span>
                {/* editable — email cases arrive without one, the agent types it in */}
                <input className="fld" style={{ width: 160, padding: "4px 8px", fontSize: 12 }} defaultValue={tk.order || ""} key={tk.id + (tk.order || "")}
                       placeholder="—"
                       onBlur={(e) => { const v = e.target.value.trim(); if (v !== (tk.order || "")) patch({ order: v || null }, t("orderSaved")); }}
                       onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} /></div>
              <div className="flex items-center justify-between"><span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("fCat")}</span>
                {/* catKeyOf maps a retired key onto its replacement, so a case
                    tagged before the taxonomy changed still shows the right
                    option instead of an empty select */}
                <select className="fld" style={{ width: 160, padding: "4px 8px", fontSize: 12 }} value={catKeyOf(tk.catKey) || ""}
                        onChange={(e) => patch({ catKey: e.target.value || null }, t("catSaved"))}>
                  {!tk.catKey && <option value="">—</option>}
                  {!CAT_KEYS.includes(catKeyOf(tk.catKey)) && tk.catKey && (
                    <option value={catKeyOf(tk.catKey)}>{catLabel(tk.catKey)}</option>
                  )}
                  {CAT_KEYS.map((k) => <option key={k} value={k}>{tv(CAT[k])}</option>)}
                </select></div>
              <div className="flex items-center justify-between"><span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("cPriority")}</span>
                <select className="fld" style={{ width: 112, padding: "4px 8px", fontSize: 12 }} value={tk.priority} onChange={(e) => patch({ priority: e.target.value }, t("priSaved"))}>
                  {PRI_KEYS.map((k) => <option key={k} value={k}>{tv(PRI[k].n)}</option>)}
                </select></div>
              <div className="flex items-center justify-between"><span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("cOwner")}</span>
                <select className="fld" style={{ width: 132, padding: "4px 8px", fontSize: 12 }} value={tk.owner || ""} onChange={(e) => patch({ owner: e.target.value || null }, t("ownerSaved"))}>
                  <option value="">{t("unassigned")}</option>{AGENTS.map((a) => <option key={a.id} value={a.id}>{tv(a.n)}</option>)}
                </select></div>
              <div className="flex items-center justify-between"><span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("firstReplyIn")}</span><b className="text-[12.5px]">{dur(tk.frtElapsedMin ?? tk.firstResponseMin)}</b></div>
            </div>

            {/* ── the contract this case is being measured against ── */}
            {tk.slaTargetMin != null && (
              <div className="p-4 border-b" style={{ borderColor: "var(--line)" }}>
                <p className="lbl">{t("slaContract")}</p>
                <div className="space-y-1.5 mt-1">
                  <div className="flex items-center justify-between"><span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("slaTargetLbl")}</span><b className="text-[12.5px]">{dur(tk.slaTargetMin)}</b></div>
                  {tk.slaResTargetHrs != null && (
                    <div className="flex items-center justify-between"><span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("slaResTargetLbl")}</span><b className="text-[12.5px]">{dur(tk.slaResTargetHrs * 60)}</b></div>
                  )}
                  <div className="flex items-center justify-between"><span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("slaWindowLbl")}</span>
                    <b className="text-[12.5px]">{tk.slaHoursStart ? `${String(tk.slaHoursStart).slice(0, 5)} – ${String(tk.slaHoursEnd).slice(0, 5)}` : t("slaAlwaysOn")}</b></div>
                  {tk.resElapsedMin != null && (
                    <div className="flex items-center justify-between"><span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("slaResUsed")}</span>
                      <b className="text-[12.5px]" style={{ color: (tk.resPct ?? 0) >= 100 ? "var(--red)" : (tk.resPct ?? 0) >= 75 ? "var(--amber)" : undefined }}>{dur(tk.resElapsedMin)}{tk.resPct != null ? ` · ${Math.round(tk.resPct)}%` : ""}</b></div>
                  )}
                  {tk.slaPausedMin > 0 && (
                    <div className="flex items-center justify-between"><span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("slaPausedLbl")}</span><b className="text-[12.5px]">{dur(tk.slaPausedMin)}</b></div>
                  )}
                </div>
                {!tk.brandId && <p className="text-[11px] mt-2" style={{ color: "var(--muted)" }}>{t("slaHouseDefault")}</p>}
              </div>
            )}

            <div className="p-4 border-b" style={{ borderColor: "var(--line)" }}>
              <p className="lbl">{t("custHistory")}</p>
              {tickets.filter((x) => tv(x.customer) === tv(tk.customer)).slice(0, 4).map((x) => (
                <button key={x.id} onClick={() => OPEN_ST.includes(x.status) && setSel(x.id)} className="w-full text-left py-2 border-b" style={{ borderColor: "#E2E8F0" }}>
                  <div className="flex items-center gap-1.5"><Chip map={ST} k={x.status} /><span className="ml-auto text-[10.5px]" style={{ color: "var(--muted)" }}>{ago(x.createdAt)}</span></div>
                  <p className="text-[12px] mt-1 truncate">{subjectOf(x)}</p>
                </button>
              ))}
            </div>

            <div className="p-4">
              <p className="lbl">{t("caseActions")}</p>
              <div className="space-y-1.5">
                <button className="btn btn-g w-full justify-start" onClick={() => setEscOpen(true)}><ArrowUpRight size={14} />{t("escalate")}</button>
                <button className="btn btn-g w-full justify-start" onClick={() => patch({ status: "pending" }, t("pendingSet"))}><Clock size={14} />{t("waitCust")}</button>
                {/* FIX (TK-E10515 Nestlé, TK-E10478 Mars — two cases in two days,
                    Aug 2026): both were resolved by an agent who believed a reply
                    had gone out, and in both the server never received a send
                    request at all. `send()` drops the reply into the thread and
                    toasts "Reply sent" synchronously, before — and regardless of
                    whether — delivery is attempted, so neither the thread nor the
                    toast is evidence that anything left the building.

                    So ask the database, not the screen. One outbound row is all
                    it takes; finding none means nothing was ever delivered on
                    this case and closing it as answered would bury that. A
                    failed lookup deliberately does NOT block the agent — only a
                    confirmed zero raises the question, and even then it is a
                    question, not a wall. */}
                <button className="btn btn-d w-full justify-start" onClick={async () => {
                  if (tk.dbId) {
                    const { data: outRows, error } = await supabase
                      .from("messages").select("id").eq("ticket_id", tk.dbId).eq("direction", "out").limit(1);
                    if (!error && !(outRows || []).length && !window.confirm(t("resolveNoReply"))) return;
                  }
                  patch({ status: "resolved", resolveMin: Math.round((Date.now() - tk.createdAt) / MIN) }, t("resolvedMsg"));
                }}><CheckCircle2 size={14} />{t("resolveClose")}</button>
                {me.role === "admin" && (
                  <button className="btn btn-g w-full justify-start" style={{ color: "var(--red)" }}
                    onClick={async () => {
                      if (!window.confirm(t("delConfirm", tk.id))) return;
                      if (tk.dbId) {
                        await supabase.from("messages").delete().eq("ticket_id", tk.dbId);
                        const { error } = await supabase.from("tickets").delete().eq("id", tk.dbId);
                        if (error) { toast("🗑 " + error.message); return; }
                      }
                      setTickets((p) => p.filter((x) => x.id !== tk.id));
                      setSel(null);
                      toast(t("delDone"));
                    }}><X size={14} />{t("delCase")}</button>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {compose && (
        <NewMessage me={me} toast={toast} onClose={() => setCompose(false)}
                    onSent={(x) => { setTickets((p) => [x, ...p]); setCompose(false); setSel(x.id); }} />
      )}

      {escOpen && tk && (
        <EscalateModal tk={tk} me={me} toast={toast} onClose={() => setEscOpen(false)}
                       onDone={(ref) => { setEscOpen(false); patch({ status: "escalated", priority: tk.priority === "critical" ? "critical" : "high" }, t("escRaised", ref)); }} />
      )}

      {/* ── collision confirm: two agents replying to the same case ── */}
      {collide && (
        <div className="ovl" onClick={() => setCollide(null)}>
          <div className="sheet p-6" style={{ maxWidth: 400 }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2.5 mb-2">
              <AlertTriangle size={19} style={{ color: "var(--red)" }} />
              <b className="text-[16px]">{t("colWarnTitle")}</b>
            </div>
            <p className="text-[13.5px]" style={{ color: "var(--muted)" }}>{t("colWarnBody", collide.name)}</p>
            <div className="flex gap-2 mt-5">
              <button className="btn btn-g flex-1 justify-center" onClick={() => setCollide(null)}>{t("cancel")}</button>
              <button className="btn flex-1 justify-center" style={{ background: "var(--red)", color: "#fff" }}
                      onClick={() => { setCollide(null); send(true); }}>{t("colSendAnyway")}</button>
            </div>
          </div>
        </div>
      )}

      {/* ── in-app attachment viewer (images + PDFs) ── */}
      {preview && (
        <div onClick={() => setPreview(null)}
             style={{ position: "fixed", inset: 0, zIndex: 90, background: "rgba(20,16,45,.78)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 24 }}>
          <div className="flex items-center gap-3 mb-3" onClick={(e) => e.stopPropagation()}>
            <span className="text-white text-[13px] font-semibold truncate" style={{ maxWidth: 480 }}>{preview.name}</span>
            <a href={preview.url} target="_blank" rel="noreferrer" className="btn btn-g" style={{ padding: "5px 12px", fontSize: 12 }}><Download size={13} />Download</a>
            <button className="btn btn-g" style={{ padding: "5px 12px", fontSize: 12 }} onClick={() => setPreview(null)}><X size={13} />Close</button>
          </div>
          {preview.kind === "img"
            ? <img src={preview.url} alt={preview.name} onClick={(e) => e.stopPropagation()} style={{ maxWidth: "92vw", maxHeight: "82vh", borderRadius: 12, boxShadow: "0 12px 40px rgba(0,0,0,.5)", background: "#fff" }} />
            : preview.kind === "vid"
            ? <video src={preview.url} controls autoPlay onClick={(e) => e.stopPropagation()} style={{ maxWidth: "92vw", maxHeight: "82vh", borderRadius: 12, boxShadow: "0 12px 40px rgba(0,0,0,.5)", background: "#000" }} />
            : <iframe title={preview.name} src={preview.url} onClick={(e) => e.stopPropagation()} style={{ width: "min(920px, 92vw)", height: "82vh", border: "none", borderRadius: 12, background: "#fff" }} />}
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════ CUSTOMERS ═══════════════════════ */

/* ═══════════════════════ ESCALATIONS ═══════════════════════ */

const ESC_SEV = {
  low:      { n: { en: "Low", th: "ต่ำ" },      c: "var(--muted)",  bg: "var(--slate-bg)", hrs: 72 },
  medium:   { n: { en: "Medium", th: "กลาง" },  c: "var(--blue)",   bg: "var(--sky)",      hrs: 48 },
  high:     { n: { en: "High", th: "สูง" },     c: "var(--amber)",  bg: "var(--amber-bg)", hrs: 24 },
  critical: { n: { en: "Critical", th: "วิกฤต" }, c: "var(--red)",  bg: "var(--red-bg)",   hrs: 8 },
};
const ESC_ST = {
  open:      { n: { en: "Awaiting brand", th: "รอแบรนด์" },   c: "var(--amber)", bg: "var(--amber-bg)" },
  responded: { n: { en: "Brand responded", th: "แบรนด์ตอบแล้ว" }, c: "var(--blue)", bg: "var(--sky)" },
  resolved:  { n: { en: "Resolved", th: "ปิดแล้ว" },          c: "var(--green)", bg: "var(--green-bg)" },
};

/* raise an escalation from the Inbox — writes the escalations row and flips
   the case to "escalated" so the SLA view treats it as waiting on the brand */
function EscalateModal({ tk, me, onDone, onClose, toast }) {
  const [sev, setSev] = useState("high");
  const [contact, setContact] = useState("");
  const [note, setNote] = useState("");
  const [contacts, setContacts] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!tk.brandId) return;
    let dead = false;
    supabase.from("brands").select("brand_pic_name, brand_pic_email, escalation_contacts").eq("id", tk.brandId).maybeSingle()
      .then(({ data }) => {
        if (dead || !data) return;
        const opts = [];
        if (data.brand_pic_email) opts.push(`${data.brand_pic_name || ""} <${data.brand_pic_email}>`.trim());
        (Array.isArray(data.escalation_contacts) ? data.escalation_contacts : []).forEach((c) => {
          const s = typeof c === "string" ? c : `${c.name || ""} <${c.email || ""}>`.trim();
          if (s && !opts.includes(s)) opts.push(s);
        });
        setContacts(opts);
        if (opts[0]) setContact(opts[0]);
      });
    return () => { dead = true; };
  }, [tk.brandId]);
  const raise = async () => {
    if (busy) return;
    setBusy(true);
    const ref = `ESC-${tk.dbId || tk.id}-${String(Date.now()).slice(-5)}`;
    const dueMs = Date.now() + ESC_SEV[sev].hrs * 3600 * 1000;
    const { error } = await supabase.from("escalations").insert({
      escalation_ref: ref,
      case_id: tk.dbId || null,
      brand_id: tk.brandId || null,
      severity: sev,
      raised_by_agent_id: (me.email || me.id || "").toLowerCase(),
      raised_to_contact: contact || null,
      raised_at: new Date().toISOString(),
      due_at: new Date(dueMs).toISOString(),
      status: "open",
      crea_comment: note || null,
    });
    setBusy(false);
    if (error) { toast("⇧ " + error.message); return; }
    onDone(ref);
  };
  return (
    <Modal title={t("escRaiseTitle")} sub={t("escRaiseSub")} onClose={onClose} w={520}>
      <p className="lbl mb-1.5">{t("escSeverity")}</p>
      <div className="flex gap-2 mb-4 flex-wrap">
        {Object.keys(ESC_SEV).map((k) => (
          <button key={k} onClick={() => setSev(k)} className="pill"
                  style={{ background: sev === k ? ESC_SEV[k].bg : "transparent", color: ESC_SEV[k].c,
                           border: `1.5px solid ${sev === k ? ESC_SEV[k].c : "var(--line)"}`, padding: "5px 12px", cursor: "pointer" }}>
            {tv(ESC_SEV[k].n)}
          </button>
        ))}
      </div>
      <p className="lbl mb-1.5">{t("escContact")}</p>
      {contacts.length > 0 ? (
        <select className="fld mb-4" value={contact} onChange={(e) => setContact(e.target.value)}>
          {contacts.map((c) => <option key={c} value={c}>{c}</option>)}
          <option value="">—</option>
        </select>
      ) : (
        <input className="fld mb-4" placeholder={t("escContactPh")} value={contact} onChange={(e) => setContact(e.target.value)} />
      )}
      <p className="lbl mb-1.5">{t("escNote")}</p>
      <textarea className="fld mb-3" rows={3} placeholder={t("escNotePh")} value={note} onChange={(e) => setNote(e.target.value)} />
      <p className="text-[12px] mb-4" style={{ color: "var(--muted)" }}>{t("escDueIn", dur(ESC_SEV[sev].hrs * 60))}</p>
      <div className="flex gap-2">
        <button className="btn btn-p" disabled={busy} onClick={raise}><ArrowUpRight size={14} />{t("escRaiseBtn")}</button>
        <button className="btn btn-g ml-auto" onClick={onClose}>✕</button>
      </div>
    </Modal>
  );
}

function EscalationsView({ tickets, open, toast }) {
  const [rows, setRows] = useState(null);
  const [brands, setBrands] = useState({});
  const [pick, setPick] = useState(null);   // escalation id being edited
  const [bump, setBump] = useState(0);      // reload counter
  useEffect(() => {
    let dead = false;
    Promise.all([
      supabase.from("escalations").select("*").order("raised_at", { ascending: false }).limit(200),
      supabase.from("brands").select("id,name"),
    ]).then(([e, b]) => {
      if (dead) return;
      setRows(e.data || []);
      setBrands(Object.fromEntries((b.data || []).map((x) => [x.id, x.name])));
    });
    return () => { dead = true; };
  }, [bump]);

  const list = rows || [];
  const openEsc = list.filter((e) => e.status === "open");
  const overdue = openEsc.filter((e) => e.due_at && new Date(e.due_at) < new Date());
  const responded = list.filter((e) => e.brand_response_hrs != null);
  const avgResp = responded.length ? (responded.reduce((s, e) => s + Number(e.brand_response_hrs), 0) / responded.length).toFixed(1) : null;
  const tkOf = (e) => tickets.find((x) => x.dbId === e.case_id);
  const cur = pick != null ? list.find((e) => e.id === pick) : null;

  const save = async (id, patch, msg) => {
    const { error } = await supabase.from("escalations").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) { toast("⇧ " + error.message); return; }
    toast("⇧ " + (msg || t("escSaved")));
    setBump((v) => v + 1);
  };
  const markResponded = (e) => {
    const hrs = Math.max(0.1, (Date.now() - new Date(e.raised_at).getTime()) / 3600000);
    save(e.id, { status: "responded", brand_responded_at: new Date().toISOString(), brand_response_hrs: Math.round(hrs * 10) / 10 });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(4, minmax(0,1fr))" }}>
        {[[t("escOpenN"), openEsc.length], [t("escAwaiting"), openEsc.length - overdue.length], [t("escOverdue"), overdue.length, overdue.length > 0 ? "var(--red)" : null], [t("escAvgResp"), avgResp != null ? `${avgResp} h` : "—"]].map(([l, v, c]) => (
          <div key={l} className="card p-3.5 text-center"><p className="text-[11.5px]" style={{ color: "var(--muted)" }}>{l}</p><p className="text-[21px] font-bold" style={c ? { color: c } : {}}>{v}</p></div>
        ))}
      </div>

      <div className="card overflow-hidden">
        {rows == null ? <div className="p-8 text-center" style={{ color: "var(--muted)" }}>…</div>
        : list.length === 0 ? <Empty icon={ArrowUpRight} title={t("escNone")} sub={t("escNoneSub")} />
        : (
          <table className="tbl">
            <thead><tr><th>{t("escCase")}</th><th>{t("escBrand")}</th><th>{t("escSeverity")}</th><th>{t("escRaisedBy")}</th><th>{t("escAge")}</th><th>{t("escDue")}</th><th>{t("cStatus")}</th><th></th></tr></thead>
            <tbody>
              {list.map((e) => {
                const tk = tkOf(e);
                const late = e.status === "open" && e.due_at && new Date(e.due_at) < new Date();
                return (
                  <tr key={e.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setPick(e.id)}>
                    <td>
                      <div className="font-semibold truncate" style={{ maxWidth: 260 }}>{tk ? subjectOf(tk) : `#${e.case_id ?? "—"}`}</div>
                      <div className="text-[11.5px]" style={{ color: "var(--muted)" }}>{e.escalation_ref}{tk ? ` · ${tv(tk.customer)}` : ""}</div>
                    </td>
                    <td>{brands[e.brand_id] || e.brand_id || "—"}</td>
                    <td><span className="pill" style={{ background: (ESC_SEV[e.severity] || {}).bg, color: (ESC_SEV[e.severity] || {}).c }}>{ESC_SEV[e.severity] ? tv(ESC_SEV[e.severity].n) : e.severity}</span></td>
                    <td className="text-[12px]" style={{ color: "var(--muted)" }}>{(e.raised_by_agent_id || "—").split("@")[0]}</td>
                    <td style={{ color: "var(--muted)" }}>{ago(new Date(e.raised_at).getTime())}</td>
                    <td style={{ color: late ? "var(--red)" : "var(--muted)", fontWeight: late ? 700 : 400 }}>
                      {e.status !== "open" ? (e.brand_response_hrs != null ? t("escRespondedIn", dur(Math.round(e.brand_response_hrs * 60))) : "—")
                        : e.due_at ? ago(new Date(e.due_at).getTime()) : "—"}
                    </td>
                    <td><Chip map={ESC_ST} k={e.status} /></td>
                    <td onClick={(ev) => ev.stopPropagation()}>
                      {tk && <button className="btn btn-g" style={{ padding: "6px 12px" }} onClick={() => open(tk)}>{t("openCase")}</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {cur && (
        <Modal title={cur.escalation_ref} sub={`${brands[cur.brand_id] || cur.brand_id || "—"} · ${tv((ESC_SEV[cur.severity] || { n: { en: cur.severity, th: cur.severity } }).n)} · ${cur.raised_to_contact || "—"}`} onClose={() => setPick(null)} w={640}>
        <EscalationEditor e={cur} onSave={save} onResponded={() => markResponded(cur)} />
        </Modal>
      )}
    </div>
  );
}

function EscalationEditor({ e, onSave, onResponded }) {
  const [f, setF] = useState({ resolution: e.resolution || "", root_cause: e.root_cause || "", preventive_action: e.preventive_action || "", compensation_value: e.compensation_value ?? "", brand_comment: e.brand_comment || "", crea_comment: e.crea_comment || "" });
  const set = (k) => (ev) => setF((p) => ({ ...p, [k]: ev.target.value }));
  const commit = (extra = {}, msg) => onSave(e.id, {
    resolution: f.resolution || null, root_cause: f.root_cause || null, preventive_action: f.preventive_action || null,
    compensation_value: f.compensation_value === "" ? null : Number(f.compensation_value),
    brand_comment: f.brand_comment || null, crea_comment: f.crea_comment || null, ...extra,
  }, msg);
  return (
    <div>
      <div className="flex items-center gap-2 mb-4 flex-wrap">
        <Chip map={ESC_ST} k={e.status} />
        {e.status === "open" && <button className="btn btn-g" style={{ padding: "6px 12px" }} onClick={onResponded}>{t("escMarkResp")}</button>}
        {e.status !== "resolved" && <button className="btn btn-p" style={{ padding: "6px 12px" }} onClick={() => commit({ status: "resolved" }, t("escStResolved"))}>{t("escMarkRes")}</button>}
        {e.status === "resolved" && <button className="btn btn-g" style={{ padding: "6px 12px" }} onClick={() => commit({ status: "open" }, t("escStOpen"))}>{t("escReopenBtn")}</button>}
      </div>
      {[[t("escResolution"), "resolution", t("escResolutionPh")], [t("escRootCause"), "root_cause", ""], [t("escPreventive"), "preventive_action", ""]].map(([l, k, ph]) => (
        <div key={k} className="mb-3">
          <p className="lbl mb-1">{l}</p>
          <textarea className="fld" rows={2} placeholder={ph} value={f[k]} onChange={set(k)} />
        </div>
      ))}
      <div className="grid grid-cols-2 gap-3 mb-3">
        <div><p className="lbl mb-1">{t("escComp")}</p><input className="fld" type="number" value={f.compensation_value} onChange={set("compensation_value")} /></div>
        <div><p className="lbl mb-1">{t("escBrandCmt")}</p><input className="fld" value={f.brand_comment} onChange={set("brand_comment")} /></div>
      </div>
      <p className="lbl mb-1">{t("escCreaCmt")}</p>
      <textarea className="fld mb-4" rows={2} value={f.crea_comment} onChange={set("crea_comment")} />
      <button className="btn btn-p" onClick={() => commit()}>{t("escSaveBtn")}</button>
    </div>
  );
}

/* saved-Cc manager inside Customer 360 — same customer_cc table the email
   composer reads, so changes here show up as chips on the next reply */
function SavedCcCard({ email, toast }) {
  const [list, setList] = useState(null);          // null = loading
  const [draft, setDraft] = useState("");
  useEffect(() => {
    if (!email) { setList([]); return; }
    let dead = false;
    supabase.from("customer_cc").select("cc").eq("email", email.toLowerCase()).maybeSingle()
      .then(({ data }) => { if (!dead) setList(Array.isArray(data?.cc) ? data.cc : []); })
      .catch(() => { if (!dead) setList([]); });
    return () => { dead = true; };
  }, [email]);
  const save = async (next) => {
    const prev = list;
    setList(next);
    const key = email.toLowerCase();
    const { error } = next.length
      ? await supabase.from("customer_cc").upsert({ email: key, cc: next, updated_at: new Date().toISOString() })
      : await supabase.from("customer_cc").delete().eq("email", key);
    if (error) { setList(prev); toast("✉ " + t("c360CcErr")); }
    else toast("✉ " + t("c360CcSaved"));
  };
  const add = () => {
    const parts = draft.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!parts.length) return;
    const good = parts.filter((a) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a) && a !== email.toLowerCase());
    if (good.length < parts.length) { toast("✉ " + t("ccBadAddr")); return; }
    setDraft("");
    save([...new Set([...(list || []), ...good])]);
  };
  return (
    <div className="card p-4">
      <p className="lbl mb-0.5">{t("c360SavedCc")}</p>
      <p className="text-[11.5px] mb-2.5" style={{ color: "var(--muted)" }}>{email ? t("c360SavedCcSub") : t("c360NoEmail")}</p>
      {email && (
        <>
          <div className="flex gap-1.5 flex-wrap mb-2.5">
            {list == null && <span className="text-[12px]" style={{ color: "var(--muted)" }}>…</span>}
            {list != null && list.length === 0 && <span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("c360NoCc")}</span>}
            {(list || []).map((a) => (
              <span key={a} className="pill" style={{ background: "var(--sky)", color: "var(--blue)" }}>
                {a}
                <button onClick={() => save(list.filter((x) => x !== a))} style={{ display: "flex", opacity: .55 }}><X size={10} /></button>
              </span>
            ))}
          </div>
          <div className="flex gap-2">
            <input className="fld" style={{ fontSize: 12.5 }} placeholder={t("ccAddPh")} value={draft}
                   onChange={(e) => setDraft(e.target.value)}
                   onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
            <button className="btn btn-g flex-none" style={{ padding: "6px 14px" }} onClick={add}>{t("ccAddBtn")}</button>
          </div>
        </>
      )}
    </div>
  );
}

function Customers({ tickets, open, toast, focusKey, clearFocus }) {
  const [q, setQ] = useState("");
  const [pick, setPick] = useState(null);
  useEffect(() => {   // deep-link from the case-record popup ("Customer 360" button)
    if (focusKey) { setPick(focusKey); clearFocus(); }
  }, [focusKey]);

  const list = useMemo(() => {
    const m = new Map();
    tickets.forEach((x) => {
      // email > phone > name: two "Nattaya S." rows with different emails are
      // different people; the same email with a typo'd name is one person
      const key = (x.email || x.phone || tv(x.customer)).toLowerCase();
      const c = m.get(key) || { key, name: tv(x.customer), phone: x.phone, email: x.email, tickets: [], channels: new Set(), boxes: new Set(), tags: [] };
      c.tickets.push(x); c.channels.add(x.channel);
      if (!c.phone && x.phone) c.phone = x.phone;
      if (!c.email && x.email) c.email = x.email;
      if (x.channel === "email" && x.emailTo) c.boxes.add(String(x.emailTo).toLowerCase());
      x.tags.forEach((g) => { if (!c.tags.some((y) => tv(y) === tv(g))) c.tags.push(g); });
      m.set(key, c);
    });
    return [...m.values()].map((c) => {
      const rated = c.tickets.filter((x) => x.csat);
      return { ...c, open: c.tickets.filter((x) => OPEN_ST.includes(x.status)).length,
               csat: rated.length ? (rated.reduce((s, x) => s + x.csat, 0) / rated.length).toFixed(1) : null,
               last: Math.max(...c.tickets.map((x) => x.createdAt)),
               first: Math.min(...c.tickets.map((x) => x.createdAt)) };
    }).sort((a, b) => b.tickets.length - a.tickets.length);
  }, [tickets]);

  const rows = list.filter((c) => !q.trim() || `${c.name} ${c.phone} ${c.email}`.toLowerCase().includes(q.toLowerCase()));
  const cur = pick ? list.find((c) => c.key === pick) : null;   // re-derive so live ticket updates flow in

  /* ── Customer 360 ── */
  if (cur) {
    const initials = cur.name.split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
    const openTk = cur.tickets.filter((x) => OPEN_ST.includes(x.status)).sort((a, b) => a.createdAt - b.createdAt);
    const nRes = cur.tickets.filter((x) => ["resolved", "closed"].includes(x.status)).length;
    const nReo = cur.tickets.filter((x) => x.reopened).length;
    const nEsc = cur.tickets.filter((x) => x.status === "escalated").length;
    const dt = (ms) => new Date(ms).toLocaleDateString(LANG.cur === "th" ? "th-TH" : "en-GB", { day: "numeric", month: "short", year: "numeric" });
    return (
      <div className="space-y-4">
        <div className="card p-4 flex items-center gap-3.5 flex-wrap">
          <button className="btn btn-g flex-none" style={{ padding: "6px 12px" }} onClick={() => setPick(null)}>← {t("c360Back")}</button>
          <div className="flex-none rounded-full flex items-center justify-center font-bold text-white" style={{ width: 44, height: 44, background: "var(--blue)", fontSize: 16 }}>{initials || "?"}</div>
          <div className="min-w-0">
            <div className="font-bold text-[15.5px] flex items-center gap-2 flex-wrap">{cur.name}
              {cur.tickets.length > 1 && <span className="pill" style={{ background: "var(--violet-bg)", color: "var(--violet)" }}>{t("c360Returning")}</span>}
              {cur.tags.map((g, i) => <span key={i} className="pill" style={{ background: "var(--violet-bg)", color: "var(--violet)" }}>{tv(g)}</span>)}
            </div>
            <div className="text-[12px] mt-0.5" style={{ color: "var(--muted)" }}>{[cur.email, cur.phone].filter(Boolean).join(" · ") || "—"}</div>
          </div>
          <div className="ml-auto flex gap-1 flex-wrap">{[...cur.channels].map((k) => <ChanChip key={k} k={k} />)}</div>
        </div>

        <div className="grid grid-cols-3 gap-3" style={{ gridTemplateColumns: "repeat(6, minmax(0,1fr))" }}>
          {[[t("mTotal"), cur.tickets.length], [t("mOpen"), cur.open], [t("mResolved"), nRes], [t("mReopened"), nReo], [t("mEscalated"), nEsc], [t("mCsat"), cur.csat || "—"]].map(([l, v]) => (
            <div key={l} className="card p-3.5 text-center"><p className="text-[11.5px]" style={{ color: "var(--muted)" }}>{l}</p><p className="text-[21px] font-bold">{v}</p></div>
          ))}
        </div>

        <div className="grid gap-4" style={{ gridTemplateColumns: "340px 1fr", alignItems: "start" }}>
          <div className="space-y-4">
            <div className="card p-4">
              <p className="lbl mb-2.5">{t("c360Record")}</p>
              {[
                [t("c360Email"), cur.email || "—"],
                [t("c360Phone"), cur.phone || "—"],
                [t("c360First"), dt(cur.first)],
                [t("c360Last"), `${dt(cur.last)} · ${ago(cur.last)}`],
              ].map(([l, v]) => (
                <div key={l} className="flex justify-between gap-3 py-1.5 border-b text-[12.5px]" style={{ borderColor: "var(--line)" }}>
                  <span className="flex-none" style={{ color: "var(--muted)" }}>{l}</span><span className="font-semibold text-right break-all">{v}</span>
                </div>
              ))}
              {cur.boxes.size > 0 && (
                <div className="flex justify-between gap-3 py-1.5 text-[12.5px]">
                  <span className="flex-none" style={{ color: "var(--muted)" }}>{t("c360Boxes")}</span>
                  <span className="flex gap-1 flex-wrap justify-end">{[...cur.boxes].map((b) => <span key={b} className="pill" style={{ background: "var(--slate-bg)", color: "var(--ink)" }}>{b}</span>)}</span>
                </div>
              )}
              {cur.csat && <div className="mt-2.5 flex items-center gap-2"><Stars n={Math.round(cur.csat)} size={13} /><b className="text-[13px]">{cur.csat} / 5</b></div>}
            </div>
            <SavedCcCard email={cur.email} toast={toast} />
          </div>

          <div className="space-y-4">
            <div className="card p-4">
              <p className="lbl mb-2.5">{t("c360OpenCases")}</p>
              {openTk.length === 0 && <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("c360NoOpen")}</p>}
              <div className="space-y-2">
                {openTk.map((x) => (
                  <button key={x.id} onClick={() => open(x)} className="w-full text-left card p-3.5 hover:bg-slate-50">
                    <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                      <span className="pill" style={{ background: "var(--slate-bg)", color: "var(--muted)" }}>{x.id}</span>
                      <ChanChip k={x.channel} /><Chip map={ST} k={x.status} /><Chip map={PRI} k={x.priority} />
                      <span className="ml-auto text-[11.5px]" style={{ color: "var(--muted)" }}>{ago(x.createdAt)}</span>
                    </div>
                    <div className="font-semibold text-[13.5px]">{subjectOf(x)}</div>
                  </button>
                ))}
              </div>
            </div>
            <div className="card p-4">
              <p className="lbl mb-2.5">{t("c360History")}</p>
              <div className="space-y-2 max-h-[480px] overflow-auto scroll pr-1">
                {[...cur.tickets].sort((a, b) => b.createdAt - a.createdAt).map((x) => (
                  <button key={x.id} onClick={() => open(x)} className="w-full text-left card p-3.5 hover:bg-slate-50">
                    <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                      <ChanChip k={x.channel} /><Chip map={ST} k={x.status} />
                      <span className="ml-auto text-[11.5px]" style={{ color: "var(--muted)" }}>{ago(x.createdAt)}</span>
                    </div>
                    <div className="font-semibold text-[13.5px]">{subjectOf(x)}</div>
                    <div className="text-[12px] mt-0.5 truncate" style={{ color: "var(--muted)" }}>{tv((x.messages[0] || { text: subjectOf(x) || "" }).text)}</div>
                    {x.csat && <div className="mt-1.5"><Stars n={x.csat} size={12} /></div>}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="card p-4 flex flex-wrap gap-2.5 items-center">
        <div className="relative flex-1" style={{ minWidth: 230 }}>
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--muted)" }} />
          <input className="fld pl-9" placeholder={t("searchCust")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <span className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("custCount", rows.length, rows.filter((c) => c.tickets.length > 1).length)}</span>
      </div>

      <div className="card overflow-hidden">
        <table className="tbl">
          <thead><tr><th>{t("cCustomer")}</th><th>{t("channelsUsed")}</th><th className="text-right">{t("cTotal")}</th><th className="text-right">{t("cOpen")}</th><th>{t("cCsat")}</th><th>{t("cLast")}</th><th></th></tr></thead>
          <tbody>
            {rows.slice(0, 40).map((c) => (
              <tr key={c.key} className="cursor-pointer hover:bg-slate-50" onClick={() => setPick(c.key)}>
                <td>
                  <div className="font-semibold flex items-center gap-1.5">{c.name}
                    {c.tags.map((g, i) => <span key={i} className="pill" style={{ background: "var(--violet-bg)", color: "var(--violet)", padding: "1px 7px" }}>{tv(g)}</span>)}</div>
                  <div className="text-[11.5px]" style={{ color: "var(--muted)" }}>{[c.email, c.phone].filter(Boolean).join(" · ")}</div>
                </td>
                <td><div className="flex gap-1 flex-wrap">{[...c.channels].slice(0, 3).map((k) => <ChanChip key={k} k={k} />)}</div></td>
                <td className="text-right font-semibold">{c.tickets.length}</td>
                <td className="text-right">{c.open > 0 ? <span className="pill" style={{ background: "var(--amber-bg)", color: "var(--amber)" }}>{c.open}</span> : <span style={{ color: "var(--muted)" }}>—</span>}</td>
                <td>{c.csat ? <span className="flex items-center gap-1.5"><Stars n={Math.round(c.csat)} size={12} /><b className="text-[12.5px]">{c.csat}</b></span> : <span style={{ color: "var(--muted)" }}>—</span>}</td>
                <td style={{ color: "var(--muted)" }}>{ago(c.last)}</td>
                <td><button className="btn btn-g" style={{ padding: "6px 12px" }} onClick={(e) => { e.stopPropagation(); setPick(c.key); }}>{t("viewHistory")}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ═══════════════════════ KNOWLEDGE ═══════════════════════ */

function Knowledge({ kb, setKb, canned, setCanned, me, toast }) {
  const [tab, setTab] = useState("kb");
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState(null);
  const canEdit = me.role !== "agent";
  const hit = (o) => !q.trim() || `${tv(o.title)} ${tv(o.body)} ${tv(o.cat)}`.toLowerCase().includes(q.toLowerCase());
  const arts = kb.filter(hit), cans = canned.filter(hit);

  return (
    <div className="space-y-4">
      <div className="card p-4 flex flex-wrap gap-2.5 items-center">
        <div className="flex gap-1 p-1 rounded-lg" style={{ background: "#F1F5F9" }}>
          {[["kb", t("tabArticles")], ["canned", t("tabCanned")]].map(([k, lbl]) => (
            <button key={k} onClick={() => setTab(k)} className="px-4 py-1.5 rounded-md text-[13px] font-semibold"
                    style={{ background: tab === k ? "#fff" : "transparent", color: tab === k ? "var(--blue)" : "var(--muted)", boxShadow: tab === k ? "0 1px 3px rgba(15,23,42,.12)" : "none" }}>{lbl}</button>
          ))}
        </div>
        <div className="relative flex-1" style={{ minWidth: 220 }}>
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--muted)" }} />
          <input className="fld pl-9" placeholder={t("searchKb")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {canEdit && <button className="btn btn-p" onClick={() => setEdit({ title: "", cat: "", body: "" })}><Plus size={15} />{tab === "kb" ? t("addArticle") : t("addCanned")}</button>}
      </div>

      {tab === "kb" ? (
        <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill,minmax(300px,1fr))" }}>
          {arts.length === 0 && <div className="card" style={{ gridColumn: "1/-1" }}><Empty icon={BookOpen} title={t("kbEmpty")} sub={t("kbEmptySub")} /></div>}
          {arts.map((a) => (
            <div key={a.id} className="card p-5">
              <div className="flex items-center gap-2 mb-2">
                <span className="pill" style={{ background: "var(--sky)", color: "var(--blue)" }}><Tag size={10} />{tv(a.cat)}</span>
                <span className="ml-auto text-[11.5px]" style={{ color: "var(--muted)" }}>{t("viewsN", fmt(a.views || 0))}</span>
              </div>
              <h3 className="font-bold text-[14.5px] leading-snug">{tv(a.title)}</h3>
              <p className="text-[12.5px] mt-2 whitespace-pre-wrap" style={{ color: "var(--muted)", lineHeight: 1.65 }}>{tv(a.body)}</p>
              <div className="flex gap-1.5 mt-3">
                <button className="btn btn-g" style={{ padding: "5px 11px", fontSize: 12.5 }} onClick={() => { navigator.clipboard?.writeText(tv(a.body)); toast(t("copiedText")); }}><Copy size={12} />{t("copyBtn")}</button>
                {canEdit && <button className="btn btn-g" style={{ padding: "5px 11px", fontSize: 12.5 }} onClick={() => setEdit(a)}><Edit3 size={12} />{t("editBtn")}</button>}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="card overflow-hidden">
          {cans.length === 0 ? <Empty icon={Zap} title={t("cannedEmpty")} sub={t("kbEmptySub")} /> : (
            <table className="tbl">
              <thead><tr><th>{t("cTitle2")}</th><th>{t("cCat2")}</th><th>{t("cContent")}</th><th style={{ width: 150 }}></th></tr></thead>
              <tbody>
                {cans.map((c) => (
                  <tr key={c.id}>
                    <td className="font-semibold">{tv(c.title)}</td>
                    <td><span className="pill" style={{ background: "var(--slate-bg)", color: "var(--muted)" }}>{tv(c.cat)}</span></td>
                    <td style={{ color: "var(--muted)", maxWidth: 420 }}><div className="truncate">{tv(c.body).replace(/\n/g, " ")}</div></td>
                    <td><div className="flex gap-1.5 justify-end">
                      <button className="btn btn-g" style={{ padding: "5px 11px", fontSize: 12.5 }} onClick={() => { navigator.clipboard?.writeText(tv(c.body)); toast(t("copiedText")); }}><Copy size={12} /></button>
                      {canEdit && <button className="btn btn-g" style={{ padding: "5px 11px", fontSize: 12.5 }} onClick={() => setEdit(c)}><Edit3 size={12} /></button>}
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {edit && (() => {
        const val = (f) => typeof edit[f] === "object" ? tv(edit[f]) : edit[f];
        const put = (f, v) => setEdit({ ...edit, [f]: typeof edit[f] === "object" ? { ...edit[f], [LANG.cur]: v } : v });
        return (
          <Modal title={edit.id ? t("editItem") : tab === "kb" ? t("addArticle") : t("addCanned")} onClose={() => setEdit(null)} w={620}>
            <label className="lbl">{t("mTitleLbl")}</label>
            <input className="fld" value={val("title")} onChange={(e) => put("title", e.target.value)} />
            <label className="lbl mt-4">{t("mCatLbl")}</label>
            <input className="fld" value={val("cat")} onChange={(e) => put("cat", e.target.value)} />
            <label className="lbl mt-4">{t("mBodyLbl")}</label>
            <textarea className="fld" rows={8} value={val("body")} onChange={(e) => put("body", e.target.value)} />
            <div className="flex gap-2 justify-end mt-6">
              <button className="btn btn-g" onClick={() => setEdit(null)}>{t("cancel")}</button>
              <button className="btn btn-p" disabled={!val("title")?.trim() || !val("body")?.trim()} onClick={() => {
                const setter = tab === "kb" ? setKb : setCanned;
                setter((p) => edit.id ? p.map((x) => x.id === edit.id ? edit : x) : [{ ...edit, id: "n" + Date.now(), views: 0 }, ...p]);
                setEdit(null); toast(t("savedOk"));
              }}><Save size={15} />{t("save")}</button>
            </div>
          </Modal>
        );
      })()}
    </div>
  );
}

/* ═══════════════════════ CALLS ═══════════════════════ */

const OUT = {
  resolved: { n: { en: "Issue resolved", th: "แก้ไขจบในสาย" },  c: "var(--green)",  bg: "var(--green-bg)" },
  followup: { n: { en: "Needs follow-up", th: "ต้องติดตามต่อ" }, c: "var(--cyan)",   bg: "var(--cyan-bg)" },
  callback: { n: { en: "Call back later", th: "นัดโทรกลับ" },    c: "var(--amber)",  bg: "var(--amber-bg)" },
  noanswer: { n: { en: "No answer", th: "ไม่รับสาย" },           c: "var(--muted)",  bg: "var(--slate-bg)" },
  wrong:    { n: { en: "Wrong number", th: "เบอร์ผิด" },         c: "var(--red)",    bg: "var(--red-bg)" },
};
const OUT_KEYS = Object.keys(OUT);

const DIR = {
  out:    { k: "dirOut",    c: "var(--blue)",  bg: "var(--sky)",      ic: PhoneOutgoing },
  in:     { k: "dirIn",     c: "var(--green)", bg: "var(--green-bg)", ic: PhoneIncoming },
  missed: { k: "dirMissed", c: "var(--red)",   bg: "var(--red-bg)",   ic: PhoneMissed },
};

const PRESENCE = {
  available: { k: "pAvailable", c: "var(--green)",  bg: "var(--green-bg)" },
  ringing:   { k: "pRinging",   c: "var(--amber)",  bg: "var(--amber-bg)" },
  oncall:    { k: "pOnCall",    c: "var(--blue)",   bg: "var(--sky)" },
  break:     { k: "pBreak",     c: "var(--violet)", bg: "var(--violet-bg)" },
  offline:   { k: "pOffline",   c: "var(--muted)",  bg: "var(--slate-bg)" },
};
const TAKES_CALLS = ["available", "ringing", "oncall"];

function seedPresence() {
  const p = {};
  USERS.forEach((u, i) => {
    const st = !u.active ? "offline" : i === 5 ? "break" : i === 2 ? "oncall" : "available";
    p[u.id] = { status: st, since: now - ri(40) * MIN, lastCallAt: Math.random() < 0.7 ? now - ri(180) * MIN : null };
  });
  return p;
}

const KEYS = [["1", ""], ["2", "ABC"], ["3", "DEF"], ["4", "GHI"], ["5", "JKL"], ["6", "MNO"],
              ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"], ["*", ""], ["0", "+"], ["#", ""]];

function CallConsole({ call, tickets, onSave, onClose, onTimeout, ringFor = 20, toast }) {
  const [phase, setPhase] = useState(call.dir === "in" ? "incoming" : "dialing");
  const [sec, setSec] = useState(0);
  const [ring, setRing] = useState(ringFor);
  const [mute, setMute] = useState(false);
  const [hold, setHold] = useState(false);
  const [rec, setRec] = useState(true);
  const [pad, setPad] = useState(false);
  const [xfer, setXfer] = useState(false);
  const [dtmf, setDtmf] = useState("");
  const [note, setNote] = useState("");
  const [outcome, setOutcome] = useState(call.dir === "in" ? "resolved" : "followup");
  const [link, setLink] = useState(call.ticketId || "");

  useEffect(() => {
    if (phase !== "dialing") return;
    const x = setTimeout(() => setPhase("live"), 1600);
    return () => clearTimeout(x);
  }, [phase]);
  useEffect(() => {
    if (phase !== "live" || hold) return;
    const x = setInterval(() => setSec((s) => s + 1), 1000);
    return () => clearInterval(x);
  }, [phase, hold]);
  useEffect(() => {
    if (phase !== "incoming" || !call.queueId) return;
    if (ring <= 0) { onTimeout?.(); return; }
    const x = setTimeout(() => setRing((r) => r - 1), 1000);
    return () => clearTimeout(x);
  }, [phase, ring, call.queueId]);

  const name = call.customer ? tv(call.customer) : (call.dir === "in" ? t("unknownCaller") : t("manualDial"));
  const openCases = tickets.filter((x) => OPEN_ST.includes(x.status) && call.customer && tv(x.customer) === tv(call.customer));

  const finish = () =>
    onSave({ dir: call.dir, phone: call.phone, customer: call.customer, name, dur: sec,
             outcome, note: note.trim(), ticketId: link || null, recorded: rec && sec > 0,
             queueId: call.queueId || null, waited: call.waited ?? null });

  return (
    <div className="ovl" style={{ alignItems: "flex-end", justifyContent: "flex-end", padding: 22 }}>
      <div className="card overflow-hidden" style={{ width: 380, background: "var(--navy)", border: "none", color: "#fff" }}>
        <div className="px-5 pt-5 pb-4 text-center" style={{ background: "linear-gradient(160deg,var(--navy-2),var(--navy))" }}>
          <div className="flex items-center justify-between mb-4">
            <span className="pill" style={{ background: "rgba(255,255,255,.14)", color: "#fff" }}>
              {phase === "incoming"
                ? <><PhoneIncoming size={11} />{t("incoming")}</>
                : <>{rec && <span className="dot" style={{ background: "#FF5A5F" }} />}{rec ? t("recOn") : t("recOff")}</>}
            </span>
            <button onClick={onClose} className="p-1 rounded-lg" style={{ color: "#99F6E4" }}><X size={17} /></button>
          </div>

          <div className={`mx-auto rounded-full grid place-items-center mb-3 ${phase === "incoming" ? "ringing" : ""}`}
               style={{ width: 64, height: 64, background: "rgba(255,255,255,.12)", fontSize: 23, fontWeight: 700 }}>
            {call.customer ? tv(call.customer).charAt(0) : <Phone size={24} />}
          </div>
          <p className="text-[17px] font-bold">{name}</p>
          <p className="text-[13.5px]" style={{ color: "#99F6E4" }}>{call.phone}</p>

          {openCases.length > 0 && phase !== "wrap" && (
            <span className="pill mt-2" style={{ background: "var(--amber-bg)", color: "var(--amber)" }}>
              <AlertTriangle size={11} />{t("openCasesN", openCases.length)}
            </span>
          )}

          {phase === "dialing" && <p className="text-[13px] mt-3" style={{ color: "#7EE2AC" }}>{t("ringing")}</p>}
          {phase === "incoming" && (
            <p className="text-[13px] mt-3" style={{ color: call.queueId && ring <= 5 ? "#FCA5A5" : "#7EE2AC" }}>
              {call.queueId ? t("answerIn", ring) : t("ringing")}
            </p>
          )}
          {phase === "live" && (
            <div className="flex items-center justify-center gap-2.5 mt-3">
              <div className="wv flex items-end gap-[3px]" style={{ height: 20, opacity: hold ? .3 : 1 }}>
                {[0, .15, .3, .1, .22].map((d, i) => <span key={i} style={{ animationDelay: `${d}s` }} />)}
              </div>
              <span className="text-[19px] font-bold" style={{ fontVariantNumeric: "tabular-nums" }}>{mmss(sec)}</span>
              {hold && <span className="pill" style={{ background: "var(--amber-bg)", color: "var(--amber)" }}>{t("onHold")}</span>}
            </div>
          )}
          {phase === "wrap" && <p className="text-[13px] mt-3" style={{ color: "#99F6E4" }}>{t("callEnded", mmss(sec))}</p>}
        </div>

        {phase === "incoming" && (
          <div className="px-5 py-5 grid grid-cols-2 gap-2.5">
            <button className="btn justify-center" style={{ padding: 12, background: "rgba(255,255,255,.12)", color: "#fff" }}
                    onClick={() => { if (call.queueId) onTimeout?.(); else { setOutcome("noanswer"); setPhase("wrap"); } }}>
              <PhoneOff size={16} />{t("decline")}
            </button>
            <button className="btn btn-d justify-center live" style={{ padding: 12 }} onClick={() => setPhase("live")}>
              <Phone size={16} />{t("accept")}
            </button>
          </div>
        )}

        {(phase === "dialing" || phase === "live") && (
          <div className="px-5 py-5">
            <div className="grid grid-cols-5 gap-2">
              {[[mute ? MicOff : Mic, mute ? t("muteOn") : t("muteOff"), () => setMute(!mute), mute],
                [hold ? Play : Pause, hold ? t("holdOn") : t("holdOff"), () => setHold(!hold), hold],
                [Radio, rec ? t("recStop") : t("recStart"), () => setRec(!rec), rec],
                [Grid3x3, t("keypadBtn"), () => { setPad(!pad); setXfer(false); }, pad],
                [ArrowUpRight, t("transferBtn"), () => { setXfer(!xfer); setPad(false); }, xfer]].map(([Ic, lbl, fn, on], i) => (
                <button key={i} onClick={fn} className="rounded-xl py-2.5 grid place-items-center gap-1 transition"
                        style={{ background: on ? "#fff" : "rgba(255,255,255,.1)", color: on ? "var(--navy)" : "#fff" }}>
                  <Ic size={15} /><span className="text-[9.5px] font-semibold">{lbl}</span>
                </button>
              ))}
            </div>

            {pad && (
              <div className="mt-3">
                <div className="rounded-lg px-3 py-2 mb-2 text-center text-[15px] font-semibold"
                     style={{ background: "rgba(255,255,255,.1)", letterSpacing: ".12em", minHeight: 34 }}>{dtmf || "—"}</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {KEYS.map(([k]) => (
                    <button key={k} onClick={() => setDtmf((p) => p + k)} className="rounded-lg py-2 font-semibold"
                            style={{ background: "rgba(255,255,255,.1)" }}>{k}</button>
                  ))}
                </div>
              </div>
            )}

            {xfer && (
              <div className="mt-3">
                <p className="text-[11.5px] mb-1.5" style={{ color: "#99F6E4" }}>{t("transferTo")}</p>
                <div className="space-y-1 max-h-36 overflow-auto scroll">
                  {AGENTS.filter((a) => a.active).map((a) => (
                    <button key={a.id} className="w-full text-left px-3 py-2 rounded-lg text-[13px] font-semibold"
                            style={{ background: "rgba(255,255,255,.1)" }}
                            onClick={() => { toast(t("transferred", tv(a.n))); setOutcome("followup"); setPhase("wrap"); }}>
                      {tv(a.n)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <button className="btn justify-center w-full mt-3 live" style={{ padding: 12, background: "var(--red)", color: "#fff" }}
                    onClick={() => setPhase("wrap")} disabled={phase === "dialing"}>
              <PhoneOff size={17} />{t("hangUp")}
            </button>
          </div>
        )}

        {phase === "wrap" && (
          <div className="px-5 py-5" style={{ background: "#fff", color: "var(--ink)" }}>
            <label className="lbl">{t("outcomeLbl")}</label>
            <div className="grid grid-cols-2 gap-2">
              {OUT_KEYS.map((k) => (
                <button key={k} onClick={() => setOutcome(k)} className="px-3 py-2 rounded-lg border text-[12.5px] font-semibold transition"
                        style={{ borderColor: outcome === k ? OUT[k].c : "var(--line)", background: outcome === k ? OUT[k].bg : "#fff", color: outcome === k ? OUT[k].c : "var(--ink)" }}>
                  {tv(OUT[k].n)}
                </button>
              ))}
            </div>

            <label className="lbl mt-4">{t("linkCase")}</label>
            <select className="fld" value={link} onChange={(e) => setLink(e.target.value)}>
              <option value="">{t("noCase")}</option>
              {(openCases.length ? openCases : tickets.filter((x) => OPEN_ST.includes(x.status)).slice(0, 25)).map((x) => (
                <option key={x.id} value={x.id}>{x.id} · {subjectOf(x)}</option>
              ))}
            </select>

            <label className="lbl mt-4">{t("callNotes")}</label>
            <textarea className="fld" rows={3} autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("callNotesPh")} />

            <button className="btn btn-p w-full justify-center mt-4" style={{ padding: 11 }} onClick={finish}>
              <Save size={15} />{t("saveCall")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function CallsView({ tickets, allTickets, calls, queue, callbacks, setCallbacks, presence, setPresence, me, sip, routing, startCall, pullCall, onPlay, toast, simulateCall, sf }) {
  const [num, setNum] = useState("");
  const [, tick] = useState(0);
  useEffect(() => { const x = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(x); }, []);

  const digits = (s) => s.replace(/\D/g, "");
  const match = num.length > 2
    ? tickets.filter((x) => digits(x.phone).includes(digits(num)))
             .filter((x, i, a) => a.findIndex((y) => tv(y.customer) === tv(x.customer)) === i).slice(0, 5)
    : [];

  const today = calls.filter((c) => c.at >= days0());
  const talked = calls.filter((c) => c.dur > 0);
  const avgTalk = talked.length ? Math.round(talked.reduce((s, c) => s + c.dur, 0) / talked.length) : 0;
  const waits = calls.filter((c) => c.waited != null);
  const avgWait = waits.length ? Math.round(waits.reduce((s, c) => s + c.waited, 0) / waits.length) : 0;
  const abandoned = calls.filter((c) => c.dir === "missed").length;

  const mine = presence[me.id] || { status: "offline", since: Date.now() };
  const board = USERS.filter((u) => u.active).map((u) => ({ u, p: presence[u.id] || { status: "offline", since: Date.now() },
    open: allTickets.filter((x) => x.owner === u.id && OPEN_ST.includes(x.status)).length }));
  const freeNow = board.filter((b) => b.p.status === "available").length;

  const inbound = () => {
    const pool = tickets.filter((x) => OPEN_ST.includes(x.status));
    if (pool.length && Math.random() < 0.75) {
      const x = rnd(pool);
      startCall({ dir: "in", phone: x.phone, customer: x.customer, ticketId: x.id });
    } else {
      startCall({ dir: "in", phone: `09${ri(10)}-${1000 + ri(9000)}-${1000 + ri(9000)}`, customer: null, ticketId: null });
    }
  };

  const setMy = (st) => {
    setPresence((p) => ({ ...p, [me.id]: { ...p[me.id], status: st, since: Date.now() } }));
    toast(t("statusSet", t(PRESENCE[st].k)));
  };

  const SimBtn = () => (
    <>
      {/* real outbound through the Twilio softphone */}
      <button className="btn btn-d w-full justify-center mt-3" disabled={!num.trim() || sf?.state !== "ready"}
              onClick={() => sf.dial(num.trim())}>
        <Phone size={14} />{t("sfCallBtn")}{num.trim() ? ` ${num.trim()}` : ""}
      </button>
      <button className="btn btn-g w-full justify-center mt-2" style={{ borderStyle: "dashed" }} onClick={simulateCall}>
        <Phone size={14} />{t("simCall")}
      </button>
    </>
  );

  return (
    <div className="grid gap-4" style={{ gridTemplateColumns: "1fr 336px" }}>
      <div className="space-y-4" style={{ alignSelf: "start", order: 2 }}>
        <div className="card p-5">
          <h3 className="font-bold text-[15px] mb-1">{t("myStatus")}</h3>
          <p className="text-[12px] mb-3" style={{ color: "var(--muted)" }}>
            {mine.status === "available" ? t("availToTake") : ["oncall", "ringing"].includes(mine.status) ? t(PRESENCE[mine.status].k) : t("notTakingCalls")}
          </p>
          <div className="grid grid-cols-3 gap-2">
            {["available", "break", "offline"].map((st) => (
              <button key={st} onClick={() => setMy(st)} disabled={["oncall", "ringing"].includes(mine.status)}
                      className="py-2.5 rounded-xl border text-[12.5px] font-semibold disabled:opacity-45"
                      style={{ borderColor: mine.status === st ? PRESENCE[st].c : "var(--line)",
                               background: mine.status === st ? PRESENCE[st].bg : "#fff",
                               color: mine.status === st ? PRESENCE[st].c : "var(--ink)" }}>
                {t(PRESENCE[st].k)}
              </button>
            ))}
          </div>
          <SimBtn />
          {["oncall", "ringing"].includes(mine.status) && (
            <p className="text-[11.5px] mt-2.5 flex items-center gap-1.5" style={{ color: PRESENCE[mine.status].c }}>
              <span className="dot" style={{ background: PRESENCE[mine.status].c }} />{t(PRESENCE[mine.status].k)}
            </p>
          )}
        </div>

        <div className="card p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-bold text-[15px]">{t("dialpad")}</h3>
            <span className="pill" style={{ background: sip.connected ? "var(--green-bg)" : "var(--red-bg)", color: sip.connected ? "var(--green)" : "var(--red)" }}>
              <span className="dot" style={{ background: sip.connected ? "var(--green)" : "var(--red)" }} />
              {sip.connected ? t("sipOn", sip.provider) : t("sipOff")}
            </span>
          </div>

          <input className="fld text-center" value={num} onChange={(e) => setNum(e.target.value)} placeholder={t("numberPh")}
                 style={{ fontSize: 22, fontWeight: 600, letterSpacing: ".04em", padding: 12, fontVariantNumeric: "tabular-nums" }} />

          <div className="grid grid-cols-3 gap-2 mt-3">
            {KEYS.map(([k, sub]) => (
              <button key={k} className="kp" onClick={() => setNum((p) => p + k)}>{k}{sub && <small>{sub}</small>}</button>
            ))}
          </div>

          <div className="flex gap-2 mt-3">
            <button className="btn btn-g" style={{ padding: "11px 14px" }} onClick={() => setNum((p) => p.slice(0, -1))}><Delete size={16} /></button>
            <button className="btn btn-d flex-1 justify-center" style={{ padding: 11 }} disabled={digits(num).length < 6 || !sip.connected}
                    onClick={() => { startCall({ dir: "out", phone: num, customer: null, ticketId: null }); setNum(""); }}>
              <Phone size={16} />{t("callBtn")}
            </button>
          </div>

          {match.length > 0 && (
            <>
              <p className="lbl mt-5 mb-2">{t("matchingCust")}</p>
              <div className="space-y-1.5">
                {match.map((x) => (
                  <button key={x.id} onClick={() => startCall({ dir: "out", phone: x.phone, customer: x.customer, ticketId: OPEN_ST.includes(x.status) ? x.id : null })}
                          className="w-full text-left px-3 py-2.5 rounded-lg border hover:bg-slate-50" style={{ borderColor: "var(--line)" }}>
                    <b className="text-[13px]">{tv(x.customer)}</b>
                    <div className="text-[11.5px]" style={{ color: "var(--muted)" }}>{x.phone} · {tv(ST[x.status].n)}</div>
                  </button>
                ))}
              </div>
            </>
          )}

          <button className="btn btn-g w-full justify-center mt-4" onClick={inbound} disabled={!sip.connected}>
            <PhoneIncoming size={15} />{t("simInbound")}
          </button>
        </div>
      </div>

      <div className="space-y-4">
        <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))" }}>
          <Kpi icon={PhoneCall} label={t("kCallsToday")} value={today.length} unit={t("uCalls")} tint="var(--blue)" bg="var(--sky)" />
          <Kpi icon={Clock} label={t("kAvgWait")} value={mmss(avgWait)} tint={avgWait > 45 ? "var(--amber)" : "var(--green)"} bg={avgWait > 45 ? "var(--amber-bg)" : "var(--green-bg)"} />
          <Kpi icon={Timer} label={t("kTalkTime")} value={mmss(avgTalk)} tint="var(--cyan)" bg="var(--cyan-bg)" />
          <Kpi icon={PhoneMissed} label={t("kAbandoned")} value={abandoned} unit={t("uCalls")} tint="var(--red)" bg="var(--red-bg)" />
        </div>

        {callbacks.length > 0 && (
          <div className="card overflow-hidden" style={{ borderLeft: "3px solid var(--red)" }}>
            <div className="px-5 py-4 border-b flex items-center justify-between" style={{ borderColor: "var(--line)" }}>
              <div>
                <h3 className="font-bold text-[15px] flex items-center gap-2">
                  <PhoneMissed size={15} style={{ color: "var(--red)" }} />{t("cbTitle")}
                  <span className="pill" style={{ background: "var(--red)", color: "#fff" }}>{callbacks.length}</span>
                </h3>
                <p className="text-[12px] mt-0.5" style={{ color: "var(--muted)" }}>{t("cbSub")}</p>
              </div>
            </div>
            <div className="max-h-56 overflow-auto scroll">
              {callbacks.map((c) => (
                <div key={c.id} className="px-5 py-3 border-b flex items-center gap-3" style={{ borderColor: "#E2E8F0" }}>
                  <div className="min-w-0">
                    <b className="text-[13px]">{c.customer ? tv(c.customer) : t("unknownCaller")}</b>
                    <div className="text-[11.5px] mt-0.5" style={{ color: "var(--muted)" }}>
                      {c.phone}{c.ticketId ? ` · ${c.ticketId}` : ""} · {t("cbWaited", mmss(c.waited))} · {ago(c.at)}
                    </div>
                  </div>
                  <button className="btn btn-p ml-auto" style={{ padding: "6px 12px" }}
                          disabled={!sip.connected || !TAKES_CALLS.includes(mine.status)}
                          onClick={() => startCall({ dir: "out", phone: c.phone, customer: c.customer, ticketId: c.ticketId })}>
                    <PhoneOutgoing size={13} />{t("cbCall")}
                  </button>
                  <button className="p-1.5 rounded-lg hover:bg-slate-100" style={{ color: "var(--muted)" }} title={t("cbDismiss")}
                          onClick={() => { setCallbacks((p) => p.filter((x) => x.id !== c.id)); toast(t("cbDismiss")); }}>
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="grid gap-4" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <div className="card overflow-hidden">
            <div className="px-5 py-4 border-b flex items-center justify-between" style={{ borderColor: "var(--line)" }}>
              <div>
                <h3 className="font-bold text-[15px]">{t("liveQueue")}</h3>
                <p className="text-[12px] mt-0.5" style={{ color: "var(--muted)" }}>{t(PRESENCE.available.k)} · {freeNow}</p>
              </div>
              {queue.length > 0 && (
                <button className="btn btn-p" style={{ padding: "6px 12px" }} onClick={pullCall} disabled={!TAKES_CALLS.includes(mine.status) || mine.status !== "available"}>
                  <PhoneIncoming size={13} />{t("pullNext")}
                </button>
              )}
            </div>
            {queue.length === 0
              ? <Empty icon={CheckCircle2} title={t("queueEmpty")} sub={t("queueEmptySub")} />
              : (
                <div className="max-h-72 overflow-auto scroll">
                  {queue.map((q, i) => {
                    const w = Math.floor((Date.now() - q.at) / 1000);
                    return (
                      <div key={q.id} className="px-5 py-3 border-b" style={{ borderColor: "#E2E8F0" }}>
                        <div className="flex items-center gap-2">
                          <span className="pill" style={{ background: "var(--slate-bg)", color: "var(--muted)" }}>{t("posInQueue", i + 1)}</span>
                          <b className="text-[13px]">{q.customer ? tv(q.customer) : t("unknownCaller")}</b>
                          <span className="ml-auto text-[12px] font-semibold" style={{ color: w > 45 ? "var(--red)" : w > 20 ? "var(--amber)" : "var(--muted)", fontVariantNumeric: "tabular-nums" }}>
                            {t("waitedFor", mmss(w))}
                          </span>
                        </div>
                        <div className="text-[11.5px] mt-1 flex items-center gap-1.5" style={{ color: "var(--muted)" }}>
                          {q.phone}
                          {q.ticketId && <span className="pill" style={{ background: "var(--sky)", color: "var(--blue)", padding: "1px 7px" }}><Link2 size={9} />{q.ticketId}</span>}
                        </div>
                        <div className="text-[11.5px] mt-1.5 font-semibold" style={{ color: q.routedTo ? "var(--amber)" : "var(--muted)" }}>
                          {q.routedTo ? t("ringingAt", uname(q.routedTo)) : t("lookingForAgent")}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
          </div>

          <div className="card overflow-hidden">
            <div className="px-5 py-4 border-b" style={{ borderColor: "var(--line)" }}>
              <h3 className="font-bold text-[15px]">{t("agentBoard")}</h3>
              <p className="text-[12px] mt-0.5" style={{ color: "var(--muted)" }}>{t(`r${routing === "idle" ? "Idle" : routing === "load" ? "Load2" : routing === "round" ? "Round2" : "Manual2"}`)}</p>
            </div>
            <div className="max-h-72 overflow-auto scroll">
              {board.map(({ u, p, open }) => (
                <div key={u.id} className="px-5 py-2.5 border-b flex items-center gap-3" style={{ borderColor: "#E2E8F0" }}>
                  <span className="rounded-full grid place-items-center flex-none text-white font-bold text-[11px]" style={{ width: 28, height: 28, background: PRESENCE[p.status].c }}>
                    {tv(u.n).charAt(0)}
                  </span>
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold truncate">{tv(u.n)}{u.id === me.id && <span className="ml-1.5 text-[10.5px]" style={{ color: "var(--muted)" }}>({t("youTag")})</span>}</div>
                    <div className="text-[11px]" style={{ color: "var(--muted)" }}>
                      {p.status === "available" ? t("idleFor", dur(Math.max(1, Math.round((Date.now() - p.since) / MIN))))
                        : p.lastCallAt ? t("lastCallWas", ago(p.lastCallAt)) : t("noCallsYet")}
                    </div>
                  </div>
                  <div className="ml-auto text-right flex-none">
                    <span className="pill" style={{ background: PRESENCE[p.status].bg, color: PRESENCE[p.status].c }}>
                      <span className="dot" style={{ background: PRESENCE[p.status].c }} />{t(PRESENCE[p.status].k)}
                    </span>
                    <div className="text-[10.5px] mt-1" style={{ color: "var(--muted)" }}>{t("cOpen")} {open}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="card overflow-hidden">
          <div className="px-5 py-4 border-b flex items-center justify-between" style={{ borderColor: "var(--line)" }}>
            <h3 className="font-bold text-[15px]">{t("callLog")}</h3>
            <span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("items", calls.length)}</span>
          </div>
          {calls.length === 0
            ? <Empty icon={PhoneCall} title={t("callLogEmpty")} sub={t("callLogEmptySub")} />
            : (
              <div className="overflow-auto scroll" style={{ maxHeight: 420 }}>
                <table className="tbl">
                  <thead><tr><th>{t("cTime")}</th><th>{t("cDirection")}</th><th>{t("cCustomer")}</th><th>{t("cPhone")}</th>
                    <th className="text-right">{t("cWaited")}</th><th className="text-right">{t("cDuration")}</th>
                    <th>{t("cOutcome")}</th><th>{t("cHandledBy")}</th><th>{t("cLinked")}</th></tr></thead>
                  <tbody>
                    {calls.map((c) => {
                      const d = DIR[c.dir]; const I = d.ic;
                      return (
                        <tr key={c.id}>
                          <td style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{clock(c.at)}</td>
                          <td><span className="pill" style={{ background: d.bg, color: d.c }}><I size={11} />{t(d.k)}</span></td>
                          <td className="font-semibold">{c.name}</td>
                          <td style={{ fontVariantNumeric: "tabular-nums" }}>{c.phone}</td>
                          <td className="text-right" style={{ fontVariantNumeric: "tabular-nums", color: c.waited > 45 ? "var(--red)" : "var(--muted)" }}>{c.waited != null ? mmss(c.waited) : "—"}</td>
                          <td className="text-right" style={{ fontVariantNumeric: "tabular-nums" }}>{c.dur ? mmss(c.dur) : "—"}</td>
                          <td><span className="pill" style={{ background: OUT[c.outcome].bg, color: OUT[c.outcome].c }}>{tv(OUT[c.outcome].n)}</span></td>
                          <td style={{ color: "var(--muted)" }}>
                            <div className="flex items-center gap-1.5">
                              {c.recorded && (
                                <button onClick={() => onPlay(c)} className="rounded-md p-1 flex-none hover:bg-slate-100"
                                        style={{ color: "var(--blue)" }} title={t("playRec")} aria-label={t("playRec")}>
                                  <Headphones size={13} />
                                </button>
                              )}
                              {c.by ? uname(c.by) : "—"}
                            </div>
                          </td>
                          <td>{c.ticketId
                            ? <span className="pill" style={{ background: "var(--sky)", color: "var(--blue)" }}><Link2 size={10} />{c.ticketId}</span>
                            : <span style={{ color: "var(--muted)" }}>—</span>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      </div>
    </div>
  );
}


/* ═══════════════════════ RECORDING PLAYER ═══════════════════════ */
/* Demo tone via WebAudio. Live build: replace src with a presigned
   Supabase Storage URL and delete the oscillator block.            */

function RecPlayer({ rec, onClose }) {
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [showTx, setShowTx] = useState(false);
  const audioRef = useRef({ ctx: null, osc: null, gain: null });
  const total = Math.max(rec.dur, 1);

  const stopTone = () => {
    const a = audioRef.current;
    try { a.osc?.stop(); a.ctx?.close(); } catch {}
    audioRef.current = { ctx: null, osc: null, gain: null };
  };
  const startTone = () => {
    stopTone();
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = "sine"; osc.frequency.value = 340;
    gain.gain.value = 0.04;
    const lfo = ctx.createOscillator(), lfoG = ctx.createGain();
    lfo.frequency.value = 2.2; lfoG.gain.value = 0.03;
    lfo.connect(lfoG); lfoG.connect(gain.gain);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); lfo.start();
    audioRef.current = { ctx, osc, gain };
  };

  useEffect(() => () => stopTone(), []);
  useEffect(() => {
    if (!playing) { stopTone(); return; }
    startTone();
    const x = setInterval(() => setPos((p) => {
      if (p + speed >= total) { setPlaying(false); return total; }
      return p + speed;
    }), 1000);
    return () => { clearInterval(x); stopTone(); };
  }, [playing, speed]);

  const tx = [
    { who: "agent", en: "Hello, thank you for calling. How can I help today?", th: "สวัสดีค่ะ ขอบคุณที่โทรเข้ามานะคะ ให้ช่วยเรื่องอะไรดีคะ" },
    { who: "cust",  en: "I'm calling about my order — it still hasn't arrived.", th: "โทรมาเรื่องออเดอร์ค่ะ ยังไม่ได้รับของเลย" },
    { who: "agent", en: "Let me check that for you right now. Could I have the order number?", th: "เดี๋ยวตรวจสอบให้ทันทีนะคะ ขอเลขที่คำสั่งซื้อด้วยค่ะ" },
    { who: "cust",  en: `It's ${rec.ticketId || "SO241234"}.`, th: `เลข ${rec.ticketId || "SO241234"} ค่ะ` },
    { who: "agent", en: "Found it — the parcel is out for delivery and should reach you tomorrow. I'll message you the tracking link as well.", th: "เจอแล้วค่ะ พัสดุกำลังนำจ่าย น่าจะถึงพรุ่งนี้นะคะ เดี๋ยวส่งลิงก์ติดตามให้ทางแชทด้วยค่ะ" },
  ];

  return (
    <div className="fixed bottom-0 left-0 right-0 z-[70]" style={{ background: "var(--navy)", color: "#fff", boxShadow: "0 -8px 30px -8px rgba(15,23,42,.5)" }}>
      {showTx && (
        <div className="border-b px-6 py-4 max-h-56 overflow-auto scroll" style={{ borderColor: "rgba(255,255,255,.12)", background: "var(--navy-2)" }}>
          <div className="flex items-center gap-2 mb-3">
            <b className="text-[13px]">{t("transcript")}</b>
            <span className="text-[11px]" style={{ color: "#99F6E4" }}>{t("transcriptNote")}</span>
          </div>
          <div className="space-y-2" style={{ maxWidth: 760 }}>
            {tx.map((m, i) => (
              <div key={i} className="flex gap-2.5 text-[13px]">
                <b className="flex-none" style={{ width: 74, color: m.who === "agent" ? "#7EE2AC" : "#C9A6E8" }}>
                  {m.who === "agent" ? (rec.by ? uname(rec.by) : t("supportTeam")) : rec.name}
                </b>
                <span style={{ color: "#DCDBF0" }}>{LANG.cur === "th" ? m.th : m.en}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center gap-4 px-6 py-3">
        <button onClick={() => setPlaying(!playing)} className="rounded-full grid place-items-center flex-none"
                style={{ width: 42, height: 42, background: "var(--blue)" }} aria-label={playing ? t("holdOff") : t("playRec")}>
          {playing ? <Pause size={17} /> : <Play size={17} style={{ marginLeft: 2 }} />}
        </button>

        <div className="min-w-0" style={{ width: 210 }}>
          <div className="text-[13px] font-bold truncate">{t("recOf", rec.name)}</div>
          <div className="text-[11px]" style={{ color: "#99F6E4" }}>
            {clock(rec.at)}{rec.ticketId ? ` · ${rec.ticketId}` : ""} · {rec.by ? uname(rec.by) : "—"}
          </div>
        </div>

        <span className="text-[12px] flex-none" style={{ fontVariantNumeric: "tabular-nums", color: "#99F6E4" }}>{mmss(Math.floor(pos))}</span>
        <input type="range" min={0} max={total} value={pos} onChange={(e) => setPos(+e.target.value)}
               className="flex-1" style={{ accentColor: "#9A5FBE" }} aria-label={t("recOf", rec.name)} />
        <span className="text-[12px] flex-none" style={{ fontVariantNumeric: "tabular-nums", color: "#99F6E4" }}>{mmss(total)}</span>

        <div className="flex gap-1 flex-none">
          {[1, 1.5, 2].map((s) => (
            <button key={s} onClick={() => setSpeed(s)} className="px-2 py-1 rounded-md text-[11.5px] font-bold"
                    style={{ background: speed === s ? "#fff" : "rgba(255,255,255,.12)", color: speed === s ? "var(--navy)" : "#fff" }}>
              {s}×
            </button>
          ))}
        </div>

        <button onClick={() => setShowTx(!showTx)} className="btn flex-none" style={{ padding: "7px 12px", background: showTx ? "#fff" : "rgba(255,255,255,.12)", color: showTx ? "var(--navy)" : "#fff", fontSize: 12.5 }}>
          <StickyNote size={13} />{t("transcript")}
        </button>
        <button onClick={onClose} className="p-2 rounded-lg flex-none" style={{ color: "#99F6E4" }} aria-label={t("closePlayer")}><X size={17} /></button>
      </div>

      <div className="px-6 pb-2.5 flex items-center gap-4 text-[10.5px]" style={{ color: "#94A3B8" }}>
        <span className="flex items-center gap-1.5"><Radio size={10} />{t("demoAudio")}</span>
        <span className="flex items-center gap-1.5"><ShieldCheck size={10} />{t("playbackLogged")}</span>
      </div>
    </div>
  );
}

/* ═══════════════════════ REPORTS ═══════════════════════ */

function Reports({ tickets: realTickets, trend: realTrend, toast }) {
  const [period, setPeriod] = useState("daily");
  const [demo, setDemo] = useState(realTickets.length < 20);
  // generate demo data only when demo mode is actually on — generating it
  // eagerly meant a seeding crash killed the tab even with demo off
  const demoAll = useMemo(() => (demo ? seedDemoTickets(420, 90) : []), [demo]);
  const win = period === "daily" ? 14 : 30;
  const demoSet = useMemo(() => {
    const from = Date.now() - win * 86400000;
    const tk = demoAll.filter((x) => x.createdAt >= from);
    return { tickets: tk, trend: computeTrend(tk, win) };
  }, [demoAll, win]);
  const tickets = demo ? demoSet.tickets : realTickets;
  const trend = demo ? demoSet.trend : realTrend;

  const perf = AGENTS.map((a) => {
    const ts = tickets.filter((x) => x.owner === a.id);
    const ansd = ts.filter((x) => x.firstResponseMin != null);
    const met = ansd.filter((x) => frtOf(x) <= PRI[x.priority].fr);
    const done = ts.filter((x) => ["resolved", "closed"].includes(x.status));
    const withRes = done.filter((x) => x.resolveMin);
    const rated = ts.filter((x) => x.csat);
    return {
      id: a.id, name: tv(a.n), team: tv(TEAMS[a.team]), total: ts.length,
      done: done.length,
      fr: ansd.length ? Math.round(ansd.reduce((s, x) => s + frtOf(x), 0) / ansd.length) : null,
      res: withRes.length ? Math.round(withRes.reduce((s, x) => s + resOf(x), 0) / withRes.length) : null,
      sla: ansd.length ? Math.round((met.length / ansd.length) * 100) : 0,
      csat: rated.length ? +(rated.reduce((s, x) => s + x.csat, 0) / rated.length).toFixed(2) : null,
      reopen: ts.length ? Math.round((ts.filter((x) => x.reopened).length / ts.length) * 100) : 0,
    };
  }).sort((a, b) => (b.csat || 0) - (a.csat || 0));

  const rated = tickets.filter((x) => x.csat);
  const dist = [5, 4, 3, 2, 1].map((n) => ({ n, count: rated.filter((x) => x.csat === n).length }));
  const catRep = CAT_KEYS.map((k) => {
    const ts = tickets.filter((x) => x.catKey === k);
    const done = ts.filter((x) => x.resolveMin);
    return { name: tv(CAT[k]), n: ts.length, avg: done.length ? Math.round(done.reduce((s, x) => s + resOf(x), 0) / done.length) : null };
  }).sort((a, b) => b.n - a.n);

  const chanRep = CH_KEYS.map((k) => {
    const ts = tickets.filter((x) => x.channel === k);
    const ansd = ts.filter((x) => x.firstResponseMin != null);
    const rt = ts.filter((x) => x.csat);
    return {
      key: k, name: tv(CH[k].n), c: CH[k].c, n: ts.length,
      fr: ansd.length ? Math.round(ansd.reduce((s, x) => s + frtOf(x), 0) / ansd.length) : null,
      csat: rt.length ? +(rt.reduce((s, x) => s + x.csat, 0) / rt.length).toFixed(2) : null,
    };
  }).filter((c) => c.n > 0).sort((a, b) => b.n - a.n);

  const exportX = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(perf.map((p) => ({
      [t("cAgent")]: p.name, [t("cTeam")]: p.team, [t("cTotal")]: p.total, [t("cClosedN")]: p.done,
      [t("cFirstAvg")]: p.fr ?? "", [t("cResAvg")]: p.res ?? "", [t("cSlaMet")]: p.sla, CSAT: p.csat ?? "", [t("cReopen")]: p.reopen,
    }))), "Agents");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(catRep.map((c) => ({ [t("cCategory")]: c.name, [t("cCount")]: c.n, [t("cAvgRes")]: c.avg ?? "" }))), "Categories");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(chanRep.map((c) => ({ [t("cChannel2")]: c.name, [t("cCount")]: c.n, [t("cFirstAvg")]: c.fr ?? "", CSAT: c.csat ?? "" }))), "Channels");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(trend), "Daily");
    XLSX.writeFile(wb, `cs-report-${demo ? "demo-" : ""}${period}-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast(t("reportExported"));
  };

  const ansd = tickets.filter((x) => x.firstResponseMin != null);
  const done = tickets.filter((x) => x.resolveMin);

  return (
    <div className="space-y-4">
      <div className="card p-4 flex flex-wrap gap-2.5 items-center">
        <div className="flex gap-1 p-1 rounded-lg" style={{ background: "#F1F5F9" }}>
          {[["daily", t("daily")], ["monthly", t("monthly")]].map(([k, lbl]) => (
            <button key={k} onClick={() => setPeriod(k)} className="px-4 py-1.5 rounded-md text-[13px] font-semibold"
                    style={{ background: period === k ? "#fff" : "transparent", color: period === k ? "var(--blue)" : "var(--muted)", boxShadow: period === k ? "0 1px 3px rgba(15,23,42,.12)" : "none" }}>{lbl}</button>
          ))}
        </div>
        <span className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("rangeIs", period === "daily" ? t("last14") : t("last30"))}</span>
        <label className="flex items-center gap-2 ml-auto cursor-pointer select-none text-[12.5px] font-semibold" style={{ color: demo ? "var(--amber)" : "var(--muted)" }}>
          <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} style={{ accentColor: "var(--amber)" }} />
          {t("demoData")}
        </label>
        <button className="btn btn-p" onClick={exportX}><Download size={15} />{t("exportExcel")}</button>
      </div>
      {demo && (
        <div className="text-[12.5px] px-4 py-2.5 rounded-xl flex items-center gap-2" style={{ background: "var(--amber-bg)", color: "var(--amber)", fontWeight: 600 }}>
          ⚠ {t("demoDataNote")}
        </div>
      )}

      <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(205px,1fr))" }}>
        <Kpi icon={Ticket} label={t("rTotal")} value={fmt(tickets.length)} unit={t("uCases")} tint="var(--blue)" bg="var(--sky)" />
        <Kpi icon={Timer} label={t("rFirstAvg")} value={dur(Math.round(ansd.reduce((s, x) => s + frtOf(x), 0) / (ansd.length || 1)))} tint="var(--cyan)" bg="var(--cyan-bg)" />
        <Kpi icon={CheckCircle2} label={t("rResAvg")} value={dur(Math.round(done.reduce((s, x) => s + resOf(x), 0) / (done.length || 1)))} tint="var(--green)" bg="var(--green-bg)" />
        <Kpi icon={Repeat} label={t("rReopen")} value={Math.round((tickets.filter((x) => x.reopened).length / (tickets.length || 1)) * 100)} unit="%" tint="var(--amber)" bg="var(--amber-bg)" />
      </div>

      <div className="grid gap-4" style={{ gridTemplateColumns: "1.5fr 1fr" }}>
        <div className="card p-5">
          <h3 className="font-bold text-[15px] mb-4">{t("csatTrend")}</h3>
          <ResponsiveContainer width="100%" height={218}>
            <LineChart data={trend} margin={{ top: 4, right: 6, left: -22, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 4" stroke="#E2E8F0" vertical={false} />
              <XAxis dataKey="day" tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
              <YAxis domain={[1, 5]} tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
              <Tooltip contentStyle={{ borderRadius: 10, border: "1px solid #E2E8F0", fontSize: 12.5 }} />
              <Line type="monotone" dataKey="csat" name="CSAT" stroke="#E8940C" strokeWidth={2.6} dot={{ r: 2.5 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <div className="card p-5">
          <h3 className="font-bold text-[15px] mb-4">{t("csatDist")}</h3>
          {dist.map((d) => (
            <div key={d.n} className="flex items-center gap-3 mb-2.5">
              <span className="flex items-center gap-1 text-[12.5px] font-semibold" style={{ width: 26 }}>{d.n}<Star size={11} fill="#E8940C" style={{ color: "#E8940C" }} /></span>
              <div className="flex-1 rounded-full overflow-hidden" style={{ height: 9, background: "#E2E8F0" }}>
                <div style={{ width: `${rated.length ? (d.count / rated.length) * 100 : 0}%`, height: "100%", background: d.n >= 4 ? "var(--green)" : d.n === 3 ? "var(--amber)" : "var(--red)" }} />
              </div>
              <b className="text-[12.5px]" style={{ width: 30, textAlign: "right" }}>{d.count}</b>
            </div>
          ))}
          <p className="text-[12px] mt-3" style={{ color: "var(--muted)" }}>
            {t("csatFoot", rated.length, tickets.filter((x) => ["resolved", "closed"].includes(x.status)).length)}
          </p>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="px-5 py-4 border-b" style={{ borderColor: "var(--line)" }}>
          <h3 className="font-bold text-[15px]">{t("agentPerf")}</h3>
          <p className="text-[12px] mt-0.5" style={{ color: "var(--muted)" }}>{t("agentPerfSub")}</p>
        </div>
        <div className="overflow-x-auto scroll">
          <table className="tbl">
            <thead><tr><th style={{ width: 44 }}>#</th><th>{t("cAgent")}</th><th>{t("cTeam")}</th><th className="text-right">{t("cTotal")}</th>
              <th className="text-right">{t("cClosedN")}</th><th className="text-right">{t("cFirstAvg")}</th><th className="text-right">{t("cResAvg")}</th>
              <th className="text-right">{t("cSlaMet")}</th><th>{t("cCsat")}</th><th className="text-right">{t("cReopen")}</th></tr></thead>
            <tbody>
              {perf.map((p, i) => (
                <tr key={p.id}>
                  <td><span className="pill" style={{ background: i < 3 ? "var(--sky)" : "var(--slate-bg)", color: i < 3 ? "var(--blue)" : "var(--muted)" }}>{i + 1}</span></td>
                  <td className="font-semibold">{p.name}</td>
                  <td style={{ color: "var(--muted)" }}>{p.team}</td>
                  <td className="text-right">{p.total}</td>
                  <td className="text-right font-semibold">{p.done}</td>
                  <td className="text-right">{dur(p.fr)}</td>
                  <td className="text-right">{dur(p.res)}</td>
                  <td className="text-right">
                    <div className="flex items-center gap-2 justify-end">
                      <div className="rounded-full overflow-hidden" style={{ width: 42, height: 5, background: "#E2E8F0" }}>
                        <div style={{ width: `${p.sla}%`, height: "100%", background: p.sla >= 85 ? "var(--green)" : p.sla >= 70 ? "var(--amber)" : "var(--red)" }} />
                      </div><b className="text-[12.5px]">{p.sla}%</b>
                    </div>
                  </td>
                  <td>{p.csat ? <span className="flex items-center gap-1.5"><Stars n={Math.round(p.csat)} size={11} /><b className="text-[12.5px]">{p.csat}</b></span> : <span style={{ color: "var(--muted)" }}>—</span>}</td>
                  <td className="text-right" style={{ color: p.reopen > 10 ? "var(--red)" : "var(--muted)", fontWeight: p.reopen > 10 ? 600 : 400 }}>{p.reopen}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="px-5 py-4 border-b" style={{ borderColor: "var(--line)" }}><h3 className="font-bold text-[15px]">{t("byCategory")}</h3></div>
        <table className="tbl">
          <thead><tr><th>{t("cCategory")}</th><th className="text-right">{t("cCount")}</th><th className="text-right">{t("cShare")}</th><th className="text-right">{t("cAvgRes")}</th><th style={{ width: 200 }}></th></tr></thead>
          <tbody>
            {catRep.map((c) => (
              <tr key={c.name}>
                <td className="font-semibold">{c.name}</td>
                <td className="text-right">{c.n}</td>
                <td className="text-right">{Math.round((c.n / (tickets.length || 1)) * 100)}%</td>
                <td className="text-right">{dur(c.avg)}</td>
                <td><div className="rounded-full overflow-hidden" style={{ height: 6, background: "#E2E8F0" }}>
                  <div style={{ width: `${(c.n / (catRep[0].n || 1)) * 100}%`, height: "100%", background: "var(--blue)" }} /></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card overflow-hidden">
        <div className="px-5 py-4 border-b" style={{ borderColor: "var(--line)" }}><h3 className="font-bold text-[15px]">{t("byChannel2")}</h3></div>
        <table className="tbl">
          <thead><tr><th>{t("cChannel2")}</th><th className="text-right">{t("cCount")}</th><th className="text-right">{t("cShare")}</th><th className="text-right">{t("cFirstAvg")}</th><th className="text-right">{t("cCsat")}</th><th style={{ width: 200 }}></th></tr></thead>
          <tbody>
            {chanRep.map((c) => (
              <tr key={c.key}>
                <td className="font-semibold"><span className="flex items-center gap-2"><span className="dot" style={{ background: c.c }} />{c.name}</span></td>
                <td className="text-right">{c.n}</td>
                <td className="text-right">{Math.round((c.n / (tickets.length || 1)) * 100)}%</td>
                <td className="text-right">{dur(c.fr)}</td>
                <td className="text-right">{c.csat ?? "—"}</td>
                <td><div className="rounded-full overflow-hidden" style={{ height: 6, background: "#E2E8F0" }}>
                  <div style={{ width: `${(c.n / (chanRep[0]?.n || 1)) * 100}%`, height: "100%", background: c.c }} /></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ═══════════════════════ PEOPLE ═══════════════════════ */

function UsersView({ users, setUsers, me, toast }) {
  const canEdit = me.role === "admin";          // NiRM managers
  const [add, setAdd] = useState(false);
  const [pick, setPick] = useState("");
  const [edit, setEdit] = useState(null);       // { id, name }
  const [showHidden, setShowHidden] = useState(false);
  const [busy, setBusy] = useState(false);

  const hidden = ROSTER.filter((u) => PEOPLE_OVR.exclude.includes(u.id));
  const addable = ROSTER.filter((u) => !isMember(u) && !PEOPLE_OVR.exclude.includes(u.id));

  const commit = async (next, msg) => {
    setBusy(true);
    try { await savePeopleOverrides(next, me.email); setUsers(USERS); if (msg) toast(msg); }
    catch (e) { toast(e.message || "Save failed", "error"); }
    setBusy(false);
  };
  const addPerson = () => {
    const u = ROSTER.find((x) => x.id === pick); if (!u) return;
    commit({ ...PEOPLE_OVR, include: [...new Set([...PEOPLE_OVR.include, u.id])], exclude: PEOPLE_OVR.exclude.filter((x) => x !== u.id) }, t("userAdded"));
    setAdd(false); setPick("");
  };
  const removePerson = (u) => {
    if (u.id === me.id) return;
    commit({ ...PEOPLE_OVR, include: PEOPLE_OVR.include.filter((x) => x !== u.id), exclude: [...new Set([...PEOPLE_OVR.exclude, u.id])] }, t("usersRemoved", tv(u.n)));
  };
  const restore = (u) => commit({ ...PEOPLE_OVR, exclude: PEOPLE_OVR.exclude.filter((x) => x !== u.id) }, t("usersSaved"));
  const saveName = () => {
    const names = { ...PEOPLE_OVR.names };
    const v = (edit.name || "").trim();
    if (v) names[edit.id] = v; else delete names[edit.id];
    commit({ ...PEOPLE_OVR, names }, t("usersSaved")); setEdit(null);
  };

  return (
    <div className="space-y-4">
      <div className="card p-4 flex items-start gap-3 flex-wrap">
        <div className="min-w-0">
          <h3 className="font-bold text-[15px]">{t("usersTitle")}</h3>
          <p className="text-[12.5px] mt-0.5" style={{ color: "var(--muted)" }}>
            {t("usersSub", users.filter((u) => u.active).length, users.length)} · {t("usersFromRoster")}
          </p>
        </div>
        {canEdit && (
          <div className="ml-auto flex items-center gap-2">
            {hidden.length > 0 && (
              <button className="btn btn-g" style={{ fontSize: 12.5 }} onClick={() => setShowHidden((v) => !v)}>{t("usersHiddenN", hidden.length)} {showHidden ? "▴" : "▾"}</button>
            )}
            <button className="btn btn-p" onClick={() => setAdd(true)}><UserPlus size={15} />{t("addUser")}</button>
          </div>
        )}
      </div>
      <div className="card overflow-hidden">
        <table className="tbl">
          <thead><tr><th>{t("cName")}</th><th>{t("cEmail")}</th><th>{t("cTeam")}</th><th>{t("cRole")}</th><th>{t("cStatus")}</th>{canEdit && <th style={{ width: 90 }} />}</tr></thead>
          <tbody>
            {!users.length && (
              <tr><td colSpan={canEdit ? 6 : 5} className="text-center py-6" style={{ color: "var(--muted)" }}>{t("usersLoading")}</td></tr>
            )}
            {users.map((u) => {
              const added = !isDefaultMember(u);
              return (
              <tr key={u.id}>
                <td className="font-semibold">
                  {tv(u.n)}
                  {u.id === me.id && <span className="pill ml-2" style={{ background: "var(--sky)", color: "var(--blue)" }}>{t("youTag")}</span>}
                  {added && <span className="pill ml-2" style={{ background: "var(--violet-bg)", color: "var(--violet)" }}>{t("usersAdded")}</span>}
                  {u.fullName && <div className="text-[11.5px] font-normal" style={{ color: "var(--muted)" }}>{u.fullName}</div>}
                </td>
                <td style={{ color: "var(--muted)" }}>{u.email || "—"}</td>
                <td>{tv(TEAMS[u.team]) || u.team}</td>
                <td>{tv(ROLE_LABELS[u.nirmRole]) || u.nirmRole}</td>
                <td><span className="pill" style={{ background: u.active ? "var(--green-bg)" : "var(--slate-bg)", color: u.active ? "var(--green)" : "var(--muted)" }}>
                  <span className="dot" style={{ background: u.active ? "var(--green)" : "#94A3B8" }} />{u.active ? t("activeSt") : t("inactiveSt")}</span></td>
                {canEdit && (
                  <td>
                    <div className="flex items-center gap-1 justify-end">
                      <button className="p-1.5 rounded-lg hover:bg-slate-100" title={t("editBtn")} disabled={busy} onClick={() => setEdit({ id: u.id, name: PEOPLE_OVR.names[u.id] || "" })} style={{ color: "var(--blue)" }}><Edit3 size={14} /></button>
                      {u.id !== me.id && <button className="p-1.5 rounded-lg hover:bg-slate-100" title={t("usersRemove")} disabled={busy} onClick={() => removePerson(u)} style={{ color: "var(--red)" }}><X size={14} /></button>}
                    </div>
                  </td>
                )}
              </tr>
            ); })}
            {canEdit && showHidden && hidden.map((u) => (
              <tr key={"h-" + u.id} style={{ opacity: .55 }}>
                <td className="font-semibold">{tv(u.n)}{u.fullName && <div className="text-[11.5px] font-normal" style={{ color: "var(--muted)" }}>{u.fullName}</div>}</td>
                <td style={{ color: "var(--muted)" }}>{u.email || "—"}</td>
                <td>{tv(TEAMS[u.team]) || u.team}</td>
                <td>{tv(ROLE_LABELS[u.nirmRole]) || u.nirmRole}</td>
                <td><span className="pill" style={{ background: "var(--slate-bg)", color: "var(--muted)" }}>{t("usersRemove")}</span></td>
                <td><div className="flex justify-end"><button className="btn btn-g" style={{ padding: "4px 10px", fontSize: 12 }} disabled={busy} onClick={() => restore(u)}>{t("usersRestore")}</button></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {add && (
        <Modal title={t("addUser")} sub={t("usersAddPick")} onClose={() => setAdd(false)} w={480}>
          {addable.length === 0 ? (
            <p className="text-[13px]" style={{ color: "var(--muted)" }}>{t("usersAddNone")}</p>
          ) : (
            <select className="fld" value={pick} onChange={(e) => setPick(e.target.value)} size={Math.min(10, addable.length + 1)}>
              <option value="">—</option>
              {addable.map((u) => <option key={u.id} value={u.id}>{tv(u.n)}{u.fullName ? ` · ${u.fullName}` : ""} — {tv(TEAMS[u.team]) || u.team}{u.active ? "" : ` (${t("inactiveSt")})`}</option>)}
            </select>
          )}
          <div className="flex gap-2 justify-end mt-6">
            <button className="btn btn-g" onClick={() => setAdd(false)}>{t("cancel")}</button>
            <button className="btn btn-p" disabled={!pick || busy} onClick={addPerson}>{t("addUser")}</button>
          </div>
        </Modal>
      )}
      {edit && (
        <Modal title={t("editBtn")} sub={tv(ROSTER.find((u) => u.id === edit.id)?.n)} onClose={() => setEdit(null)} w={440}>
          <label className="lbl">{t("usersNameLbl")}</label>
          <input className="fld" autoFocus value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} onKeyDown={(e) => e.key === "Enter" && saveName()} />
          <p className="text-[11.5px] mt-1" style={{ color: "var(--muted)" }}>{t("usersNameHint")}</p>
          <div className="flex gap-2 justify-end mt-6">
            <button className="btn btn-g" onClick={() => setEdit(null)}>{t("cancel")}</button>
            <button className="btn btn-p" disabled={busy} onClick={saveName}>{t("save")}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ═══════════════════════ SETTINGS ═══════════════════════ */

function CallRouting({ routing, setRouting, ringFor, setRingFor, maxWait, setMaxWait, toast }) {
  const rules = [["idle", t("rIdle"), t("rIdleD")], ["load", t("rLoad2"), t("rLoadD2")],
                 ["round", t("rRound2"), t("rRoundD2")], ["manual", t("rManual2"), t("rManualD2")]];
  return (
    <div className="card p-6">
      <div className="flex items-center gap-3 mb-5">
        <div className="kpi-ic" style={{ background: "var(--green-bg)" }}><PhoneIncoming size={20} style={{ color: "var(--green)" }} /></div>
        <div><h3 className="font-bold text-[15px]">{t("routingTitle")}</h3>
          <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("routingSub")}</p></div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {rules.map(([k, ti, d]) => (
          <button key={k} onClick={() => { setRouting(k); toast(t("ruleChanged", ti)); }} className="text-left p-3.5 rounded-xl border"
                  style={{ borderColor: routing === k ? "var(--blue)" : "var(--line)", background: routing === k ? "var(--sky)" : "#fff" }}>
            <b className="text-[13px]">{ti}</b><p className="text-[11.5px] mt-0.5" style={{ color: "var(--muted)" }}>{d}</p>
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3 mt-5">
        <div><label className="lbl">{t("ringFor")}</label>
          <div className="flex items-center gap-2">
            <input className="fld" type="number" min={5} max={60} value={ringFor} onChange={(e) => setRingFor(Math.max(5, +e.target.value || 20))} />
            <span className="text-[12.5px] flex-none" style={{ color: "var(--muted)" }}>{t("secs")}</span>
          </div></div>
        <div><label className="lbl">{t("maxWaitLbl")}</label>
          <div className="flex items-center gap-2">
            <input className="fld" type="number" min={20} max={600} value={maxWait} onChange={(e) => setMaxWait(Math.max(20, +e.target.value || 90))} />
            <span className="text-[12.5px] flex-none" style={{ color: "var(--muted)" }}>{t("secs")}</span>
          </div></div>
      </div>
    </div>
  );
}

function Telephony({ sip, setSip, toast }) {
  const [f, setF] = useState(sip);
  const test = () => {
    if (!f.host.trim()) return toast(t("sipNeedHost"), "error");
    setSip({ ...f, connected: true });
    toast(t("sipConnected", f.provider, `${f.host}:${f.port}`));
  };
  return (
    <div className="card p-6">
      <div className="flex items-center gap-3 mb-5">
        <div className="kpi-ic" style={{ background: "var(--sky)" }}><Server size={20} style={{ color: "var(--blue)" }} /></div>
        <div><h3 className="font-bold text-[15px]">{t("telTitle")}</h3>
          <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("telSub")}</p></div>
        <span className="pill ml-auto" style={{ background: sip.connected ? "var(--green-bg)" : "var(--amber-bg)", color: sip.connected ? "var(--green)" : "var(--amber)" }}>
          <span className="dot" style={{ background: sip.connected ? "var(--green)" : "var(--amber)" }} />{sip.connected ? t("telConnected") : t("telPending")}
        </span>
      </div>

      <label className="lbl">{t("provider")}</label>
      <div className="grid grid-cols-3 gap-2 mb-4">
        {["3CX", "Asterisk", "SIP Trunk"].map((p) => (
          <button key={p} onClick={() => setF({ ...f, provider: p })} className="py-2.5 rounded-xl border text-[13px] font-semibold"
                  style={{ borderColor: f.provider === p ? "var(--blue)" : "var(--line)", background: f.provider === p ? "var(--sky)" : "#fff", color: f.provider === p ? "var(--blue)" : "var(--ink)" }}>{p}</button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="col-span-2"><label className="lbl">{t("sipServer")}</label><input className="fld" value={f.host} onChange={(e) => setF({ ...f, host: e.target.value })} placeholder="pbx.company.co.th" /></div>
        <div><label className="lbl">{t("sipPort")}</label><input className="fld" value={f.port} onChange={(e) => setF({ ...f, port: e.target.value })} /></div>
        <div><label className="lbl">{t("sipProto")}</label>
          <select className="fld" value={f.proto} onChange={(e) => setF({ ...f, proto: e.target.value })}><option>WSS</option><option>TLS</option><option>UDP</option></select></div>
        <div><label className="lbl">{t("sipExt")}</label><input className="fld" value={f.ext} onChange={(e) => setF({ ...f, ext: e.target.value })} /></div>
        <div><label className="lbl">{t("sipSecret")}</label><input className="fld" type="password" value={f.secret} onChange={(e) => setF({ ...f, secret: e.target.value })} /></div>
        <div className="col-span-2"><label className="lbl">{t("callerId")}</label><input className="fld" value={f.cid} onChange={(e) => setF({ ...f, cid: e.target.value })} /></div>
      </div>

      <div className="flex items-center gap-3 mt-4 p-3.5 rounded-xl" style={{ background: "#FBFAFD", border: "1px solid var(--line)" }}>
        <Headphones size={17} style={{ color: "var(--blue)" }} className="flex-none" />
        <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("recNote")}</p>
      </div>

      <div className="flex gap-2 mt-5">
        <button className="btn btn-p" onClick={test}><Radio size={15} />{t("testSave")}</button>
        <button className="btn btn-g" onClick={() => { setSip({ ...f, connected: false }); toast(t("sipDropped")); }}>{t("disconnect")}</button>
      </div>
    </div>
  );
}

/* "My signature" — the team shares a set of template shells; each person fills
   in their own name / role / phone, or writes a fully custom block. Everything
   lives in kv_state so the edge function resolves exactly the same text when it
   signs the outgoing email. */
const SIG_ALL = "__default__";   // "all mailboxes" scope in the picker

function SignatureSettings({ me, toast }) {
  const [cfg, setCfg] = useState(null);
  const [mine, setMine] = useState({
    mode: "template", layout: "full", name: "", role: "", phone: "",
    company: "", address: "", web: "", custom: "",
  });
  // per-mailbox overrides: { "enfa.cs@crea.asia": {…same shape as `mine`} }
  const [perBox, setPerBox] = useState({});
  const [box, setBox] = useState(SIG_ALL);
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);

  const key = (me.email || me.id || "").toLowerCase();

  /* org-wide bits of the signature config (logos) — saved immediately,
     independent of the personal signature form below. Logos are per-mailbox:
     cfg.logoByMailbox[box] = { url, width } overrides the default
     logoUrl/logoWidth, so Enfa mail can carry the Enfa logo. */
  const saveOrg = async (patch) => {
    const next = { ...cfg, ...patch };
    const { error } = await supabase.from("kv_state")
      .upsert({ key: "nirm-crm-signatures", value: next }, { onConflict: "key" });
    if (error) toast(error.message, "error");
    else { setCfg(next); toast(t("sigLogoSaved")); }
  };
  const logoBox = box;   // one selector: the logo follows the "Signature for" mailbox choice
  const logoOwn = logoBox === SIG_ALL ? null : (cfg?.logoByMailbox || {})[logoBox] || null;   // this box's own logo
  const logoUrlShown = logoBox === SIG_ALL ? cfg?.logoUrl : (logoOwn?.url ?? cfg?.logoUrl);   // what actually sends
  const logoWShown = logoBox === SIG_ALL ? (Number(cfg?.logoWidth) || 150) : (Number(logoOwn?.width) || Number(cfg?.logoWidth) || 150);
  const saveLogo = (entryOrNull) => {
    if (logoBox === SIG_ALL) {
      return saveOrg({ logoUrl: entryOrNull?.url ?? "", logoWidth: entryOrNull?.width ?? (Number(cfg?.logoWidth) || 150) });
    }
    const map = { ...(cfg?.logoByMailbox || {}) };
    if (entryOrNull) map[logoBox] = entryOrNull; else delete map[logoBox];
    return saveOrg({ logoByMailbox: map });
  };
  const uploadLogo = async (file) => {
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) { toast(t("sigLogoType"), "error"); return; }
    if (file.size > 1024 * 1024) { toast(t("sigLogoBig"), "error"); return; }
    setLogoBusy(true);
    const ext = (file.name.split(".").pop() || "png").toLowerCase();
    const slug = logoBox === SIG_ALL ? "default" : logoBox.split("@")[0].replace(/[^a-z0-9.-]/gi, "");
    const path = `signature/logo-${slug}-${Date.now()}.${ext}`;
    const up = await supabase.storage.from("brand-assets").upload(path, file, { contentType: file.type, upsert: true });
    setLogoBusy(false);
    if (up.error) { toast(up.error.message, "error"); return; }
    const { data } = supabase.storage.from("brand-assets").getPublicUrl(path);
    saveLogo({ url: data.publicUrl, width: logoWShown });
  };

  useEffect(() => {
    supabase.from("kv_state").select("value").eq("key", "nirm-crm-signatures").maybeSingle()
      .then(({ data }) => {
        const v = data?.value;
        if (!v) return;
        setCfg(v);
        const x = (v.byAgent || {})[key] || {};
        const d = v.orgDefaults || {};
        // stored records are resolved (mode:"custom"); turn one back into form fields
        const toForm = (r) => ({
          mode: r.mode === "custom" && r.handwritten ? "custom" : "template",
          layout: r.layout || "full",
          name: r.name || tv(me.n),
          role: r.role || "",
          phone: r.phone || "",
          company: r.company ?? d.company ?? "CREA Co.,Ltd.",
          address: r.address ?? d.address ?? "712/1 TBI Building (Peterson) 6th Floor, Sukhumvit 26 and 28 Road, Klongton, Klongtoey, Bangkok 10110",
          web: r.web ?? d.web ?? "www.crea.asia",
          custom: r.custom || "",
        });
        setMine(toForm(x));
        setPerBox(Object.fromEntries(
          Object.entries(x.boxes || {}).map(([b, r]) => [b, toForm(r)])
        ));
      })
      .catch(() => {});
  }, [key]);

  /* Build the signature text from this person's own fields. {{brand}} and
     {{mailbox}} stay as placeholders so the brand line still follows whichever
     mailbox the email goes out from. */
  const compose = (m) => {
    if (m.mode === "custom") return m.custom;
    const L = [];
    L.push(m.name || tv(me.n));
    if (m.role) L.push(m.role);
    L.push(`{{brand}}${m.company ? ` — ${m.company}` : ""}`);
    if (m.layout === "full" && m.address) L.push(m.address);
    const tail = [];
    if (m.phone) tail.push(`Mobile: ${m.phone}`);
    if (m.layout === "compact" && m.web) tail.push(m.web);
    if (tail.length) L.push(tail.join(" · "));
    if (m.layout === "full" && m.web) L.push(m.web);
    return L.join("\n");
  };

  /* Which record the form is editing right now: the default, or one mailbox's
     own details. A mailbox with no entry in perBox simply inherits. */
  const overridden = box !== SIG_ALL && !!perBox[box];
  const active = overridden ? perBox[box] : mine;
  const setActive = (patch) => {
    if (overridden) setPerBox((p) => ({ ...p, [box]: { ...p[box], ...patch } }));
    else setMine((p) => ({ ...p, ...patch }));
  };
  const toggleOverride = (on) => setPerBox((p) => {
    const n = { ...p };
    if (on) n[box] = { ...mine };          // start from the default, then diverge
    else delete n[box];
    return n;
  });

  useEffect(() => {
    if (!cfg) return;
    const id = setTimeout(() => {
      const asBox = box === SIG_ALL ? OUTBOUND_MAILBOXES[0] : box;
      const brand = cfg.brandByMailbox?.[asBox] || "CREA Customer Care";
      setPreview(compose(active)
        .replace(/\{\{\s*brand\s*\}\}/gi, brand)
        .replace(/\{\{\s*mailbox\s*\}\}/gi, asBox)
        .replace(/\{\{\s*(name|agent)\s*\}\}/gi, active.name || tv(me.n))
        .replace(/\{\{\s*role\s*\}\}/gi, active.role || "")
        .replace(/\{\{\s*phone\s*\}\}/gi, active.phone || "")
        .split("\n").map((l) => l.replace(/\s*·\s*$/, "").trimEnd()).filter(Boolean).join("\n"));
    }, 120);
    return () => clearTimeout(id);
  }, [cfg, active, box]);

  const save = async () => {
    if (!cfg) return;
    setBusy(true);
    // stored as resolved custom blocks: what you see here is what sends
    const resolve = (m) => ({ ...m, mode: "custom", handwritten: m.mode === "custom", custom: compose(m) });
    const rec = {
      ...resolve(mine),
      boxes: Object.fromEntries(Object.entries(perBox).map(([b, m]) => [b, resolve(m)])),
    };
    const next = { ...cfg, byAgent: { ...(cfg.byAgent || {}), [key]: rec } };
    const { error } = await supabase.from("kv_state")
      .upsert({ key: "nirm-crm-signatures", value: next }, { onConflict: "key" });
    setBusy(false);
    if (!error) setCfg(next);
    toast(error ? error.message : t("sigSaved"), error ? "error" : "ok");
  };

  if (!cfg) return null;

  // only mailboxes we can actually send from — no point previewing a brand box
  // that has no SendGrid sender and no forwarding behind it
  const sendBoxes = Array.isArray(cfg.sendFrom) && cfg.sendFrom.length ? cfg.sendFrom : OUTBOUND_MAILBOXES;

  return (
    <div className="card p-6">
      <div className="flex items-center gap-3 mb-4">
        <div className="kpi-ic" style={{ background: "var(--sky)" }}><Mail size={20} style={{ color: "var(--blue)" }} /></div>
        <div className="flex-1">
          <h3 className="font-bold text-[15px]">{t("sigMine")}</h3>
          <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("sigMineSub")}</p>
        </div>
        {/* whose record this form edits — the NiRM login. Makes a shared or
            leftover login instantly visible instead of a mystery. */}
        <span className="pill flex-none" style={{ background: "var(--sky)", color: "var(--blue)" }}>{key}</span>
      </div>

      {/* Which mailbox am I editing? The default covers every box; pick a
          mailbox to give it its own name, role, phone — anything. The logo
          card below follows this same choice: pick once, edit both. */}
      <label className="lbl">{t("sigScope")}</label>
      <select className="fld" value={box} onChange={(e) => setBox(e.target.value)}>
        <option value={SIG_ALL}>{t("sigScopeAll")}</option>
        {sendBoxes.map((m) => (
          <option key={m} value={m}>
            {(cfg.brandByMailbox?.[m] || m.split("@")[0])} — {m}{perBox[m] ? " ✳" : ""}
          </option>
        ))}
      </select>

      {box === SIG_ALL ? (
        <p className="text-[11.5px] mt-1.5 mb-3" style={{ color: "var(--muted)" }}>{t("sigDefaultNote")}</p>
      ) : (
        <div className="mt-2 mb-3 px-3 py-2.5 rounded-lg" style={{ background: "var(--slate-bg)" }}>
          <label className="flex items-center gap-2 text-[12.5px] font-semibold" style={{ cursor: "pointer" }}>
            <input type="checkbox" checked={overridden} onChange={(e) => toggleOverride(e.target.checked)} />
            {t("sigOverride")}
          </label>
          {!overridden && (
            <p className="text-[11.5px] mt-1" style={{ color: "var(--muted)" }}>
              {t("sigInherit", cfg.brandByMailbox?.[box] || box.split("@")[0])}
            </p>
          )}
        </div>
      )}

      {/* ── signature logo — follows the mailbox chosen above; default scope
             edits the org-wide fallback logo ── */}
      {me.role !== "agent" && (
        <div className="mb-4 mt-1 p-4 rounded-xl border" style={{ borderColor: "var(--line)" }}>
          <p className="font-bold text-[13.5px]">{t("sigLogoTitle")}{logoBox !== SIG_ALL ? ` — ${cfg.brandByMailbox?.[logoBox] || logoBox.split("@")[0]}` : ""}</p>
          <p className="text-[11.5px] mb-3" style={{ color: "var(--muted)" }}>{t("sigLogoSub")}</p>
          <div className="flex items-center gap-4 flex-wrap">
            {logoUrlShown
              ? <img src={logoUrlShown} alt="logo" style={{ width: logoWShown, maxHeight: 90, objectFit: "contain", border: "1px solid var(--line)", borderRadius: 8, padding: 6, background: "#fff", opacity: logoBox !== SIG_ALL && !logoOwn ? .55 : 1 }} />
              : <div className="text-[12px] px-4 py-3 rounded-lg" style={{ background: "var(--slate-bg)", color: "var(--muted)" }}>{t("sigLogoNone")}</div>}
            <div className="flex flex-col gap-2">
              {logoBox !== SIG_ALL && !logoOwn && (
                <p className="text-[11.5px]" style={{ color: "var(--muted)", maxWidth: 260 }}>{t("sigLogoInherit")}</p>
              )}
              <label className="btn btn-p" style={{ cursor: "pointer" }}>
                {logoBusy ? "…" : t("sigLogoUpload")}
                <input type="file" accept="image/png,image/jpeg,image/webp" style={{ display: "none" }}
                       onChange={(e) => { uploadLogo(e.target.files && e.target.files[0]); e.target.value = ""; }} />
              </label>
              {(logoBox === SIG_ALL ? !!cfg.logoUrl : !!logoOwn) && (
                <div className="flex items-center gap-2">
                  <span className="text-[11.5px]" style={{ color: "var(--muted)" }}>{t("sigLogoWidth")}</span>
                  <input className="fld" type="number" min={60} max={400} style={{ width: 88 }}
                         value={logoWShown}
                         onChange={(e) => {
                           const w = e.target.value;
                           if (logoBox === SIG_ALL) setCfg({ ...cfg, logoWidth: w });
                           else setCfg({ ...cfg, logoByMailbox: { ...(cfg.logoByMailbox || {}), [logoBox]: { ...logoOwn, width: w } } });
                         }}
                         onBlur={(e) => {
                           const w = Math.min(400, Math.max(60, Number(e.target.value) || 150));
                           if (logoBox === SIG_ALL) saveOrg({ logoWidth: w });
                           else saveLogo({ ...logoOwn, width: w });
                         }} />
                  <span className="text-[11.5px]" style={{ color: "var(--muted)" }}>px</span>
                </div>
              )}
              {logoBox === SIG_ALL && cfg.logoUrl && (
                <button className="btn btn-g" style={{ color: "var(--red)" }} onClick={() => saveLogo(null)}>{t("sigLogoRemove")}</button>
              )}
              {logoBox !== SIG_ALL && logoOwn && (
                <button className="btn btn-g" onClick={() => saveLogo(null)}>{t("sigLogoUseDefault")}</button>
              )}
            </div>
          </div>
          <p className="text-[11px] mt-2.5" style={{ color: "var(--muted)" }}>{t("sigLogoNote")}</p>
        </div>
      )}

      {/* layout, or write the whole thing yourself */}
      <fieldset disabled={box !== SIG_ALL && !overridden} style={{ opacity: box !== SIG_ALL && !overridden ? 0.55 : 1, border: 0, padding: 0, margin: 0 }}>
        <label className="lbl">{t("sigLayout")}</label>
        <div className="flex gap-1 p-1 rounded-lg mb-3 flex-wrap" style={{ background: "#F1F5F9" }}>
          {[["full", t("sigFull")], ["compact", t("sigCompact")]].map(([k, lbl]) => {
            const on = active.mode === "template" && active.layout === k;
            return (
              <button key={k} onClick={() => setActive({ mode: "template", layout: k })}
                      className="px-3 py-1.5 rounded-md text-[12px] font-semibold"
                      style={{ background: on ? "#fff" : "transparent", color: on ? "var(--blue)" : "var(--muted)",
                               boxShadow: on ? "0 1px 3px rgba(15,23,42,.12)" : "none" }}>{lbl}</button>
            );
          })}
          <button onClick={() => setActive({ mode: "custom", custom: active.custom || compose({ ...active, mode: "template" }) })}
                  className="px-3 py-1.5 rounded-md text-[12px] font-semibold"
                  style={{ background: active.mode === "custom" ? "#fff" : "transparent",
                           color: active.mode === "custom" ? "var(--blue)" : "var(--muted)",
                           boxShadow: active.mode === "custom" ? "0 1px 3px rgba(15,23,42,.12)" : "none" }}>{t("sigCustom")}</button>
        </div>

        {active.mode === "custom" ? (
          <>
            <textarea className="fld" rows={7} style={{ fontFamily: "inherit" }} value={active.custom}
                      onChange={(e) => setActive({ custom: e.target.value })} />
            <p className="text-[11.5px] mt-1.5" style={{ color: "var(--muted)" }}>{t("sigVars")}</p>
          </>
        ) : (
          <div className="grid gap-2.5" style={{ gridTemplateColumns: "1fr 1fr" }}>
            <div><label className="lbl">{t("sigName")}</label>
              <input className="fld" value={active.name} onChange={(e) => setActive({ name: e.target.value })} /></div>
            <div><label className="lbl">{t("sigRole")}</label>
              <input className="fld" value={active.role} onChange={(e) => setActive({ role: e.target.value })} /></div>
            <div><label className="lbl">{t("sigPhone")}</label>
              <input className="fld" value={active.phone} onChange={(e) => setActive({ phone: e.target.value })} /></div>
            <div><label className="lbl">{t("sigCompany")}</label>
              <input className="fld" value={active.company} onChange={(e) => setActive({ company: e.target.value })} /></div>
            <div style={{ gridColumn: "1 / -1" }}><label className="lbl">{t("sigAddress")}</label>
              <textarea className="fld" rows={2} style={{ fontFamily: "inherit" }} value={active.address}
                        onChange={(e) => setActive({ address: e.target.value })} /></div>
            <div style={{ gridColumn: "1 / -1" }}><label className="lbl">{t("sigWeb")}</label>
              <input className="fld" value={active.web} onChange={(e) => setActive({ web: e.target.value })} /></div>
          </div>
        )}
      </fieldset>
      <p className="text-[11.5px] mt-2" style={{ color: "var(--muted)" }}>{t("sigOwn")}</p>

      {/* The brand line stays a {{brand}} placeholder until the mail is sent,
          so even the shared default signs as Enfa, Nestlé Professional or
          CREA Customer Care depending on the mailbox. */}
      <label className="lbl mt-4">
        {t("sigPreviewAs", cfg.brandByMailbox?.[box === SIG_ALL ? OUTBOUND_MAILBOXES[0] : box] || String(box).split("@")[0])}
        {overridden ? ` · ${t("sigCustomised", cfg.brandByMailbox?.[box] || box.split("@")[0])}` : ""}
      </label>
      {(() => {
        // mirror the email layout: this mailbox's logo (or the default) on the
        // left, teal divider, then the signature text — what you see is what sends
        const pvBox = box === SIG_ALL ? OUTBOUND_MAILBOXES[0] : box;
        const pvLg = (cfg.logoByMailbox || {})[pvBox] || {};
        const pvUrl = pvLg.url ?? cfg.logoUrl;
        const pvW = Number(pvLg.width) || Number(cfg.logoWidth) || 150;
        return (
          <div className="px-3 py-2.5 rounded-lg flex items-start gap-3.5" style={{ background: "#fff", border: "1px solid var(--line)", overflowX: "auto" }}>
            {pvUrl && <img src={pvUrl} alt="" style={{ width: Math.min(pvW, 180), flex: "none", objectFit: "contain" }} />}
            <pre className="whitespace-pre-wrap" style={{ color: "var(--ink)", fontFamily: "inherit", fontSize: 12.5, margin: 0,
                   borderLeft: pvUrl ? "2px solid #0D9488" : "none", paddingLeft: pvUrl ? 14 : 0 }}>{preview}</pre>
          </div>
        );
      })()}

      <button className="btn btn-p mt-3" disabled={busy} onClick={save}><Save size={15} />{t("sigSave")}</button>
    </div>
  );
}

/* "Case taxonomy" — request types and statuses, editable without a deploy.
   Retiring is a soft delete: the row stays so historic cases keep their label,
   it just stops being offered. Hard deletes are deliberately not available
   here; losing the label off every case that used it is not an undo. */
/* ── LINE login codes ──────────────────────────────────────────────────────
   Signing in to a LINE Official Account emails a one-time code to whichever
   address is registered on it, and today that means someone opens a shared
   mailbox and hunts for it while the code ticks down. Robot mail already gets
   archived to platform_notifications by the email function, so the code is
   sitting in our own database — this just pulls out the digits.

   ADMIN ONLY, deliberately. A code shown here is a working key to that LINE
   account for the next few minutes: whoever can read it can finish the login.
   It is never emailed, forwarded or written into a case. */
/* Where login codes come from, as PostgREST filter clauses.

   LINE matches the domain in sender OR body - the From address varies, but the
   domain is always somewhere in the message.

   Amaze (April, 2026-09-16) needs sender AND subject together, which is why
   this is a list of clauses rather than a list of domains.

   Amaze sends BOTH its login codes and its ~300-a-month new-order
   notifications ("คำสั่งซื้อใหม่ หมายเลข ...") from the SAME address,
   otp-no-reply@prod.amaze.shop. Matching the sender alone therefore pulls
   every order mail into this query: measured on the live table, 294 of them
   against 5 real codes. None of those 294 would ever RENDER, because pickCode
   finds no anchored code in them - but they would fill the ten rows this query
   asks for and push a genuine code off the end, which is worse than useless
   when someone is waiting on a code that expires.

   The subject separates them cleanly: every code mail is "Amaze seller
   verification code" (5 of 5 carry a code), while the order mails and the
   password-expiry reminders are Thai and contain no such word. Matching on
   "verification" rather than the full phrase keeps the filter free of spaces,
   which PostgREST is happier with inside and(). */
const OTP_SOURCES = [
  { name: "LINE", clauses: [
    "sender.ilike.%linecorp.com%", "body.ilike.%linecorp.com%",
    "sender.ilike.%line.me%", "body.ilike.%line.me%",
    "sender.ilike.%line-beta.me%", "body.ilike.%line-beta.me%",
  ] },
  { name: "Amaze", clauses: [
    "and(sender.ilike.%amaze.shop%,subject.ilike.%verification%)",
  ] },
  /* 2 Dec 2026: Shopee sub-account and TikTok Shop OTPs land in cs@ directly
     (subaccount@shopee.com, register@account.tiktok.com) — they were never
     on the card because only LINE and Amaze were listed. */
  { name: "Shopee", clauses: [
    "and(sender.ilike.%shopee%,subject.ilike.%otp%)",
    "and(sender.ilike.%shopee%,subject.ilike.%verification%)",
    "and(sender.ilike.%shopee%,subject.ilike.%รหัส%)",
  ] },
  { name: "TikTok", clauses: [
    "and(sender.ilike.%tiktok%,subject.ilike.%verification code%)",
    "and(sender.ilike.%tiktok%,subject.ilike.%รหัส%)",
    "and(sender.ilike.%tiktok%,subject.ilike.%login code%)",
  ] },
  { name: "Lazada", clauses: [
    "and(sender.ilike.%lazada%,subject.ilike.%otp%)",
    "and(sender.ilike.%lazada%,subject.ilike.%verification code%)",
  ] },
];
const otpFilter = () => OTP_SOURCES.flatMap((s) => s.clauses).join(",");
/* Which platform a code mail came from, for the pill beside the code
   (April, 30 Nov: "show which platform — LINE, Amaze etc"). Sender first,
   then the body, because forwarded mail arrives from a CREA address. */
const OTP_PLATFORMS = [
  { name: "LINE",        re: /linecorp\.com|line\.me|line-beta\.me|LY Corporation/i, c: "#06C755", bg: "#E8FBEF" },
  { name: "Amaze",       re: /amaze\.shop/i,                                            c: "#7C3AED", bg: "#F3E8FF" },
  { name: "TikTok Shop", re: /tiktok/i,                                                c: "#0F172A", bg: "#E5E7EB" },
  { name: "Shopee",      re: /shopee/i,                                                c: "#C2410C", bg: "#FFF1E8" },
  { name: "Lazada",      re: /lazada/i,                                                c: "#1D4ED8", bg: "#E8EEFF" },
];
function otpPlatform(r) {
  const hay = `${r?.sender || ""}\n${r?.subject || ""}\n${r?.body || ""}`;
  return OTP_PLATFORMS.find((p) => p.re.test(hay)) || { name: "Other", c: "#64748B", bg: "#F1F5F9" };
}
function OtpPill({ r }) {
  const p = otpPlatform(r);
  return <span className="pill" style={{ background: p.bg, color: p.c }}>{p.name}</span>;
}
// Real LINE mail is mostly Thai/English with the code on its own line. Look
// near a "code" word first so a random order number or year can't win, then
// fall back to any standalone 4–8 digit run.
/* A code has to be ANCHORED to a code word. The first version fell back to
   "any 4-8 digit run", which turned "\u00a9 2026 LY Corporation" into a code of
   2026 and put a fake row on screen for every "Business ID login
   notification" \u2014 mails that announce a sign-in and contain no code at all.
   Two anchored shapes cover the real mail:
     keyword then number   "Your login code is 965888", "\u0e23\u0e2b\u0e31\u0e2a\u0e22\u0e37\u0e19\u0e22\u0e31\u0e19\u2026\u0e04\u0e37\u0e2d 483920"
     number then keyword   "965888: Your Business ID login code"
   Thai phrasing puts a long clause between the word and the digits, hence the
   wider gap. Nothing else counts, so an email with no code shows no row. */
/* Both shapes scan ALL candidates, not just the first: a Shopee OTP mail
   greets the shop ("Dear CMG_E_Business:G2000_Crea") before the code, and
   the first digits after "Code" used to be the 2000 in G2000. A code must
   stand on its own — not glued to letters/underscore on either side. */
const CODE_NEAR = /(?:code|verification|one[- ]time|otp|passcode|รหัส|ยืนยัน|認証|確認)[^0-9]{0,80}?(?<![A-Za-z0-9_])(\d{4,8})(?![A-Za-z0-9_])/gi;
const CODE_BEFORE = /(?<![A-Za-z0-9_])(\d{4,8})(?![A-Za-z0-9_])[^0-9]{0,30}(?:code|passcode|otp|รหัส)/gi;
const looksLikeYear = (n) => /^(19|20)\d{2}$/.test(n);
function pickCode(subject, body) {
  const hay = `${subject || ""}\n${body || ""}`;
  for (const re of [CODE_BEFORE, CODE_NEAR]) {     // "533412 is your verification code" first: the subject form
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(hay))) { if (!looksLikeYear(m[1])) return m[1]; }
  }
  return null;
}
/* Which shop account the OTP belongs to, where the mail says so.
   Shopee: "Dear CMG_E_Business:G2000_Crea,".
   LINE / Amaze (11 Dec, April: "more than Stiebel"): the code is sent to the
   BRAND's mailbox and forwarded to us, so the quoted header carries the
   account - "To: Stiebel Eltron Thailand <stiebel.eltron.th@crea.asia>". Show
   the display name, or the mailbox when there is none, so two brands' LINE
   codes on the card are told apart. */
function otpAccount(r) {
  const body = String(r?.body || "");
  const m = body.match(/Dear\s+([^,\n]{2,60}),/i);
  if (m) return m[1].trim();
  const to = body.match(/^[\s>*_]*(?:To|ถึง)\s*[:：]\s*(.+)$/im)?.[1]?.trim() || "";
  if (!to) return "";
  const name = to.match(/^"?([^"<]+?)"?\s*</)?.[1]?.trim();
  const addr = to.match(/<([^>]+)>/)?.[1]?.trim() || to;
  if (/^(cs|cs\.solution|nestlepro\.cs|enfa\.cs)@/i.test(addr)) return "";   // forwarded to us, not a brand box
  return (name || addr).slice(0, 60);
}

/* Shared by the Settings panel (24-hour history, admins) and the Dashboard
   card (live codes only, everyone). One loader so the two can never disagree
   about what counts as a LINE code. */
function useLineCodes(windowMs, { checkEver = false } = {}) {
  const [rows, setRows] = useState(null);   // null = still loading
  const [ever, setEver] = useState(true);   // has LINE mail EVER arrived?

  /* The time-bounded read is cheap: it rides the received_at index and only
     pattern-matches the handful of rows inside the window. */
  const load = async () => {
    const since = new Date(Date.now() - windowMs).toISOString();
    const { data } = await supabase.from("platform_notifications")
      .select("id, sender, subject, body, our_box, received_at")
      .or(otpFilter()).gte("received_at", since)
      .order("received_at", { ascending: false }).limit(10);
    setRows(data ?? []);
  };

  useEffect(() => {
    load().catch((e) => { console.warn("[CRM] LINE codes unavailable", e); setRows([]); });
    /* Was 20s. Every agent with the dashboard open runs this, so the interval
       is a per-agent multiplier on database load — and a login code is not
       worth hammering the database that hosts the login itself. */
    const iv = setInterval(() => { load().catch(() => {}); }, 60000);
    return () => clearInterval(iv);
  }, [windowMs]);

  /* "Has LINE mail EVER arrived?" is a yes/no, but it used to be asked with
     count:"exact" + head:true, which makes Postgres COUNT every matching row
     across the whole archive using six unbounded ILIKE patterns. On 2026-09-09
     that scan hit the statement timeout (68k rows / 87 MB and growing ~64k
     rows a month). Two changes make it cheap:
       - limit(1): we want existence, so stop at the first hit instead of
         counting all of them;
       - a generous time bound: OTP mail either arrives regularly or not at
         all, so "in the last 180 days" answers the setup question exactly as
         well, and lets the query ride the received_at index instead of
         reading the whole table. */
  useEffect(() => {
    if (!checkEver) return;
    let dead = false;
    const since = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString();
    supabase.from("platform_notifications").select("id")
      .or(otpFilter()).gte("received_at", since).limit(1)
      .then(({ data }) => { if (!dead) setEver(Boolean(data && data.length)); })
      .catch(() => {});
    return () => { dead = true; };
  }, [checkEver]);

  return { rows, ever, reload: load };
}

/* Copying a code is the moment worth recording — that is when someone is about
   to use it. Never store the code itself: the log must not become a second
   place to read codes from. */
async function copyLineCode(code, row, me, toast) {
  try { await navigator.clipboard.writeText(code); } catch { /* clipboard blocked */ }
  if (toast) toast(t("otpCopied"));
  try {
    const { data: s } = await supabase.auth.getSession();
    await supabase.from("line_code_views").insert({
      notification_id: row?.id ?? null,
      viewer_email: s?.session?.user?.email ?? (me?.email || null),
      viewer_name: (me && tv(me.n)) || null,
      code_last2: String(code).slice(-2),
    });
  } catch (e) { console.warn("[CRM] could not record the code copy", e); }
}

/* Dashboard card, every role. Deliberately renders NOTHING unless a code
   landed in the last 10 minutes: on a normal day it is invisible, and when
   someone is mid-login it is right there without anyone hunting in Settings
   (which agents cannot even open). */
/* Exported: agents do not have Service CRM at all, so this also mounts in the
   Roster shell where every role does land. Both mounts read the same rows;
   whichever is on screen shows the same code. */
/* ONE switch, TWO readers — the same discipline as useLineCodes above: a single
   place decides whether the dashboard card is on, so Settings and the card can
   never disagree about it.

   Stored as `otpCardHidden` on kv_state key `nirm-globalFlags`. Absent = false
   = visible, so nothing changes for anyone until an admin actually turns it
   off, and a storage hiccup fails towards the behaviour people already have.

   peek(), NOT get(). get() advances safeStorage's merge ancestor, and the v3.2
   rule is that only the component which also SAVES a key may do that. This
   component never saves nirm-globalFlags — the Roster owns it and the Settings
   toggle below writes it. Using get() here would let an unrelated read re-anchor
   the ancestor and hand someone a silent whole-key clobber. */
function useOtpCardHidden() {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const r = await window.storage?.peek?.("nirm-globalFlags");
        if (!dead) setHidden(Boolean(r?.value?.otpCardHidden));
      } catch (e) { /* storage not up yet — stay visible, which is today's behaviour */ }
    })();
    /* An admin flipping the switch should empty everyone's dashboard within a
       few seconds, not on their next reload — that is the whole point of a
       switch you reach for when a code is on screen and shouldn't be. */
    const onSync = (e) => {
      const f = e.detail && e.detail["nirm-globalFlags"];
      if (f && !dead) setHidden(Boolean(f.otpCardHidden));
    };
    window.addEventListener("nirm-storage-sync", onSync);
    return () => { dead = true; window.removeEventListener("nirm-storage-sync", onSync); };
  }, []);
  return hidden;
}

/* Split in two on purpose. When the card is off this returns before
   LineCodeAlertCard mounts, so useLineCodes never runs and the 60-second poll
   never starts. Hiding the card also takes its database load off every agent's
   browser — see the interval comment in useLineCodes. */
export function LineCodeAlert({ me, toast }) {
  const hidden = useOtpCardHidden();
  if (hidden) return null;
  return <LineCodeAlertCard me={me} toast={toast} />;
}

function LineCodeAlertCard({ me, toast }) {
  const say = toast || (() => {});
  const { rows } = useLineCodes(10 * 60 * 1000);
  const live = (rows ?? []).map((r) => ({ r, code: pickCode(r.subject, r.body) })).filter((x) => x.code);
  /* The card stays put even with nothing to show. Agents asked for it: a box
     that only exists sometimes is a box nobody learns to look at, and the
     first thought when a code is missing should be "none yet" rather than
     "where did that panel go". */
  return (
    <div className="card p-4" style={{ borderLeft: "4px solid #06C755" }}>
      <div className="flex items-center gap-2 mb-2">
        <MessageSquare size={16} style={{ color: "#06C755" }} />
        <b className="text-[13.5px]">{t("otpTitle")}</b>
        {live.length > 0 && <span className="text-[11px]" style={{ color: "var(--muted)" }}>{t("otpLiveHint")}</span>}
      </div>
      {live.length === 0 && (
        <p className="text-[12px]" style={{ color: "var(--muted)" }}>{t("otpWaiting")}</p>
      )}
      {live.map(({ r, code }) => {
        const mins = Math.max(0, Math.round((Date.now() - new Date(r.received_at)) / 60000));
        return (
          /* Copy sits beside the code, not pushed to the far edge with ml-auto.
             This card spans the full width of the dashboard column, so the
             button used to end up a screen away from the number it copies. */
          <div key={r.id} className="flex items-center gap-2.5 py-1.5 flex-wrap">
            <OtpPill r={r} />
            <b className="text-[20px] tracking-[3px]" style={{ fontFamily: "ui-monospace,Menlo,monospace" }}>{code}</b>
            {otpAccount(r) && <span className="text-[12px] font-semibold" style={{ color: "var(--ink)" }}>{otpAccount(r)}</span>}
            <button className="btn btn-g" style={{ padding: "5px 11px", fontSize: 12 }}
                    onClick={() => copyLineCode(code, r, me, say)}>{t("otpCopy")}</button>
            <span className="text-[11px]" style={{ color: "var(--muted)" }}>{r.our_box || r.sender} · {t("otpMins", String(mins))}</span>
          </div>
        );
      })}
      {/* The "copying is recorded with your name" line used to sit here.
          Removed on request — copying IS still recorded, and the record is
          still visible under Recently copied in Settings; only the standing
          notice is gone. */}
    </div>
  );
}

function LineCodes({ me, toast }) {
  /* Same loader as the dashboard card, just a 24-hour window instead of 10
     minutes — one place decides what counts as a LINE code, so the two views
     can never disagree. checkEver is asked for here and ONLY here: it is the
     unbounded archive scan that answers "was this ever wired up at all", and
     it runs once on open rather than on a timer. */
  const { rows, ever } = useLineCodes(24 * 3600 * 1000, { checkEver: true });
  const [log, setLog] = useState([]);

  /* The dashboard-card switch. It lives here rather than in the general
     Settings list because this panel is already admin-gated and because the
     thing it controls is right underneath it — you flip it while looking at
     the codes it hides.
     get() is correct HERE (unlike in the card): this component is the one that
     writes nirm-globalFlags, so it is entitled to advance the merge ancestor.
     The Roster also holds this key, and safeStorage's 3-way merge keeps its
     other fields intact when we write ours. */
  const [cardHidden, setCardHidden] = useState(false);
  const [flagBusy, setFlagBusy] = useState(false);
  useEffect(() => {
    let dead = false;
    Promise.resolve(window.storage?.get?.("nirm-globalFlags"))
      .then((r) => { if (!dead) setCardHidden(Boolean(r?.value?.otpCardHidden)); })
      .catch(() => {});
    return () => { dead = true; };
  }, []);

  const toggleCard = async () => {
    if (flagBusy) return;
    const next = !cardHidden;
    setCardHidden(next);          // optimistic — the switch should move at once
    setFlagBusy(true);
    try {
      const cur = (await window.storage.get("nirm-globalFlags"))?.value || {};
      await window.storage.set("nirm-globalFlags", { ...cur, otpCardHidden: next });
      toast?.(next ? t("otpCardOffDone") : t("otpCardOnDone"));
    } catch (e) {
      /* Put the switch back. A control that stays flipped after a failed save
         tells you the card is hidden when every agent can still read the code —
         the one lie this particular switch must never tell. */
      setCardHidden(!next);
      console.error("[CRM] could not save the LINE card switch", e);
      toast?.(t("otpCardSaveFail"), "error");
    }
    setFlagBusy(false);
  };

  useEffect(() => {
    let dead = false;
    supabase.from("line_code_views").select("viewer_name, viewer_email, code_last2, copied_at")
      .order("copied_at", { ascending: false }).limit(5)
      .then(({ data }) => { if (!dead) setLog(data ?? []); });
    return () => { dead = true; };
  }, []);

  const copy = (code, row) => copyLineCode(code, row, me, toast);
  /* only mails that actually carry a code \u2014 a "login notification" has none */
  const withCodes = (rows ?? []).map((r) => ({ r, code: pickCode(r.subject, r.body) })).filter((x) => x.code);

  return (
    <div className="card p-6">
      <div className="flex items-center gap-3 mb-4">
        <div className="kpi-ic" style={{ background: "#E3F9EC" }}><MessageSquare size={20} style={{ color: "#06C755" }} /></div>
        <div><h3 className="font-bold text-[15px]">{t("otpTitle")}</h3>
          <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("otpSub")}</p></div>
      </div>

      {/* One switch, and it is the only control here that changes what OTHER
          people see — hence its own bordered row rather than a line in a list. */}
      <div className="flex items-center gap-3 py-3 mb-3 px-3 rounded-xl"
           style={{ background: cardHidden ? "#FEF3C7" : "var(--sky, #EFF6FF)" }}>
        {cardHidden ? <EyeOff size={16} style={{ color: "#B45309", flex: "none" }} />
                    : <Eye size={16} style={{ color: "var(--blue, #2563EB)", flex: "none" }} />}
        <div className="min-w-0">
          <b className="text-[13px]">{t("otpCardTitle")}</b>
          <p className="text-[11.5px] mt-0.5" style={{ color: "var(--muted)" }}>
            {cardHidden ? t("otpCardOffHint") : t("otpCardOnHint")}
          </p>
        </div>
        <button className="ml-auto rounded-full flex-none transition"
                aria-label={t("otpCardTitle")} aria-pressed={!cardHidden} disabled={flagBusy}
                style={{ width: 40, height: 22, padding: 3, opacity: flagBusy ? 0.6 : 1,
                         background: cardHidden ? "#CBD5E1" : "var(--green)" }}
                onClick={toggleCard}>
          <span className="block rounded-full bg-white transition"
                style={{ width: 16, height: 16, transform: cardHidden ? "none" : "translateX(18px)" }} />
        </button>
      </div>

      {rows === null ? <p className="text-[12px]" style={{ color: "var(--muted)" }}>…</p>
        : withCodes.length === 0 ? (
          <p className="text-[12px]" style={{ color: "var(--muted)" }}>{ever ? t("otpNone") : t("otpNever")}</p>
        ) : withCodes.map(({ r, code }) => {
          const mins = Math.max(0, Math.round((Date.now() - new Date(r.received_at)) / 60000));
          const stale = mins > 10;
          return (
            <div key={r.id} className="flex items-center gap-3 py-2.5 border-b" style={{ borderColor: "#E2E8F0" }}>
              <div style={{ minWidth: 116 }}>
                <b className="text-[19px] tracking-[3px]" style={{ fontFamily: "ui-monospace,Menlo,monospace", color: stale ? "var(--muted)" : "var(--ink, #0F172A)" }}>{code}</b>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[12px] truncate"><OtpPill r={r} /> <span className="ml-1">{otpAccount(r) ? `${otpAccount(r)} · ` : ""}{r.subject || "—"}</span></p>
                <p className="text-[11px]" style={{ color: "var(--muted)" }}>
                  {r.our_box || r.sender} · {t("otpMins", String(mins))}{stale ? ` · ${t("otpStale")}` : ""}
                </p>
              </div>
              {!stale && (
                <button className="btn btn-g" style={{ padding: "5px 11px", fontSize: 12 }} onClick={() => copy(code, r)}>{t("otpCopy")}</button>
              )}
            </div>
          );
        })}
      {log.length > 0 && (
        <div className="mt-3 pt-3" style={{ borderTop: "1px solid #E2E8F0" }}>
          <p className="text-[11px] font-semibold mb-1" style={{ color: "var(--muted)" }}>{t("otpLogTitle")}</p>
          {log.map((l, i) => (
            <p key={i} className="text-[11px]" style={{ color: "var(--muted)" }}>
              {l.viewer_name || l.viewer_email || "—"} · ••{l.code_last2} · {new Date(l.copied_at).toLocaleString()}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── TikTok accounts, one row per brand ────────────────────────────────────
   The point of this screen: connecting a brand is an admin job, not a
   developer job. The app keys are set once in Supabase; after that, adding
   the twentieth brand is the same two actions as the first — paste its
   Account ID, press Connect, approve on TikTok's own screen. Nothing here
   ever holds a token: the browser only ever sees whether a brand is
   connected, never what it is connected with. */
function TikTokAccounts({ toast }) {
  const [brands, setBrands] = useState([]);
  const [state, setState] = useState({ configured: false, accounts: [], loaded: false });
  const [ids, setIds] = useState({});      // brandId → typed account id
  const [busy, setBusy] = useState("");

  const loadStatus = async () => {
    try {
      const r = await fetch(`${FN_BASE}/tiktok-auth/status`);
      if (!r.ok) throw new Error(`status ${r.status}`);
      const d = await r.json();
      setState({ ...d, loaded: true });
      // show the saved account id for a brand that was linked earlier
      setIds((p) => {
        const n = { ...p };
        (d.accounts || []).forEach((a) => { if (a.brand_id && !n[a.brand_id]) n[a.brand_id] = a.business_id; });
        return n;
      });
    } catch (e) {
      setState((s) => ({ ...s, loaded: true }));
      console.warn("[CRM] TikTok status unavailable", e);
    }
  };

  useEffect(() => {
    supabase.from("brands").select("id,name").eq("offboarded", false).order("name")
      .then(({ data }) => setBrands(data ?? []));
    loadStatus();
  }, []);

  const rowFor = (brandId) => (state.accounts || []).find((a) => a.brand_id === brandId);
  const isLive = (brandId) => Boolean(rowFor(brandId)?.live);

  // Link then open TikTok in one press — two clicks for something this routine
  // is one click too many, and the link has to exist before consent comes back.
  const connect = async (b) => {
    const businessId = String(ids[b.id] || "").trim();
    if (!businessId) return toast(t("ttNeedId"), "error");
    setBusy(b.id);
    try {
      const { data: s } = await supabase.auth.getSession();
      const r = await fetch(`${FN_BASE}/tiktok-auth/link`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${s?.session?.access_token ?? ""}` },
        body: JSON.stringify({ business_id: businessId, brand: b.name, brand_id: b.id }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { toast(t("ttSaveFail", j.error || `error ${r.status}`), "error"); return; }
      window.open(j.connectUrl, "_blank", "noopener");
      toast(t("ttOpened"));
      await loadStatus();
    } catch (e) {
      toast(t("ttSaveFail", "network error"), "error");
    } finally { setBusy(""); }
  };

  const disconnect = async (b) => {
    const businessId = String(ids[b.id] || rowFor(b.id)?.business_id || "").trim();
    if (!businessId) return;
    setBusy(b.id);
    try {
      const { data: s } = await supabase.auth.getSession();
      await fetch(`${FN_BASE}/tiktok-auth/disconnect`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${s?.session?.access_token ?? ""}` },
        body: JSON.stringify({ business_id: businessId }),
      });
      toast(t("ttDropped", b.name));
      await loadStatus();
    } finally { setBusy(""); }
  };

  return (
    <div className="card p-6">
      <div className="flex items-center gap-3 mb-2">
        <div className="kpi-ic" style={{ background: "#E3F5F3" }}><Smartphone size={20} style={{ color: "#0F766E" }} /></div>
        <div><h3 className="font-bold text-[15px]">{t("ttTitle")}</h3>
          <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("ttSub")}</p></div>
        <button className="btn btn-g ml-auto" style={{ padding: "6px 12px", fontSize: 12 }} onClick={loadStatus}>{t("ttRefresh")}</button>
      </div>
      <p className="text-[11.5px] mb-3" style={{ color: "var(--muted)" }}>{t("ttShopNote")}</p>
      {state.loaded && !state.configured && (
        <div className="rounded-xl p-3 mb-3 text-[12px]" style={{ background: "var(--amber-bg, #FEF3C7)", color: "#92400E" }}>
          {t("ttAppMissing")}
        </div>
      )}
      <div className="space-y-2">
        {brands.map((b) => {
          const live = isLive(b.id);
          const row = rowFor(b.id);
          return (
            <div key={b.id} className="flex items-center gap-2 py-2 border-b" style={{ borderColor: "#E2E8F0" }}>
              <div style={{ width: 150 }}>
                <b className="text-[13px]">{b.name}</b>
                <p className="text-[11px] mt-0.5" style={{ color: live ? "var(--green)" : "var(--muted)" }}>
                  {live ? `✓ ${t("ttLive")}` : t("ttOff")}
                </p>
              </div>
              <input className="fld flex-1" placeholder={t("ttIdPh")} value={ids[b.id] || ""}
                     onChange={(e) => setIds((p) => ({ ...p, [b.id]: e.target.value.trim() }))} />
              <button className="btn btn-p" style={{ padding: "6px 12px", fontSize: 12 }}
                      disabled={busy === b.id} onClick={() => connect(b)}>
                {live ? t("ttReconnect") : t("ttConnect")}
              </button>
              {live && (
                <button className="btn btn-g" style={{ padding: "6px 10px", fontSize: 12 }}
                        disabled={busy === b.id} onClick={() => disconnect(b)}>{t("ttDisconnect")}</button>
              )}
              {row?.last_sync_note && (
                <span className="text-[10.5px]" style={{ color: "var(--muted)", maxWidth: 150 }}>{row.last_sync_note}</span>
              )}
            </div>
          );
        })}
        {!brands.length && <p className="text-[12px]" style={{ color: "var(--muted)" }}>—</p>}
      </div>
    </div>
  );
}

function TaxonomySettings({ toast }) {
  const [cats, setCats] = useState([]);
  const [sts, setSts] = useState([]);
  const [newCat, setNewCat] = useState({ en: "", th: "" });
  // open/pause default to "a normal working status": the case is still live,
  // and the SLA clock keeps running. Waiting-on-someone-else is the exception.
  const [newSt, setNewSt] = useState({ en: "", th: "", open: true, pause: false });
  const [busy, setBusy] = useState(false);
  /* How many cases actually carry each key, per table. This is what separates
     "remove" from "retire": an entry nothing points at can be deleted outright,
     while one with history can only be retired, or every case wearing it would
     render blank. Counted here rather than guessed. */
  const [used, setUsed] = useState({ case_statuses: {}, case_categories: {} });

  const reload = () => Promise.all([
    supabase.from("case_categories").select("*").order("sort_order"),
    supabase.from("case_statuses").select("*").order("sort_order"),
    supabase.from("tickets").select("status,category"),
  ]).then(([c, s, tk]) => {
    setCats(c.data ?? []); setSts(s.data ?? []);
    const st = {}, ct = {};
    for (const r of tk.data ?? []) {
      if (r.status) st[r.status] = (st[r.status] || 0) + 1;
      if (r.category) ct[r.category] = (ct[r.category] || 0) + 1;
    }
    setUsed({ case_statuses: st, case_categories: ct });
  });

  useEffect(() => { reload().catch(() => {}); }, []);

  // every write refreshes the module-level maps so the change is live at once
  const after = async (msg) => { await reload(); await loadTaxonomy(); toast(msg || t("taxSaved")); };

  const setActive = async (table, key, active, isSystem) => {
    if (!active && isSystem && !window.confirm(t("taxSystemWarn"))) return;
    setBusy(true);
    const { error } = await supabase.from(table).update({ active }).eq("key", key);
    setBusy(false);
    if (error) return toast(error.message, "error");
    await after();
  };

  /* Delete, as opposed to retire. Offered only for an entry that is not one of
     the standard ones AND that no case carries — so there is nothing to orphan
     and nothing to explain later. Anything with history keeps only Retire,
     which leaves old cases readable. */
  const remove = async (table, key, label) => {
    if (!window.confirm(t("taxDeleteConfirm", label))) return;
    setBusy(true);
    const { error } = await supabase.from(table).delete().eq("key", key);
    setBusy(false);
    if (error) return toast(error.message, "error");
    await after(t("taxDeleted"));
  };

  const rename = async (table, key, patch) => {
    const { error } = await supabase.from(table).update(patch).eq("key", key);
    if (error) return toast(error.message, "error");
    await after();
  };

  const addCat = async () => {
    const en = newCat.en.trim();
    if (!en) return toast(t("taxNeedName"), "error");
    // slug from the English name; suffix on collision rather than overwriting
    let key = en.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "cat";
    if (cats.some((c) => c.key === key)) key = `${key}_${Date.now().toString(36).slice(-4)}`;
    setBusy(true);
    const { error } = await supabase.from("case_categories").insert({
      key, label_en: en, label_th: newCat.th.trim() || en,
      sort_order: (cats.reduce((m, c) => Math.max(m, c.sort_order || 0), 0) || 0) + 1,
      is_system: false,
    });
    setBusy(false);
    if (error) return toast(error.message, "error");
    setNewCat({ en: "", th: "" });
    await after();
  };

  /* Statuses could be renamed and retired but never added — a new one meant
     someone writing an INSERT by hand against the database. Same shape as
     addCat, plus the two flags that decide how a status BEHAVES rather than how
     it reads: whether a case parked in it still counts as open work, and
     whether it stops the SLA clock. Neither can be guessed from the name, so
     both are asked here.

     New rows land at the end of the list. There is no reordering UI yet, so a
     status added after Resolved will sit after Resolved in the dropdown. */
  const addSt = async () => {
    const en = newSt.en.trim();
    if (!en) return toast(t("taxNeedName"), "error");
    // slug from the English name; suffix on collision rather than overwriting.
    // The key is what lands in tickets.status and is never shown to an agent,
    // so it only has to be stable and unique.
    let key = en.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "status";
    if (sts.some((s) => s.key === key)) key = `${key}_${Date.now().toString(36).slice(-4)}`;
    setBusy(true);
    const { error } = await supabase.from("case_statuses").insert({
      key, label_en: en, label_th: newSt.th.trim() || en,
      sort_order: (sts.reduce((m, s) => Math.max(m, s.sort_order || 0), 0) || 0) + 1,
      // is_system marks the statuses cross-brand reporting is built on. One
      // added here is not one of those, so it can be retired without a warning.
      is_system: false, is_open: newSt.open, pauses_sla: newSt.pause,
    });
    setBusy(false);
    if (error) return toast(error.message, "error");
    setNewSt({ en: "", th: "", open: true, pause: false });
    await after();
  };

  const Row = ({ r, table }) => {
    const n = used[table]?.[r.key] || 0;
    const canDelete = !r.is_system && n === 0;
    return (
    <tr style={{ opacity: r.active === false ? 0.5 : 1 }}>
      <td>
        <input className="fld" style={{ padding: "4px 8px", fontSize: 12.5 }} defaultValue={r.label_en}
               onBlur={(e) => e.target.value.trim() && e.target.value !== r.label_en && rename(table, r.key, { label_en: e.target.value.trim() })} />
      </td>
      <td>
        <input className="fld" style={{ padding: "4px 8px", fontSize: 12.5 }} defaultValue={r.label_th || ""}
               onBlur={(e) => e.target.value !== (r.label_th || "") && rename(table, r.key, { label_th: e.target.value.trim() })} />
      </td>
      <td style={{ color: "var(--muted)", fontSize: 11.5 }}>{r.key}</td>
      <td>
        {r.is_system && <span className="pill" style={{ background: "var(--sky)", color: "var(--blue)" }}>{t("taxSystem")}</span>}
        {r.active === false && <span className="pill ml-1" style={{ background: "var(--slate-bg)", color: "var(--muted)" }}>{t("taxRetired")}</span>}
        {table === "case_statuses" && r.pauses_sla && <span className="pill ml-1" style={{ background: "var(--amber-bg)", color: "var(--amber)" }}>{t("taxPauses")}</span>}
        {/* the number is the reason Delete is or isn't offered — show it rather
            than leaving a missing button unexplained */}
        {n > 0 && <span className="pill ml-1" style={{ background: "var(--slate-bg)", color: "var(--muted)" }}>{t("taxInUse", n)}</span>}
      </td>
      <td className="text-right whitespace-nowrap">
        <button className="btn btn-g" style={{ padding: "4px 10px" }} disabled={busy}
                onClick={() => setActive(table, r.key, r.active === false, r.is_system)}>
          {r.active === false ? t("taxRestore") : t("taxRetire")}
        </button>
        {canDelete && (
          <button className="btn btn-g ml-1" style={{ padding: "4px 10px", color: "var(--red)" }} disabled={busy}
                  onClick={() => remove(table, r.key, r.label_en)}>{t("taxDelete")}</button>
        )}
      </td>
    </tr>
    );
  };

  return (
    <div className="card p-6">
      <div className="flex items-center gap-3 mb-4">
        <div className="kpi-ic" style={{ background: "var(--sky)" }}><Tag size={20} style={{ color: "var(--blue)" }} /></div>
        <div><h3 className="font-bold text-[15px]">{t("taxTitle")}</h3>
          <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("taxSub")}</p></div>
      </div>

      <label className="lbl">{t("taxCats")}</label>
      <div className="card overflow-hidden mb-2">
        <table className="tbl">
          <thead><tr><th>{t("taxLabelEn")}</th><th>{t("taxLabelTh")}</th><th>key</th><th></th><th></th></tr></thead>
          <tbody>{cats.map((c) => <Row key={c.key} r={c} table="case_categories" />)}</tbody>
        </table>
      </div>
      <div className="flex gap-2 mb-1">
        <input className="fld" placeholder={t("taxLabelEn")} value={newCat.en} onChange={(e) => setNewCat((p) => ({ ...p, en: e.target.value }))} />
        <input className="fld" placeholder={t("taxLabelTh")} value={newCat.th} onChange={(e) => setNewCat((p) => ({ ...p, th: e.target.value }))} />
        <button className="btn btn-p" disabled={busy} onClick={addCat}><Plus size={15} />{t("taxAdd")}</button>
      </div>
      <p className="text-[11.5px] mb-4" style={{ color: "var(--muted)" }}>{t("taxRetiredNote")}</p>

      <label className="lbl">{t("taxStatuses")}</label>
      <div className="card overflow-hidden">
        <table className="tbl">
          <thead><tr><th>{t("taxLabelEn")}</th><th>{t("taxLabelTh")}</th><th>key</th><th></th><th></th></tr></thead>
          <tbody>{sts.map((s) => <Row key={s.key} r={s} table="case_statuses" />)}</tbody>
        </table>
      </div>
      <div className="flex gap-2 mb-1 mt-2 flex-wrap items-center">
        <input className="fld" style={{ flex: "1 1 180px" }} placeholder={t("taxLabelEn")} value={newSt.en}
               onChange={(e) => setNewSt((p) => ({ ...p, en: e.target.value }))} />
        <input className="fld" style={{ flex: "1 1 180px" }} placeholder={t("taxLabelTh")} value={newSt.th}
               onChange={(e) => setNewSt((p) => ({ ...p, th: e.target.value }))} />
        <label className="flex items-center gap-1.5 text-[12.5px]" style={{ whiteSpace: "nowrap" }}>
          <input type="checkbox" checked={newSt.open} onChange={(e) => setNewSt((p) => ({ ...p, open: e.target.checked }))} />
          {t("taxOpen")}
        </label>
        <label className="flex items-center gap-1.5 text-[12.5px]" style={{ whiteSpace: "nowrap" }}>
          <input type="checkbox" checked={newSt.pause} onChange={(e) => setNewSt((p) => ({ ...p, pause: e.target.checked }))} />
          {t("taxPauses")}
        </label>
        <button className="btn btn-p" disabled={busy} onClick={addSt}><Plus size={15} />{t("taxAdd")}</button>
      </div>
      <p className="text-[11.5px]" style={{ color: "var(--muted)" }}>{t("taxStatusNote")}</p>
      <p className="text-[11.5px] mt-2" style={{ color: "var(--muted)" }}>{t("taxDeleteWhy")}</p>
    </div>
  );
}

function SettingsView({ chans, setChans, notif, setNotif, assign, setAssign, sip, setSip, routing, setRouting, ringFor, setRingFor, maxWait, setMaxWait, toast, me }) {
  const rules = [["round", t("asRound"), t("asRoundD")], ["load", t("asLoad"), t("asLoadD")], ["manual", t("asManual"), t("asManualD")]];
  const notifs = [["risk", t("nRisk"), t("nRiskD")], ["unassigned", t("nUnassigned"), t("nUnassignedD")], ["daily", t("nDaily"), t("nDailyD")], ["lowcsat", t("nLowCsat"), t("nLowCsatD")]];
  return (
    <div className="grid gap-4" style={{ gridTemplateColumns: "1.2fr 1fr" }}>
      <div className="space-y-4">
        <SignatureSettings me={me} toast={toast} />
        {/* a live login code is a working key for a few minutes — admins only */}
        {me.role === "admin" && <LineCodes me={me} toast={toast} />}
        <TikTokAccounts toast={toast} />
        <TaxonomySettings toast={toast} />

        <div className="card p-6">
          <div className="flex items-center gap-3 mb-5">
            <div className="kpi-ic" style={{ background: "var(--sky)" }}><Inbox size={20} style={{ color: "var(--blue)" }} /></div>
            <div><h3 className="font-bold text-[15px]">{t("chansTitle")}</h3>
              <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("chansSub")}</p></div>
          </div>
          {CH_KEYS.map((k) => {
            const c = CH[k]; const I = c.ic;
            return (
              <div key={k} className="flex items-center gap-3 py-3 border-b" style={{ borderColor: "#E2E8F0" }}>
                <span className="kpi-ic" style={{ background: c.bg, width: 36, height: 36, borderRadius: 10 }}><I size={16} style={{ color: c.c }} /></span>
                <div><b className="text-[13.5px]">{tv(c.n)}</b>
                  <p className="text-[11.5px] mt-0.5" style={{ color: "var(--muted)" }}>{chans[k] ? t("chanOn") : t("chanOff")}</p></div>
                <button className="ml-auto rounded-full flex-none transition" style={{ width: 40, height: 22, padding: 3, background: chans[k] ? "var(--green)" : "#CBD5E1" }}
                        onClick={() => { setChans((p) => ({ ...p, [k]: !p[k] })); toast(chans[k] ? t("chanTurnedOff", tv(c.n)) : t("chanTurnedOn", tv(c.n))); }}>
                  <span className="block rounded-full bg-white transition" style={{ width: 16, height: 16, transform: chans[k] ? "translateX(18px)" : "none" }} />
                </button>
              </div>
            );
          })}
        </div>

        <div className="card p-6">
          <div className="flex items-center gap-3 mb-5">
            <div className="kpi-ic" style={{ background: "var(--violet-bg)" }}><Users size={20} style={{ color: "var(--violet)" }} /></div>
            <div><h3 className="font-bold text-[15px]">{t("autoAssign")}</h3>
              <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("autoAssignSub")}</p></div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {rules.map(([k, ti, d]) => (
              <button key={k} onClick={() => { setAssign(k); toast(t("ruleChanged", ti)); }} className="text-left p-3.5 rounded-xl border"
                      style={{ borderColor: assign === k ? "var(--blue)" : "var(--line)", background: assign === k ? "var(--sky)" : "#fff" }}>
                <b className="text-[13px]">{ti}</b><p className="text-[11.5px] mt-0.5" style={{ color: "var(--muted)" }}>{d}</p>
              </button>
            ))}
          </div>
        </div>

        <CallRouting routing={routing} setRouting={setRouting} ringFor={ringFor} setRingFor={setRingFor} maxWait={maxWait} setMaxWait={setMaxWait} toast={toast} />
        <Telephony sip={sip} setSip={setSip} toast={toast} />
      </div>

      <div className="space-y-4">
        <div className="card p-6">
          <div className="flex items-center gap-3 mb-5">
            <div className="kpi-ic" style={{ background: "var(--cyan-bg)" }}><Timer size={20} style={{ color: "var(--cyan)" }} /></div>
            <div><h3 className="font-bold text-[15px]">{t("slaTitle")}</h3>
              <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("slaSub")}</p></div>
          </div>
          <table className="tbl">
            <thead><tr><th>{t("cPriority")}</th><th className="text-right">{t("cFirstIn")}</th><th className="text-right">{t("cCloseIn")}</th></tr></thead>
            <tbody>
              {PRI_KEYS.map((k) => (
                <tr key={k}><td><Chip map={PRI} k={k} /></td>
                  <td className="text-right font-semibold">{dur(PRI[k].fr)}</td>
                  <td className="text-right font-semibold">{dur(PRI[k].res)}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center gap-3 mt-4 p-3.5 rounded-xl" style={{ background: "#FBFAFD", border: "1px solid var(--line)" }}>
            <ShieldCheck size={17} style={{ color: "var(--green)" }} className="flex-none" />
            <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("slaNote")}</p>
          </div>
        </div>

        <div className="card p-6">
          <div className="flex items-center gap-3 mb-5">
            <div className="kpi-ic" style={{ background: "var(--amber-bg)" }}><Bell size={20} style={{ color: "var(--amber)" }} /></div>
            <div><h3 className="font-bold text-[15px]">{t("notifSettings")}</h3>
              <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("notifSettingsSub")}</p></div>
          </div>
          {notifs.map(([k, ti, d]) => (
            <button key={k} onClick={() => setNotif((p) => ({ ...p, [k]: !p[k] }))} className="w-full flex items-center gap-3 py-3.5 border-b text-left" style={{ borderColor: "#E2E8F0" }}>
              <div><b className="text-[13.5px]">{ti}</b><p className="text-[12px] mt-0.5" style={{ color: "var(--muted)" }}>{d}</p></div>
              <span className="ml-auto rounded-full flex-none transition" style={{ width: 40, height: 22, padding: 3, background: notif[k] ? "var(--green)" : "#CBD5E1" }}>
                <span className="block rounded-full bg-white transition" style={{ width: 16, height: 16, transform: notif[k] ? "translateX(18px)" : "none" }} />
              </span>
            </button>
          ))}
          <p className="lbl mt-5">{t("bizHours")}</p>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="lbl">{t("openAt")}</label><input className="fld" type="time" defaultValue="09:00" /></div>
            <div><label className="lbl">{t("closeAt")}</label><input className="fld" type="time" defaultValue="19:00" /></div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ═══════════════════════ APP ═══════════════════════ */

/* ═══════════════════ BRANDS — service-contract directory ═══════════════════ */
/* The prototype's Brands screen, fed by the real `brands` table. Money fields
   (fees, add-ons) are intentionally not shown — §12: no invented numbers. */
const SVC_ST_C = {
  Active:     { c: "var(--green)", bg: "var(--green-bg)" },
  Onboarding: { c: "var(--amber)", bg: "var(--amber-bg)" },
  Paused:     { c: "var(--muted)", bg: "var(--slate-bg)" },
  Terminated: { c: "var(--red)",   bg: "var(--red-bg)" },
};
const hhmm5 = (v) => (v ? String(v).slice(0, 5) : null);

function BrandsView() {
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState("");

  useEffect(() => {
    let dead = false;
    (async () => {
      const [{ data: brands }, { data: aliases }] = await Promise.all([
        supabase.from("brands").select("*").eq("offboarded", false).order("name"),
        supabase.from("brand_aliases").select("brand_id"),
      ]);
      if (dead) return;
      // show brands that have a service profile, plus any brand wired to a
      // support mailbox (Enfa, Nestlé Professional) even before its contract
      // details are filled in
      const mailbox = new Set((aliases || []).map((a) => a.brand_id));
      const hasProfile = (b) =>
        b.sla_first_response_min != null || b.csat_target_pct != null ||
        b.brand_pic_name || (Array.isArray(b.channels) && b.channels.length > 0);
      setRows((brands || []).filter((b) => hasProfile(b) || mailbox.has(b.id)));
    })();
    return () => { dead = true; };
  }, []);

  const shown = useMemo(() => {
    if (!rows) return null;
    const s = q.trim().toLowerCase();
    return s ? rows.filter((b) => `${b.name} ${b.group || ""} ${b.category || ""}`.toLowerCase().includes(s)) : rows;
  }, [rows, q]);

  const Row = ({ l, v }) => v == null ? null : (
    <div className="flex items-center justify-between py-1 gap-2">
      <span className="text-[12px] flex-none" style={{ color: "var(--muted)" }}>{l}</span>
      <b className="text-[12.5px] text-right">{v}</b>
    </div>
  );

  return (
    <div>
      <div className="flex items-center gap-3 mb-4">
        <div className="relative" style={{ width: 280 }}>
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--muted)" }} />
          <input className="fld w-full" style={{ paddingLeft: 32 }} placeholder={t("brSearch")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {shown && <span className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("brCount", shown.length)}</span>}
      </div>

      {!shown ? (
        <div className="card p-6 text-[13px]" style={{ color: "var(--muted)" }}>…</div>
      ) : (
        <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))" }}>
          {shown.map((b) => {
            const st = SVC_ST_C[b.service_status] || SVC_ST_C.Active;
            const noContract = b.sla_first_response_min == null && b.csat_target_pct == null;
            return (
              <div key={b.id} className="card p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-bold text-[14.5px]">{b.name}</div>
                    <div className="text-[12px]" style={{ color: "var(--muted)" }}>
                      {[b.group, b.category, b.service_model].filter(Boolean).join(" · ") || "—"}
                    </div>
                  </div>
                  <span className="pill flex-none" style={{ background: st.bg, color: st.c }}>{b.service_status || "Active"}</span>
                </div>

                {Array.isArray(b.channels) && b.channels.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-3">
                    {b.channels.map((c) => <span key={c} className="pill" style={{ background: "var(--sky)", color: "var(--blue)" }}>{c}</span>)}
                  </div>
                )}

                <div className="mt-3 pt-2 border-t" style={{ borderColor: "var(--line)" }}>
                  {noContract ? (
                    <p className="text-[12px] py-1" style={{ color: "var(--muted)" }}>{t("brNoContract")}</p>
                  ) : (
                    <>
                      <Row l={t("slaWindowLbl")} v={b.operating_hours_start ? `${hhmm5(b.operating_hours_start)} – ${hhmm5(b.operating_hours_end)}` : t("slaAlwaysOn")} />
                      <Row l={t("slaTargetLbl")} v={b.sla_first_response_min != null ? dur(b.sla_first_response_min) : null} />
                      <Row l={t("slaResTargetLbl")} v={b.sla_resolution_hrs != null ? dur(b.sla_resolution_hrs * 60) : null} />
                      <Row l={t("brCsat")} v={b.csat_target_pct != null ? `≥ ${Math.round(b.csat_target_pct)}%` : null} />
                      <Row l={t("brPic")} v={b.brand_pic_name || null} />
                      <Row l={t("brSince")} v={b.active_since ? new Date(b.active_since).toLocaleDateString(locale(), { month: "short", year: "numeric" }) : null} />
                    </>
                  )}
                </div>

                {Array.isArray(b.escalation_contacts) && b.escalation_contacts.length > 0 && (
                  <div className="mt-2 pt-2 border-t" style={{ borderColor: "var(--line)" }}>
                    <p className="lbl">{t("brEsc")}</p>
                    {b.escalation_contacts.map((e2, i) => (
                      <p key={i} className="text-[12px] py-0.5">{e2.name}{e2.role ? <span style={{ color: "var(--muted)" }}> — {e2.role}</span> : null}</p>
                    ))}
                  </div>
                )}

                {Array.isArray(b.platforms) && b.platforms.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-3">
                    {b.platforms.map((p) => <span key={p} className="pill" style={{ background: "var(--slate-bg)", color: "var(--muted)" }}>{p}</span>)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const NAV = [
  { k: "dash",      key: "navDash",      ic: LayoutDashboard, roles: ["admin", "manager", "agent"] },
  { k: "inbox",     key: "navInbox",     ic: Inbox,           roles: ["admin", "manager", "agent"] },
  { k: "tickets",   key: "navTickets",   ic: Ticket,          roles: ["admin", "manager", "agent"] },
  { k: "calls",     key: "navCalls",     ic: PhoneCall,       roles: ["admin", "manager", "agent"] },
  { k: "customers", key: "navCustomers", ic: Users,           roles: ["admin", "manager", "agent"] },
  { k: "esc",       key: "navEsc",       ic: ArrowUpRight,    roles: ["admin", "manager", "agent"] },
  { k: "kb",        key: "navKb",        ic: BookOpen,        roles: ["admin", "manager", "agent"] },
  { k: "manual",    key: "navManual",    ic: BookMarked,      roles: ["admin", "manager", "agent"] },
  { k: "vault",     key: "navVault",     ic: KeyRound,        roles: ["admin", "manager", "agent"] },
  { k: "groups",    key: "navGroups",    ic: AtSign,          roles: ["admin", "manager", "agent"] },
  { k: "reports",   key: "navReports",   ic: BarChart3,       roles: ["admin", "manager"] },
  { k: "brands",    key: "navBrands",    ic: ShoppingBag,     roles: ["admin", "manager"] },
  { k: "users",     key: "navUsers",     ic: UserCog,         roles: ["admin"] },
  { k: "settings",  key: "navSettings",  ic: Settings,        roles: ["admin", "manager"] },
];

/* NiRM's sidebar renders the CRM sections as its own sub-items — these two
   exports give it the list without duplicating role mapping or labels */
export const crmRoleOf = (rosterRole) => rosterRole === "manager" ? "admin" : rosterRole === "fulltime" ? "manager" : "agent";
export const crmTabsFor = (rosterRole, lang = "en") =>
  NAV.filter((n) => n.roles.includes(crmRoleOf(rosterRole)))
     .map((n) => ({ k: n.k, label: (D[n.key] || [n.k, n.k])[lang === "th" ? 1 : 0] }));

export default function ServiceCRM({ user, role, tab: extTab, onTab, hideNav, navSticky = true }) {
  const [lang, setLangState] = useState("en");
  LANG.cur = lang;                       // keep module helpers in sync before children render
  const setLang = (l) => { LANG.cur = l; setLangState(l); };

  // NiRM session is the login — no second sign-in inside the tab.
  // NiRM role → CRM role: manager→admin (full control), T2→supervisor, else agent.
  const [me, setMe] = useState(() => {
    const crmRole = role === "manager" ? "admin" : role === "fulltime" ? "manager" : "agent";
    const display = (user || "User").replace(/@.*/, "");
    // identity comes from the NiRM login ONLY. The old nickname-prefix guess
    // ("mark…@" → "Marker") could assign someone else's queue and signature;
    // the exact-email effect below upgrades to the roster identity safely.
    return { id: "nirm-" + display.toLowerCase(), n: { en: display, th: display }, role: crmRole, team: "cx", email: (user || "").toLowerCase(), active: true };
  });
  const [tab, setTab] = useState(extTab || "dash");
  /* controlled from the NiRM sidebar: parent picks a section → follow it;
     internal jumps (open case → Inbox, etc.) report back so the sidebar
     highlight stays in sync */
  useEffect(() => { if (extTab && extTab !== tab) setTab(extTab); }, [extTab]);
  useEffect(() => { if (onTab) onTab(tab); }, [tab]);
  const [taxo, setTaxo] = useState(0);          // bumped when CAT/ST are swapped, to force a repaint
  const [tickets, setTickets] = useState([]);   // real cases only — no demo seeds
  const [unread, setUnread] = useState({});     // ticketId → # new inbound msgs since last opened
  const seenInRef = useRef(null);               // ticketId → inbound msg count at last poll (null = first load)

  // ask once for desktop-notification permission (browser remembers the answer)
  useEffect(() => {
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
  }, []);

  /* Pull the real staff list out of NiRM once on mount. Until this lands the
     People tab and the assignment dropdowns are simply empty rather than
     showing invented names. Re-point `me` at my own roster record too, so
     "my cases" matches the id that assignments are stored against. */
  useEffect(() => {
    let dead = false;
    // taxonomy first — statuses and categories drive how every case renders,
    // and `taxo` forces one re-render once the module-level maps are swapped
    Promise.all([loadTaxonomy(), loadOrgPeople()]).then(([taxoOk, peopleOk]) => {
      if (dead) return;
      if (taxoOk) setTaxo((n) => n + 1);
      if (!peopleOk) return;
      setUsers(USERS);
      const mine = USERS.find((u) => u.email && u.email === String(user || "").toLowerCase());
      if (mine) setMe((p) => ({ ...mine, role: p.role }));   // keep the NiRM-derived permission
    });
    return () => { dead = true; };
  }, [user]);

  // ── live email cases: merge in front of demo seeds, refresh every 20s ──
  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const real = await fetchRealTickets();
        if (stop || !real.length) return;
        // ── new inbound message detection → chime + unread badges ──
        // only OPEN cases count toward chime/badges — auto-closed robot mail stays silent
        const openReal = real.filter((x) => !["resolved", "closed"].includes(x.status));
        const counts = new Map(openReal.map((x) => [x.id, x.messages.filter((m) => m.from === "customer").length]));
        if (seenInRef.current) {
          const fresh = {}; let hits = 0, latest = null;
          for (const x of openReal) {
            const grew = (counts.get(x.id) || 0) - (seenInRef.current.get(x.id) ?? 0);
            if (grew > 0) { fresh[x.id] = grew; hits += grew; latest = x; }
          }
          if (hits) {
            setUnread((u) => { const n = { ...u }; for (const k in fresh) n[k] = (n[k] || 0) + fresh[k]; return n; });
            playChime();
            const label = hits > 1 ? `${hits} new messages` : `New message from ${tv(latest.customer)}`;
            toast(`📩 ${label}`);
            if (document.hidden) notifyDesktop("Service Desk — " + label, hits > 1 ? "Open the inbox to view them." : (subjectOf(latest) || tv(latest.customer)));
          }
        }
        seenInRef.current = counts;
        setTickets((p) => {
          const demo = p.filter((x) => !x.dbId);
          return [...real, ...demo].sort((a, b) => b.createdAt - a.createdAt);
        });
      } catch (e) { console.warn("[crm] live ticket load failed", e); }
    };
    load();
    // Realtime push: a new message or ticket reloads within ~1s instead of waiting
    // for the poll. The 20s interval stays as a safety net if the socket drops.
    const ch = supabase.channel("crm-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "messages" }, load)
      .on("postgres_changes", { event: "*", schema: "public", table: "tickets" }, load)
      .subscribe();
    const iv = setInterval(load, 20000);
    return () => { stop = true; clearInterval(iv); supabase.removeChannel(ch); };
  }, []);
  const [users, setUsers] = useState(USERS);
  const trend = useMemo(() => computeTrend(tickets), [tickets]);   // real volumes, not demo
  const [kb, setKb] = useState(KB_SEED);
  const [canned, setCanned] = useState(CANNED_SEED);
  const [toasts, setToasts] = useState([]);
  const [bell, setBell] = useState(false);
  const [focus, setFocus] = useState(null);
  const [chans, setChans] = useState({ email: true, webchat: true, phone: true, line: false, fb: false, tiktok: false, shopee: false, lazada: false });
  const [notif, setNotif] = useState({ risk: true, unassigned: true, daily: true, lowcsat: true });
  const [assign, setAssign] = useState("load");
  const [calls, setCalls] = useState([]);
  const [call, setCall] = useState(null);
  const [playRec, setPlayRec] = useState(null);
  const [queue, setQueue] = useState([]);
  const [callbacks, setCallbacks] = useState([]);   // abandoned callers owed a return call
  const [presence, setPresence] = useState(seedPresence);
  const [routing, setRouting] = useState("idle");
  const [ringFor, setRingFor] = useState(20);
  const [maxWait, setMaxWait] = useState(90);
  const rr = useRef(0);
  const [sip, setSip] = useState({ provider: "3CX", host: "pbx.company.co.th", port: "5061", proto: "WSS", ext: "1001", secret: "••••••••", cid: "02-000-0000", connected: true });

  const toast = (msg, kind = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((p) => [...p, { id, msg, kind }]);
    setTimeout(() => setToasts((p) => p.filter((x) => x.id !== id)), 3400);
  };

  const scope = (arr) => me?.role === "agent" ? arr.filter((x) => x.owner === me.id) : arr;
  const alerts = me ? scope(tickets).filter((x) => OPEN_ST.includes(x.status) && ["breach", "risk"].includes(sla(x).state)) : [];
  const markRead = (id) => setUnread((u) => { if (!u[id]) return u; const n = { ...u }; delete n[id]; return n; });
  const unreadTotal = Object.values(unread).reduce((a, b) => a + b, 0);
  const openTicket = (x) => { setFocus(x); setTab("inbox"); markRead(x.id); };
  const [custFocus, setCustFocus] = useState(null);   // deep-link into Customer 360
  const openCustomer = (key) => { setCustFocus(key); setTab("customers"); };

  /* ── ACD: pick the next agent for a waiting call ── */
  const pickAgent = (tried, pres) => {
    const free = USERS.filter((u) => u.active && pres[u.id]?.status === "available" && !tried.includes(u.id));
    if (!free.length) return null;
    if (routing === "manual") return null;
    if (routing === "load") {
      return free.reduce((a, b) => {
        const n = (x) => tickets.filter((k) => k.owner === x.id && OPEN_ST.includes(k.status)).length;
        return n(b) < n(a) ? b : a;
      }).id;
    }
    if (routing === "round") { rr.current = (rr.current + 1) % free.length; return free[rr.current].id; }
    return free.reduce((a, b) => (pres[b.id].since < pres[a.id].since ? b : a)).id;   // longest idle
  };

  const answerAt = (q, agentId) => {
    setPresence((p) => ({ ...p, [agentId]: { ...p[agentId], status: "oncall", since: Date.now() } }));
    const waited = Math.floor((Date.now() - q.at) / 1000);
    const talk = 45 + ri(170);
    toast(t("answeredByX", uname(agentId), q.customer ? tv(q.customer) : t("unknownCaller")));
    setQueue((p) => p.filter((x) => x.id !== q.id));
    setTimeout(() => {
      setPresence((p) => ({ ...p, [agentId]: { status: "available", since: Date.now(), lastCallAt: Date.now() } }));
      setCalls((p) => [{ id: Date.now() + Math.random(), at: Date.now(), dir: "in", phone: q.phone,
        name: q.customer ? tv(q.customer) : t("unknownCaller"), dur: talk, outcome: "resolved",
        note: "", ticketId: q.ticketId, recorded: true, waited, by: agentId }, ...p]);
    }, 9000 + ri(12000));
  };

  const abandon = (q) => {
    const waited = Math.floor((Date.now() - q.at) / 1000);
    setQueue((p) => p.filter((x) => x.id !== q.id));
    setCalls((p) => [{ id: Date.now() + Math.random(), at: Date.now(), dir: "missed", phone: q.phone,
      name: q.customer ? tv(q.customer) : t("unknownCaller"), dur: 0, outcome: "noanswer",
      note: "", ticketId: q.ticketId, recorded: false, waited, by: null }, ...p]);
    // one open callback per number — refresh timestamp if they abandoned again
    setCallbacks((p) => [{ id: "cb" + Date.now(), phone: q.phone, customer: q.customer || null,
      ticketId: q.ticketId || null, at: Date.now(), waited },
      ...p.filter((c) => c.phone !== q.phone)]);
    toast(t("cbAlert"), "error");
  };

  /* ── queue ticker: route, ring, time out, abandon ── */
  useEffect(() => {
    if (!me) return;
    const x = setInterval(() => {
      setQueue((qs) => {
        if (!qs.length) return qs;
        const nowMs = Date.now();
        let next = [...qs];
        for (const q of next) {
          if (q.routedTo) {
            if (q.routedTo === me.id) continue;                       // my console owns the timer
            if (nowMs - q.ringAt > 2500 + (q.seed % 2500)) answerAt(q, q.routedTo);
            continue;
          }
          if (nowMs - q.at > maxWait * 1000) { abandon(q); continue; }
          const pick = pickAgent(q.tried, presence);
          if (!pick) continue;
          q.routedTo = pick; q.ringAt = nowMs;
          if (pick === me.id) {
            setPresence((p) => ({ ...p, [me.id]: { ...p[me.id], status: "ringing", since: nowMs } }));
            setCall({ dir: "in", phone: q.phone, customer: q.customer, ticketId: q.ticketId,
                      queueId: q.id, waited: Math.floor((nowMs - q.at) / 1000) });
            toast(t("routedToYou"));
          } else {
            setPresence((p) => ({ ...p, [pick]: { ...p[pick], status: "ringing", since: nowMs } }));
          }
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(x);
  }, [me, presence, routing, maxWait, tickets]);

  /* ── incoming-call screen-pop ──────────────────────────────────────────────
     Polls call_events for a ringing leg. Real calls arrive from Twilio (the
     /twilio/voice TwiML writes the row as the phone rings); the Simulate button
     in the Calls tab feeds the same table for demos. Answering picks up the
     live Twilio call if the softphone is online. */
  const sf = useSoftphone(toast);
  const [incoming, setIncoming] = useState(null);
  const seenCallRef = useRef(new Set());
  useEffect(() => {
    let stop = false;
    const poll = async () => {
      if (stop || incoming) return;
      try {
        const since = new Date(Date.now() - 60000).toISOString();
        const { data } = await supabase.from("call_events")
          .select("*").eq("status", "ringing").eq("direction", "inbound")
          .gte("created_at", since).order("id", { ascending: false }).limit(1);
        const ev = data && data[0];
        if (!ev || seenCallRef.current.has(ev.id)) return;
        seenCallRef.current.add(ev.id);
        setIncoming(ev);
        notifyDesktop(t("incCall"), `${ev.caller_name || ev.from_number || ""}`);
      } catch (e) { /* offline — try again next tick */ }
    };
    poll();
    const iv = setInterval(poll, 3000);
    return () => { stop = true; clearInterval(iv); };
  }, [incoming]);

  const answerIncoming = async () => {
    const ev = incoming;
    setIncoming(null);
    if (!ev) return;
    const key = phoneKey(ev.from_number);
    const hit = tickets.find((x) => phoneKey(x.phone) === key && OPEN_ST.includes(x.status));
    if (sf.conn) sf.accept();          // pick up the real Twilio leg
    supabase.from("call_events").update({ status: "answered" }).eq("id", ev.id).then(() => {}, () => {});
    if (hit) { openTicket(hit); }
    else {
      // brand-new caller — drop them straight into a phone case
      const fresh = {
        id: "TK-C" + String(Date.now()).slice(-6),
        catKey: "inquiry", product: null,
        customer: biText(ev.caller_name || ev.from_number || "Caller"),
        phone: ev.from_number || "", email: "", order: null,
        channel: "phone", priority: "normal", status: "open", owner: me.id,
        createdAt: Date.now(), firstResponseMin: 0, resolveMin: null,
        csat: null, reopened: false, tags: [], messages: [],
      };
      setTickets((p) => [fresh, ...p]);
      openTicket(fresh);
    }
    setPresence((p) => ({ ...p, [me.id]: { ...p[me.id], status: "oncall", since: Date.now() } }));
    toast(t("incAnswered"));
  };

  const declineIncoming = () => {
    const ev = incoming;
    setIncoming(null);
    if (sf.conn) sf.reject();
    if (ev) supabase.from("call_events").update({ status: "missed" }).eq("id", ev.id).then(() => {}, () => {});
    toast(t("incDeclined"), "error");
  };

  const simulateCall = async () => {
    try {
      await fetch(`${TEL_BASE}/simulate?token=${TEL_TOKEN}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from: "0922634562" }),
      });
      toast(t("simSent"));
    } catch (e) { toast(String(e.message || e), "error"); }
  };

  const startCall = (payload) => {
    if (!sip.connected) return toast(t("sipOff"), "error");
    if (payload.dir === "in") {                                       // inbound always goes through the queue
      const q = { id: Date.now(), at: Date.now(), seed: ri(9999), phone: payload.phone,
                  customer: payload.customer, ticketId: payload.ticketId, tried: [], routedTo: null };
      setQueue((p) => [...p, q]);
      if (!USERS.some((u) => u.active && presence[u.id]?.status === "available")) toast(t("noAgentFree"), "error");
      return;
    }
    setPresence((p) => ({ ...p, [me.id]: { ...p[me.id], status: "oncall", since: Date.now() } }));
    setCall(payload);
  };

  const pullCall = () => {
    const q = queue.find((x) => !x.routedTo || x.routedTo !== me.id);
    if (!q) return;
    setQueue((p) => p.map((x) => x.id === q.id ? { ...x, routedTo: me.id, ringAt: Date.now() } : x));
    setPresence((p) => ({ ...p, [me.id]: { ...p[me.id], status: "ringing", since: Date.now() } }));
    setCall({ dir: "in", phone: q.phone, customer: q.customer, ticketId: q.ticketId,
              queueId: q.id, waited: Math.floor((Date.now() - q.at) / 1000) });
  };

  /* I let it ring out or declined — hand it to the next agent */
  const passOn = () => {
    const qid = call?.queueId;
    setCall(null);
    setPresence((p) => ({ ...p, [me.id]: { ...p[me.id], status: "available", since: Date.now() } }));
    if (qid) setQueue((p) => p.map((x) => x.id === qid ? { ...x, routedTo: null, tried: [...x.tried, me.id] } : x));
    toast(t("rerouted"));
  };

  const endCall = ({ dir, phone, customer, name, dur: secs, outcome, note, ticketId, recorded, queueId, waited }) => {
    const at = Date.now();
    const finalDir = secs === 0 && dir === "in" ? "missed" : dir;
    setCalls((p) => [{ id: at, at, dir: finalDir, phone, name, dur: secs, outcome, note, ticketId, recorded, waited: waited ?? null, by: me.id }, ...p]);
    if (queueId) setQueue((p) => p.filter((x) => x.id !== queueId));
    // an answered outbound call to a call-back number settles the debt
    if (secs > 0 && outcome !== "noanswer" && outcome !== "wrong") {
      setCallbacks((p) => {
        const hit = p.find((c) => c.phone === phone);
        if (hit) toast(t("cbDone", mmss(secs)), "success");
        return p.filter((c) => c.phone !== phone);
      });
    }
    setPresence((p) => ({ ...p, [me.id]: { status: "available", since: at, lastCallAt: at } }));

    if (ticketId) {
      setTickets((p) => p.map((x) => {
        if (x.id !== ticketId) return x;
        const summary = t("callEntry", t(DIR[finalDir].k), mmss(secs), tv(OUT[outcome].n));
        const body = note ? `${summary}\n${note}` : summary;
        const msgs = [...x.messages, { from: "call", text: { en: body, th: body }, at, by: tv(me.n) }];
        const first = x.firstResponseMin == null && secs > 0 ? Math.max(1, Math.round((at - x.createdAt) / MIN)) : x.firstResponseMin;
        const next = outcome === "resolved" ? "resolved" : outcome === "callback" ? "pending" : "open";
        return {
          ...x, messages: msgs, firstResponseMin: first, owner: x.owner || me.id, status: next,
          resolveMin: outcome === "resolved" ? Math.round((at - x.createdAt) / MIN) : x.resolveMin,
        };
      }));
    }
    setCall(null);
    toast(t("callSaved", secs > 0 ? mmss(secs) : tv(OUT[outcome].n)));
  };

  // login handled by NiRM — CRM always has a session (me is never null)

  const nav = NAV.filter((n) => n.roles.includes(me.role));
  const title = t(nav.find((n) => n.k === tab)?.key || "navDash");
  const roleFull = { admin: t("rAdminFull"), manager: t("rSupFull"), agent: t("rAgentFull") }[me.role];
  const myOpen = scope(tickets).filter((x) => OPEN_ST.includes(x.status)).length;

  return (
    <div className={`svc ${lang}`} lang={lang}>
      <style>{CSS}</style>

      {/* horizontal top bar (was a left sidebar) — NiRM already owns the left rail.
          With hideNav (sections in NiRM's sidebar) the bar disappears entirely. */}
      {!hideNav && (
      <div className="flex items-center gap-1.5 px-4 py-2" style={{ background: "var(--navy)", position: navSticky ? "sticky" : "static", top: 0, zIndex: 40, overflowX: "auto" }}>
        {nav.map((n) => (
          <button key={n.k} className={`nav-i ${tab === n.k ? "on" : ""}`} style={{ width: "auto", flex: "none", padding: "8px 12px", gap: 8, whiteSpace: "nowrap" }} onClick={() => setTab(n.k)}>
            <n.ic size={16} className="flex-none" />{t(n.key)}
            {n.k === "inbox" && unreadTotal > 0 && <span className="pill" style={{ background: "var(--amber)", color: "#0F172A", padding: "1px 7px", fontWeight: 700 }}>{unreadTotal}</span>}
            {n.k === "inbox" && unreadTotal === 0 && myOpen > 0 && <span className="pill" style={{ background: "rgba(255,255,255,.2)", color: "#fff", padding: "1px 7px" }}>{myOpen}</span>}
            {n.k === "calls" && (queue.length + callbacks.length) > 0 && <span className="pill" style={{ background: queue.length ? "var(--amber)" : "var(--red)", color: queue.length ? "#0F172A" : "#fff", padding: "1px 7px" }}>{queue.length + callbacks.length}</span>}
          </button>
        ))}
        <div className="ml-auto flex-none flex items-center gap-4 text-[11px] pl-4" style={{ color: "#94A3B8" }}>
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span className="dot" style={{ background: alerts.length ? "#FBBF24" : "#34D399" }} />
            {alerts.length ? t("slaRisk", alerts.length) : t("allWithin")}
          </span>
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span className="dot" style={{ background: sip.connected ? PRESENCE[presence[me.id]?.status || "offline"].c : "#F87171" }} />
            {sip.connected ? `${t(PRESENCE[presence[me.id]?.status || "offline"].k)} · ${sip.ext}` : t("lineDown")}
          </span>
        </div>
      </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <main className="p-6 flex-1" style={{ paddingBottom: playRec && !call ? 130 : 24 }}>
         {/* keyed by tab: a crash in one view no longer locks every other
             tab into the error screen — switching tabs gets a fresh boundary */}
         <CrmBoundary key={tab}>
          {tab === "dash"      && <Dashboard tickets={tickets} trend={trend} scope={scope} go={setTab} open={openTicket} me={me} toast={toast} />}
          {tab === "inbox"     && <InboxView tickets={tickets} setTickets={setTickets} me={me} scope={scope} canned={canned} toast={toast} focus={focus} clearFocus={() => setFocus(null)} startCall={startCall} unread={unread} markRead={markRead} />}
          {tab === "tickets"   && <Tickets tickets={tickets} setTickets={setTickets} me={me} scope={scope} open={openTicket} toast={toast} openCustomer={openCustomer} />}
          {tab === "calls"     && <CallsView tickets={scope(tickets)} allTickets={tickets} calls={calls} queue={queue} callbacks={callbacks} setCallbacks={setCallbacks} presence={presence} setPresence={setPresence} me={me} sip={sip} routing={routing} startCall={startCall} pullCall={pullCall} onPlay={setPlayRec} toast={toast} simulateCall={simulateCall} sf={sf} />}
          {tab === "customers" && <Customers tickets={tickets} open={openTicket} toast={toast} focusKey={custFocus} clearFocus={() => setCustFocus(null)} />}
          {tab === "esc"       && <EscalationsView tickets={tickets} open={openTicket} toast={toast} />}
          {tab === "kb"        && <Knowledge kb={kb} setKb={setKb} canned={canned} setCanned={setCanned} me={me} toast={toast} />}
          {tab === "manual"    && <CrmManual lang={lang} canEdit={me.role !== "agent"} me={me} toast={toast} />}
          {tab === "reports"   && <Reports tickets={tickets} trend={trend} toast={toast} />}
          {tab === "brands"    && <BrandsView />}
          {tab === "vault"     && <PasswordKeeper me={me} lang={lang} toast={toast} />}
          {tab === "groups"    && <EmailGroupsView me={me} lang={lang} toast={toast} />}
          {tab === "users"     && <UsersView users={users} setUsers={setUsers} me={me} toast={toast} />}
          {tab === "settings"  && <SettingsView chans={chans} setChans={setChans} notif={notif} setNotif={setNotif} assign={assign} setAssign={setAssign} sip={sip} setSip={setSip} routing={routing} setRouting={setRouting} ringFor={ringFor} setRingFor={setRingFor} maxWait={maxWait} setMaxWait={setMaxWait} toast={toast} me={me} />}
         </CrmBoundary>
        </main>
      </div>

      <SoftphoneBar sf={sf} />

      {incoming && !call && (
        <IncomingCall
          ev={incoming}
          match={(() => {
            const k = phoneKey(incoming.from_number);
            const mine = tickets.filter((x) => phoneKey(x.phone) === k);
            return { customer: mine[0]?.customer || null, open: mine.filter((x) => OPEN_ST.includes(x.status)) };
          })()}
          onAnswer={answerIncoming}
          onDecline={declineIncoming}
        />
      )}

      {playRec && !call && <RecPlayer rec={playRec} onClose={() => setPlayRec(null)} />}
      {call && <CallConsole call={call} tickets={tickets} onSave={endCall} onTimeout={passOn} ringFor={ringFor} toast={toast}
                            onClose={() => { if (call.queueId) passOn(); else { setCall(null); setPresence((p) => ({ ...p, [me.id]: { ...p[me.id], status: "available", since: Date.now() } })); } }} />}

      <div className="fixed bottom-5 left-1/2 z-[80] space-y-2" style={{ transform: "translateX(-50%)" }}>
        {toasts.map((x) => (
          <div key={x.id} className="card flex items-center gap-2.5 px-4 py-3" style={{ background: "var(--navy)", border: "none", color: "#fff", minWidth: 250 }}>
            {x.kind === "error" ? <AlertTriangle size={16} style={{ color: "#FCA5A5" }} className="flex-none" /> : <CheckCircle2 size={16} style={{ color: "#7EE2AC" }} className="flex-none" />}
            <span className="text-[13px] font-medium">{x.msg}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
