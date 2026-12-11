-- NiRM connector (MCP) call log. Applied 2026-12-09 via Supabase MCP.
create table if not exists public.mcp_audit (
  id bigserial primary key,
  user_id uuid,
  email text,
  tool text not null,
  args jsonb,
  ms integer,
  ok boolean not null default true,
  created_at timestamptz not null default now()
);
comment on table public.mcp_audit is 'NiRM connector (MCP) call log. Written by api/mcp.js with the service role; no client policies.';
alter table public.mcp_audit enable row level security;
create index if not exists mcp_audit_created_at_idx on public.mcp_audit (created_at desc);
