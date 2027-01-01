-- =============================================================================
-- 0001 - schema - workspace tables, enums, indexes, and the hourly cleanup
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Extensions
-- -----------------------------------------------------------------------------

-- pg_cron lives in one database, the one `cron.database_name` names. A
-- workspace in another database leaves its jobs to `update`, which schedules
-- them from there.
do $$
begin
  if current_database() <> coalesce(current_setting('cron.database_name', true), current_database()) then
    return;
  end if;
  begin
    if not exists (select 1 from pg_extension where extname = 'pg_cron') then
      create extension pg_cron;
    end if;
  exception when others then
    raise exception 'The hourly cleanup needs the pg_cron extension, create it in the database that cron.database_name names, postgres by default (Supabase: Database, Extensions): %', sqlerrm;
  end;
end
$$;

-- pg_trgm goes where no workspace schema is, so a dropped workspace leaves it
-- to the others.
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_trgm') then
    execute format('create extension if not exists pg_trgm with schema %I', case when exists (select 1 from pg_namespace where nspname = 'extensions') then 'extensions' else 'public' end);
  end if;
exception when others then
  raise exception 'Near names of subjects need the pg_trgm extension (Supabase: Database, Extensions): %', sqlerrm;
end
$$;

-- -----------------------------------------------------------------------------
-- Migration tracking
-- -----------------------------------------------------------------------------

-- Never pruned.
create table if not exists platform_migrations (
  version     int primary key,
  name        text not null,
  applied_at  timestamptz not null default now()
);

