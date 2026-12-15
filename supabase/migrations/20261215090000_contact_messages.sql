-- Messages from the website's /contact/ page. Only the `contact` Edge Function writes here, with the
-- service key; nobody reads them through the Data API (RLS on, no policies). Read them in the
-- dashboard, or in the email the function sends.

create table if not exists public.contact_messages (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null check (char_length(name) between 1 and 100),
  email text not null check (char_length(email) between 3 and 254),
  message text not null check (char_length(message) between 1 and 5000),
  ip_hash text,            -- sha-256 of the sender's IP, only to slow down floods
  emailed boolean not null default false
);

alter table public.contact_messages enable row level security;
revoke all on public.contact_messages from anon, authenticated;
grant select, insert, update on public.contact_messages to service_role;

create index if not exists contact_messages_ip_recent on public.contact_messages (ip_hash, created_at desc);
