// ═══ graph-mail.ts v1.1 — Microsoft Graph mail for NiRM edge functions ═════════
// Shared by `email`, `share-batch`, `invoice-notify` and `graph-inbound`.
// Deployed as a copy inside each function folder (edge functions do not share
// files), so keep the four copies identical — edit here, then copy.
//
// v1.1 (3 Oct 2026, first live threaded reply): x- headers go into the
//   createReply call itself — Exchange refuses to PATCH internetMessageHeaders
//   onto an existing draft (ErrorInvalidPropertySet) — and a draft that fails
//   anywhere before /send is deleted instead of being left in Drafts.
//
// WHAT IT DOES
//   token()        client-credentials token, cached for the life of the isolate
//   sendMail()     ONE way to send, whatever the size:
//                    draft (or createReply on the original, when we can find it
//                    in the mailbox — that is what keeps the Outlook thread)
//                    → attachments: ≤3 MB inline, bigger via an upload session
//                    → read the draft's real internetMessageId
//                    → send.  Returns { internetMessageId, graphId }.
//   findByInternetMessageId()  locate a message in a mailbox by its RFC id
//   listInbox / delta helpers  used by graph-inbound
//
// WHY A DRAFT, NOT /sendMail WITH A JSON BODY
//   /sendMail is capped at ~4 MB total and returns nothing — not even the
//   message id. A draft has no practical size cap (attachments go up in 3 MB
//   chunks) and tells us its internetMessageId BEFORE it is sent, so the row
//   stored on the case carries the provider's real id, never an invented one.
//
// THREADING
//   Graph's JSON API only accepts custom headers beginning "x-"; In-Reply-To
//   and References cannot be set that way. Instead, when the message we are
//   answering exists in the sending mailbox (it always does for mail that came
//   in through Exchange), the draft is made with createReply ON that message —
//   Exchange then writes In-Reply-To / References / conversationIndex itself,
//   exactly as Outlook would. The X-NiRM-Ticket loop-guard header IS an x-
//   header and is set normally.
//
// SENDER IDENTITY
//   IT's Application Access Policy decides which mailboxes this app may act as
//   (GRAPH_SENDERS, default the three CS boxes). Anything outside it is refused
//   by Exchange with ErrorAccessDenied, so callers check canSendAs() first and
//   choose another route (SendGrid, or a shared box + replyTo).
//
// SECRETS: GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET
// ═══════════════════════════════════════════════════════════════════════════

export const GRAPH = "https://graph.microsoft.com/v1.0";
// Mailboxes the app may send as = IT's Application Access Policy. The three CS
// boxes are the baseline; when IT adds a manager's mailbox to the policy group,
// add it to the GRAPH_SENDERS secret (comma-separated) - no redeploy needed.
export const ALLOWED_SENDERS: string[] = [...new Set(
  (Deno.env.get("GRAPH_SENDERS") ?? "cs.solution@crea.asia,nestlepro.cs@crea.asia,enfa.cs@crea.asia")
    .split(",").map((s) => s.trim().toLowerCase()).filter((s) => s.includes("@")),
)];
export const canSendAs = (box: string) => ALLOWED_SENDERS.includes((box ?? "").toLowerCase().trim());
const INLINE_MAX = 3 * 1024 * 1024;        // Graph: inline attachment ≤ 3 MB
const CHUNK = 3 * 1024 * 1024;              // upload-session chunk (multiple of 320 KiB)

export type Recipient = string | { email: string; name?: string };
export type Attachment = { name: string; type?: string; bytes: Uint8Array };
export type SendInput = {
  from: string;                       // one of ALLOWED_SENDERS
  to: Recipient[];
  cc?: Recipient[];
  bcc?: Recipient[];
  replyTo?: Recipient[];
  fromName?: string;                  // display name is the mailbox's own in Exchange; kept for logging only
  subject: string;
  text?: string;
  html?: string;
  headers?: Record<string, string>;   // x- headers only (anything else is dropped with a warning)
  attachments?: Attachment[];
  /** RFC Message-ID of the mail being answered; if it is in `from`'s mailbox we createReply on it. */
  inReplyTo?: string | null;
  /** Graph id of the mail being answered (skips the lookup). */
  inReplyToGraphId?: string | null;
  saveToSentItems?: boolean;          // drafts are always saved on send; kept for API symmetry
};
export type SendResult = { internetMessageId: string; graphId: string; threaded: boolean; path: "reply" | "new" };

