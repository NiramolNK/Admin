// ═══ email v36 — SendGrid / Microsoft Graph inbound + threaded send ═══
// v13 shop mailboxes · v14 To-only inbox rule · v15 cid strip + Thai repair
// v16 HTML signatures · v17 loop guard · v18 per-mailbox signatures
// v19 envelope-based mailbox detection
// v20: marketplace robots stop becoming cases — archived to platform_notifications.
// v21: customer Cc memory (`pinned` on /recipients, `pinCc` on /send).
// v22: per-mailbox signature logos via cfg.logoByMailbox.
// v23: "closed" status retired — merged into "resolved".
// v24: log SendGrid rejections so a refused send leaves a reason behind.
// v25: attachments no longer overwrite each other (indexed storage paths).
// v26: no duplicate images across a thread — each attachment is SHA-256'd and
//      skipped if that content is already on the case.
// v27: STOP BURNING SEND QUOTA ON COLLEAGUES WHO ALREADY HAVE THE CRM.
//      SendGrid bills one message per recipient, so a Nestlé reply-all with
//      ~37 Cc costs ~38 sends — a handful of those exhausted the daily quota
//      and a real customer reply was refused (403 "exceeded your messaging
//      limits"). Colleagues holding a NiRM login see every case in Service
//      CRM already, so mailing them the same thread is pure duplicate spend.
//      They are now dropped from Cc — both from the chips the agent sees and
//      from the actual send. Crucially this is keyed on "has a CRM login"
//      (the staff set, built from nirm-userAccounts), NOT on the @crea.asia
//      domain: 7 of 15 internal people Cc'd recently have no CRM account and
//      would otherwise have been silently cut out of their cases. External
//      recipients are never touched.
// v28: THAI ATTACHMENT NAMES ARRIVED AS MOJIBAKE. A file called
//      "59164307 ของแถมชำรุด.docx" showed in the desk as
//      "59164307 à¸£à¸­à¸...docx" and no agent could tell what it was. The
//      multipart header block is read as raw bytes, and the filename was taken
//      straight out of it — so a UTF-8 name came through one byte per
//      character. Every Thai-named attachment the desk has ever received was
//      unreadable. Now the name is decoded properly: SendGrid's own
//      attachment-info JSON first (already charset-decoded), then RFC 2231
//      filename*=UTF-8''…, then RFC 2047 encoded words, then the raw bytes
//      through the same charset sniffing the message body already uses.
// v29: …and the storage KEY has to stay ASCII. Fixing the decoding immediately
//      broke the upload: Supabase Storage answers "Invalid key" for a path
//      containing Thai, so the first properly-decoded attachment failed to
//      save at all. The pretty name lives on the message; the path is only
//      required to be unique and safe, so it is flattened to ASCII. (This was
//      hidden before only because mojibake names were already being mangled
//      into underscores.)
// v30: THE REPLY COULD NOT BE ADDRESSED TO THE PERSON WE WERE TALKING TO.
//      The To was always tickets.customer_email — the sender of whichever mail
//      opened the case. When WE open a thread, that is our own mailbox, so
//      every reply went back to ourselves. On TK-E10478 (Mars, Shopee order
//      260529NX6RX08F) two replies went To: cs.solution@crea.asia with
//      contact@sea.mars.com on neither To nor Cc; Mars never got the consumer's
//      email address and asked for it again a day later. Three changes:
//        · /send accepts an optional `to` — one address or several. It is
//          validated, refused if it points at one of our own mailboxes, and
//          applies to that message ONLY. tickets.customer_email is never
//          rewritten, so nothing changes underneath the next agent.
//        · /recipients now also reports who actually wrote last (`senders`,
//          `suggestedTo`). A correspondent who only ever appears as a From was
//          previously impossible to offer, because the Cc chips are built from
//          the last inbound's To and Cc lines alone.
//        · the inbound insert tolerates the new unique index on
//          (external_id, ourBox). A conflict means a simultaneous delivery of
//          the same mail already landed — that is success, and it must not 500
//          or SendGrid will retry a message we deliberately refused.
// v31: SAME TOPIC, ONE CASE — and two desks that share a topic share the case.
//      Threading required the same sender AND the same mailbox, so one Nestlé
//      thread ("[Nestle Professional] … Omni No.58889250") became two cases:
//      one colleague forwarded it to cs.solution@crea.asia, another to
//      cs@crea.asia. Now an open case is matched on subject alone, provided
//      the subject is distinctive enough to BE a topic — a subject carrying a
//      reference number, or a reasonably long one. A bare "สอบถาม" or
//      "(no subject)" still needs the sender to agree, because merging those
//      would put one customer's mail inside another customer's case.
//      Mailboxes can also be declared as one desk (kv_state key
//      "nirm-crm-mailbox-groups"), so mail to cs.solution@crea.asia and
//      nestlepro.cs@crea.asia lands in a single inbox. Resolved and closed
//      cases are never joined — a new mail on a finished topic opens a new
//      case, exactly as before.
// v33: SENDGRID -> MICROSOFT GRAPH, BEHIND A SWITCH. MAIL_PROVIDER=graph sends
//      every reply through Microsoft Graph as the shared mailbox itself
//      (draft -> createReply on the original -> attachments -> send), so the
//      reply is filed in Sent Items inside the Outlook conversation, carries
//      the provider's REAL Message-ID on the case row, costs nothing per
//      recipient, and needs no Bcc-to-self. Inbound now also accepts JSON from
//      the graph-inbound function (same pipeline, same dedupe), so both routes
//      can run side by side until MX is repointed. MAIL_PROVIDER unset or
//      "sendgrid" = v32 behaviour, byte for byte. See graph-mail.ts.
// v34: THE QUOTED ORIGINAL IS A THREAD LINK TOO. A brand's helpdesk (Mars runs
//      Salesforce; others Zendesk/Freshdesk) answers our mail with a NEW
//      message: its own subject and case number, its own Message-ID, and no
//      In-Reply-To or References. Neither rule above could see the case, so
//      Mars's answer to TK-E10717 opened TK-E10732 (2 Oct). What the helpdesk
//      DOES keep is our message quoted underneath - "Subject: Mars Shopee
//      Order 260831RQBVXRX7 ...". Third rule: a mail whose body contains the
//      "Subject:" line of a case we opened on this desk in the last 120 days
//      joins that case - resolved or not; a reply on a finished case reopens
//      it, exactly as a header match does. The sender is NOT part of the test
//      (April, 5 Oct): once a case is being discussed with a brand, the answer
//      comes from whichever address is handling it - the same person or a
//      different one - and must land on the same case. The quoted subject has
//      to be distinctive (a reference number, or a real topic), so a greeting
//      can never pull a stranger's mail into a case.
// v35: THE TWO INBOUND ROUTES RACED EACH OTHER. The dedupe asked "is this
//      Message-ID on a case yet?" — but a copy still being processed is not on
//      a case yet, so when Parse and the Graph poll delivered the same mail a
//      few seconds apart BOTH passed and both carried on: 34 doubles in the
//      first five days of the parallel run, five of them as a second CASE
//      (10744/10745, 10746/10747, 10750/10751, 10752/10753, 10767/10768). The
//      DB trigger then dropped the second row silently when the mailbox
//      matched, which is how TK-E10768 came to be an empty case; the agent's
//      reply from it fell back to cs.solution@, so the customer's "Re:" landed
//      on another desk and opened TK-E10777. Two changes:
//        · the first route to see a Message-ID CLAIMS it (inbound_claims, a
//          primary-key insert, so exactly one caller wins) before anything is
//          written; the loser is a duplicate whichever route it came by and
//          whichever mailbox it names. A claim left unfinished for 10 minutes
//          (a crash mid-way) passes to the next caller, so a SendGrid retry
//          still gets through. The row-level guard stays as a backstop, and a
//          case created a moment before the backstop fires is removed again.
//        · a reply to a mail WE sent joins the case it was sent from, on any
//          desk - the agent chose the From box, the customer only pressed
//          Reply. The desk test still applies to references to other inbound
//          mail, so a thread Cc'd to two desks keeps two cases.
//      Every linked mail now records which rule linked it (mail_log
//      detail.linkedBy: reply-to-ours / thread / subject / quoted-original).
// v32: OUR OWN REPLIES WERE INVISIBLE IN OUTLOOK, so every thread looked like
//      it stopped dead and the next message read as a brand new email.
//      Confirmed against Exchange: for the Nestle case "Omni. 59676340" the
//      nestlepro.cs@crea.asia mailbox held the two inbound Nestle mails and
//      NEITHER of the two replies NiRM had sent. SendGrid delivers to the
//      recipients and has no connection to Exchange, so nothing is ever filed
//      in the sending mailbox's Sent Items the way a real Outlook reply is.
//      Four changes:
//        · every reply is now Bcc'd to the mailbox it was sent FROM, so a copy
//          lands back in the shared mailbox and joins the Outlook conversation
//          (In-Reply-To / References were already correct). The inbound loop
//          guard already refuses that copy - it carries X-NiRM-Ticket and its
//          sender IS ourBox, so both existing guards catch it.
//        · colleagues holding a NiRM login are no longer stripped from Cc.
//          v27 removed them to save SendGrid quota; the cost was that 9 of the
//          11 CREA people on that Nestle thread - including the person whose
//          signature was on the reply - never received it. Quota is the known
//          trade here: a reply-all with ~37 Cc costs ~38 messages.
//        · replies carry the previous message quoted underneath, as Outlook
//          does. A bare paragraph with a signature reads as a new mail.
//        · an inbound mail addressed to TWO of our mailboxes was stored twice,
//          because the duplicate check was keyed on (message-id, mailbox).
//          SendGrid Parse delivers it once per address, so agents saw every
//          such customer mail doubled. Now keyed on message-id alone.
import { createClient } from "npm:@supabase/supabase-js@2";
import { canSendAs, graphConfigured, mailProvider, sendMail as graphSend } from "./graph-mail.ts";
import { logMail } from "./mail-log.ts";