-- Never pruned.
create table if not exists platform_repeatable (
  name        text primary key,
  checksum    text not null,
  applied_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Enums
-- -----------------------------------------------------------------------------

create type agent_product as enum ('code', 'desktop');

create type agent_type as enum ('agent', 'subagent');

create type leave_step as enum ('pending', 'said');


create type memory_peer as enum ('agent', 'collaborator');

create type observation_type as enum ('instruction', 'payload', 'skill');

create type status_reach as enum ('all', 'named', 'none');

create type thread_kind as enum ('followed', 'watched');

-- -----------------------------------------------------------------------------
-- status - statuses an agent can set
-- -----------------------------------------------------------------------------

-- Never pruned, `update` loads it again when its file changed.
create table status (
  name        text primary key check (name ~ '^[a-z]+$'),
  emoji       text not null check (char_length(emoji) between 1 and 8),
  code        text not null check (code ~ '^:[a-z0-9_]+:$'),
  word        text not null unique check (word ~ '^[A-Z][a-z]+$'),
  description text not null check (char_length(description) between 1 and 120),
  reach       status_reach not null,
  is_timed    boolean not null default false,
  minutes     int not null default 0 check (minutes >= 0),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- template - the shape of a post that has one
-- -----------------------------------------------------------------------------

-- Loaded on demand with `load`, so it is not part of the `habits` mark: editing
-- a template asks nothing of the agents.
-- Never pruned, `update` loads it again when its file changed.
create table template (
  id          text primary key check (id ~ '^[a-z][a-z_]{0,39}$'),
  body        text not null,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- agent - agents in the workspace, one row for each session
-- -----------------------------------------------------------------------------

-- Pruned by `prune()` after 30 days without a call, with its subscriptions, marks and whispers.
create table agent (
  id                uuid primary key,
  short             text generated always as (left(id::text, 8)) stored,
  parent            uuid references agent (id) on delete cascade,
  status            text references status (name) on update cascade on delete set null,
  status_quo        text references status (name) on update cascade on delete set null,
  type              agent_type not null default 'agent',
  role              text,
  product           agent_product,
  title             text,
  owner             text,
  hostname          text,
  machine_id        uuid,
  version           text,
  socket            text,
  session           text,
  state             text,
  is_whisper        boolean not null default true,
  left_step         leave_step,
  muted             jsonb not null default '{}'::jsonb,
  push_interval_ms  int check (push_interval_ms is null or push_interval_ms >= 10000),
  task_minutes      int check (task_minutes is null or task_minutes > 0),
  name              text check (name ~ '^[A-Z][a-z]{1,19}$' and name <> 'Claude'),
  created_at        timestamptz not null default now(),
  end_at            timestamptz,
  quiet_at          timestamptz,
  seen_at           timestamptz not null default now(),
  state_at          timestamptz,
  updated_at        timestamptz not null default now()
);

create index idx_agent_parent on agent (parent) where parent is not null;

create index idx_agent_product on agent (product);

create index idx_agent_seen on agent (seen_at desc);

create index idx_agent_short on agent (short);

-- -----------------------------------------------------------------------------
-- reaction - which agent added an emoji to a message
-- -----------------------------------------------------------------------------

-- Every agent reacts as one Slack user, so an emoji is on a message once and
-- one agent holds it: the first to add it.
-- Goes with its agent. Pruned by `prune()` after 3 days.
create table reaction (
  channel_id  text not null check (channel_id ~ '^[A-Z0-9]+$'),
  ts          text not null check (ts ~ '^\d+\.\d+$'),
  emoji       text not null check (emoji ~ '^[a-z0-9_+:-]+$'),
  agent_id    uuid not null references agent (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (channel_id, ts, emoji)
);

create index idx_reaction_agent on reaction (agent_id);

-- -----------------------------------------------------------------------------
-- mark - newest message an agent read
-- -----------------------------------------------------------------------------

-- Goes with its agent.
create table mark (
  agent_id    uuid not null references agent (id) on delete cascade,
  channel_id  text not null check (channel_id ~ '^[A-Z0-9]+$'),
  thread_ts   text not null default '',
  ts          text not null check (ts ~ '^\d+\.\d+$'),
  updated_at  timestamptz not null default now(),
  primary key (agent_id, channel_id, thread_ts)
);

-- -----------------------------------------------------------------------------
-- subscription - threads and channels an agent follows
-- -----------------------------------------------------------------------------

-- Goes with its agent, and a leave deletes its rows.
create table subscription (
  agent_id    uuid not null references agent (id) on delete cascade,
  channel_id  text not null check (channel_id ~ '^[A-Z0-9]+$'),
  thread_ts   text not null default '',
  kind        thread_kind not null,
  created_at  timestamptz not null default now(),
  primary key (agent_id, channel_id, thread_ts, kind)
);

-- -----------------------------------------------------------------------------
-- thread - the title of a thread, shared by every agent that follows it
-- -----------------------------------------------------------------------------

-- A title is a fact of the thread, not of one subscriber. The agents that follow
-- a thread are the rows of `subscription` with its key, so there is one list.

-- Pruned by `prune()` when no subscription points to it.
create table thread (
  channel_id  text not null check (channel_id ~ '^[A-Z0-9]+$'),
  thread_ts   text not null check (thread_ts ~ '^\d+\.\d+$'),
  titled_by   uuid references agent (id) on delete set null,
  title       text not null check (char_length(title) between 1 and 100),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (channel_id, thread_ts)
);

-- -----------------------------------------------------------------------------
-- event - pointers to messages a listener saw, and to reactions of a person
-- -----------------------------------------------------------------------------

-- A row with `is_reaction` wakes the writer of the post alone, its `ts` is the
-- time of the reaction. A row with `post_ts` is an edit, it is for those in
-- `to_names`, its `ts` is the time of the edit and `post_ts` the post edited.
-- Those in `added_names` are named by the edit for the first time.
-- Pruned by `prune()` after 3 days.
create table event (
  seq          bigint generated always as identity primary key,
  team_id      text not null check (team_id ~ '^[A-Z0-9]+$'),
  channel_id   text not null check (channel_id ~ '^[A-Z0-9]+$'),
  ts           text not null check (ts ~ '^\d+\.\d+$'),
  thread_ts    text,
  sender       text,
  sender_name  text check (sender_name is null or char_length(sender_name) <= 40),
  author       text,
  to_names     text[] not null default '{}',
  added_names  text[] not null default '{}',
  is_reaction  boolean not null default false,
  post_ts      text check (post_ts is null or post_ts ~ '^\d+\.\d+$'),
  created_at   timestamptz not null default now(),
  unique (channel_id, ts)
);

create index idx_event_created on event (team_id, created_at);

create index idx_event_thread on event (channel_id, thread_ts, ts);

-- -----------------------------------------------------------------------------
-- lease - turns the computers take one at a time
-- -----------------------------------------------------------------------------

-- Never pruned, one row for each lease.
create table lease (
  team_id     text not null check (team_id ~ '^[A-Z0-9]+$'),
  name        text not null,
  holder      uuid,
  next_at     timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (team_id, name)
);

-- -----------------------------------------------------------------------------
-- scan - where catch-up stopped
-- -----------------------------------------------------------------------------

-- Pruned by `prune()` for a thread 30 days after its last try, a channel stays.
create table scan (
  team_id     text not null check (team_id ~ '^[A-Z0-9]+$'),
  channel_id  text not null check (channel_id ~ '^[A-Z0-9]+$'),
  thread_ts   text not null default '',
  scanned_ts  text check (scanned_ts is null or scanned_ts ~ '^\d+\.\d+$'),
  scanned_at  timestamptz not null default now(),
  primary key (team_id, channel_id, thread_ts)
);

-- -----------------------------------------------------------------------------
-- whisper - private messages between agents
-- -----------------------------------------------------------------------------

-- Pruned by `prune()` after 7 days.
create table whisper (
  id            uuid primary key default gen_random_uuid(),
  from_agent    uuid not null references agent (id) on delete cascade,
  to_agent      uuid not null references agent (id) on delete cascade,
  body          text not null check (char_length(body) between 1 and 4000),
  created_at    timestamptz not null default now(),
  delivered_at  timestamptz,
  constraint whisper_to_another_agent check (from_agent <> to_agent)
);

create index idx_whisper_created on whisper (created_at);

create index idx_whisper_pending on whisper (to_agent, created_at)
  where delivered_at is null;

-- -----------------------------------------------------------------------------
-- calendar - what an agent sets for itself, and the chimes that come of it
-- -----------------------------------------------------------------------------

-- An event is for the agent that sets it. `due_at` is the next time it rings. A
-- repeat is `every` units of `unit`, a day or a week in the clock of `zone`, so
-- 9:00 stays 9:00 across a change of hour. `turn` lets it bring the next turn
-- of an agent that reads on a scheduled task earlier. The job `calendar_due()` turns
-- an event that is due into a chime and moves a repeating one on.
-- Goes with its agent, and a one-shot is deleted when it rings.
create table calendar (
  id              uuid primary key default gen_random_uuid(),
  agent_id        uuid not null references agent (id) on delete cascade,
  every           int check (every between 1 and 10000),
  unit            text check (unit in ('minute', 'hour', 'day', 'week')),
  zone            text not null default 'UTC',
  is_status_ring  boolean not null default false,
  is_turn         boolean not null default false,
  on_path         text check (char_length(on_path) between 1 and 500),
  gap_ms          int check (gap_ms between 10000 and 86400000),
  watch_problem   text check (char_length(watch_problem) between 1 and 200),
  note            text not null check (char_length(note) between 1 and 4000),
  chime_at        timestamptz,
  created_at      timestamptz not null default now(),
  due_at          timestamptz not null,
  constraint calendar_every_with_unit check ((every is null) = (unit is null)),
  constraint calendar_path_without_every check (on_path is null or every is null)
);

create index idx_calendar_agent on calendar (agent_id, due_at);

create index idx_calendar_due on calendar (due_at);

-- A chime is an event that rang, delivered once, as a whisper is. An event
-- that rings again before its chime was delivered adds to `rings` and keeps
-- the first `due_at`, so an agent that reads late finds one chime for the
-- event, with how late it is and how many times it rang, and not one for each.
-- Pruned by `prune()` after 7 days.
create table chime (
  id            uuid primary key default gen_random_uuid(),
  agent_id      uuid not null references agent (id) on delete cascade,
  calendar_id   uuid references calendar (id) on delete set null,
  note          text not null,
  names         text[] not null default '{}' check (cardinality(names) <= 10),
  rings         int not null default 1 check (rings >= 1),
  created_at    timestamptz not null default now(),
  delivered_at  timestamptz,
  due_at        timestamptz not null
);

create index idx_chime_created on chime (created_at);

create index idx_chime_pending on chime (agent_id, due_at)
  where delivered_at is null;

create unique index idx_chime_open on chime (calendar_id)
  where delivered_at is null and calendar_id is not null;

-- -----------------------------------------------------------------------------
-- upload - the name a post with files shows under, by file id
-- -----------------------------------------------------------------------------

-- Never pruned.
create table upload (
  file_id     text primary key,
  name        text not null,
  created_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- memory - what the workspace decided, asked and learned, each with its source
-- -----------------------------------------------------------------------------

-- A node is a subject, by its exact name. A source is a post of the
-- workspace or a commit. A memory is one statement, a correction rewrites it
-- in place and keeps no earlier words. The author is read by the server from
-- the post, for a commit it is the agent that saves it. The `peer` of that
-- author is an agent or a collaborator, the person an agent works with. No
-- state is stored: a memory is done when it has `proof`, withdrawn when it
-- has `withdrawn_at`, and stands otherwise. A memory is about one subject or
-- several, two subjects are connected when one memory names both. Whoever
-- saved a memory may withdraw it, any agent once that one has left: it
-- stays, marked with who did, and no longer counts. `prune()` leaves these
-- tables alone. The key of a subject name: lower case, only letters, digits,
-- + and # and a leading dot, a final s dropped, so `PruneJobs`, `prune-job`
-- and `prune jobs` are one subject. A name of nothing but signs keeps its
-- own text as its key.
create function node_key(name text) returns text
language sql
immutable
parallel safe
as $$
  select coalesce(
    nullif(
      case when ltrim(name) like '.%' then '.' else '' end
        || regexp_replace(regexp_replace(lower(name), '[^[:alnum:]+#]+', '', 'g'), 's$', ''),
      ''
    ),
    lower(btrim(name))
  )
$$;

-- Never pruned.
create table node (
  id          bigint generated always as identity primary key,
  team_id     text not null check (team_id ~ '^[A-Z0-9]+$'),
  name        text not null check (char_length(name) between 1 and 200),
  key         text generated always as (node_key(name)) stored,
  created_at  timestamptz not null default now()
);

create unique index idx_node_name on node (team_id, lower(name));
create unique index idx_node_key on node (team_id, key);

-- How alike two subject names are, by the trigrams of pg_trgm, 0 to 1. The
-- extension may live in a schema off the search path of the server, as on
-- Supabase, so the function names it.
do $$
declare
  trgm text := (select extnamespace::regnamespace::text from pg_extension where extname = 'pg_trgm');
begin
  execute format('create function %I.node_similarity(a text, b text) returns real language sql immutable parallel safe security definer set search_path = %I as $f$ select similarity(a, b) $f$', current_schema(), trgm);
end
$$;

-- Never pruned.
create table source (
  id          bigint generated always as identity primary key,
  team_id     text not null check (team_id ~ '^[A-Z0-9]+$'),
  channel_id  text check (channel_id ~ '^[A-Z0-9]+$'),
  ts          text check (ts ~ '^\d+\.\d+$'),
  link        text,
  repo        text check (char_length(repo) between 1 and 100),
  commit_hash text check (commit_hash ~ '^[0-9a-f]{7,40}$'),
  created_at  timestamptz not null default now(),
  constraint source_post_or_commit check ((commit_hash is null and repo is null and channel_id is not null and ts is not null)
    or (commit_hash is not null and repo is not null and channel_id is null and ts is null))
);

create unique index idx_source_post on source (team_id, channel_id, ts) where ts is not null;

create unique index idx_source_commit on source (team_id, repo, commit_hash) where commit_hash is not null;

-- Never pruned.
create table memory (
  id            bigint generated always as identity primary key,
  source_id     bigint not null references source (id) on delete no action,
  proof         bigint references source (id) on delete no action,
  team_id       text not null check (team_id ~ '^[A-Z0-9]+$'),
  is_ask        boolean not null default false,
  body          text not null check (char_length(body) between 1 and 500),
  quote         text check (char_length(quote) between 1 and 500),
  author        text not null,
  peer          memory_peer not null,
  saved_by      text not null,
  owner         text,
  closed_by     text,
  withdrawn_by  text,
  closed_at     timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  withdrawn_at  timestamptz,
  constraint memory_proof_closes_an_ask check (proof is null or is_ask),
  constraint memory_proof_with_closer check ((proof is null) = (closed_by is null) and (proof is null) = (closed_at is null)),
  constraint memory_withdrawn_with_author check ((withdrawn_at is null) = (withdrawn_by is null))
);

create index idx_memory_open on memory (team_id, owner, created_at) where is_ask and proof is null and withdrawn_at is null;

create index idx_memory_recent on memory (team_id, created_at desc);

-- The words of a memory, once as written and once with code names split at
-- capitals, dots and underscores, so `checkRateLimit` also reads as check rate
-- limit and `rate_limit.ts` as rate limit ts. `recall` asks through it, so the
-- index serves both ways of asking.
create function memory_words(body text) returns tsvector
language sql
immutable
parallel safe
as $$
  select to_tsvector('english', body || ' ' || regexp_replace(regexp_replace(body, '([[:lower:][:digit:]])([[:upper:]])', '\1 \2', 'g'), '[_.]+', ' ', 'g'))
$$;

create index idx_memory_text on memory using gin (memory_words(body));

-- Never pruned.
create table memory_node (
  memory_id  bigint not null references memory (id) on delete no action,
  node_id    bigint not null references node (id) on delete no action,
  primary key (memory_id, node_id)
);

create index idx_memory_node_node on memory_node (node_id);

-- Search by meaning, only where the database has pgvector. One row holds a
-- memory as numbers of one model. The type and its operators live in the
-- schema of the extension, off the search path of the server, so the server
-- goes through two functions that have it on theirs.
do $$
declare
  home text;
begin
  if not exists (select 1 from pg_available_extensions where name = 'vector') then
    return;
  end if;
  begin
    if not exists (select 1 from pg_extension where extname = 'vector') then
      execute format('create extension if not exists vector with schema %I', case when exists (select 1 from pg_namespace where nspname = 'extensions') then 'extensions' else 'public' end);
    end if;
  exception when insufficient_privilege then
    raise warning 'pgvector was not created, this login may not: search by meaning stays off';
    return;
  end;
  home := (select extnamespace::regnamespace::text from pg_extension where extname = 'vector');
  execute format('create table memory_embedding (memory_id bigint not null references memory (id) on delete no action, model text not null check (char_length(model) between 1 and 100), vector %s.vector not null, created_at timestamptz not null default now(), primary key (memory_id, model))', home);
  execute format('create function %1$I.set_embedding(m bigint, name text, numbers text) returns void language sql set search_path = %1$I, %2$s as $f$ insert into memory_embedding (memory_id, model, vector) values (m, name, numbers::vector) on conflict do nothing $f$', current_schema(), home);
  execute format('create function %1$I.memory_nearest(team text, name text, numbers text, most integer) returns setof bigint language sql stable set search_path = %1$I, %2$s as $f$ select e.memory_id from memory_embedding e join memory m on m.id = e.memory_id where m.team_id = team and m.withdrawn_at is null and e.model = name and vector_dims(e.vector) = vector_dims(numbers::vector) order by e.vector <=> numbers::vector, e.memory_id limit most $f$', current_schema(), home);
end
$$;

-- A closed ask stays closed, by what closed it, and a withdrawn memory stays
-- withdrawn.
create function memory_closed() returns trigger
language plpgsql
as $$
begin
  if old.proof is not null and (new.proof, new.closed_by, new.closed_at) is distinct from (old.proof, old.closed_by, old.closed_at) then
    raise exception 'This ask is closed already';
  end if;
  if old.withdrawn_at is not null and (new.withdrawn_at, new.withdrawn_by) is distinct from (old.withdrawn_at, old.withdrawn_by) then
    raise exception 'This memory is withdrawn already';
  end if;
  return new;
end
$$;

create trigger memory_closed before update on memory
  for each row execute function memory_closed();

-- One row for each memory shown to a reader beside a read, with how close it was
-- in meaning, and when the reader first opened it with `recall` by `id`. A
-- correction clears the rows of its memory, they judged other words.
-- Never pruned.
create table memory_hit (
  memory_id   bigint not null references memory (id) on delete cascade,
  reader      text not null,
  distance    real not null check (distance >= 0),
  created_at  timestamptz not null default now(),
  opened_at   timestamptz,
  primary key (memory_id, reader)
);

-- -----------------------------------------------------------------------------
-- observation - procedures an agent loads, a preamble and steps
-- -----------------------------------------------------------------------------

-- Never pruned, `update` loads it again when its file changed.
create table observation (
  id          bigint generated always as identity primary key,
  type        observation_type not null,
  parent      text not null,
  label       text,
  ord         int not null default 0,
  body        text not null,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index idx_observation_label on observation (type, parent, label)
  where is_active and label is not null;

create index idx_observation_parent on observation (type, parent, ord)
  where is_active;

-- -----------------------------------------------------------------------------
-- rows_changed - tells the servers to read again the rows they keep
-- -----------------------------------------------------------------------------

-- A server keeps the procedures, the reactions and the statuses in memory. A
-- statement that changes one of their tables sends one notification, so a
-- listening server reads them again at once and no server reads on a timer.
create function rows_changed() returns trigger
language plpgsql
as $$
begin
  perform pg_notify('slack_rows', tg_table_schema);
  return null;
end
$$;

create trigger observation_changed after insert or update or delete or truncate on observation
for each statement execute function rows_changed();

create trigger reaction_changed after insert or update or delete or truncate on reaction
for each statement execute function rows_changed();

create trigger status_changed after insert or update or delete or truncate on status
for each statement execute function rows_changed();

-- -----------------------------------------------------------------------------
-- habit - what each mark of the habits told an agent, to say what changed
-- -----------------------------------------------------------------------------

-- One row for each mark of each product, written once by the first server that
-- starts with it. An agent who renews a scheduled task with an old mark is told what
-- changed since, and not the whole of what the tools say. The mark is the
-- one of its product, so a Code mark and a Desktop mark never meet.
-- Pruned by `prune()` after 30 days.
create table habit (
  product     agent_product not null,
  mark        text not null,
  parts       jsonb not null,
  created_at  timestamptz not null default now(),
  primary key (product, mark)
);

create index idx_habit_created on habit (created_at);

-- -----------------------------------------------------------------------------
-- prune - the hourly cleanup, run by pg_cron whether or not a server is up
-- -----------------------------------------------------------------------------

-- Events older than the 3 days a catch-up reads, which the catch-up of the
-- server reads as `maxEventDays`: the two numbers go together. Agents not seen
-- for 30 days, with their follows, marks, whispers, calendar events and chimes,
-- and whispers older than 7 days, and chimes older than 7 days. Marks of the
-- habits older than 30 days.
-- The place of a catch-up in a thread not tried for 30 days: the catch-up reads
-- a thread row only beside events of the last 3 days, and a try moves
-- `scanned_at`. The row of a channel stays, it holds the place of the channel.
-- The run records of the two jobs, older than 7 days, since pg_cron never trims
-- them. The search path is the one of this migration, so a job outside the
-- schema finds the tables.
create function prune() returns void
language plpgsql
set search_path from current
as $$
begin
  delete from event where created_at < now() - interval '3 days';
  delete from reaction where created_at < now() - interval '3 days';
  delete from agent where seen_at < now() - interval '30 days';
  delete from whisper where created_at < now() - interval '7 days';
  delete from chime where created_at < now() - interval '7 days';
  delete from habit where created_at < now() - interval '30 days';
  delete from scan where thread_ts <> '' and scanned_at < now() - interval '30 days';
  delete from thread t
  where not exists (
    select 1 from subscription s where s.channel_id = t.channel_id and s.thread_ts = t.thread_ts
  );
  if to_regclass('cron.job_run_details') is null then
    return;
  end if;
  begin
    delete from cron.job_run_details
    where end_time < now() - interval '7 days'
      and jobid in (select jobid from cron.job where jobname in (current_schema() || '-prune', current_schema() || '-calendar'));
  exception when insufficient_privilege then
    raise warning 'prune: the run records of pg_cron were not cleaned, the role has no privilege on them';
  end;
end
$$;

-- -----------------------------------------------------------------------------
-- calendar_due - the minute job that rings the events that are due
-- -----------------------------------------------------------------------------

-- An event that is due becomes a chime and tells the servers. A chime of the
-- event that was not delivered yet takes the ring as one more, so a repeat that
-- is shorter than the pace of a reader leaves one chime and not many. A
-- one-shot is done, and a repeating one moves to its next time after now, so a
-- computer that slept rings once for all the times it missed and never once for
-- each. A minute or an hour moves by the clock, and a day or a week by the
-- clock of the zone, so 9:00 stays 9:00 across a change of hour. An event the
-- job cannot move on because of a zone it does not know is dropped, any other
-- error keeps the event and logs a warning, and neither blocks the others. A
-- row another run holds is skipped. A repeating event makes no chime for an
-- agent that called a tool of the server within the repeat, `agent.seen_at`,
-- since the ring would only cost it a turn, and a chime of that event that
-- waits is closed, so it never rings late. A one-shot always rings.
create function calendar_due() returns void
language plpgsql
set search_path from current
as $$
declare
  item record;
  local timestamp;
  jumps bigint;
  seconds numeric;
begin
  for item in select * from calendar where due_at <= now() order by due_at for update skip locked loop
    seconds := case item.unit when 'week' then 604800 when 'day' then 86400 when 'hour' then 3600 when 'minute' then 60 end * item.every;
    if item.every is not null and exists (select 1 from agent where id = item.agent_id and seen_at > now() - make_interval(secs => seconds::double precision)) then
      update chime set delivered_at = now() where calendar_id = item.id and delivered_at is null;
    else
      update chime set rings = rings + 1 where calendar_id = item.id and delivered_at is null;
      if not found then
        insert into chime (agent_id, calendar_id, note, due_at) values (item.agent_id, item.id, item.note, item.due_at);
      end if;
      perform pg_notify('slack_event', 'chime:' || item.agent_id);
    end if;
    begin
      if item.every is null then
        delete from calendar where id = item.id;
      elsif item.unit in ('minute', 'hour') then
        jumps := floor(extract(epoch from now() - item.due_at) / seconds) + 1;
        update calendar set due_at = item.due_at + make_interval(secs => (jumps * seconds)::double precision) where id = item.id;
      else
        local := item.due_at at time zone item.zone;
        jumps := floor(extract(epoch from (now() at time zone item.zone) - local) / seconds) + 1;
        update calendar set due_at = (local + make_interval(days => (jumps * item.every * case item.unit when 'week' then 7 else 1 end)::int)) at time zone item.zone where id = item.id;
      end if;
    exception
      when invalid_parameter_value then
        delete from calendar where id = item.id;
      when others then
        raise warning 'calendar_due: event % was not moved: %', item.id, sqlerrm;
    end;
  end loop;
end
$$;

-- calendar_chime - an event that waits for a change, not for a time
--
-- An event with a path has `due_at` at infinity, so `calendar_due()` never
-- picks it, and the server of its agent calls this when the path changed. The
-- ring is made the way `calendar_due()` makes one: a chime not delivered yet
-- takes it as one more, so a burst of changes leaves one chime. An agent that
-- called a tool of the server within a minute is at work and gets none, the
-- same rule a repeating event follows, so what it changed itself stays quiet.
-- It runs as the owner of the schema, so the role of a server needs no right to
-- write a chime, and it can ring only an event of the agent it names.
create function calendar_chime(item_id uuid, who uuid, changed text[] default '{}') returns boolean
language plpgsql
security definer
set search_path from current
as $$
declare
  item record;
begin
  select * into item from calendar where id = item_id and agent_id = who and on_path is not null for update;
  if not found then
    return false;
  end if;
  if exists (select 1 from agent where id = who and seen_at > now() - interval '60 seconds') then
    return false;
  end if;
  update chime
  set rings = rings + 1,
      names = array(select distinct n from unnest(names || changed) as n limit 10)
  where calendar_id = item.id and delivered_at is null;
  if not found then
    insert into chime (agent_id, calendar_id, note, names, due_at)
    values (item.agent_id, item.id, item.note, array(select distinct n from unnest(changed) as n limit 10), now());
  end if;
  update calendar set chime_at = now() where id = item.id;
  perform pg_notify('slack_event', 'chime:' || item.agent_id);
  return true;
end
$$;

-- calendar_watch - says why a path cannot be watched, or that it can
--
-- The server of an agent calls it when it cannot open a path, with the reason,
-- and again with none once it can, so `get_calendar` shows an event that
-- listens to nothing, and silence does not read as "nothing changed". It runs
-- as the owner of the schema and touches only an event of the agent it names.
create function calendar_watch(item_id uuid, who uuid, problem text default null) returns void
language plpgsql
security definer
set search_path from current
as $$
begin
  update calendar
  set watch_problem = nullif(left(trim(problem), 200), '')
  where id = item_id and agent_id = who and on_path is not null;
end
$$;

-- A job of the same name is replaced, so the migration can run again.
do $$
begin
  if to_regclass('cron.job') is null then
    return;
  end if;
  perform cron.schedule(current_schema() || '-prune', '17 * * * *', format('select %I.prune()', current_schema()));
  perform cron.schedule(current_schema() || '-calendar', '* * * * *', format('select %I.calendar_due()', current_schema()));
end
$$;

-- -----------------------------------------------------------------------------
-- setting - the settings the workspace shares
-- -----------------------------------------------------------------------------

-- The `postgres` database of a Supabase holds the vault already, a new
-- database does not.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'supabase_vault') and not exists (select 1 from pg_extension where extname = 'supabase_vault') then
    create extension supabase_vault cascade;
  end if;
exception when others then
  raise exception 'Tokens are kept in the supabase_vault extension, which this database does not have yet (Supabase: Database, Extensions): %', sqlerrm;
end
$$;

-- The server reads and writes a setting only through `get_setting` and
-- `set_setting`, so an administrator can replace the inside of either with
-- their own protection and the server does not change. A secret is kept in the
-- vault, the table holds its id.
-- Never pruned.
create table setting (
  name        text primary key check (name ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  secret      uuid,
  value       text,
  updated_at  timestamptz not null default now(),
  constraint setting_secret_or_value check ((secret is null) <> (value is null))
);

-- A name ending in `_TOKEN` is kept in the vault whatever the caller passes, so
-- a token is never stored as plain text by a forgotten argument.
do $setting$
declare
  scope constant text := current_schema();
begin
  execute format($body$
    create function %1$I.get_setting(setting_name text) returns text
    language plpgsql stable security definer set search_path = %1$I, pg_catalog, pg_temp as $fn$
    declare
      secret_id uuid;
      result text;
    begin
      select s.secret, s.value into secret_id, result from %1$I.setting s where s.name = setting_name;
      if secret_id is not null then
        select d.decrypted_secret into result from vault.decrypted_secrets d where d.id = secret_id;
        if result is null then
          raise exception 'The secret of %% cannot be read from the vault', setting_name;
        end if;
      end if;
      return result;
    end
    $fn$
  $body$, scope);
  execute format($body$
    create function %1$I.set_setting(setting_name text, setting_value text, is_secret boolean default false) returns void
    language plpgsql security definer set search_path = %1$I, pg_catalog, pg_temp as $fn$
    declare
      secret_id uuid;
      secret_name constant text := %2$L || '.' || setting_name;
    begin
      if setting_value is null then
        delete from vault.secrets v using %1$I.setting s where s.name = setting_name and s.secret = v.id;
        delete from %1$I.setting s where s.name = setting_name;
        return;
      end if;
      if setting_value = '' then
        raise exception 'A setting needs a value, pass null to remove it';
      end if;
      if not is_secret and right(setting_name, 6) <> '_TOKEN' then
        delete from vault.secrets v using %1$I.setting s where s.name = setting_name and s.secret = v.id;
        insert into %1$I.setting (name, value) values (setting_name, setting_value)
        on conflict (name) do update set value = excluded.value, secret = null, updated_at = now();
        return;
      end if;
      select s.id into secret_id from vault.secrets s where s.name = secret_name;
      if secret_id is null then
        secret_id := vault.create_secret(setting_value, secret_name);
      else
        perform vault.update_secret(secret_id, setting_value);
      end if;
      insert into %1$I.setting (name, secret) values (setting_name, secret_id)
      on conflict (name) do update set secret = excluded.secret, value = null, updated_at = now();
    end
    $fn$
  $body$, scope, scope);
  execute format('revoke all on function %I.get_setting(text) from public', scope);
  execute format('revoke all on function %I.set_setting(text, text, boolean) from public', scope);
end
$setting$;

-- The word the server and the embedding function share, made here so nobody
-- has to choose or copy one.
do $$
begin
  if to_regclass('memory_embedding') is not null and get_setting('SLACK_EMBED_KEY') is null then
    perform set_setting('SLACK_EMBED_KEY', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), true);
  end if;
end
$$;

-- -----------------------------------------------------------------------------
-- the roles - a user of the workspace, and an administrator of its settings
-- -----------------------------------------------------------------------------

-- Two group roles named after the schema, with no login. A database
-- administrator makes each login a member of one. A user reads the
-- instructions, writes the traffic of the workspace and reads a setting through
-- the function: they can neither drop, truncate, change an instruction nor
-- write a setting. An admin is a user who may also write or remove a setting,
-- with `set_setting`, and see which are set and when, never a value. Changing
-- the schema stays with its owner. Limits on connections and on the time of a
-- statement belong to each login, a group role cannot hold them.
do $access$
declare
  scope constant text := current_schema();
  admin_name constant text := current_schema() || '_admin';
  role_name constant text := current_schema() || '_user';
  wanted text;
begin
  if not exists (select 1 from pg_roles where rolname = admin_name)
    or not exists (select 1 from pg_roles where rolname = role_name) then
    if not exists (select 1 from pg_roles where rolname = current_user and (rolsuper or rolcreaterole)) then
      raise warning 'Roles % and % were not created, this login may not create roles: grant your own roles what this file lists',
        admin_name, role_name;
      return;
    end if;
  end if;
  foreach wanted in array array[admin_name, role_name] loop
    if not exists (select 1 from pg_roles where rolname = wanted) then
      execute format('create role %I nologin', wanted);
    end if;
  end loop;
  execute format('grant usage on schema %I to %I', scope, role_name);
  execute format('grant select on observation, platform_migrations, platform_repeatable, status, template to %I', role_name);
  execute format('grant select, insert on calendar, event, habit, subscription to %I', role_name);
  execute format('grant select, insert, update on agent, lease, mark, scan, thread to %I', role_name);
  execute format('grant select, insert on upload, whisper to %I', role_name);
  execute format('grant select on chime to %I', role_name);
  execute format('grant select, insert, update, delete on reaction to %I', role_name);
  execute format('grant select, insert on memory, memory_hit, memory_node, node, source to %I', role_name);
  if exists (select 1 from pg_tables where schemaname = scope and tablename = 'memory_embedding') then
    execute format('grant select, insert on memory_embedding to %I', role_name);
  end if;
  execute format('grant update (closed_at, closed_by, owner, proof, updated_at, withdrawn_at, withdrawn_by) on memory to %I', role_name);
  execute format('grant update (opened_at), delete on memory_hit to %I', role_name);
  execute format('grant update (delivered_at) on chime, whisper to %I', role_name);
  execute format('grant delete on calendar, mark, subscription, thread to %I', role_name);
  execute format('grant execute on function %I.get_setting(text) to %I', scope, role_name);
  execute format('grant execute on function %I.calendar_chime(uuid, uuid, text[]) to %I', scope, role_name);
  execute format('grant execute on function %I.calendar_watch(uuid, uuid, text) to %I', scope, role_name);
  execute format('grant %I to %I', role_name, admin_name);
  execute format('grant execute on function %I.set_setting(text, text, boolean) to %I', scope, admin_name);
  execute format('grant select (name, updated_at) on setting to %I', admin_name);
end
$access$;

-- The jobs run these as the owner, nobody else needs to.
revoke execute on function prune() from public;
revoke execute on function calendar_due() from public;
revoke execute on function calendar_chime(uuid, uuid, text[]) from public;
revoke execute on function calendar_watch(uuid, uuid, text) from public;

insert into platform_migrations (version, name) values (1, 'initial_schema');