export class GraphError extends Error {
  status: number; code: string; body: string;
  constructor(status: number, code: string, body: string, where: string) {
    super(`graph ${where} ${status} ${code}: ${body.slice(0, 300)}`);
    this.status = status; this.code = code; this.body = body;
  }
}

export const graphConfigured = () =>
  !!(Deno.env.get("GRAPH_TENANT_ID") && Deno.env.get("GRAPH_CLIENT_ID") && Deno.env.get("GRAPH_CLIENT_SECRET"));

/** sendgrid | graph — one env var to switch, one to revert. Defaults to sendgrid. */
export const mailProvider = (): "sendgrid" | "graph" =>
  (Deno.env.get("MAIL_PROVIDER") ?? "sendgrid").toLowerCase() === "graph" ? "graph" : "sendgrid";

let _tok: { at: string; exp: number } | null = null;
export async function token(): Promise<string> {
  if (_tok && Date.now() < _tok.exp - 60_000) return _tok.at;
  const t = Deno.env.get("GRAPH_TENANT_ID"), c = Deno.env.get("GRAPH_CLIENT_ID"), s = Deno.env.get("GRAPH_CLIENT_SECRET");
  if (!t || !c || !s) throw new Error("GRAPH_TENANT_ID / GRAPH_CLIENT_ID / GRAPH_CLIENT_SECRET not all set");
  const r = await fetch(`https://login.microsoftonline.com/${t}/oauth2/v2.0/token`, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: c, client_secret: s, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new GraphError(r.status, j.error ?? "token", j.error_description ?? "", "token");
  _tok = { at: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return _tok.at;
}

async function g(method: string, path: string, body?: unknown, extra: Record<string, string> = {}, raw = false): Promise<any> {
  const at = await token();
  const url = path.startsWith("http") ? path : `${GRAPH}${path}`;
  const headers: Record<string, string> = { Authorization: `Bearer ${at}`, ...extra };
  let payload: BodyInit | undefined;
  if (body instanceof Uint8Array) { payload = new Blob([body as BlobPart]); }
  else if (body !== undefined) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  // Graph throttles (429) and hiccups (503/504): retry a few times with the
  // Retry-After it asks for, so one bad second does not fail a payroll send.
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { method, headers, body: payload });
    if (r.status === 429 || r.status === 503 || r.status === 504) {
      if (attempt >= 4) {
        const txt = await r.text();
        throw new GraphError(r.status, "throttled", txt, `${method} ${path}`);
      }
      const wait = Math.min(Number(r.headers.get("retry-after") || 0) * 1000 || (1000 * 2 ** attempt), 20_000);
      await new Promise((res) => setTimeout(res, wait));
      continue;
    }
    if (r.status === 204 || r.status === 202) return null;
    if (raw) {
      if (!r.ok) throw new GraphError(r.status, "raw", await r.text(), `${method} ${path}`);
      return new Uint8Array(await r.arrayBuffer());
    }
    const txt = await r.text();
    let j: any = null;
    try { j = txt ? JSON.parse(txt) : null; } catch { j = { raw: txt }; }
    if (!r.ok) throw new GraphError(r.status, j?.error?.code ?? "error", j?.error?.message ?? txt, `${method} ${path}`);
    return j;
  }
}
export const graphGet = (path: string, extra?: Record<string, string>) => g("GET", path, undefined, extra);
export const graphGetBytes = (path: string) => g("GET", path, undefined, {}, true) as Promise<Uint8Array>;
export const graphPost = (path: string, body: unknown, extra?: Record<string, string>) => g("POST", path, body, extra);
export const graphPatch = (path: string, body: unknown) => g("PATCH", path, body);
export const graphDelete = (path: string) => g("DELETE", path);

const rcpt = (r: Recipient) => typeof r === "string"
  ? { emailAddress: { address: r } }
  : { emailAddress: { address: r.email, ...(r.name ? { name: r.name } : {}) } };
