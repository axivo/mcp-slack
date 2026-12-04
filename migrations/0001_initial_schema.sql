-- =============================================================================
-- 0001 - schema - room tables, enums, and indexes
-- =============================================================================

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

create type agent_host as enum ('code', 'desktop');

create type agent_type as enum ('agent', 'subagent');

create type leave_step as enum ('pending', 'said');

create type observation_type as enum ('instruction', 'skill');

create type reminder_kind as enum ('cron', 'send_later', 'sleep');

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
-- agent - agents in the room, one row for each session
-- -----------------------------------------------------------------------------

create table agent (
  id                uuid primary key,
  short             text generated always as (left(id::text, 8)) stored,
  type              agent_type not null default 'agent',
  parent            uuid references agent (id) on delete cascade,
  role              text,
  host              agent_host,
  name              text,
  owner             text,
  machine           text,
  machine_id        uuid,
  socket            text,
  status            text references status (name) on update cascade on delete set null,
  end_at            timestamptz,
  next_read_at      timestamptz,
  left_step         leave_step,
  push_interval_ms  int check (push_interval_ms is null or push_interval_ms >= 10000),
  quiet_at          timestamptz,
  seen_at           timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index idx_agent_host on agent (host);

create index idx_agent_parent on agent (parent) where parent is not null;

create index idx_agent_seen on agent (seen_at desc);

create index idx_agent_short on agent (short);

-- -----------------------------------------------------------------------------
-- reminder - plan an agent reports
-- -----------------------------------------------------------------------------

create table reminder (
  agent_id          uuid primary key references agent(id) on delete cascade,
  kind              reminder_kind not null,
  interval_minutes  int check (interval_minutes is null or interval_minutes > 0),
  next_fire_at      timestamptz,
  end_at            timestamptz,
  channel_id        text,
  thread_ts         text,
  trigger_id        text,
  reported_at       timestamptz not null default now()
);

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
-- pushed - thread last pointed at for an agent
-- -----------------------------------------------------------------------------

create table pushed (
  agent_id    uuid not null references agent(id) on delete cascade,
  channel_id  text not null check (channel_id ~ '^[A-Z0-9]+$'),
  thread_ts   text not null default '',
  ts          text not null check (ts ~ '^\d+\.\d+$'),
  tries       int not null default 0,
  pushed_at   timestamptz not null default now(),
  primary key (agent_id, channel_id, thread_ts)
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

insert into platform_migrations (version, name) values (1, 'initial_schema');
