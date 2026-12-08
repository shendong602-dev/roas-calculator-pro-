create table if not exists public.meli_oauth_states (
  state_hash text primary key,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.meli_connections (
  id uuid primary key default gen_random_uuid(),
  meli_user_id bigint not null unique,
  access_token_ciphertext text not null,
  refresh_token_ciphertext text not null,
  token_expires_at timestamptz not null,
  scope text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.meli_sessions (
  token_hash text primary key,
  connection_id uuid not null references public.meli_connections(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists meli_oauth_states_expires_at_idx
  on public.meli_oauth_states (expires_at);
create index if not exists meli_sessions_connection_id_idx
  on public.meli_sessions (connection_id);
create index if not exists meli_sessions_expires_at_idx
  on public.meli_sessions (expires_at);

alter table public.meli_oauth_states enable row level security;
alter table public.meli_connections enable row level security;
alter table public.meli_sessions enable row level security;

revoke all on table public.meli_oauth_states from public, anon, authenticated;
revoke all on table public.meli_connections from public, anon, authenticated;
revoke all on table public.meli_sessions from public, anon, authenticated;
grant all on table public.meli_oauth_states to service_role;
grant all on table public.meli_connections to service_role;
grant all on table public.meli_sessions to service_role;