const userPath = (box: string) => `/users/${encodeURIComponent(box.toLowerCase().trim())}`;
const q = (s: string) => s.replace(/'/g, "''");

/** Find a message in `box` by its RFC 5322 Message-ID. Returns the Graph id or null. */
export async function findByInternetMessageId(box: string, internetMessageId: string): Promise<string | null> {
  const id = (internetMessageId ?? "").trim();
  if (!id) return null;
  try {
    const j = await graphGet(`${userPath(box)}/messages?$filter=internetMessageId eq '${encodeURIComponent(q(id))}'&$select=id,parentFolderId&$top=1`);
    return j?.value?.[0]?.id ?? null;
  } catch (e) {
    console.warn(`graph lookup failed box=${box} id=${id}: ${(e as Error).message}`);
    return null;
  }
}

const bytesToB64 = (u: Uint8Array) => {
  let s = ""; const CH = 0x8000;
  for (let i = 0; i < u.length; i += CH) s += String.fromCharCode(...u.subarray(i, i + CH));
  return btoa(s);
};

async function attach(box: string, draftId: string, a: Attachment) {
  const base = `${userPath(box)}/messages/${draftId}`;
  const size = a.bytes.byteLength;
  if (size <= INLINE_MAX) {
    await graphPost(`${base}/attachments`, {
      "@odata.type": "#microsoft.graph.fileAttachment",
      name: a.name, contentType: a.type || "application/octet-stream", contentBytes: bytesToB64(a.bytes),
    });
    return;
  }
  // Large attachment: upload session, 3 MB chunks, Content-Range on each PUT.
  const sess = await graphPost(`${base}/attachments/createUploadSession`, {
    AttachmentItem: { attachmentType: "file", name: a.name, size, contentType: a.type || "application/octet-stream" },
  });
  const uploadUrl: string = sess?.uploadUrl;
  if (!uploadUrl) throw new Error(`no uploadUrl for ${a.name}`);
  for (let start = 0; start < size; start += CHUNK) {
    const end = Math.min(start + CHUNK, size) - 1;
    const r = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Type": "application/octet-stream" },
      body: new Blob([a.bytes.subarray(start, end + 1) as BlobPart]),
    });
    if (!(r.status === 200 || r.status === 201 || r.status === 202)) {
      const t = await r.text();
      throw new GraphError(r.status, "upload", t, `upload ${a.name} ${start}-${end}`);
    }
  }
}

/**
 * Send one message. Attachments of any size; the Outlook thread is kept when
 * the original can be found in the sending mailbox.
 */
export async function sendMail(m: SendInput): Promise<SendResult> {
  const from = m.from.toLowerCase().trim();
  if (!ALLOWED_SENDERS.includes(from)) {
    throw new Error(`graph: ${from} is not a mailbox this app may send as (allowed: ${ALLOWED_SENDERS.join(", ")})`);
  }
  if (!m.to?.length) throw new Error("graph: no To recipient");
  const up = userPath(from);

  // Only x- headers survive the JSON API. Anything else would 400 the whole send.
  const hdrs = Object.entries(m.headers ?? {})
    .filter(([k]) => /^x-/i.test(k))
    .slice(0, 5)
    .map(([name, value]) => ({ name, value: String(value).slice(0, 1000) }));
  const dropped = Object.keys(m.headers ?? {}).filter((k) => !/^x-/i.test(k));
  if (dropped.length) console.log(`graph: non-x headers not settable via JSON, relying on createReply for threading: ${dropped.join(", ")}`);

  const body = m.html
    ? { contentType: "HTML", content: m.html }
    : { contentType: "Text", content: m.text ?? "" };

  const patch: Record<string, unknown> = {
    subject: m.subject,
    body,
    toRecipients: m.to.map(rcpt),
    ccRecipients: (m.cc ?? []).map(rcpt),
    bccRecipients: (m.bcc ?? []).map(rcpt),
    ...(m.replyTo?.length ? { replyTo: m.replyTo.map(rcpt) } : {}),
    ...(hdrs.length ? { internetMessageHeaders: hdrs } : {}),
  };

  // 1. The draft — a reply on the original when we can find it, else new.
  //    Exchange accepts internetMessageHeaders only when the message is CREATED
  //    (POST /messages, or inside createReply's `message`); PATCHing them onto
  //    an existing draft is refused with 400 ErrorInvalidPropertySet — found on
  //    the first live threaded reply, 3 Oct 2026. So the headers travel in the
  //    create call and the follow-up PATCH on a reply draft carries everything
  //    except them. If createReply will not take our message at all, a bare
  //    createReply (threaded, no x- header) is tried before giving up the thread.
  const { internetMessageHeaders: _hdrs, ...patchNoHeaders } = patch;
  let draftId: string | null = null;
  let path: "reply" | "new" = "new";
  let origId = m.inReplyToGraphId ?? null;
  if (!origId && m.inReplyTo) origId = await findByInternetMessageId(from, m.inReplyTo);
  if (origId) {
    for (const attempt of [{ message: patch }, {}] as const) {
      try {
        const d = await graphPost(`${up}/messages/${origId}/createReply`, attempt);
        draftId = d?.id ?? null;
        if (draftId) { path = "reply"; break; }
      } catch (e) {
        console.warn(`graph createReply (${"message" in attempt ? "with message" : "bare"}) failed: ${(e as Error).message}`);
      }
    }
    if (!draftId) console.warn("graph: could not createReply on the original, sending as a new message (thread not kept)");
  }
  try {
    if (draftId) {
      // createReply pre-fills To/Cc, "RE:" subject and the quoted original; ours win.
      await graphPatch(`${up}/messages/${draftId}`, patchNoHeaders);
    } else {
      const d = await graphPost(`${up}/messages`, patch);
      draftId = d?.id ?? null;
      if (!draftId) throw new Error("graph: draft was not created");
    }

    // 2. Attachments.
    for (const a of m.attachments ?? []) await attach(from, draftId!, a);

    // 3. The real id, BEFORE sending (the draft already has one).
    const meta = await graphGet(`${up}/messages/${draftId}?$select=internetMessageId,conversationId`);
    const internetMessageId: string = meta?.internetMessageId ?? "";

    // 4. Send. 202 → null.
    await graphPost(`${up}/messages/${draftId}/send`, undefined);

    return { internetMessageId, graphId: draftId!, threaded: path === "reply", path };
  } catch (e) {
    // Never leave a half-built draft behind in the mailbox's Drafts folder. A
    // draft that was in fact sent has moved to Sent Items under a new id, so
    // this DELETE then 404s harmlessly.
    if (draftId) {
      await graphDelete(`${up}/messages/${draftId}`)
        .catch((e2) => console.warn(`graph: could not remove failed draft ${draftId}: ${(e2 as Error).message}`));
    }
    throw e;
  }
}

