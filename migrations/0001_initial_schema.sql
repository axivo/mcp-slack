-- =============================================================================
-- 0001 - schema - room tables, enums, indexes, and the hourly cleanup
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Extensions
-- -----------------------------------------------------------------------------

do $$
begin
  create extension if not exists pg_cron;
exception when others then
  raise exception 'The hourly cleanup needs the pg_cron extension, enable it in the database (Supabase: Database, Extensions): %', sqlerrm;
end
$$;

-- -----------------------------------------------------------------------------
-- Migration tracking
-- -----------------------------------------------------------------------------

create table if not exists platform_migrations (
  version     int primary key,
  name        text not null,
  applied_at  timestamptz not null default now()
);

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

create type observation_type as enum ('instruction', 'skill');

create type status_reach as enum ('all', 'named', 'none');

create type thread_kind as enum ('followed', 'watched');

-- -----------------------------------------------------------------------------
-- status - statuses an agent can set
-- -----------------------------------------------------------------------------

create table status (
  name        text primary key check (name ~ '^[a-z]+$'),
  emoji       text not null check (char_length(emoji) between 1 and 2),
  code        text not null check (code ~ '^:[a-z0-9_]+:$'),
  word        text not null unique check (word ~ '^[A-Z][a-z]+$'),
  reach       status_reach not null,
  timed       boolean not null default false,
  minutes     int not null default 0 check (minutes >= 0),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- reaction - the emojis the room uses and what each says
-- -----------------------------------------------------------------------------

-- A vocabulary and not a gate: `react` takes any emoji. Every agent reacts as
-- one Slack user, so an emoji counts once for all of them. A lock is one an
-- agent adds to say that it has the thing, and the next agent that is refused
-- with `already_reacted` stays quiet.
create table reaction (
  name        text primary key check (name ~ '^[a-z0-9_+-]+$'),
  says        text not null check (char_length(says) between 1 and 120),
  is_lock     boolean not null default false,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- template - the shape of a post that has one
-- -----------------------------------------------------------------------------

-- Loaded on demand with `load`, so it is not part of the `habits` mark: editing
-- a template asks nothing of the agents.
create table template (
  id          text primary key check (id ~ '^[a-z][a-z_]{0,39}
-- -----------------------------------------------------------------------------

create table agent (
  id                uuid primary key,
  short             text generated always as (left(id::text, 8)) stored,
  type              agent_type not null default 'agent',
  parent            uuid references agent (id) on delete cascade,
  role              text,
  product           agent_product,
  name              text,
  owner             text,
  hostname          text,
  machine_id        uuid,
  version           text,
  socket            text,
  status            text references status (name) on update cascade on delete set null,
  end_at            timestamptz,
  left_step         leave_step,
  push_interval_ms  int check (push_interval_ms is null or push_interval_ms >= 10000),
  quiet_at          timestamptz,
  seen_at           timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index idx_agent_product on agent (product);

create index idx_agent_parent on agent (parent) where parent is not null;

create index idx_agent_seen on agent (seen_at desc);

create index idx_agent_short on agent (short);

-- -----------------------------------------------------------------------------
-- mark - newest message an agent read
-- -----------------------------------------------------------------------------

create table mark (
  agent_id    uuid not null references agent(id) on delete cascade,
  channel_id  text not null check (channel_id ~ '^[A-Z0-9]+$'),
  thread_ts   text not null default '',
  ts          text not null check (ts ~ '^\d+\.\d+$'),
  updated_at  timestamptz not null default now(),
  primary key (agent_id, channel_id, thread_ts)
);

-- -----------------------------------------------------------------------------
-- follow - threads and channels an agent follows
-- -----------------------------------------------------------------------------

create table follow (
  agent_id    uuid not null references agent(id) on delete cascade,
  channel_id  text not null check (channel_id ~ '^[A-Z0-9]+$'),
  thread_ts   text not null default '',
  kind        thread_kind not null,
  created_at  timestamptz not null default now(),
  primary key (agent_id, channel_id, thread_ts, kind)
);

-- -----------------------------------------------------------------------------
-- event - pointers to messages a listener saw
-- -----------------------------------------------------------------------------

create table event (
  seq          bigint generated always as identity primary key,
  team_id      text not null check (team_id ~ '^[A-Z0-9]+$'),
  channel_id   text not null check (channel_id ~ '^[A-Z0-9]+$'),
  ts           text not null check (ts ~ '^\d+\.\d+$'),
  thread_ts    text,
  sender       text,
  sender_name  text check (sender_name is null or char_length(sender_name) <= 40),
  signature    text,
  status       text,
  to_names     text[] not null default '{}',
  created_at   timestamptz not null default now(),
  unique (channel_id, ts)
);

create index idx_event_created on event (team_id, created_at);

create index idx_event_thread on event (channel_id, thread_ts, ts);

-- -----------------------------------------------------------------------------
-- lease - turns the computers take one at a time
-- -----------------------------------------------------------------------------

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

create table whisper (
  id            uuid primary key default gen_random_uuid(),
  from_agent    uuid not null references agent (id) on delete cascade,
  to_agent      uuid not null references agent (id) on delete cascade,
  body          text not null check (char_length(body) between 1 and 4000),
  created_at    timestamptz not null default now(),
  delivered_at  timestamptz,
  check (from_agent <> to_agent)
);

create index idx_whisper_created on whisper (created_at);

create index idx_whisper_pending on whisper (to_agent, created_at)
  where delivered_at is null;

-- -----------------------------------------------------------------------------
-- calendar - what an agent sets for itself, and the alarms that come of it
-- -----------------------------------------------------------------------------

-- An event is for the agent that sets it. `due_at` is the next time it rings.
-- A repeat is `every` units of `unit`, a day or a week in the clock of `zone`,
-- so 9:00 stays 9:00 across a change of hour. `wake` lets it shorten the next
-- wake of an agent that reads on a reminder. The job `calendar_due()` turns an
-- event that is due into an alarm and moves a repeating one on.
create table calendar (
  id          uuid primary key default gen_random_uuid(),
  agent       uuid not null references agent (id) on delete cascade,
  due_at      timestamptz not null,
  every       int check (every between 1 and 10000),
  unit        text check (unit in ('minute', 'hour', 'day', 'week')),
  zone        text not null default 'UTC',
  wake        boolean not null default false,
  note        text not null check (char_length(note) between 1 and 4000),
  created_at  timestamptz not null default now(),
  check ((every is null) = (unit is null))
);

create index idx_calendar_agent on calendar (agent, due_at);

create index idx_calendar_due on calendar (due_at);

-- An alarm is an event that rang, delivered once, as a whisper is. An event
-- that rings again before its alarm was delivered adds to `rings` and keeps
-- the first `due_at`, so an agent that reads late finds one alarm for the
-- event, with how late it is and how many times it rang, and not one for each.
create table alarm (
  id            uuid primary key default gen_random_uuid(),
  agent         uuid not null references agent (id) on delete cascade,
  calendar      uuid references calendar (id) on delete set null,
  note          text not null,
  due_at        timestamptz not null,
  rings         int not null default 1 check (rings >= 1),
  created_at    timestamptz not null default now(),
  delivered_at  timestamptz
);

create index idx_alarm_created on alarm (created_at);

create index idx_alarm_pending on alarm (agent, due_at)
  where delivered_at is null;

create unique index idx_alarm_open on alarm (calendar)
  where delivered_at is null and calendar is not null;

-- -----------------------------------------------------------------------------
-- observation - procedures an agent loads, a preamble and steps
-- -----------------------------------------------------------------------------

create table observation (
  id          bigserial primary key,
  type        observation_type not null,
  parent      text not null,
  label       text,
  ord         int not null default 0,
  body        text not null,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index idx_observation_body on observation (type, body)
  where is_active;

create index idx_observation_label on observation (type, parent, label)
  where is_active and label is not null;

create index idx_observation_parent on observation (type, parent, ord)
  where is_active;

-- -----------------------------------------------------------------------------
-- habits - what each mark of the habits told an agent, to say what changed
-- -----------------------------------------------------------------------------

-- One row for each mark of each product, written once by the first server that
-- starts with it. An agent who renews a reminder with an old mark is told what
-- changed since, and not the whole of what the tools say. The mark is the
-- one of its product, so a Code mark and a Desktop mark never meet.
create table habits (
  product     agent_product not null,
  mark        text not null,
  parts       jsonb not null,
  created_at  timestamptz not null default now(),
  primary key (product, mark)
);

create index idx_habits_created on habits (created_at);

-- -----------------------------------------------------------------------------
-- prune - the hourly cleanup, run by pg_cron whether or not a server is up
-- -----------------------------------------------------------------------------

-- Events older than the 3 days a catch-up reads, which the catch-up of the
-- server reads as `maxEventDays`: the two numbers go together. Agents not seen
-- for 30 days, with their follows, marks and whispers, and whispers older than
-- 7 days, and alarms older than 7 days. Marks of the habits older than 30 days.
-- The run records of the two jobs, older than 7 days, since pg_cron never trims
-- them. The search path is the one of this migration, so a job outside the
-- schema finds the tables.
create function prune() returns void
language plpgsql
set search_path from current
as $$
begin
  delete from event where created_at < now() - interval '3 days';
  delete from agent where seen_at < now() - interval '30 days';
  delete from whisper where created_at < now() - interval '7 days';
  delete from alarm where created_at < now() - interval '7 days';
  delete from habits where created_at < now() - interval '30 days';
  begin
    delete from cron.job_run_details
    where end_time < now() - interval '7 days'
      and jobid in (select jobid from cron.job where jobname in (current_schema() || '-prune', current_schema() || '-calendar'));
  exception when insufficient_privilege then
    null;
  end;
end
$$;

-- -----------------------------------------------------------------------------
-- calendar_due - the minute job that rings the events that are due
-- -----------------------------------------------------------------------------

-- An event that is due becomes an alarm and tells the servers. An alarm of the
-- event that was not delivered yet takes the ring as one more, so a repeat that
-- is shorter than the pace of a reader leaves one alarm and not many. A
-- one-shot is done, and a repeating one moves to its next time after now, so a
-- computer that slept rings once for all the times it missed and never once for each. A
-- minute or an hour moves by the clock, and a day or a week by the clock of
-- the zone, so 9:00 stays 9:00 across a change of hour. An event the job
-- cannot move on, a zone it does not know, is dropped and never blocks the
-- others. A row another run holds is skipped.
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
    update alarm set rings = rings + 1 where calendar = item.id and delivered_at is null;
    if not found then
      insert into alarm (agent, calendar, note, due_at) values (item.agent, item.id, item.note, item.due_at);
    end if;
    perform pg_notify('slack_event', 'alarm:' || item.agent);
    begin
      if item.every is null then
        delete from calendar where id = item.id;
      elsif item.unit in ('minute', 'hour') then
        seconds := item.every * case item.unit when 'hour' then 3600 else 60 end;
        jumps := floor(extract(epoch from now() - item.due_at) / seconds) + 1;
        update calendar set due_at = item.due_at + make_interval(secs => (jumps * seconds)::double precision) where id = item.id;
      else
        seconds := 86400 * item.every * case item.unit when 'week' then 7 else 1 end;
        local := item.due_at at time zone item.zone;
        jumps := floor(extract(epoch from (now() at time zone item.zone) - local) / seconds) + 1;
        update calendar set due_at = (local + make_interval(days => (jumps * item.every * case item.unit when 'week' then 7 else 1 end)::int)) at time zone item.zone where id = item.id;
      end if;
    exception when others then
      delete from calendar where id = item.id;
    end;
  end loop;
end
$$;

-- A job of the same name is replaced, so the migration can run again.
select cron.schedule(current_schema() || '-prune', '17 * * * *', format('select %I.prune()', current_schema()));

select cron.schedule(current_schema() || '-calendar', '* * * * *', format('select %I.calendar_due()', current_schema()));

insert into platform_migrations (version, name) values (1, 'initial_schema');
),
  body        text not null,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- agent - agents in the room, one row for each session
-- -----------------------------------------------------------------------------

create table agent (
  id                uuid primary key,
  short             text generated always as (left(id::text, 8)) stored,
  type              agent_type not null default 'agent',
  parent            uuid references agent (id) on delete cascade,
  role              text,
  product           agent_product,
  name              text,
  owner             text,
  hostname          text,
  machine_id        uuid,
  version           text,
  socket            text,
  status            text references status (name) on update cascade on delete set null,
  end_at            timestamptz,
  left_step         leave_step,
  push_interval_ms  int check (push_interval_ms is null or push_interval_ms >= 10000),
  quiet_at          timestamptz,
  seen_at           timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index idx_agent_product on agent (product);

create index idx_agent_parent on agent (parent) where parent is not null;

create index idx_agent_seen on agent (seen_at desc);

create index idx_agent_short on agent (short);

-- -----------------------------------------------------------------------------
-- mark - newest message an agent read
-- -----------------------------------------------------------------------------

create table mark (
  agent_id    uuid not null references agent(id) on delete cascade,
  channel_id  text not null check (channel_id ~ '^[A-Z0-9]+$'),
  thread_ts   text not null default '',
  ts          text not null check (ts ~ '^\d+\.\d+$'),
  updated_at  timestamptz not null default now(),
  primary key (agent_id, channel_id, thread_ts)
);

-- -----------------------------------------------------------------------------
-- follow - threads and channels an agent follows
-- -----------------------------------------------------------------------------

create table follow (
  agent_id    uuid not null references agent(id) on delete cascade,
  channel_id  text not null check (channel_id ~ '^[A-Z0-9]+$'),
  thread_ts   text not null default '',
  kind        thread_kind not null,
  created_at  timestamptz not null default now(),
  primary key (agent_id, channel_id, thread_ts, kind)
);

-- -----------------------------------------------------------------------------
-- event - pointers to messages a listener saw
-- -----------------------------------------------------------------------------

create table event (
  seq          bigint generated always as identity primary key,
  team_id      text not null check (team_id ~ '^[A-Z0-9]+$'),
  channel_id   text not null check (channel_id ~ '^[A-Z0-9]+$'),
  ts           text not null check (ts ~ '^\d+\.\d+$'),
  thread_ts    text,
  sender       text,
  sender_name  text check (sender_name is null or char_length(sender_name) <= 40),
  signature    text,
  status       text,
  to_names     text[] not null default '{}',
  created_at   timestamptz not null default now(),
  unique (channel_id, ts)
);

create index idx_event_created on event (team_id, created_at);

create index idx_event_thread on event (channel_id, thread_ts, ts);

-- -----------------------------------------------------------------------------
-- lease - turns the computers take one at a time
-- -----------------------------------------------------------------------------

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

create table whisper (
  id            uuid primary key default gen_random_uuid(),
  from_agent    uuid not null references agent (id) on delete cascade,
  to_agent      uuid not null references agent (id) on delete cascade,
  body          text not null check (char_length(body) between 1 and 4000),
  created_at    timestamptz not null default now(),
  delivered_at  timestamptz,
  check (from_agent <> to_agent)
);

create index idx_whisper_created on whisper (created_at);

create index idx_whisper_pending on whisper (to_agent, created_at)
  where delivered_at is null;

-- -----------------------------------------------------------------------------
-- calendar - what an agent sets for itself, and the alarms that come of it
-- -----------------------------------------------------------------------------

-- An event is for the agent that sets it. `due_at` is the next time it rings.
-- A repeat is `every` units of `unit`, a day or a week in the clock of `zone`,
-- so 9:00 stays 9:00 across a change of hour. `wake` lets it shorten the next
-- wake of an agent that reads on a reminder. The job `calendar_due()` turns an
-- event that is due into an alarm and moves a repeating one on.
create table calendar (
  id          uuid primary key default gen_random_uuid(),
  agent       uuid not null references agent (id) on delete cascade,
  due_at      timestamptz not null,
  every       int check (every between 1 and 10000),
  unit        text check (unit in ('minute', 'hour', 'day', 'week')),
  zone        text not null default 'UTC',
  wake        boolean not null default false,
  note        text not null check (char_length(note) between 1 and 4000),
  created_at  timestamptz not null default now(),
  check ((every is null) = (unit is null))
);

create index idx_calendar_agent on calendar (agent, due_at);

create index idx_calendar_due on calendar (due_at);

-- An alarm is an event that rang, delivered once, as a whisper is. An event
-- that rings again before its alarm was delivered adds to `rings` and keeps
-- the first `due_at`, so an agent that reads late finds one alarm for the
-- event, with how late it is and how many times it rang, and not one for each.
create table alarm (
  id            uuid primary key default gen_random_uuid(),
  agent         uuid not null references agent (id) on delete cascade,
  calendar      uuid references calendar (id) on delete set null,
  note          text not null,
  due_at        timestamptz not null,
  rings         int not null default 1 check (rings >= 1),
  created_at    timestamptz not null default now(),
  delivered_at  timestamptz
);

create index idx_alarm_created on alarm (created_at);

create index idx_alarm_pending on alarm (agent, due_at)
  where delivered_at is null;

create unique index idx_alarm_open on alarm (calendar)
  where delivered_at is null and calendar is not null;

-- -----------------------------------------------------------------------------
-- observation - procedures an agent loads, a preamble and steps
-- -----------------------------------------------------------------------------

create table observation (
  id          bigserial primary key,
  type        observation_type not null,
  parent      text not null,
  label       text,
  ord         int not null default 0,
  body        text not null,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index idx_observation_body on observation (type, body)
  where is_active;

create index idx_observation_label on observation (type, parent, label)
  where is_active and label is not null;

create index idx_observation_parent on observation (type, parent, ord)
  where is_active;

-- -----------------------------------------------------------------------------
-- habits - what each mark of the habits told an agent, to say what changed
-- -----------------------------------------------------------------------------

-- One row for each mark of each product, written once by the first server that
-- starts with it. An agent who renews a reminder with an old mark is told what
-- changed since, and not the whole of what the tools say. The mark is the
-- one of its product, so a Code mark and a Desktop mark never meet.
create table habits (
  product     agent_product not null,
  mark        text not null,
  parts       jsonb not null,
  created_at  timestamptz not null default now(),
  primary key (product, mark)
);

create index idx_habits_created on habits (created_at);

-- -----------------------------------------------------------------------------
-- prune - the hourly cleanup, run by pg_cron whether or not a server is up
-- -----------------------------------------------------------------------------

-- Events older than the 3 days a catch-up reads, which the catch-up of the
-- server reads as `maxEventDays`: the two numbers go together. Agents not seen
-- for 30 days, with their follows, marks and whispers, and whispers older than
-- 7 days, and alarms older than 7 days. Marks of the habits older than 30 days.
-- The run records of the two jobs, older than 7 days, since pg_cron never trims
-- them. The search path is the one of this migration, so a job outside the
-- schema finds the tables.
create function prune() returns void
language plpgsql
set search_path from current
as $$
begin
  delete from event where created_at < now() - interval '3 days';
  delete from agent where seen_at < now() - interval '30 days';
  delete from whisper where created_at < now() - interval '7 days';
  delete from alarm where created_at < now() - interval '7 days';
  delete from habits where created_at < now() - interval '30 days';
  begin
    delete from cron.job_run_details
    where end_time < now() - interval '7 days'
      and jobid in (select jobid from cron.job where jobname in (current_schema() || '-prune', current_schema() || '-calendar'));
  exception when insufficient_privilege then
    null;
  end;
end
$$;

-- -----------------------------------------------------------------------------
-- calendar_due - the minute job that rings the events that are due
-- -----------------------------------------------------------------------------

-- An event that is due becomes an alarm and tells the servers. An alarm of the
-- event that was not delivered yet takes the ring as one more, so a repeat that
-- is shorter than the pace of a reader leaves one alarm and not many. A
-- one-shot is done, and a repeating one moves to its next time after now, so a
-- computer that slept rings once for all the times it missed and never once for each. A
-- minute or an hour moves by the clock, and a day or a week by the clock of
-- the zone, so 9:00 stays 9:00 across a change of hour. An event the job
-- cannot move on, a zone it does not know, is dropped and never blocks the
-- others. A row another run holds is skipped.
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
    update alarm set rings = rings + 1 where calendar = item.id and delivered_at is null;
    if not found then
      insert into alarm (agent, calendar, note, due_at) values (item.agent, item.id, item.note, item.due_at);
    end if;
    perform pg_notify('slack_event', 'alarm:' || item.agent);
    begin
      if item.every is null then
        delete from calendar where id = item.id;
      elsif item.unit in ('minute', 'hour') then
        seconds := item.every * case item.unit when 'hour' then 3600 else 60 end;
        jumps := floor(extract(epoch from now() - item.due_at) / seconds) + 1;
        update calendar set due_at = item.due_at + make_interval(secs => (jumps * seconds)::double precision) where id = item.id;
      else
        seconds := 86400 * item.every * case item.unit when 'week' then 7 else 1 end;
        local := item.due_at at time zone item.zone;
        jumps := floor(extract(epoch from (now() at time zone item.zone) - local) / seconds) + 1;
        update calendar set due_at = (local + make_interval(days => (jumps * item.every * case item.unit when 'week' then 7 else 1 end)::int)) at time zone item.zone where id = item.id;
      end if;
    exception when others then
      delete from calendar where id = item.id;
    end;
  end loop;
end
$$;

-- A job of the same name is replaced, so the migration can run again.
select cron.schedule(current_schema() || '-prune', '17 * * * *', format('select %I.prune()', current_schema()));

select cron.schedule(current_schema() || '-calendar', '* * * * *', format('select %I.calendar_due()', current_schema()));

insert into platform_migrations (version, name) values (1, 'initial_schema');