const supa = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);
const SG_KEY = Deno.env.get("SENDGRID_API_KEY") ?? "";
const HOOK_TOKEN = Deno.env.get("EMAIL_WEBHOOK_TOKEN") ?? "";
const BUCKET = "ticket-attachments";
const MAX_ATT = 10 * 1024 * 1024;
const J = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, authorization", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" };

const norm = (s: string) => (s ?? "").replace(/^((re|fw|fwd|ตอบกลับ)\s*:\s*)+/i, "").trim().toLowerCase();
const addrOf = (s: string) => (s?.match(/<([^>]+)>/)?.[1] ?? s ?? "").trim().toLowerCase();
const nameOf = (s: string) => (s?.match(/^\s*"?([^"<]+?)"?\s*</)?.[1] ?? "").trim();
const msgids = (s: string) => [...(s ?? "").matchAll(/<[^>]+>/g)].map((m) => m[0]);
/* v29: storage keys are ASCII-only. Thai (and any other non-ASCII) is
   flattened here and here alone — the readable name is carried on the message
   metadata, never derived from the path. */
const safeName = (s: string) => {
  const clean = (s || "file").replace(/[^\w.\- ]+/g, "_");
  if (clean.length <= 120) return clean;
  const dot = clean.lastIndexOf(".");
  const ext = dot > 0 && clean.length - dot <= 12 ? clean.slice(dot) : "";
  return clean.slice(0, 120 - ext.length) + ext;
};
const sha256Hex = async (u: Uint8Array) => {
  const h = await crypto.subtle.digest("SHA-256", u);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
const splitAddrs = (s: string): string[] => {
  if (!s) return [];
  return s.split(/,(?![^<]*>)/).map((p) => addrOf(p.trim())).filter((a) => /@/.test(a));
};
const esc = (s: string) => (s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const FALLBACK_BOX = "cs.solution@crea.asia";
const PARSE_BOX = /@parse\.crea\.asia$/i;
const THAI = /[฀-๿]/;
const NIRM_HDR = "X-NiRM-Ticket";
/* v30: one place that decides whether a typed address is a usable recipient. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const stripCid = (s: string) => (s ?? "")
  .replace(/\[cid:[^\]]*\]/gi, "").replace(/<cid:[^>]*>/gi, "")
  .replace(/^[ \t]*cid:\S+[ \t]*$/gim, "").replace(/\n{3,}/g, "\n\n").trim();

function repairThai(s: string): string {
  if (!s || THAI.test(s)) return s;
  if (!/[¡-ÿ]{2,}/.test(s)) return s;
  try {
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c > 0xff) return s;
      bytes[i] = c;
    }
    const thai = new TextDecoder("windows-874").decode(bytes);
    return THAI.test(thai) ? thai : s;
  } catch { return s; }
}

type Cfg = Record<string, any>;
let _cfg: { at: number; cfg: Cfg | null; staff: Set<string>; groups: string[][] } = { at: 0, cfg: null, staff: new Set(), groups: [] };

async function config(): Promise<{ cfg: Cfg | null; staff: Set<string>; groups: string[][] }> {
  if (Date.now() - _cfg.at < 60_000 && _cfg.cfg) return { cfg: _cfg.cfg, staff: _cfg.staff, groups: _cfg.groups };
  let cfg: Cfg | null = null;
  const staff = new Set<string>();
  let groups: string[][] = [];
  try {
    const { data } = await supa.from("kv_state").select("key,value").in("key", ["nirm-crm-signatures", "nirm-userAccounts", "nirm-crm-mailbox-groups"]);
    for (const row of data ?? []) {
      if (row.key === "nirm-crm-signatures") cfg = row.value as Cfg;
      /* v31: kept in its own key rather than inside the signature blob — the
         signature config is edited by hand in Settings and must not be at risk
         from an unrelated change. */
      if (row.key === "nirm-crm-mailbox-groups" && Array.isArray(row.value)) {
        groups = row.value
          .filter((g: unknown) => Array.isArray(g))
          .map((g: unknown[]) => g.map((a) => String(a).toLowerCase().trim()).filter((a) => a.includes("@")))
          .filter((g: string[]) => g.length > 1);
      }
      if (row.key === "nirm-userAccounts" && Array.isArray(row.value)) {
        for (const u of row.value) {
          const e = String(u?.username ?? "").toLowerCase().trim();
          if (e.includes("@")) staff.add(e);
        }
      }
    }
  } catch { /* keep whatever we have */ }
  _cfg = { at: Date.now(), cfg, staff, groups };
  return { cfg, staff, groups };
}

/* v31: which desk a mailbox belongs to. Mailboxes in the same declared group
   answer to one another, so a thread does not fork just because a colleague
   forwarded it to the sister address. Ungrouped mailboxes are their own desk,
   which is the behaviour everything had before. */
const deskOf = (box: string, groups: string[][]) => {
  const a = (box ?? "").toLowerCase().trim();
  for (const g of groups) if (g.includes(a)) return g[0];
  return a;
};

/* Is this subject a topic, or just a greeting? Merging on "สอบถามค่ะ" would
   drop one customer's mail into another customer's case, so an indistinct
   subject still has to agree on the sender before it joins anything. */
const GENERIC_SUBJECT = /^(\(no subject\)|test|hello|hi|help|urgent|inquiry|enquiry|question|support|follow[- ]?up|update|สอบถาม|ติดต่อ|ช่วยด้วย|ด่วน|แจ้งปัญหา|สวัสดี|ขอสอบถาม)$/i;
const distinctiveSubject = (raw: string) => {
  const n = norm(raw ?? "");
  if (!n || GENERIC_SUBJECT.test(n)) return false;
  if (/\d{5,}/.test(n)) return true;      // an order or reference number
  return n.length >= 15;
};

const baseAddr = (a: string) => a.replace(/\+[^@]*@/, "@").toLowerCase();

/* v27: does this person read the case in Service CRM? If so, Cc'ing them the
   same thread spends a SendGrid message for nothing. Membership of the staff
   set == holds a NiRM login, so colleagues WITHOUT an account keep getting
   mailed exactly as before. */
const hasCrmLogin = (a: string, staff: Set<string>) =>
  staff.has((a ?? "").toLowerCase()) || staff.has(baseAddr(a ?? ""));

function isShopBox(addr: string, cfg: Cfg | null, staff: Set<string>): boolean {
  const a = (addr ?? "").toLowerCase().trim();
  if (!a.endsWith("@crea.asia")) return PARSE_BOX.test(a);
  if (staff.has(a) || staff.has(baseAddr(a))) return false;
  const known: string[] = cfg?.shopMailboxes ?? [];
  if (known.includes(a) || known.includes(baseAddr(a))) return true;
  const lp = a.split("@")[0].split("+")[0];
  return !/^[a-z]+\.[a-z]$/.test(lp);
}
function pickShopBox(line: string, cfg: Cfg | null, staff: Set<string>): string | null {
  for (const a of splitAddrs(line)) if (isShopBox(a, cfg, staff) && !PARSE_BOX.test(a)) return baseAddr(a);
  return null;
}

function boxFromEnvelope(raw: string): string | null {
  if (!raw) return null;
  let to: unknown;
  try { to = JSON.parse(raw)?.to; } catch { return null; }
  const list = Array.isArray(to) ? to : (typeof to === "string" ? [to] : []);
  for (const entry of list) {
    const a = addrOf(String(entry ?? ""));
    if (!PARSE_BOX.test(a)) continue;
    const lp = a.split("@")[0].split("+")[0].trim();
    if (lp) return `${lp.toLowerCase()}@crea.asia`;
  }
  return null;
}