// ─── Inbound helpers (graph-inbound) ───────────────────────────────────────
export const MSG_SELECT = [
  "id", "internetMessageId", "conversationId", "subject", "receivedDateTime", "sentDateTime",
  "from", "sender", "toRecipients", "ccRecipients", "replyTo", "hasAttachments", "isDraft",
  "internetMessageHeaders", "body", "bodyPreview", "parentFolderId",
].join(",");

/** One page of the inbox delta for `box`. Pass the stored link to continue; null to start from `since`. */
export async function inboxDelta(box: string, link: string | null, since?: string) {
  const start = link ?? `${GRAPH}${userPath(box)}/mailFolders/inbox/messages/delta?$select=id,receivedDateTime,isDraft` +
    (since ? `&$filter=receivedDateTime ge ${since}` : "");
  // Text bodies, please — the desk stores plain text and the html→text pass is lossy.
  return await graphGet(start, { Prefer: 'outlook.body-content-type="text", odata.maxpagesize=50' });
}

export async function getMessage(box: string, id: string) {
  return await graphGet(`${userPath(box)}/messages/${id}?$select=${MSG_SELECT}`, { Prefer: 'outlook.body-content-type="text"' });
}

export type GraphAttachment = { id: string; name: string; contentType: string; size: number; isInline: boolean; contentBytes?: string; odataType: string };
export async function listAttachments(box: string, id: string): Promise<GraphAttachment[]> {
  const j = await graphGet(`${userPath(box)}/messages/${id}/attachments?$select=id,name,contentType,size,isInline`);
  return (j?.value ?? []).map((a: any) => ({
    id: a.id, name: a.name ?? "file", contentType: a.contentType ?? "", size: Number(a.size) || 0,
    isInline: !!a.isInline, odataType: a["@odata.type"] ?? "",
  }));
}
export const attachmentBytes = (box: string, msgId: string, attId: string) =>
  graphGetBytes(`${userPath(box)}/messages/${msgId}/attachments/${attId}/$value`);

export const addrOfRecipient = (r: any) => String(r?.emailAddress?.address ?? "").toLowerCase().trim();
export const displayOfRecipient = (r: any) => {
  const n = String(r?.emailAddress?.name ?? "").trim();
  const a = String(r?.emailAddress?.address ?? "").trim();
  return n && n.toLowerCase() !== a.toLowerCase() ? `${n} <${a}>` : a;
};
