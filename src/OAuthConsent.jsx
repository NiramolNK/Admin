// ════════════════════════════════════════════════════════════════════════════
// /oauth/consent — authorization page for the NiRM connector (MCP).
//
// Supabase's OAuth 2.1 server sends the user here with ?authorization_id=…
// after they sign in. Managers see "Claude wants to connect to your NiRM
// account" with Allow / Deny. Everyone else can only Deny — the connector
// is manager-only (docs/superpowers/specs/2026-12-09-nirm-connector-design.md).
//
// App.jsx renders this instead of the roster when location.pathname is
// /oauth/consent and the user is signed in; the normal login card handles
// the signed-out case first.
// ════════════════════════════════════════════════════════════════════════════
import { useEffect, useState } from "react";
import { supabase } from "./supabase.js";

export const CONSENT_PATH = "/oauth/consent";
export const isConsentPath = () =>
  typeof window !== "undefined" && window.location.pathname.replace(/\/+$/, "") === CONSENT_PATH;

const page = {
  minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center",
  background: "#FAFBFC", padding: 32, fontFamily: "'DM Sans', sans-serif",
};
const card = { width: "100%", maxWidth: 380, padding: 32, textAlign: "center" };
const btn = (primary) => ({
  width: "100%", padding: 13, borderRadius: 10, fontSize: 14, fontWeight: 600, cursor: "pointer",
  fontFamily: "inherit", marginTop: 10,
  border: primary ? "none" : "1.5px solid #E2E8F0",
  background: primary ? "#0D9488" : "#fff", color: primary ? "#fff" : "#475569",
});

export default function OAuthConsent({ profile }) {
  const authorizationId = new URLSearchParams(window.location.search).get("authorization_id");
  const isManager = profile?.role === "manager";
  const [details, setDetails] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!authorizationId) { setErr("This link is missing its authorization id. Start again from Claude → Connectors."); return; }
    let gone = false;
    (async () => {
      const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
      if (gone) return;
      if (error) { setErr(error.message); return; }
      // Already consented earlier → Supabase gives only a redirect_url.
      if (data?.redirect_url && !data?.client) {
        if (isManager) window.location.assign(data.redirect_url);
        else setErr("Only managers can connect Claude to NiRM.");
        return;
      }
      setDetails(data);
    })();
    return () => { gone = true; };
  }, [authorizationId, isManager]);

  const approve = async () => {
    setBusy(true); setErr("");
    const { data, error } = await supabase.auth.oauth.approveAuthorization(authorizationId, { skipBrowserRedirect: true });
    if (error) { setErr(error.message); setBusy(false); return; }
    window.location.assign(data.redirect_url);
  };
  const deny = async () => {
    setBusy(true); setErr("");
    const { data, error } = await supabase.auth.oauth.denyAuthorization(authorizationId, { skipBrowserRedirect: true });
    if (error) { setErr(error.message); setBusy(false); return; }
    if (data?.redirect_url) window.location.assign(data.redirect_url);
    else window.location.assign("/");
  };

  const clientName = details?.client?.name || "Claude";

  return (
    <div style={page}>
      <div style={card}>
        <img src="/icon-192.png" width={56} height={56} alt="NiRM" style={{ borderRadius: 14 }} />
        <div style={{ fontSize: 22, fontWeight: 700, color: "#0F172A", marginTop: 16 }}>NiRM</div>
        <div style={{ fontSize: 13, color: "#94A3B8", marginTop: 4, marginBottom: 24 }}>Connect to Claude</div>

        {err ? (
          <div style={{ color: "#B91C1C", fontSize: 14, marginBottom: 16 }}>{err}</div>
        ) : !details ? (
          <div style={{ color: "#94A3B8", fontSize: 14 }}>Checking the request…</div>
        ) : isManager ? (
          <>
            <div style={{ fontSize: 15, color: "#1A1D2E", lineHeight: 1.5 }}>
              <b>{clientName}</b> wants to connect to your NiRM account
              {profile?.email ? <> as <b>{profile.email}</b></> : null}.
            </div>
            <div style={{ fontSize: 13, color: "#64748B", marginTop: 12, lineHeight: 1.5 }}>
              It will be able to <b>read</b> roster, allocation, chat volume, Service CRM and invoice reports. It cannot change anything.
            </div>
            <button style={btn(true)} disabled={busy} onClick={approve}>Allow</button>
            <button style={btn(false)} disabled={busy} onClick={deny}>Deny</button>
          </>
        ) : (
          <>
            <div style={{ fontSize: 15, color: "#1A1D2E", lineHeight: 1.5 }}>Only managers can connect Claude to NiRM.</div>
            <div style={{ fontSize: 13, color: "#64748B", marginTop: 8 }}>Signed in as {profile?.email || "a non-manager account"}.</div>
            <button style={btn(false)} disabled={busy} onClick={deny}>Deny</button>
          </>
        )}
      </div>
    </div>
  );
}