function platformOf(sender: string, subject: string): string {
  const s = `${sender} ${subject}`.toLowerCase();
  if (/shopee/.test(s)) return "shopee";
  if (/lazada|lazmall/.test(s)) return "lazada";
  if (/tiktok/.test(s)) return "tiktok";
  if (/line/.test(s)) return "line";
  return "other";
}

function agentOf(cfg: Cfg | null, agentKey: string, agentName: string) {
  const agents = cfg?.byAgent ?? {};
  return agents[(agentKey ?? "").toLowerCase()] ?? agents[agentName] ?? {};
}

function detailsFor(cfg: Cfg | null, box: string, agentKey: string, agentName: string) {
  const base = agentOf(cfg, agentKey, agentName) ?? {};
  const over = (base.boxes ?? {})[box] ?? (base.boxes ?? {})[baseAddr(box)] ?? {};
  const me: Record<string, any> = { ...base, ...over };
  delete me.boxes;
  return me;
}

function resolveSig(cfg: Cfg | null, mailbox: string, agentKey: string, agentName: string): string {
  if (!cfg || cfg.enabled === false) return "";
  const box = baseAddr(mailbox || FALLBACK_BOX);
  const me = detailsFor(cfg, box, agentKey, agentName);
  let shell = "";
  if (me.mode === "custom" && me.custom) shell = String(me.custom);
  else {
    const templates: any[] = Array.isArray(cfg.templates) ? cfg.templates : [];
    const wanted = me.templateId || cfg.defaultTemplate;
    shell = String(templates.find((x) => x.id === wanted)?.body ?? templates[0]?.body ?? cfg.default ?? "");
  }
  if (!shell) return "";
  const brand = cfg.brandByMailbox?.[box] ?? "CREA Customer Care";
  const name = me.name || agentName || "Customer Care";
  return shell
    .replace(/\{\{\s*(name|agent)\s*\}\}/gi, name)
    .replace(/\{\{\s*role\s*\}\}/gi, me.role || "Customer Care")
    .replace(/\{\{\s*phone\s*\}\}/gi, me.phone || "")
    .replace(/\{\{\s*mailbox\s*\}\}/gi, box)
    .replace(/\{\{\s*brand\s*\}\}/gi, brand)
    .split("\n").map((l) => l.replace(/\s*·\s*$/, "").replace(/^\s*·\s*/, "").trimEnd())
    .join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function sigHtml(cfg: Cfg | null, sigText: string, box = ""): string {
  if (!sigText) return "";
  const lines = sigText.split("\n").filter((l) => l.trim() !== "" && !/^-{2,}$/.test(l.trim()));
  if (!lines.length) return "";
  const lg = (cfg?.logoByMailbox ?? {})[baseAddr(box || "")] ?? {};
  const lgUrl = lg.url ?? cfg?.logoUrl;
  const lgW = Number(lg.width) || Number(cfg?.logoWidth) || 150;
  const body = lines.map((l, i) => {
    const safe = esc(l).replace(/(https?:\/\/\S+|www\.\S+)/gi,
      (u) => `<a href="${u.startsWith("http") ? u : "https://" + u}" style="color:#0D9488;text-decoration:none">${u}</a>`);
    if (i === 0) return `<div style="font-size:15px;font-weight:700;color:#0F172A;padding-bottom:2px">${safe}</div>`;
    if (i === 1) return `<div style="font-size:12px;font-weight:600;color:#0F172A;padding-bottom:4px">${safe}</div>`;
    return `<div style="font-size:12px;color:#475569;line-height:1.5">${safe}</div>`;
  }).join("");

  const logo = lgUrl
    ? `<td style="padding-right:14px;vertical-align:top"><img src="${esc(String(lgUrl))}" width="${lgW}" alt="" style="display:block;border:0;max-width:${lgW}px"></td>`
    : "";
  const border = logo ? "border-left:2px solid #0D9488;padding-left:14px;" : "";
  return `<table cellpadding="0" cellspacing="0" border="0" style="margin-top:18px;font-family:Arial,Helvetica,sans-serif">`
    + `<tr>${logo}<td style="${border}vertical-align:top">${body}</td></tr></table>`;
}

/* v32: the quoted original, so a reply reads as a reply. Bounded, because a
   long forwarded thread would otherwise double the size of every send. */
const QUOTE_MAX = 8000;
const fmtWhen = (iso: unknown) => {
  if (!iso) return "";
  try {
    return new Date(String(iso)).toLocaleString("en-GB",
      { timeZone: "Asia/Bangkok", dateStyle: "full", timeStyle: "short" }) + " (ICT)";
  } catch { try { return new Date(String(iso)).toUTCString(); } catch { return ""; } }
};
function quoteRows(m: any, fallbackSubject: string): [string, string][] {
  const when = fmtWhen(m?.created_at);
  const rows: [string, string][] = [["From", String(m?.meta?.from ?? "")]];
  if (when) rows.push(["Sent", when]);
  rows.push(["To", String(m?.meta?.to ?? "")]);
  if (m?.meta?.cc) rows.push(["Cc", String(m.meta.cc)]);
  rows.push(["Subject", String(m?.meta?.subject ?? fallbackSubject ?? "")]);
  return rows.filter(([, v]) => v !== "");
}
function quotedBody(m: any): string {
  const b = String(m?.body ?? "").trim();
  if (!b) return "";
  return b.length > QUOTE_MAX ? b.slice(0, QUOTE_MAX) + "\n[...]" : b;
}
function quoteText(m: any, fallbackSubject: string): string {
  const b = quotedBody(m);
  if (!b) return "";
  const head = quoteRows(m, fallbackSubject).map(([k, v]) => `${k}: ${v}`).join("\n");
  return `\n\n-----Original Message-----\n${head}\n\n${b}`;
}
function quoteHtml(m: any, fallbackSubject: string): string {
  const b = quotedBody(m);
  if (!b) return "";
  const head = quoteRows(m, fallbackSubject)
    .map(([k, v]) => `<div style="font-size:12px;color:#475569"><b>${esc(k)}:</b> ${esc(v)}</div>`)
    .join("");
  return `<div style="margin-top:22px;padding-top:12px;border-top:1px solid #CBD5E1;font-family:Arial,Helvetica,sans-serif">`
    + `<div style="font-size:12px;color:#64748B;padding-bottom:8px">-----Original Message-----</div>`
    + head
    + `<div style="margin-top:10px;font-size:13px;color:#334155;line-height:1.6;white-space:pre-wrap">`
    + `${esc(b).replace(/\n/g, "<br>")}</div></div>`;
}

const bodyHtml = (text: string) =>
  `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#0F172A;line-height:1.6;white-space:pre-wrap">${
    esc(text ?? "").replace(/\n/g, "<br>")}</div>`;

function withSignature(body: string, sig: string): string {
  if (!sig) return body;
  const b = (body ?? "").replace(/\s+$/, "");
  if (b.replace(/\s+/g, " ").endsWith(sig.replace(/\s+/g, " "))) return b;
  return `${b}\n\n${sig}`;
}

const AUTO_SENDER = /(^|[.@_-])(no-?reply|do-?not-?reply|noreply|mailer-daemon|postmaster|notification|notifications|alert|alerts|info|newsletter|marketing|system|auto|robot|bot)([.@_-]|$)|@(.*\.)?(shopee|lazada|tiktok|shope{2}mail|lazmall|linecorp|line\.me|facebookmail|tracking\.|mailer\.)/i;
const isAutomated = (sender: string, headersRaw: string) =>
  AUTO_SENDER.test(sender) ||
  /^(Auto-Submitted:\s*auto-|X-Auto-Response-Suppress:|Precedence:\s*(bulk|list|junk))/im.test(headersRaw ?? "") ||
  /^List-Unsubscribe:/im.test(headersRaw ?? "");

/* v36 (2 Dec 2026): a colleague forwarding a platform mail by hand. LINE /
   Amaze login codes land in a personal mailbox, and an Outlook rule or a manual
   forward brings them to the CS box. The outer sender is a person, but the
   body opens with the original "From: LY Corporation <noreply@linecorp.com>"
   line - take the platform from there, so the code shows on the OTP card
   instead of opening a ticket in the colleague's name. */
const FWD_SUBJECT = /^\s*(?:fw|fwd|forward(?:ed)?|ส่งต่อ|転送)\s*:/i;
const OTP_SUBJECT = /(login code|verification code|verify code|one[- ]time|otp|passcode|security code|รหัสยืนยัน|รหัสเข้าสู่ระบบ|認証コード)/i;
function forwardedOrigin(sender: string, subject: string, text: string): { sender: string; name: string } | null {
  if (!sender.endsWith("@crea.asia") || !FWD_SUBJECT.test(subject)) return null;
  const m = (text ?? "").match(/^[\s>*_]*(?:From|จาก|差出人)\s*[:：]\s*(.+)$/im);
  const origin = m ? addrOf(m[1]) : "";
  if (!origin || origin === sender) return null;
  if (!AUTO_SENDER.test(origin) && !OTP_SUBJECT.test(subject)) return null;
  return { sender: origin, name: repairThai(nameOf(m![1])) || origin };
}
const stripFwd = (s: string) => s.replace(/^(\s*(?:fw|fwd|forward(?:ed)?|ส่งต่อ|転送)\s*:\s*)+/i, "").trim();

const bytesToBin = (u: Uint8Array) => {
  let s = "";
  const CH = 0x8000;
  for (let i = 0; i < u.length; i += CH) s += String.fromCharCode(...u.subarray(i, i + CH));
  return s;
};
const binToBytes = (s: string) => {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
};

/* v28: the filename, decoded properly. Three shapes turn up in real mail:
     filename*=UTF-8''%E0%B8%82%E0%B8%AD%E2%80%A6   (RFC 2231)
     filename="=?UTF-8?B?4Lia4Li04Lil?="           (RFC 2047 encoded word)
     filename="<raw UTF-8 bytes>"                  (what SendGrid mostly sends)
   The last one is what was breaking: the header block is a byte string, so the
   name arrived one byte per character. */
function decodeWord(s: string): string {
  return (s ?? "").replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (whole, cs, enc, txt) => {
    try {
      const bin = String(enc).toUpperCase() === "B"
        ? atob(String(txt).replace(/\s+/g, ""))
        : String(txt).replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
      return new TextDecoder(String(cs).toLowerCase()).decode(binToBytes(bin));
    } catch { return whole; }
  });
}
function fileNameFrom(head: string): string {
  const ext = head.match(/filename\*\s*=\s*([^\r\n;]+)/i)?.[1]?.trim();
  if (ext) {
    const m = ext.replace(/^"|"$/g, "").match(/^([\w.-]*)'([\w-]*)'(.*)$/);
    if (m) { try { return decodeURIComponent(m[3]); } catch { /* fall through */ } }
  }
  const raw = head.match(/filename="([^"]*)"/i)?.[1] ?? head.match(/filename=([^\r\n;]+)/i)?.[1] ?? "";
  return decodeWord(decodeSmart(raw, "utf-8")).trim();
}

