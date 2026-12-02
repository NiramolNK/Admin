// ═══ mail-log.ts v1 — one row per email NiRM sends or receives ═════════════
// April, 3 Oct 2026: "keep the record of the email sent and inbox". Until now
// only ticket replies were stored (messages table); payroll batches and the
// invoice notification left nothing behind but edge-function logs, and inbound
// mail that was skipped (duplicate, robot, loop guard) vanished without trace.
//
// Every send and every inbound now writes a row to public.mail_log — provider,
// addresses, subject, message id, ticket, status or error. It is an audit
// trail, not a dependency: logMail() swallows every failure, so a logging
// problem can never stop a send or an ingest. Copied into each function folder
// (edge functions do not share files) — edit here, then copy.
// ═══════════════════════════════════════════════════════════════════════════
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export type MailLogRow = {
  direction: "out" | "in";
  source: "email/send" | "email/inbound" | "share-batch" | "invoice-notify";
  provider: "sendgrid" | "graph" | string;
  status: string;                    // sent | failed | received | skipped:<reason>
  mailbox?: string | null;           // our mailbox: From for outbound, ourBox for inbound
  from_addr?: string | null;
  to_addrs?: string[] | null;
  cc_addrs?: string[] | null;
  bcc_addrs?: string[] | null;
  subject?: string | null;
  message_id?: string | null;        // RFC Message-ID (provider's for Graph, invented for SendGrid)
  graph_id?: string | null;
  ticket_id?: number | null;
  actor?: string | null;             // who pressed send (agent / manager email)
  attachments?: number | null;
  body_preview?: string | null;      // first 4000 chars of the text part
  detail?: Record<string, unknown> | null;
};

const PREVIEW_MAX = 4000;
const clip = (s: unknown, n: number) => { const t = s == null ? "" : String(s); return t.length > n ? t.slice(0, n) : t; };

export async function logMail(supa: SupabaseClient, row: MailLogRow): Promise<void> {
  try {
    const { error } = await supa.from("mail_log").insert({
      ...row,
      subject: clip(row.subject, 500) || null,
      body_preview: row.body_preview == null ? null : clip(row.body_preview, PREVIEW_MAX),
      to_addrs: (row.to_addrs ?? []).slice(0, 100),
      cc_addrs: (row.cc_addrs ?? []).slice(0, 100),
      bcc_addrs: (row.bcc_addrs ?? []).slice(0, 20),
    });
    if (error) console.error(`mail_log insert failed (${row.source} ${row.status}): ${error.message}`);
  } catch (e) {
    console.error(`mail_log: ${(e as Error).message ?? e}`);
  }
}
