-- The website's /community/ board: bug reports and feature ideas anyone can post and upvote.
-- Only the `community` Edge Function touches these tables, with the service key (RLS on, no
-- policies, no grants to anon/authenticated). The function never returns `email` or `ip_hash`.
--
-- Moderating, from the dashboard or SQL:
--   update community_posts set status = 'planned' where id = '…';            -- open | planned | in_progress | shipped | closed
--   update community_posts set reply = 'Fixed in 0.28.0.' where id = '…';    -- shown publicly as the team's answer
--   update community_posts set hidden = true where id = '…';                 -- spam: gone from the board

create table if not exists public.community_posts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  kind text not null check (kind in ('bug', 'idea')),
  title text not null check (char_length(title) between 4 and 120),
  body text not null check (char_length(body) between 10 and 5000),
  platform text check (platform in ('windows', 'macos', 'linux')),
  app_version text check (char_length(app_version) <= 20),
  author text check (char_length(author) <= 40),
  email text check (char_length(email) <= 254),      -- private: only for follow-up questions
  status text not null default 'open' check (status in ('open', 'planned', 'in_progress', 'shipped', 'closed')),
  reply text check (char_length(reply) <= 5000),      -- the team's public answer
  votes integer not null default 0,
  hidden boolean not null default false,
  ip_hash text,                                        -- sha-256 of the poster's IP, only to slow down floods
  emailed boolean not null default false
);

create table if not exists public.community_votes (
  post_id uuid not null references public.community_posts (id) on delete cascade,
  voter text not null,                                 -- sha-256 of a random token the browser keeps
  ip_hash text,
  created_at timestamptz not null default now(),
  primary key (post_id, voter)
);

alter table public.community_posts enable row level security;
alter table public.community_votes enable row level security;
revoke all on public.community_posts from anon, authenticated;
revoke all on public.community_votes from anon, authenticated;
grant select, insert, update on public.community_posts to service_role;
grant select, insert, delete on public.community_votes to service_role;

create index if not exists community_posts_board on public.community_posts (hidden, kind, status, votes desc, created_at desc);
create index if not exists community_posts_ip_recent on public.community_posts (ip_hash, created_at desc);
create index if not exists community_votes_ip_recent on public.community_votes (ip_hash, created_at desc);
create index if not exists community_votes_voter on public.community_votes (voter);

-- One page of the board. A null status means every status except closed.
create or replace function public.community_list(
  p_kind text, p_status text, p_sort text, p_q text, p_limit integer, p_offset integer, p_voter text
)
returns table (
  id uuid, created_at timestamptz, kind text, title text, body text, platform text, app_version text,
  author text, status text, reply text, votes integer, voted boolean, total bigint
)
language sql stable
set search_path = ''
as $$
  select p.id, p.created_at, p.kind, p.title, p.body, p.platform, p.app_version, p.author, p.status, p.reply, p.votes,
         (p_voter is not null and exists (
           select 1 from public.community_votes v where v.post_id = p.id and v.voter = p_voter
         )) as voted,
         count(*) over () as total
  from public.community_posts p
  where not p.hidden
    and (p_kind is null or p.kind = p_kind)
    and (case when p_status is null then p.status <> 'closed' else p.status = p_status end)
    and (p_q is null
         or strpos(lower(p.title), lower(p_q)) > 0
         or strpos(lower(p.body), lower(p_q)) > 0)
  order by case when p_sort = 'new' then null else p.votes end desc nulls last, p.created_at desc
  limit least(greatest(p_limit, 1), 50) offset greatest(p_offset, 0);
$$;

-- Counts for the filter chips and the header numbers.
create or replace function public.community_counts()
returns table (kind text, status text, n bigint)
language sql stable
set search_path = ''
as $$
  select p.kind, p.status, count(*) from public.community_posts p where not p.hidden group by p.kind, p.status;
$$;

-- Idempotent up/down vote: a second "up" from the same voter changes nothing.
create or replace function public.community_vote(p_post uuid, p_voter text, p_ip text, p_up boolean)
returns table (vote_count integer, has_voted boolean)
language plpgsql
set search_path = ''
as $$
declare
  changed integer;
begin
  if not exists (select 1 from public.community_posts c where c.id = p_post and not c.hidden) then
    return;
  end if;
  if p_up then
    insert into public.community_votes (post_id, voter, ip_hash) values (p_post, p_voter, p_ip)
    on conflict do nothing;
    get diagnostics changed = row_count;
    if changed > 0 then
      update public.community_posts c set votes = c.votes + 1 where c.id = p_post;
    end if;
  else
    delete from public.community_votes v where v.post_id = p_post and v.voter = p_voter;
    get diagnostics changed = row_count;
    if changed > 0 then
      update public.community_posts c set votes = greatest(c.votes - 1, 0) where c.id = p_post;
    end if;
  end if;
  return query
    select c.votes,
           exists (select 1 from public.community_votes v where v.post_id = p_post and v.voter = p_voter)
    from public.community_posts c where c.id = p_post;
end;
$$;

revoke execute on function public.community_list(text, text, text, text, integer, integer, text) from public, anon, authenticated;
revoke execute on function public.community_counts() from public, anon, authenticated;
revoke execute on function public.community_vote(uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.community_list(text, text, text, text, integer, integer, text) to service_role;
grant execute on function public.community_counts() to service_role;
grant execute on function public.community_vote(uuid, text, text, boolean) to service_role;