function parseMultipart(bin: string, boundary: string) {
  const fields: Record<string, string> = {};
  const files: { field: string; name: string; type: string; data: Uint8Array }[] = [];
  for (const part of bin.split("--" + boundary)) {
    const hEnd = part.indexOf("\r\n\r\n");
    if (hEnd < 0) continue;
    const head = part.slice(0, hEnd);
    let body = part.slice(hEnd + 4);
    if (body.endsWith("\r\n")) body = body.slice(0, -2);
    const nameM = head.match(/name="([^"]*)"/i);
    if (!nameM) continue;
    const fileM = head.match(/filename\*?=/i);
    if (fileM) {
      const typeM = head.match(/Content-Type:\s*([^\r\n;]+)/i);
      files.push({ field: nameM[1], name: fileNameFrom(head), type: (typeM?.[1] ?? "").trim(), data: binToBytes(body) });
    } else fields[nameM[1]] = body;
  }
  return { fields, files };
}
const badScore = (s: string) => {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c === 0xfffd) n += 3;
    else if (c < 32 && c !== 9 && c !== 10 && c !== 13) n += 2;
  }
  return n;
};
function decodeSmart(raw: string | undefined, declared: string) {
  if (raw == null) return "";
  const bytes = binToBytes(raw);
  const tryCs = (cs: string) => { try { return new TextDecoder(cs).decode(bytes); } catch { return null; } };
  const cands: string[] = [];
  const d = tryCs((declared || "utf-8").toLowerCase());
  if (d != null) cands.push(d);
  if ((declared || "utf-8").toLowerCase() !== "utf-8") { const u = tryCs("utf-8"); if (u != null) cands.push(u); }
  const th = tryCs("windows-874");
  if (th != null) cands.push(th);
  if (!cands.length) return raw;
  cands.sort((a, b) => badScore(a) - badScore(b));
  return cands[0];
}
const htmlToText = (h: string) => h
  .replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ")
  .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
  .replace(/<img[^>]*>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.split("/").pop();
  if (req.method === "OPTIONS") return new Response("ok", { headers: J });

  if (req.method === "POST" && path === "inbound") {
    if (!HOOK_TOKEN || url.searchParams.get("token") !== HOOK_TOKEN)
      return new Response("forbidden", { status: 403 });

    /* v33: TWO ways in, ONE pipeline. SendGrid Inbound Parse still posts
       multipart (the byte-level parser below). The graph-inbound function
       posts JSON — already-decoded Unicode strings plus base64 attachments —
       with `ourBox` set to the mailbox it was read from. Everything after this
       block (loop guard, dedupe, threading, robots, attachments) is shared, so
       both routes write identical rows and the Message-ID dedupe catches the
       same mail arriving by both routes while they run in parallel. */
    const ctype = req.headers.get("content-type") ?? "";
    let jsonIn: Record<string, any> | null = null;
    let fields: Record<string, string> = {};
    let files: { field: string; name: string; type: string; data: Uint8Array }[] = [];
    const tmpPaths: string[] = [];
    const cleanupTmp = () => { if (tmpPaths.length) supa.storage.from(BUCKET).remove(tmpPaths).then(() => {}, () => {}); };
    if (/application\/json/i.test(ctype)) {
      try { jsonIn = await req.json(); } catch { return new Response(JSON.stringify({ error: "bad json" }), { status: 400, headers: J }); }
      // Small attachments arrive inline (base64); big ones were parked in
      // storage by graph-inbound under _graph-tmp/ and are fetched here, then
      // removed once filed under the ticket.
      const list: any[] = Array.isArray(jsonIn?.attachments) ? jsonIn!.attachments : [];
      for (const [i, a] of list.entries()) {
        let data: Uint8Array | null = null;
        if (a?.b64) data = binToBytes(atob(String(a.b64)));
        else if (a?.tmpPath) {
          const dl = await supa.storage.from(BUCKET).download(String(a.tmpPath));
          if (dl.data) data = new Uint8Array(await dl.data.arrayBuffer());
          else console.error(`graph tmp attachment missing: ${a.tmpPath} ${dl.error?.message ?? ""}`);
          tmpPaths.push(String(a.tmpPath));
        }
        if (data) files.push({ field: `attachment${i + 1}`, name: String(a?.name ?? "file"), type: String(a?.type ?? ""), data });
      }
    } else {
      const boundary = ctype.match(/boundary="?([^";]+)"?/)?.[1];
      if (!boundary) return new Response(JSON.stringify({ error: "not multipart" }), { status: 400, headers: J });
      const bin = bytesToBin(new Uint8Array(await req.arrayBuffer()));
      ({ fields, files } = parseMultipart(bin, boundary));
    }

    let charsets: Record<string, string> = {};
    if (!jsonIn) { try { charsets = JSON.parse(decodeSmart(fields["charsets"], "utf-8") || "{}"); } catch { /* ignore */ } }
    // JSON input is real Unicode already — running it through the byte-level
    // charset sniffing would mangle every Thai character.
    const F = jsonIn
      ? (k: string) => String(jsonIn![k] ?? "")
      : (k: string) => decodeSmart(fields[k], charsets[k] ?? "utf-8");

    /* v28: SendGrid also sends attachment-info as JSON, and that field goes
       through the same charset decoding as the body — so when it carries a
       filename it is the most trustworthy source of all. */
    let attInfo: Record<string, { filename?: string }> = {};
    if (!jsonIn) { try { attInfo = JSON.parse(F("attachment-info") || "{}"); } catch { /* ignore */ } }

    const from = F("from");
    const to = F("to");
    const envelopeRaw = F("envelope");
    const subject = repairThai(F("subject"));
    const text = stripCid(repairThai(F("text") || htmlToText(F("html"))));
    const headersRaw = F("headers");
    const ccField = F("cc") || headersRaw.match(/^Cc:\s*([\s\S]*?)(?=^\S|$)/im)?.[1] || "";

    const msgId = (jsonIn?.msgId ? String(jsonIn.msgId) : null) ?? headersRaw.match(/^Message-ID:\s*(<[^>]+>)/im)?.[1] ?? null;
    const refs = [
      ...(Array.isArray(jsonIn?.refs) ? jsonIn!.refs.map(String) : []),
      ...msgids(headersRaw.match(/^In-Reply-To:\s*(.+)$/im)?.[1] ?? ""),
      ...msgids(headersRaw.match(/^References:\s*([\s\S]*?)(?=^\S|$)/im)?.[1] ?? ""),
    ];
    const sender = addrOf(from);
    const senderName = repairThai(nameOf(from)) || sender;
    const provider = jsonIn ? "graph" : "sendgrid";
    // Graph tells us WHEN Exchange received the mail; the poll backstop may be
    // minutes behind, and the SLA clock must start when the customer wrote.
    const receivedAt = jsonIn?.receivedAt && !Number.isNaN(Date.parse(String(jsonIn.receivedAt))) ? String(jsonIn.receivedAt) : null;

    const { cfg, staff, groups } = await config();
    const envBox = (jsonIn?.ourBox ? baseAddr(String(jsonIn.ourBox)) : null) ?? boxFromEnvelope(envelopeRaw);
    const toBox = pickShopBox(to, cfg, staff);
    const ccBox = pickShopBox(ccField, cfg, staff);
    const ourBox = envBox ?? toBox ?? ccBox ?? FALLBACK_BOX;

    /* v33: every inbound leaves a row in mail_log, including the ones we
       refuse — a duplicate, a robot, our own echo — with the reason. */
    const logIn = (status: string, extra: Record<string, unknown> = {}, ticket: number | null = null) =>
      logMail(supa, {
        direction: "in", source: "email/inbound", provider, status,
        mailbox: ourBox, from_addr: sender, to_addrs: splitAddrs(to), cc_addrs: splitAddrs(ccField),
        subject, message_id: msgId, graph_id: jsonIn?.graphId ? String(jsonIn.graphId) : null,
        ticket_id: ticket, attachments: files.filter((f) => /^attachment\d+$/.test(f.field)).length,
        body_preview: text, detail: { ...(receivedAt ? { receivedAt } : {}), ...(envBox ? { envBox } : {}), ...extra },
      });

    const echoed = new RegExp(`^${NIRM_HDR}:`, "im").test(headersRaw ?? "");
    const selfAddressed = !!sender && sender === ourBox;
    if (echoed || selfAddressed) {
      cleanupTmp();
      await logIn(echoed ? "skipped:own-outbound" : "skipped:self-addressed");
      return new Response(JSON.stringify({
        ok: true, skipped: echoed ? "own-outbound" : "self-addressed", ourBox, sender,
      }), { headers: J });
    }

    /* v35: the claim. One caller per Message-ID, decided by the database
       BEFORE a case or a row is written, so two deliveries of the same mail
       seconds apart (Parse and the Graph poll, or two mailboxes on one poll)
       can no longer both pass. v32's rule stands: keyed on the Message-ID
       alone, never on the mailbox. If the claim table is unreachable the old
       row check runs instead - weaker, but inbound never stops. */
    let claimed = false;
    if (msgId) {
      const { data: won, error: claimErr } = await supa.rpc("claim_inbound", { p_msgid: msgId, p_provider: provider, p_box: ourBox });
      if (claimErr) {
        console.error(`claim_inbound failed, falling back to the row check: ${claimErr.message}`);
        const { data: dupe } = await supa.from("messages")
          .select("id, ticket_id").eq("external_id", msgId).eq("direction", "in")
          .limit(1).maybeSingle();
        if (dupe) {
          cleanupTmp();
          await logIn("skipped:duplicate", {}, dupe.ticket_id);
          return new Response(JSON.stringify({ ok: true, skipped: "duplicate", ticket: dupe.ticket_id, ourBox }), { headers: J });
        }
      } else if (won !== true) {
        /* Somebody else holds this Message-ID. Usually the other route, a few
           seconds ahead of us and still filing - give it a moment so the log
           can name the case. If the claim is still unsettled after that, the
           holder may have died mid-way: answer 503 so the sender tries again
           later (SendGrid retries on its own; graph-inbound re-polls), and an
           unsettled claim is handed over after 10 minutes. */
        let held: any = null;
        for (let i = 0; i < 8; i++) {
          const { data } = await supa.from("inbound_claims")
            .select("ticket_id, provider, our_box, first_seen, done_at").eq("message_id", msgId).maybeSingle();
          held = data;
          if (!held || held.done_at) break;
          await new Promise((r) => setTimeout(r, 1000));
        }
        cleanupTmp();
        if (!held || !held.done_at) {
          await logIn("deferred:claim-in-progress", { claimedBy: held?.provider ?? null, claimedBox: held?.our_box ?? null, claimedAt: held?.first_seen ?? null });
          return new Response(JSON.stringify({ ok: false, deferred: "claim-in-progress", retryAfter: 600 }), { status: 503, headers: { ...J, "Retry-After": "600" } });
        }
        await logIn("skipped:duplicate", { claimedBy: held.provider ?? null, claimedBox: held.our_box ?? null }, held.ticket_id ?? null);
        return new Response(JSON.stringify({ ok: true, skipped: "duplicate", ticket: held.ticket_id ?? null, ourBox }), { headers: J });
      } else claimed = true;
    }
    /* settled once the mail has been dealt with (filed, archived as a robot,
       refused by the row guard); released if we fail, so a retry is not
       refused as a duplicate of our own crash. Best effort either way. */
    const settleClaim = async (ticket: number | null, outcome: string) => {
      if (!claimed) return;
      try { await supa.from("inbound_claims").update({ ticket_id: ticket, outcome, done_at: new Date().toISOString() }).eq("message_id", msgId!); } catch { /* ignore */ }
    };
    const releaseClaim = async () => {
      if (!claimed) return;
      try { await supa.from("inbound_claims").delete().eq("message_id", msgId!); } catch { /* ignore */ }
    };

    const brand = cfg?.brandByMailbox?.[ourBox] ?? "CREA";
    let automated = isAutomated(sender, headersRaw);
    const fwd = automated ? null : forwardedOrigin(sender, subject, text);
    if (fwd) automated = true;
    const inTo = envBox ? splitAddrs(to).map(baseAddr).includes(envBox) : !!toBox;
    const inCc = envBox ? splitAddrs(ccField).map(baseAddr).includes(envBox) : !!ccBox;
    const ccOnly = (cfg?.requireToMatch !== false) && !inTo && inCc;

    let ticketId: number | null = null;
    let linkedBy: string | null = null;
    if (refs.length) {
      /* v35: a reference to a mail WE sent is the strongest link there is -
         the customer pressed Reply on our own message - and it holds on any
         desk: the agent chose the From box (or the desk fell back to
         cs.solution@ on a case that had lost its inbound mail, as on
         TK-E10768), the customer only answered. References to OTHER inbound
         mail keep the desk test, so a thread Cc'd to two desks keeps two
         cases. */
      const { data: refMsgs } = await supa.from("messages")
        .select("ticket_id, direction, tickets!inner(meta)").in("external_id", refs)
        .order("created_at", { ascending: false }).limit(20);
      const mine = deskOf(ourBox, groups);
      const ours = (refMsgs ?? []).find((r) => (r as any).direction === "out");
      const theirs = (refMsgs ?? []).find((r) => {
        if ((r as any).direction === "out") return false;
        const tBox = (r as any)?.tickets?.meta?.ourBox ?? null;
        return !tBox || deskOf(tBox, groups) === mine;
      });
      const hit = ours ?? theirs;
      if (hit) { ticketId = (hit as any).ticket_id; linkedBy = ours ? "reply-to-ours" : "thread"; }
    }
    if (!ticketId) {
      /* v31: the topic carries the case. The sender is no longer required to
         match — a colleague forwarding the same thread, or the brand replying
         from a different address, belongs on the case that already exists.
         Two things still hold it back: the case must be open (a resolved topic
         starts fresh, as it always did), and an indistinct subject must still
         agree on the sender, so unrelated customers cannot collide. */
      const distinct = distinctiveSubject(subject);
      const wanted = norm(subject);
      const mine = deskOf(ourBox, groups);
      const { data } = await supa.from("tickets")
        .select("id,subject,meta,customer_email").eq("channel", "email")
        .in("status", ["new", "open", "pending", "waiting_brand", "waiting_internal", "escalated"])
        .order("created_at", { ascending: false }).limit(300);
      ticketId = (data ?? []).find((t) => {
        if (norm(t.subject ?? "") !== wanted) return false;
        const tBox = (t as any)?.meta?.ourBox ?? null;
        if (tBox && deskOf(tBox, groups) !== mine) return false;
        if (!distinct) return String((t as any).customer_email ?? "").toLowerCase() === sender;
        return true;
      })?.id ?? null;
      if (ticketId) linkedBy = "subject";
    }
    if (!ticketId) {
      /* v34 rule 3 - the quoted original. Only "Subject:" lines inside the
         body are considered (helpdesks and Outlook quote the original's header
         block; Gmail-style quotes carry thread headers instead, so rule 1 has
         them). The sender is deliberately NOT part of the test (April, 5 Oct):
         a brand answers from whichever address is handling the case, so the
         same or a different person must land on the same case. */
      const quoted = [...new Set([...(text ?? "").matchAll(/^[>\s]*(?:subject|เรื่อง)\s*[:：]\s*(.+)$/gim)]
        .map((m) => norm(m[1]).replace(/\s+/g, " "))
        .filter((q) => q.length >= 12 && distinctiveSubject(q)))].slice(0, 5);
      if (quoted.length) {
        const since = new Date(Date.now() - 120 * 864e5).toISOString();
        const mine = deskOf(ourBox, groups);
        const esc = (v: string) => v.replace(/[\\%_]/g, (c) => "\\" + c);
        for (const q of quoted) {
          // the reference number is the most selective token to search on;
          // without one, the first 40 characters of the quoted subject
          const token = q.match(/\d{5,}/)?.[0] ?? q.slice(0, 40);
          const { data: cands } = await supa.from("tickets")
            .select("id,subject,meta,status,created_at").eq("channel", "email")
            .gte("created_at", since).ilike("subject", "%" + esc(token) + "%")
            .order("created_at", { ascending: false }).limit(20);
          const hit = (cands ?? []).find((t) => {
            const subj = norm((t as any).subject ?? "").replace(/\s+/g, " ");
            if (!subj || subj.length < 12 || !distinctiveSubject(subj)) return false;
            if (subj !== q && !q.includes(subj)) return false;
            const tBox = (t as any)?.meta?.ourBox ?? null;
            return !tBox || deskOf(tBox, groups) === mine;
          });
          if (hit) { ticketId = (hit as any).id; linkedBy = "quoted-original"; break; }
        }
      }
    }
    const existing = !!ticketId;

    if (automated && (!existing || fwd)) {
      const pSender = fwd?.sender ?? sender;
      const pSubject = fwd ? stripFwd(subject) : subject;
      const platform = platformOf(pSender, pSubject);
      await supa.from("platform_notifications").insert({
        our_box: ourBox, sender: pSender, sender_name: fwd?.name ?? senderName,
        subject: pSubject || "(no subject)", body: text, external_id: msgId,
        platform,
        meta: {
          to, ...(ccField ? { cc: ccField.trim() } : {}), ...(envBox ? { viaEnvelope: true } : {}),
          ...(provider === "graph" ? { provider } : {}), ...(fwd ? { forwardedBy: sender } : {}),
        },
      });
      cleanupTmp();
      await settleClaim(null, "platform-notification");
      await logIn("skipped:platform-notification", { platform, ...(fwd ? { forwardedBy: sender } : {}) });
      return new Response(JSON.stringify({
        ok: true, skipped: "platform-notification", ourBox, platform, ...(fwd ? { forwardedBy: sender } : {}),
      }), { headers: J });
    }

    const quiet = ccOnly && !existing;

    let reopened = false;
    if (!ticketId) {
      const ins = await supa.from("tickets").insert({
        brand, channel: "email",
        customer_name: senderName, customer_email: sender,
        subject: subject || "(no subject)",
        email_root_msgid: msgId,
        meta: { ourBox, ...(provider === "graph" ? { provider } : {}) },
        ...(receivedAt ? { created_at: receivedAt } : {}),
        ...(quiet ? { status: "resolved", resolved_at: new Date().toISOString() } : {}),
      }).select("id").single();
      if (ins.error || !ins.data) {
        /* v35: give the claim back - the retry must not be refused as a
           duplicate of a case that was never created. */
        console.error(`inbound ticket insert failed: box=${ourBox} err=${ins.error?.message ?? "no row"}`);
        cleanupTmp();
        await releaseClaim();
        await logIn("failed:ticket", { error: ins.error?.message ?? "no row" });
        return new Response(JSON.stringify({ error: "ticket", detail: ins.error?.message ?? "no row" }), { status: 500, headers: J });
      }
      ticketId = ins.data.id;
    } else if (!quiet) {
      const { data: t } = await supa.from("tickets").select("status").eq("id", ticketId).single();
      if (["resolved", "closed"].includes(t!.status)) reopened = true;
      await supa.from("tickets").update({
        status: "open", ...(reopened ? { reopened: true, resolved_at: null, closed_at: null } : {}),
      }).eq("id", ticketId);
    }

    const seen = new Set<string>();
    if (existing) {
      const { data: prior } = await supa.from("messages")
        .select("meta").eq("ticket_id", ticketId).limit(500);
      for (const row of prior ?? []) {
        for (const a of ((row as any)?.meta?.attachments ?? [])) {
          if (a?.sha) seen.add("sha:" + a.sha);
          if (a?.name != null && a?.size != null) seen.add(`ns:${a.name}:${a.size}`);
        }
      }
    }

    const atts: { name: string; path: string; size: number; type: string; sha: string }[] = [];
    const stamp = Date.now();
    let attIdx = 0;
    let skippedDupes = 0;
    for (const f of files) {
      if (!/^attachment\d+$/.test(f.field)) continue;
      if (f.data.byteLength === 0 || f.data.byteLength > MAX_ATT) continue;
      // v28: attachment-info wins when it has a name; the header fallback is
      // already decoded by fileNameFrom()
      const shownName = (attInfo[f.field]?.filename ?? "").trim() || f.name || "file";
      const sha = await sha256Hex(f.data);
      const nsKey = `ns:${shownName}:${f.data.byteLength}`;
      if (seen.has("sha:" + sha) || seen.has(nsKey)) { skippedDupes++; continue; }
      seen.add("sha:" + sha); seen.add(nsKey);
      attIdx++;
      const p = `${ticketId}/in-${stamp}/${attIdx}-${safeName(shownName)}`;
      const up = await supa.storage.from(BUCKET).upload(p, new Blob([f.data]), { contentType: f.type || "application/octet-stream", upsert: true });
      if (!up.error) atts.push({ name: shownName, path: p, size: f.data.byteLength, type: f.type || "", sha });
      else console.error(`attachment upload failed: ticket=${ticketId} path=${p} err=${up.error.message}`);
    }

    const insMsg = await supa.from("messages").insert({
      ticket_id: ticketId, direction: "in", channel: "email",
      body: text, external_id: msgId,
      ...(receivedAt ? { created_at: receivedAt } : {}),
      meta: { from, to, subject, charsets, ourBox, ...(envBox ? { viaEnvelope: true } : {}),
              ...(provider === "graph" ? { provider, graphId: String(jsonIn?.graphId ?? ""), conversationId: String(jsonIn?.conversationId ?? "") } : {}),
              ...(ccField ? { cc: ccField.trim() } : {}),
              ...(ccOnly ? { ccOnly: true } : {}), ...(automated ? { automated: true } : {}),
              ...(atts.length ? { attachments: atts } : {}) },
    }).select("id").maybeSingle();
    /* v30/v35: the row guard is the backstop behind the claim - a mail with
       no Message-ID, or a moment when the claim table was unreachable. A
       unique-index conflict (23505) means the same mail already landed; so
       does "no error, no row", which is what a BEFORE INSERT trigger that
       returns NULL leaves behind (the silent drop that produced the empty
       TK-E10768). Either way losing is success, not an error: answering 500
       would only make SendGrid retry a message we are refusing on purpose.
       A case created a moment ago for this very mail is removed again - the
       mail is on the other copy's case - along with its uploaded files. */
    const dropped = !insMsg.error && !insMsg.data;
    if (insMsg.error || dropped) {
      if (dropped || (insMsg.error as any).code === "23505") {
        let dupTicket: number | null = existing ? ticketId : null;
        if (!existing) {
          const { data: other } = await supa.from("messages")
            .select("ticket_id").eq("external_id", msgId!).eq("direction", "in").neq("ticket_id", ticketId!)
            .limit(1).maybeSingle();
          dupTicket = other?.ticket_id ?? null;
          try { await supa.from("tickets").delete().eq("id", ticketId!); } catch { /* ignore */ }
          if (atts.length) { try { await supa.storage.from(BUCKET).remove(atts.map((a) => a.path)); } catch { /* ignore */ } }
        }
        cleanupTmp();
        await settleClaim(dupTicket, "duplicate-race");
        await logIn("skipped:duplicate-race", { ...(dropped ? { droppedByTrigger: true } : {}), ...(!existing ? { removedEmptyTicket: ticketId } : {}) }, dupTicket);
        return new Response(JSON.stringify({ ok: true, skipped: "duplicate-race", ticket: dupTicket, ourBox }), { headers: J });
      }
      console.error(`inbound insert failed: ticket=${ticketId} box=${ourBox} err=${insMsg.error!.message}`);
      cleanupTmp();
      await releaseClaim();
      await logIn("failed:insert", { error: insMsg.error!.message }, ticketId);
      return new Response(JSON.stringify({ error: "insert", detail: insMsg.error!.message }), { status: 500, headers: J });
    }
    cleanupTmp();
    await settleClaim(ticketId, existing ? "joined" : "new");
    await logIn("received", { existing, reopened, automated, ccOnly, quiet, brand, attachmentsStored: atts.length, skippedDuplicateAttachments: skippedDupes, ...(linkedBy ? { linkedBy } : {}) }, ticketId);
    return new Response(JSON.stringify({ ok: true, ticket: ticketId, ourBox, envBox, brand, reopened, automated, ccOnly, quiet, provider, attachments: atts.length, skippedDuplicateAttachments: skippedDupes, ...(linkedBy ? { linkedBy } : {}) }), { headers: J });
  }

  if (req.method === "GET" && path === "recipients") {
    const ticketId = Number(url.searchParams.get("ticketId"));
    if (!ticketId) return new Response(JSON.stringify({ error: "ticketId required" }), { status: 400, headers: J });
    const { cfg, staff } = await config();
    const { data: tk } = await supa.from("tickets").select("customer_email, meta").eq("id", ticketId).single();
    const { data: lastIn } = await supa.from("messages")
      .select("meta").eq("ticket_id", ticketId).eq("direction", "in")
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    const to = (tk?.customer_email ?? "").toLowerCase();
    const line = `${lastIn?.meta?.to ?? ""} , ${lastIn?.meta?.cc ?? ""}`;
    /* v32: colleagues with a CRM login ARE offered again. v27 hid them to save
       quota, but they are on the customer's thread and dropping them broke the
       conversation for our own side. Our own mailboxes stay out - Cc'ing one
       would mail the case back to ourselves. */
    const cc = [...new Set(splitAddrs(line))]
      .filter((a) => a !== to && !isShopBox(a, cfg, staff));
    let pinned: string[] = [];
    if (to) {
      const { data: pin } = await supa.from("customer_cc").select("cc").eq("email", to).maybeSingle();
      pinned = (Array.isArray(pin?.cc) ? pin!.cc : [])
        .map((a: unknown) => String(a).toLowerCase().trim())
        .filter((a: string) => /@/.test(a) && a !== to && !isShopBox(a, cfg, staff));
    }
    const mailbox = (tk as any)?.meta?.ourBox ?? lastIn?.meta?.ourBox ?? pickShopBox(line, cfg, staff) ?? FALLBACK_BOX;

    /* v30: who actually wrote on this case. The Cc chips are built from the
       last inbound's To and Cc lines, so a correspondent who only ever appears
       as a From — Mars's contact@sea.mars.com, for one — could not be offered
       at all, and the reply-to stayed whatever opened the case. */
    const { data: inbounds } = await supa.from("messages")
      .select("meta").eq("ticket_id", ticketId).eq("direction", "in")
      .order("created_at", { ascending: false }).limit(30);
    const senders = [...new Set((inbounds ?? [])
      .map((r) => addrOf(String((r as any)?.meta?.from ?? "")))
      .filter((a) => EMAIL_RE.test(a)))]
      .filter((a) => !isShopBox(a, cfg, staff) && !hasCrmLogin(a, staff));
    const suggestedTo = senders.find((a) => a !== to) ?? "";

    return new Response(JSON.stringify({ to, cc, pinned, mailbox, senders, suggestedTo }), { headers: J });
  }

  if (req.method === "GET" && path === "signature") {
    const { cfg } = await config();
    const mailbox = url.searchParams.get("mailbox") ?? "";
    const agent = url.searchParams.get("agent") ?? "";
    const key = url.searchParams.get("agentKey") ?? agent;
    const sig = resolveSig(cfg, mailbox, key, agent);
    return new Response(JSON.stringify({ signature: sig, html: sigHtml(cfg, sig, mailbox), logoUrl: ((cfg?.logoByMailbox ?? {})[baseAddr(mailbox)]?.url ?? cfg?.logoUrl) ?? "" }), { headers: J });
  }

  if (req.method === "GET" && path === "sig-config") {
    const { cfg } = await config();
    return new Response(JSON.stringify(cfg ?? {}), { headers: J });
  }

  if (req.method === "POST" && path === "send") {
    const jwt = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    const { data: who } = await supa.auth.getUser(jwt);
    if (!who?.user) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: J });
    /* v33: provider switch. MAIL_PROVIDER=graph sends through Microsoft Graph
       from the shared mailbox itself; anything else is SendGrid exactly as
       before. Decided per message below (a mailbox the Graph app may not act
       as falls back to SendGrid), so the key check waits until we know. */
    const wantGraph = mailProvider() === "graph" && graphConfigured();
    if (!wantGraph && !SG_KEY) return new Response(JSON.stringify({ error: "SENDGRID_API_KEY not set" }), { status: 503, headers: J });

    const { ticketId, body, fromAddress, fromName, agentName, agentKey, attachments, replyAll, cc: ccIn, pinCc, noSignature, to: toIn } = await req.json();
    const { cfg, staff } = await config();

    const { data: tk } = await supa.from("tickets")
      .select("id,customer_email,subject,email_root_msgid,meta").eq("id", ticketId).single();
    if (!tk?.customer_email) return new Response(JSON.stringify({ error: "no recipient on ticket" }), { status: 400, headers: J });

    const { data: lastIn } = await supa.from("messages")
      .select("external_id, meta, body, created_at").eq("ticket_id", ticketId).eq("direction", "in")
      .not("external_id", "is", null)
      .order("created_at", { ascending: false }).limit(1).maybeSingle();

    /* v30: the To for THIS message. Accepts one address or several. It is not
       written back to the ticket on purpose — an agent correcting a recipient
       for one reply should not silently redirect everyone else's replies, and
       a case whose stored address is genuinely wrong is a separate decision.
       A refusal is explicit: an unusable address comes back as 400 with the
       reason, rather than quietly falling back to the old recipient and
       looking like it worked. */
    const toRaw = Array.isArray(toIn) ? toIn : (toIn ? String(toIn).split(/[,;]/) : []);
    const toWanted = [...new Set(toRaw.map((a: unknown) => String(a).toLowerCase().trim()).filter(Boolean))];
    let toList: string[] = [tk.customer_email.toLowerCase()];
    if (toWanted.length) {
      const bad = toWanted.filter((a) => !EMAIL_RE.test(a));
      if (bad.length)
        return new Response(JSON.stringify({ error: "bad-to", detail: `not a valid email address: ${bad.join(", ")}` }), { status: 400, headers: J });
      const ours = toWanted.filter((a) => isShopBox(a, cfg, staff) || PARSE_BOX.test(a));
      if (ours.length)
        return new Response(JSON.stringify({ error: "bad-to", detail: `${ours.join(", ")} — that is one of our own mailboxes, the reply would come straight back to us` }), { status: 400, headers: J });
      toList = toWanted.slice(0, 20);
    }
    const toAddr = toList[0];
    const toSet = new Set(toList);
    const overridden = toWanted.length > 0 && (toList.length !== 1 || toAddr !== tk.customer_email.toLowerCase());

    let ccList: string[] = [];
    if (Array.isArray(ccIn) && ccIn.length) ccList = ccIn.map((a: string) => String(a).toLowerCase().trim());
    else if (replyAll) ccList = splitAddrs(`${lastIn?.meta?.to ?? ""} , ${lastIn?.meta?.cc ?? ""}`);
    /* v32: CRM-login colleagues are kept. Our own mailboxes are still removed -
       Cc'ing one would deliver the case straight back into the desk. */
    ccList = [...new Set(ccList)]
      .filter((a) => /@/.test(a) && !toSet.has(a) && !isShopBox(a, cfg, staff))
      .slice(0, 50);
    /* Nobody is dropped for holding a CRM login any more, so the client's
       "colleagues removed" notice must never fire. Kept in the response only so
       an older browser tab still finds the field it expects. */
    const ccSavedByCrm = 0;

    const hinted = String(fromAddress ?? "").toLowerCase();
    const fromBox = (hinted.endsWith("@crea.asia") && !PARSE_BOX.test(hinted) && isShopBox(hinted, cfg, staff))
      ? baseAddr(hinted)
      : ((tk as any)?.meta?.ourBox ?? lastIn?.meta?.ourBox ?? pickShopBox(`${lastIn?.meta?.to ?? ""} , ${lastIn?.meta?.cc ?? ""}`, cfg, staff) ?? FALLBACK_BOX);

    /* v33: which provider carries THIS message. Graph may only act as the
       three mailboxes in IT's access policy; a reply from any other shop box
       (cs@crea.asia, say) still goes out through SendGrid while that key exists. */
    const viaGraph = wantGraph && canSendAs(fromBox);
    if (!viaGraph && !SG_KEY)
      return new Response(JSON.stringify({ error: "no-provider", detail: `${fromBox} is not a mailbox the Microsoft app may send as, and SENDGRID_API_KEY is not set` }), { status: 503, headers: J });

    /* v32: the copy that makes our reply appear in the Outlook thread. Skipped
       if that address is already a recipient - SendGrid refuses a personalization
       that lists the same address twice.
       v33: not needed on Graph - a sent draft is filed in the mailbox's own
       Sent Items, inside the conversation, which is the real Outlook behaviour
       the Bcc was imitating. */
    const bccList = (viaGraph || toSet.has(fromBox) || ccList.includes(fromBox)) ? [] : [fromBox];

    const sig = noSignature ? "" : resolveSig(cfg, fromBox, agentKey ?? who.user.email ?? "", agentName ?? "");
    const bodyOut = withSignature(body ?? "", sig);
    const brandName = cfg?.brandByMailbox?.[fromBox];

    const headers: Record<string, string> = { [NIRM_HDR]: String(ticketId) };
    if (lastIn?.external_id) {
      headers["In-Reply-To"] = lastIn.external_id;
      headers["References"] = [tk.email_root_msgid, lastIn.external_id].filter(Boolean).join(" ");
    }

    const sgAtts: { content: string; filename: string; type?: string; disposition: string }[] = [];
    const rawAtts: { name: string; type: string; bytes: Uint8Array }[] = [];
    const recAtts: { name: string; path: string; size: number; type: string }[] = [];
    const attErrors: string[] = [];
    for (const a of (attachments ?? []).slice(0, 10)) {
      const dl = await supa.storage.from(BUCKET).download(a.path);
      if (dl.error || !dl.data) { attErrors.push(`${a.path}: ${dl.error?.message ?? "no data"}`); continue; }
      const buf = new Uint8Array(await dl.data.arrayBuffer());
      if (buf.byteLength > MAX_ATT) { attErrors.push(`${a.path}: too large`); continue; }
      if (viaGraph) rawAtts.push({ name: a.name, type: a.type || "application/octet-stream", bytes: buf });
      else sgAtts.push({ content: btoa(bytesToBin(buf)), filename: a.name, type: a.type || undefined, disposition: "attachment" });
      recAtts.push({ name: a.name, path: a.path, size: buf.byteLength, type: a.type || "" });
    }

    /* v32: trimmed. Ticket subjects arrive with the sender's leading whitespace
       intact, which produced "Re:  [Nestle Professional] ..." with two spaces. */
    const baseSubj = (tk.subject ?? "").trim();
    const subjOut = lastIn?.external_id
      ? (/^re:/i.test(baseSubj) ? baseSubj : `Re: ${baseSubj}`)
      : baseSubj;

    const wantHtml = cfg?.html !== false;
    /* v32: the quote goes on the SENT mail only. The row stored on the case
       keeps bodyOut, so the desk does not show the thread twice. */
    const qText = quoteText(lastIn, baseSubj);
    const qHtml = quoteHtml(lastIn, baseSubj);
    const content: { type: string; value: string }[] = [{ type: "text/plain", value: bodyOut + qText }];
    if (wantHtml) content.push({ type: "text/html", value: `${bodyHtml(body ?? "")}${sigHtml(cfg, sig, fromBox)}${qHtml}` });

    /* v33: the provider's REAL message id goes on the row. SendGrid never gave
       us one, so those rows keep the locally invented <svcr-...@crea.local>
       form; threading lookups already match on whatever is stored, so the two
       forms coexist for the life of the old threads. */
    let externalId = `<svcr-${ticketId}-${Date.now()}@crea.local>`;
    let graphInfo: Record<string, unknown> = {};
    /* v33: the audit row. Written after the provider answers, success or not. */
    const logOut = (status: string, extra: Record<string, unknown> = {}) =>
      logMail(supa, {
        direction: "out", source: "email/send", provider: viaGraph ? "graph" : "sendgrid", status,
        mailbox: fromBox, from_addr: fromBox, to_addrs: toList, cc_addrs: ccList, bcc_addrs: bccList,
        subject: subjOut, message_id: externalId, graph_id: (graphInfo.graphId as string) ?? null,
        ticket_id: Number(ticketId) || null, actor: agentName ?? who.user.email ?? null,
        attachments: recAtts.length, body_preview: bodyOut,
        detail: { quoted: !!qText, html: wantHtml, toOverride: overridden, ...(attErrors.length ? { att_errors: attErrors } : {}), ...extra },
      });
    if (viaGraph) {
      try {
        const r = await graphSend({
          from: fromBox,
          to: toList, cc: ccList,
          subject: subjOut,
          text: bodyOut + qText,
          ...(wantHtml ? { html: `${bodyHtml(body ?? "")}${sigHtml(cfg, sig, fromBox)}${qHtml}` } : {}),
          headers: { [NIRM_HDR]: String(ticketId) },
          attachments: rawAtts,
          // createReply on the mail we are answering keeps the Outlook thread;
          // the Graph id is on rows that arrived via graph-inbound, the RFC id
          // (looked up in the mailbox) covers everything that came via SendGrid.
          inReplyToGraphId: (lastIn as any)?.meta?.graphId || null,
          inReplyTo: lastIn?.external_id ?? null,
        });
        if (r.internetMessageId) externalId = r.internetMessageId;
        graphInfo = { provider: "graph", graphId: r.graphId, threaded: r.threaded };
      } catch (e) {
        const err = String((e as Error).message ?? e);
        console.error(`graph rejected /send: ticket=${ticketId} from=${fromBox} to=${toList.join(",")} recipients=${toList.length + ccList.length} detail=${err.slice(0, 400)}`);
        await logOut("failed", { error: err.slice(0, 1000) });
        return new Response(JSON.stringify({ error: "graph", detail: err.slice(0, 400) }), { status: 502, headers: J });
      }
    } else {
      const sg = await fetch("https://api.sendgrid.com/v3/mail/send", {
        method: "POST",
        headers: { Authorization: `Bearer ${SG_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          personalizations: [{
            to: toList.map((email) => ({ email })),
            ...(ccList.length ? { cc: ccList.map((email) => ({ email })) } : {}),
            ...(bccList.length ? { bcc: bccList.map((email) => ({ email })) } : {}),
          }],
          from: { email: fromBox, name: brandName ? `${brandName} Customer Care` : (fromName ?? "CREA Customer Care") },
          subject: subjOut,
          content,
          headers,
          ...(sgAtts.length ? { attachments: sgAtts } : {}),
        }),
      });
      if (!sg.ok) {
        const err = await sg.text();
        console.error(`sendgrid rejected /send: ticket=${ticketId} from=${fromBox} to=${toList.join(",")} recipients=${toList.length + ccList.length} status=${sg.status} detail=${err.slice(0, 400)}`);
        await logOut("failed", { httpStatus: sg.status, error: err.slice(0, 1000) });
        return new Response(JSON.stringify({ error: "sendgrid", detail: err.slice(0, 400) }), { status: 502, headers: J });
      }
    }
    await logOut("sent", { ...(graphInfo.threaded !== undefined ? { threaded: graphInfo.threaded } : {}) });
    console.log(`sent via=${viaGraph ? "graph" : "sendgrid"} ticket=${ticketId} recipients=${toList.length + ccList.length + bccList.length} toOverride=${overridden} bcc=${bccList.join(",")} quoted=${qText ? "yes" : "no"} ccDropped=${ccSavedByCrm} id=${externalId}`);

    if (Array.isArray(pinCc)) {
      const clean = [...new Set(pinCc.map((a: string) => String(a).toLowerCase().trim()))]
        .filter((a) => EMAIL_RE.test(a) && !toSet.has(a) && !isShopBox(a, cfg, staff) && !hasCrmLogin(a, staff))
        .slice(0, 20);
      if (clean.length) await supa.from("customer_cc").upsert({ email: tk.customer_email.toLowerCase(), cc: clean, updated_at: new Date().toISOString() });
      else await supa.from("customer_cc").delete().eq("email", tk.customer_email.toLowerCase());
    }

    await supa.from("messages").insert({
      ticket_id: ticketId, direction: "out", channel: "email",
      author: agentName ?? who.user.email, body: bodyOut,
      external_id: externalId,
      meta: {
        to: toList.join(", "), from: fromBox, ...graphInfo,
        ...(overridden ? { toOverride: true } : {}),
        ...(ccList.length ? { cc: ccList.join(", ") } : {}),
        ...(sig ? { signed: true } : {}),
        ...(wantHtml ? { html: true } : {}),
        ...(recAtts.length ? { attachments: recAtts } : {}),
        ...(attErrors.length ? { att_errors: attErrors } : {}),
      },
    });
    await supa.from("tickets").update({ status: "pending" }).eq("id", ticketId);
    return new Response(JSON.stringify({ ok: true, provider: viaGraph ? "graph" : "sendgrid", from: fromBox, to: toList, cc: ccList, bcc: bccList, quoted: !!qText, toOverride: overridden, signed: !!sig, html: wantHtml, attachments: recAtts.length, ccDroppedCrmUsers: ccSavedByCrm, ...(attErrors.length ? { att_errors: attErrors } : {}) }), { headers: J });
  }

  return new Response(JSON.stringify({ error: "not found" }), { headers: J, status: 404 });
});
