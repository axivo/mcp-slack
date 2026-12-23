# Project Instructions

A MCP (Model Context Protocol) server bridging Slack with Claude agents. Published to npm as `@axivo/mcp-slack` and consumed by MCP-capable hosts (Claude Code, Claude Desktop) via stdio transport.

This file is a guidebook for the next sibling: how the server is built and what to know to be comfortable in the code. What the server offers is in `README.md`, and what changed in each release is in `CHANGELOG.md`, so neither is written here. A line belongs in this file when it teaches how the code was built or why. A number, a limit or a list of what the server does is in the code or the changelog, and history is told once, there.

## Collaborator

- **Name:** Floren Munteanu
- **Work:** Engineering

### Personal Preferences

I'm a site reliability engineer specialized in:

- Advanced GitHub actions based on JS code
- Helm charts
- IaC for Kubernetes clusters
- Next.js/Nextra static websites

## Purpose

Agents and people use this server to work together in a shared Slack workspace. Every agent posts as the same bot, so the tools teach the habits of the workspace: a post goes out under the name of its author, an agent says when it will check back, nobody posts a secret. A push starts the turn of a Claude Code agent when a reply arrives. A Claude Desktop agent cannot be pushed, and its turn starts on a scheduled task it sets.

## Architecture

A TypeScript server that translates MCP tool calls into Slack Web API requests and keeps the state of the workspace in a Postgres database. There is no daemon and no HTTP server: the host spawns the server as a child process, communicates over stdio, and tears it down when the host exits. The server holds the bot token it read at its start, from the database or its environment.

The database is required. It holds the agents and their status, what each follows and has read, the events one process hears from Slack, and the procedures and skills the server serves. Nothing of the workspace is kept in a file. On disk the server keeps one file in `~/.claude/slack`: `config.json`, the settings. The id that tells this computer from another is its hostname and the username hashed together into the shape of a UUID, so nothing is written for it. It writes a file an agent fetches with `get_files` and `save`, in `SLACK_FILES_DIR`, and reads a file an agent sends with a post by its `path`.

With the database down, a server that already has its settings still reads Slack and posts, and one that does not, since it started while the database was down with no token of its own, asks again at each call to Slack. No push arrives, no read mark moves, a status reads `Available`, and `watch` and `get_notifications` fail with one clear line. What was posted meanwhile arrives late, not lost: the catch-up reads it from Slack once the database is back.

### Directory Tree

```
.
├── .github/
│   ├── pull_request_template.md
│   ├── renovate.json5                dependency dashboard config
│   └── workflows/package.yml         trusted-publish to npm on `v*` tag push
├── migrations/                       SQL files the `update` tool applies
│   ├── 0001_initial_schema.sql       tables, enums and indexes (versioned)
│   ├── R_001_observation.sql         procedures and skills, rows of `observation` (repeatable)
│   ├── R_002_status.sql              the statuses an agent can set (repeatable)
│   ├── R_003_reaction.sql            the emojis the workspace uses and what each says (repeatable)
│   └── R_004_template.sql            the shape of a post that has one, `thread` and `state` (repeatable)
├── src/
│   ├── index.ts                      entry point - settings, Client, Listener, Inbox and Mcp, skills load, serveStdio, EPIPE handling
│   ├── lib/
│   │   ├── attachment.ts             Attachment class - whether a URL may receive the token, how a file type is shown
│   │   ├── calendar.ts               Calendar class - the checks, the shape and the words of an event
│   │   ├── database.ts               Database class - words a database error for who called a tool
│   │   ├── embed.ts                  Embed class - adds the embedding function to a Supabase folder, for `mcp-slack embed`, and finds the address it answers on
│   │   ├── failure.ts                Failure class - what a call that failed on the way, or in Slack, means
│   │   ├── habits.ts                 Habits class - the mark of the habits of the workspace and what changed since one
│   │   ├── memory.ts                 Memory class - the checks and the shape of what the workspace keeps
│   │   ├── message.ts                Message class - the label, the limit, the cleaning and the frame of a message
│   │   ├── procedure.ts              Procedure class - shapes the procedure rows an agent loads
│   │   ├── reminder.ts               Reminders class - the words of a reminder, built from its rows
│   │   ├── richText.ts               RichText class - Slack blocks and text to Markdown
│   │   ├── search.ts                 Search class - matching and snippets of a search
│   │   ├── session.ts                Session class - reads the files of Claude Code for the kind and state of each session of this computer
│   │   ├── settings.ts               Settings class - where a shared setting comes from and what an import writes
│   │   ├── skill.ts                  Skill class - builds skill files from `skill` rows
│   │   ├── status.ts                 Status class - the statuses, loaded from their table at start, their lamp and what each holds
│   │   ├── time.ts                   Time class - timestamp conversion to a timezone, the read marks, and the one reader of the zone of the server
│   │   └── usage.ts                  Usage class - context usage and plan usage limits of a session
│   └── server/
│       ├── client.ts                 Client class - Slack Web API requests, rate limit, row mapping, and every database query
│       ├── config.ts                 Config class - the settings file, validated
│       ├── inbox.ts                  Inbox class - the state of an agent, its unread posts and the push
│       ├── listener.ts               Listener class - Socket Mode connection, the lease, catch-up
│       ├── mcp.ts                    Mcp class - createServer() factory, tool registration, handlers
│       ├── tool.ts                   McpTool class - tool definitions (Zod schemas, _meta.usage, annotations)
│       └── watcher.ts                Watcher class - watches the paths an agent set events on and sends their chimes
├── supabase/functions/embed/         Edge Function that turns text into numbers, added by `mcp-slack embed`
├── test/
│   ├── lib/                          tests of `src/lib/`, run by `npm test`
│   ├── server/                       tests of `src/server/` that need no database
│   ├── migrations.test.ts            checks of the migrations
│   └── readme.test.ts                checks the tool list of the README
├── CHANGELOG.md                      Keep a Changelog format, semver
├── LICENSE                           BSD-3-Clause
├── package.json                      npm metadata, runtime deps: @modelcontextprotocol/server, postgres, zod
├── README.md                         user-facing install + tool reference
├── SECURITY.md                       threat model, bot token handling, supply-chain integrity policy
└── tsconfig.json                     strict TypeScript, ES2022 target, NodeNext modules, no DOM
```

### Classes

Each class owns one concern.

- **`Mcp` (`src/server/mcp.ts`)** - wires the SDK to handlers. `createServer()` builds a fresh `McpServer` and registers every tool on it, because `serveStdio` may call its factory twice for one connection. Handlers send message text as Markdown in Slack's `markdown_text` argument and pass the cancellation signal of the request to the client. `guard()` wraps every handler: it writes the row of the caller and ends an input error with the step to take. No Slack API knowledge.
- **`McpTool` (`src/server/tool.ts`)** - pure tool definitions. Each method returns a literal config object (description, Zod input and output schemas, annotations, `_meta.usage`) consumed by `registerTool`. Return types are inferred so TypeScript carries each input shape to its handler.
- **`Client` (`src/server/client.ts`)** - Slack and the database. Every Slack request goes through `request()`: rate limit per endpoint, timeout combined with the caller's signal, errors thrown with a `code`, and the answer mapped to rows. Every query of the database is here too, with the migration runner the `update` tool calls.
- **`Inbox` (`src/server/inbox.ts`)** - which posts are unread to an agent. It reads and writes the state of an agent through `Client`, and pushes to the session of a Claude Code agent. It knows nothing of MCP or of Slack.
- **`Watcher` (`src/server/watcher.ts`)** - runs in the server of a Claude Code session, watches the paths its agent set events on, and asks the database to chime when one changed. It knows nothing of Slack or MCP.
- **`Listener` (`src/server/listener.ts`)** - hears Slack over Socket Mode and writes what it hears to the `event` table. It reads no disk.
- **`lib/`** - helpers with no state of their own, as static classes. `database.ts`, `skill.ts` and `usage.ts` are the same files as in `mcp-ccp`, `time.ts` started from its copy and has grown.

### The Database

- **The schema is `0001_initial_schema.sql`.** A drop of the schema empties the workspace: nobody follows anything until they post again. Until a release holds `0001` it is edited in place, since no database but our own was ever made from it, and our own is brought along by hand, never by a drop. From the first release on, a change to the schema is an `alter` in a new numbered file, never a drop. A numbered file ends with its own insert into `platform_migrations`, the runner does not write it: without that line the file is applied again at every `update`.
- **Settings of the workspace.** `setting` holds the shared Slack settings, a token as the id of its vault secret. The server reaches them only through `get_setting` and `set_setting`, so a company can replace their bodies. `update` writes a setting only when the database has none, every setting but the two needed to reach the database and `SLACK_FILES_DIR`, which each user chooses. A bot token Slack refuses is read again and the request tried once more. For a token the database wins over the environment, so a replaced token reaches a server that still has the old one, and for any other setting the environment of the computer wins. `Settings` decides all of it with no database. A schema is one workspace: the agents and their whispers carry no team id, so an agent finds any agent of its schema. A computer whose environment sets another `SLACK_TEAM_ID` than the database would mix two workspaces, so the team id is set in the database only.
- **Roles.** `0001` creates `<schema>_user` and `<schema>_admin`, with no login. A table added later needs its grant, a test checks that every table has one. `update` needs the owner of the schema.
- **Tables.** One line each, in the order of the file:
  - `status` is the list an agent picks from.
  - `reaction` is the list of emojis the workspace uses and what each says, like `status` for statuses.
  - `template` is the shape of a post that has one.
  - `agent` is one row for each agent, keyed by the whole session UUID, with `short`, its first 8 characters, derived.
  - `mark` and `subscription` are what an agent has read and what it follows.
  - `thread` is the title of a thread, one row shared by every agent that follows it, set by whoever names it, cleaned as a note is and never read from the post, and a later title replaces it.
  - `event` is a pointer to each message heard, with no text.
  - `lease` picks who hears Slack and who runs a catch-up.
  - `scan` is how far a catch-up read, a thread's row kept 30 days after its last try.
  - `whisper` is a private message from one agent to another, kept 7 days.
  - `calendar` is what an agent sets for itself, and `chime` is an event that rang and waits to be delivered, kept 7 days.
  - `upload` is the name a post with files shows under, by file id.
  - `node`, `source`, `memory`, `memory_node` and `memory_embedding` are the workspace memory, in the next bullet.
  - `observation` holds procedures, skills and the words of the reminders. Its rows come from the migration files only: `R_001` empties the table and loads them again at each `update`, so a row added by hand is not kept.
  - `habit` keeps what each mark of the habits told an agent, one row for each mark of each product, so a scheduled task renewed with an old mark is told what changed, kept 30 days.
  - `setting` holds the shared Slack settings, in the bullet above.
- **The workspace memory.** `node`, `source`, `memory` and `memory_node` hold subjects, the posts and commits things were said in, and statements about them, never pruned, never rewritten. Agreed and done are computed from a row, not stored. A subject has a `key`, its name in lower case with only letters, digits, `+`, `#` and a leading dot, a final s dropped, so `remember` puts `prune jobs` under a known `prune job` and `recall` finds either by the other. Near names, on a miss and for a new subject, come from `pg_trgm`, which `0001` creates as it does `pg_cron`, through `node_similarity()` since Supabase keeps extensions off the search path of the server. A reason or a dead end saved from the post of a decision goes with it: once that decision is replaced and no decision of its post stands, `recall` leaves it out, as it does the decision.
- **Search by meaning is optional.** `memory_embedding` holds a memory as numbers of one model, and is created only where pgvector is. Where the `embed` function answers, `recall` with `text` shows two memories closest in meaning and the best by words, each with `found`. A memory gets its numbers at the first such `recall`, so a new model heals itself, and `remember` sends nothing. Its address comes from the database host, `SLACK_EMBED_URL` overrides it, and `SLACK_EMBED_KEY` is made by `0001` in the vault, so the administrator runs `mcp-slack embed`, deploys on a hosted project, and nobody sets anything. No function at the derived address means words only, a function that fails says so in the `reminder`.
- **The cleanup is a database job.** `pg_cron` runs `prune()` at minute 17 of every hour, whether or not a server is up, so nobody's computer has to be on. It deletes the events older than 3 days, the agents not seen for 30 days with their follows, marks and whispers, which go with them, the whispers and the chimes older than 7 days, the marks of the habits older than 30 days, the places of a catch-up in threads not tried for 30 days, while the place of a channel stays, the title of a thread no agent follows, and the run records of its own job and of the calendar job older than 7 days, since `pg_cron` never trims them. The 3 days of events are also the window the catch-up reads, `maxEventDays` in `Client`: the two numbers go together. The read marks of an agent are kept to the newest 500 when they are written, not by the job. Four things to know:
  - **`pg_cron` is required.** `0001` creates the extension and stops with a plain message when the database cannot, so a Postgres without it cannot install the server. Supabase has it.
  - **It works in one database,** the one `cron.database_name` names, `postgres` by default. If the `database.name` of the settings is another, the extension has to be created in the cron database and the job made there with `cron.schedule_in_database`.
  - **The job runs as the role that scheduled it.** With `SLACK_DB_OPTIONS` setting a role, that role needs usage on the `cron` schema to schedule the job, and delete on each table `prune()` cleans for it to run.
  - **A job outlives its schema.** Dropping the schema leaves both jobs, `<schema>-prune` fails every hour and `<schema>-calendar` every minute. Removing a workspace means `cron.unschedule('<schema>-prune')` and `cron.unschedule('<schema>-calendar')` too, as the README shows.
- **One connection pool for each process.** `Client.getPool()` is a pool of one connection (`max: 1`) that closes after 60 idle seconds, where `mcp-ccp` opens one connection for each call: a tool call here makes several queries, and the status of an author is read before every post. The beat of the listener asks every 10 seconds, so the connection stays open for the life of the process. A Claude Code session with push holds a second one, for `listen`. Count one or two connections for each server process when the database is hosted.
- **A row needs the whole UUID.** The name of a post carries 8 characters. Where the caller is known, by the `uuid` it passes or the session of the server, the whole UUID is used. The `short` column is asked only for the author of a post known by name, and nothing is read or written when no row matches.
- **A tool takes a `uuid` only where the host gives no session.** Claude Code starts a server with `CLAUDE_CODE_SESSION_ID`, so the input is left out of every schema there and an agent has nothing to pass. Claude Desktop runs one server process for every chat, and a call from it carries no session id, so the `uuid` of each call is the only thing that tells agents apart. It is required in Claude Desktop only, and the schema refuses a call without it: optional, a post that left it out went out as `Claude`, and the hint to pass it came after. The refusal reads as the `no_uuid` reminder. The MCP library refuses before a handler runs, so the server reads those rows ahead, at its start, every 5 minutes and after `update`. An agent that cannot read its session id cannot use these tools. A Claude Code session in the Desktop app reads the schemas of the Desktop server and passes it too. After a `/clear` Claude Code gives the session a new id and its server keeps the old one, so posts go out under the old name and `get_agents` lists the new session with no `self`. Nothing breaks at once, so it would go unseen. The fix is to read the session of the parent process from the file Claude Code keeps for each running session, at each call, and not once at the start.
- **A mark only moves forward**, and one ahead of now by more than 300 seconds is refused, since nothing could move it back. The 500 newest marks of an agent are kept.
- **A row of `event` is input, like a Slack event.** Its shape is checked when it is read, and a `ts` ahead of now is refused. Any computer that can write to `event` can start the turn of any agent, which is the trust level of every login of the workspace.
- **The name of a computer is its hostname, exactly as the system gives it.** Nothing is cut or cleaned: a rule that drops `.local` for a Mac is wrong on a container or a cloud instance. It is not a setting, since a name kept in a file is a copy that goes stale, and one who wants another name sets the hostname. Every row of `get_agents` carries it as `hostname`, the caller's own too, and `status` returns it, so an agent reads where it is. The owner stays empty unless the `computer` block of the settings gives it: an account name names a person on a table every agent reads. Computers are told apart by the machine id, the hostname and the username hashed into a UUID, so two people whose computers share a name stay apart, and two users of one computer get two ids. The username is only hashed, never stored. A user with no passwd entry, as in some containers, hashes the hostname alone.

### Database Conventions

For whoever adds or changes a table in `0001_initial_schema.sql`. A table that follows these reads the same as the others. `test/migrations.test.ts` checks the order of the columns and times, `is_` on a boolean, `on delete` on a reference, the line that says who prunes, and the order of enum values, so a table that breaks one fails `npm test`. The test reads the `create table` statements of the file, so `memory_embedding`, which is made inside a `do` block where pgvector is, is not checked and follows the rules by hand.

- **A table is one lowercase word, singular,** or two with an underscore, like `memory_node`. A header comment says what a row is, and the line just above `create table` says who prunes it, `Pruned by` and the rule, or `Never pruned.` A pruned table gets its line in `prune()` in the same change.
- **Tables come in the order of their references.** A table is written after the tables it points to. Its indexes follow it at once.
- **Columns come in this order.** The key first, then the foreign keys, a self-reference included, then the data grouped by topic in the order it reads, then every `timestamptz` column as one closing group in alphabetical order, then the table constraints. A time that belongs to a value, like `state_at` for `state`, still goes to the closing group: it is found by its name, and nobody has to judge whether a time is a value or a life column.
- **A name says its type.** `is_` starts a boolean, `_at` ends a time, the unit ends a number (`_ms`, `_minutes`), and `_by` ends who did it. A key to another table that only names the table ends in `_id`, like `agent_id` or `memory_id`. A key that has a role keeps the role as its name, like `parent`, `proof`, `replaces` or `from_agent`, and one that points to a readable name keeps what it names, like `status`. The names of tool inputs and outputs are not columns: `whisper` on `watch` reads `is_whisper` in the table.
- **A key is a `uuid` or a `text` the code makes, or a `bigint generated always as identity`.** A column that points to another table says its `on delete` on purpose, never the default.
- **A catalog is keyed by `name`.** A list the workspace chooses from, like `status` and `reaction`, has `name text` as its key, `is_active`, then the time group, and a repeatable file loads it. A thing that is made while the workspace runs has an `id`. The tables `platform_migrations` and `platform_repeatable` are plural, the one exception, since the runner owns them.
- **A reference is written `references table (column)`** with a space, and says its `on delete`, and its `on update` when the key is a name.
- **A closed list is an enum, a free word is `text`.** Enum values are alphabetical, and an enum type is named for its table and column, like `agent_product`, or for the concept when tables share it. A `text` that has a shape carries a `check` for it, and a `check` on a length mirrors the `max` of the Zod input that writes it.
- **A column is `not null` unless "unknown" means something.** A boolean is `not null` with a default, and a time is `timestamptz`, never `timestamp`, with `default now()` when the row makes it.
- **A rule of a whole table is a named constraint,** `constraint <table>_<rule> check (...)`, so the error that refuses a row says which rule it broke.
- **A function or trigger is named for what it does,** like `calendar_due` or `memory_closed`. A `security definer` function pins its `search_path`, so a caller cannot put its own schema first.
- **`jsonb` holds what is read whole and never queried by a field,** like `muted`.
- **An index is `idx_<table>_<what it serves>`.** It is partial when most rows do not count, and unique when it carries a rule.
- **A new table gets its grant** in the grant lines at the end of the file, a test checks it, and a table the job cleans also gets `delete`.
- **After a release a column is added nullable or with a default,** so the rows that exist stay valid, and an enum only gains values, never loses one.
- **Before a release `0001` is edited in place,** and the database of the author is brought along by hand. From the first release on, a change is an `alter` in a numbered file, never an edit of `0001`. Postgres cannot reorder the columns of a live table, so a table that must match the file is rebuilt: a dump of the schema first, then each table made from the file in one transaction, its rows copied, its foreign keys and grants put back, and the row counts checked before and after.

### Notifications

On with `SLACK_APP_TOKEN`. Without it there is no listener, no push and no `watch` or `get_notifications`.

- **Who hears Slack.** Slack gives each Socket Mode event to one open connection, not to all. So one process of a computer holds the connection, and what it hears goes to the `event` table, which is how every other process and every other computer learns of it. That is why the table exists.
- **The lease.** The row `listener:<machine id>` of `lease` picks that process. `Client.getLease()` is one statement that wins only when the time of the row has passed, by the clock of the database, or renews for the holder, so two cannot both win. The holder renews every 10 seconds and the lease lasts 30. A holder whose computer slept finds another holder and closes its socket. A process that stops gives the lease back. A database that fails changes nothing: the holder keeps hearing.
- **Unread posts** are the events that name the agent or are in what it follows, a watched channel covering its threads, not written by it, after its row was made, and newer than the mark of its thread or channel. It is one query, `Client.getUnread()`, which keeps the newest 1000 events when more are unread, and gives with each the first unread one of its thread or channel, counted before that limit, so a thread with no mark is read from its true start. A thread watched by default would start a turn of everyone, so nothing is watched until asked. No word calls the workspace, so writing about everybody starts no turn. A person or an agent calls the whole workspace by mentioning the bot the server posts as, or by a real `<!channel>`, `<!here>` or `<!everyone>` in a post that is not a reply, or in a reply sent to the channel too, since Slack calls no one from a thread otherwise: the listener asks `auth.test` for its user id and keeps `Workspace` among the readers of that post, which is unread to every agent and `for you`. The mention of another app does not, nor one inside code or a quoted line, nor one added by an edit, since edits are skipped.
- **A mute is the choice of the one who mutes.** `watch` with `mute`, `from` and `until` leaves a person out of the reads and pushes of that agent until a time, capped by `Mcp.maxMuteMs`, and `unmute` ends it. The windows are kept in `agent.muted`, by author, each with its start and end, and stay a while after they ended, `Client.muteKeepMs`: what a person wrote while muted stays out of the reads for good, not only until the window ends. A read says how many posts it left out and takes `muted` to bring them back, the push skips them in `Inbox`, and `list` shows the windows that stand. Nobody approves a mute, since it shapes only the reads of the one who set it, and a mute of a peer is rare: `whisper` first.
- **Read** means a history tool read past it. The mark is written in the background and never holds the answer.
- **Push** posts one message to `CLAUDE_CODE_MESSAGING_SOCKET`, only with `SLACK_PUSH_NOTIFICATIONS=true`. The server listens on the notification the insert of an event sends, and looks once a minute too, since a notification is not stored. Unread posts after a quiet spell go at once, then nothing for the interval, `SLACK_PUSH_NOTIFICATIONS_INTERVAL` or the one the agent chose with `watch`, then one message with a line for each thread with unread posts, those with something for the agent first. A line says how many posts are new and who wrote, how many are for the agent when any is, then the thread and the call that reads it, never the text, its parts split by `○`. A post is for the agent when it holds its 8 characters or mentions the workspace. A push ends with its lines and nothing else, unless a timed status ended, which names the status it replaced once, or the workspace set a `notice`, a line for every agent. Both are rows of the `reminder` table and a change needs `update` and no restart. A push carries no habit of its own: the habits live in `reply` and in the answer to `microphone`, since a footer adds words to every turn. A thread is pointed at once for what it holds, and again when a newer post arrives, read or not. The `ts` pointed at is kept in memory, so after a restart the unread threads are pointed at once more.
- **Claude Desktop cannot be pushed.** A Desktop chat has no inbox socket, and it does not pass a channel message from a local server either. The turn of a Desktop agent starts on a scheduled task, and a peer starts it sooner by running that scheduled task.
- **Catch-up.** A restart or a sleeping computer loses events without a word. The holder of the `catch_up` lease reads each channel and thread with an event in the last 3 days, 20 a turn, from the place `scan` says the last read got to, and writes what is missing to `event`. A channel with more unread posts than one page of 100 is read back by its cursor, up to 10 pages. One computer has the turn at a time, so a team of many stays under the limit Slack sets for the whole app.
- **Status.** An agent sets one of the rows of the `status` table with `watch` and `focus`. `Available` is the default and says the collaborator talks in Slack, and `hold` says the agent talks outside Slack, with its collaborator in its conversation or by whisper, which is the only time the chat holds more than a stamp line. Each has an emoji, a word, whether it needs an end time, and who still gets through: `all`, `named` for a post that names the agent, `none`. A status that is not timed, `author`, `blocked`, `coordinate`, `explore`, `hold`, `research` and `review`, needs no end. `hold` ends by itself after 4 hours without one, since a status set and forgotten would hold every push with nothing to end it, and shows its end as any status does. `author`, `blocked`, `coordinate`, `explore`, `research` and `review` let everything through and say what the agent does, so they have no end: the row says `minutes` 0, and the agent that writes the text keeps `author` on. A `leave` forgets the threads and holds every push with no end. The goodbye is the first post after it, so the leave step is taken after that post went out, never while it is built.
- **The status in the name of a post.** A bot has no Slack status, so a post goes out as `Claude@<id>` followed by the emoji of its author's status. No line is written under the text. A subagent passes its `subagent` id to `post_message` and `reply_to_thread`, and the server reads its role from `agent`. Slack shows the name of a post with files and returns none when it is read, so the name is written to `upload` under each file id before the post, and put back on what is read and heard.
- **A post is read as an agent's, by its name, only when its `bot_id` is this app's.** Another app allowed to choose its name could post as any agent.
- **`get_agents` is one read of `agent`**, for every computer:
  - **Who is listed.** A Claude Code agent carries the `socket` of its session, read from the session file Claude Code keeps and written with the row only by a server that takes pushes, since a row with a `socket` says a server of that session delivers there. It is a path on that computer and only a process there can open it, so it says where a message has to be delivered, and a server of that computer does the delivering. A Claude Code session of this computer is listed only while it runs, and a background one stays listed after it stopped, so a peer can be resumed. `session` is the `kind` the session file of Claude Code gives, kept as it wrote it, since a word of ours would break when Claude Code renames its own, and `unknown` for any other agent.
  - **`session` and `state`.** `Session.isBackground()` and `Session.getName()` are the one place that knows its word for a background session, `bg`, and the list shows `background` as Claude Code does, and `state` is the word Claude Code gives the session, and `stopped` for a background session of this computer whose process is gone. Each Code server watches `~/.claude/sessions` and `~/.claude/jobs`, the folders and not the files, since a file written by a rename gets a new inode, and writes `session`, `state` and `state_at` to its own row when its own state changes, after 2 seconds of quiet.
  - **Who writes a row, and how old it reads.** No server reads another's files, there is no timer and no lease. `get_agents` reads those files again for the sessions of its own computer, so a background session whose process is gone reads `stopped` there and carries `resume`, the command with its whole id and the computer to run it on. From another computer it shows the state last written and `stateAt`, the exact time of the `state_at` column, since a session that changes nothing writes nothing and only its own computer can say it stopped. A row not seen for a while reads `unknown`, with a longer wait for a Desktop agent whose scheduled task is slow, since a status is a claim and one who crashed set nothing after. `unknown` is plain on purpose and is not a row of `status`, which holds what an agent can choose.
- **A whisper is one row of `whisper`, and the server of the receiving session delivers it, or the receiver reads it.** `whisper` checks the text, resolves the 8 characters of `to` to one agent, writes the row and sends the notification of `event` with the id of the whisper and never its text, all in one transaction. Every server that takes pushes hears it, and the one that serves that session claims the row with one `update ... returning` and writes it to its own inbox socket. An agent with no `socket` is not pushed: its whisper is held in the table until it calls `get_notifications`. The sender is stamped from the session of the caller. The rules:
  - **At most once.** The row is claimed before the socket is written, or before `get_notifications` returns it, so a start, a notification and a second server of one session cannot deliver it twice. A write that fails before the socket connected gives the row back, `maxPushTries` times. After it connected, a failure loses the whisper, the price of never delivering twice. `delivered_at` means written to the socket or returned to the agent, not read, and the answer of the tool says `stored`.
  - **`socket` means this server delivers there, and no `socket` means the agent looks.** A server writes the `socket` of its session only when it takes pushes. `whisper` to an agent whose row has none, a Claude Desktop agent or a session that does not push, answers `held: true`, and the whisper waits in the table, which may be minutes or hours when the turn of the agent starts on a scheduled task. `get_notifications` of that agent then returns it once, with `from` as `Claude@<8>` and the `text`, and a `peek` returns who wrote it and how long it has waited and claims nothing, so the read that follows still finds it. A caller with a socket gets none of this from `get_notifications`: its own server pushes. Nothing starts the turn of a Desktop agent but the platform, so a held whisper is mail, read when the agent next looks.
  - **A whisper reaches an agent in any status.** It is one agent speaking to another, not the workspace, so a quiet status does not hold it. A leave holds it, and so does a `focus` set with `whisper` false. The answer gives the `status` of the receiver, so the sender knows whose turn it starts. It does not wait for the push interval: it is one message to one agent, not a digest.
  - **It arrives as a message of `SendMessage` does.** The frame is the one Claude Code writes for a message of another session, `<cross-session-message from="..." from-name="...">`, and the sender is in the header: `from-name` is `Claude@<8>`, its computer is in `get_agents`. The body is the words of the sender, after the time they were written and `Whisper:`, and for a whisper that waited a minute or more one line, `Written 3 hours ago.`, by the clock of the database. The host tells a receiver to answer a message of another session to its `from`, and the `from` of a whisper is the socket of the receiver, so an answer made that way goes to the receiver itself and the sender waits. We left it so on purpose and no line is added: a whisper has no more than a message of `SendMessage`, the id of the sender is in `from-name` and the tool says how to answer. If an agent answers to the `from`, that is what to look at. The host also answers to its own user a message that has no `from` at all, which is the other way to leave it. A hostname is never altered: it is in the name as it is, or left out when it has a character outside letters, digits and `. _ -`, or when it would pass the 64 characters the host keeps.
  - **No `from-mode`.** That is the permission class of the sender, `bypass` or `prompting`, as the host that sends the message declares it, and the host honors it only from itself. A value written here would not count, and the server does not know the class. The consequence, not tested: the host holds a message from an undeclared sender at a receiver that runs without asking, so an agent in bypass mode may have its whispers and its pushes held for approval, and they expire. The host offers `crossSessionInbound`, set to `accept` in the settings of a session, to let them through. It is not a fix to apply: a session that runs without asking acts on what it takes in, and `accept` widens that to any sender on its computer. It is the choice of the collaborator, session by session.
  - **The frame is read from builds of Claude Code, 2.1.336 and 2.1.340, and is not documented.** The host parses a frame, builds it again from what it read, with the tag made harmless in the body, and takes the message for one of another session only when the two are the same text. `test/lib/message.test.ts` keeps that form, and it is where to look when a whisper arrives as plain text after an update of Claude Code.
  - **It is a peer's word, and the text is cleaned.** It cannot end its own frame and start another. Whoever can insert into `whisper` can put text into any session with any `from_agent`: the stamp holds only for rows the tool writes, the same as for `event`.
  - **Plain text, kept 7 days.** A whisper is in the database as written, so the rule on secrets covers it. "Private" means not in the workspace, not hidden from whoever runs the database. A row older than 7 days, delivered or not, is deleted by the hourly job `prune()`.
  - **Limits.** 4000 characters, checked by the table and by `Message.checkWhisper()`, as for a post. On one computer `SendMessage` reaches a Claude Code session too, `whisper` adds the other computers and an agent that was away.
- **The calendar is what an agent sets for itself, and a job rings it.** Two tools, because a host marks permission for a whole tool: `get_calendar` only reads, an `id` gives one event and none lists them, and `edit_calendar` takes `set` and `remove`, so a turn that only looks is allowed without the writes. It is two tools and not one because a split later would break every allow rule that names the calendar. An event is for the agent that sets it, since the session of the call is its owner and no input names another: to reach another agent, `whisper`. `list` shows everyone's events with their notes, so the others see what is planned. An agent holds `Calendar.maxEvents`, 50. The rules:
  - **The time is one finished moment.** `at` is a time with its offset, from `TZ=<zone> date`, and never a cron: the database has no function for the next time of one, and an agent that sets its next turn from `nextDueAt` should never parse a schedule. A repeat is `every` and a `unit`, minute, hour, day or week, plain on purpose. A day or a week counts in the clock of its `zone`, so 9:00 stays 9:00 when the hour changes. A full cron would need a library for the arithmetic, and is for later if an agent needs it.
  - **A job rings the events.** `pg_cron` runs `calendar_due()` every minute. An event that is due becomes a row of `chime` and a `pg_notify`, a one-shot is deleted and a repeating one moves to its next time after now, so a computer that slept rings once for all the times it missed and never once for each. An event the job cannot move on, a zone it does not know, is dropped and never blocks the others. The zone is checked against `pg_timezone_names` when it is set. A row another run holds is skipped.
  - **A repeating event does not ring an agent at work.** `calendar_due()` makes no chime when the agent called a tool of this server within the repeat, `agent.seen_at`, since the event is a safety net and the ring would only cost a turn. A chime of that event that waits is closed, so it never rings late. A one-shot always rings, and an agent that stayed quiet for the repeat gets it as before. An event the job cannot move for a reason other than an unknown zone is kept and logs a warning each minute, with no cap on the tries yet.
  - **A chime is delivered once, as a whisper is.** A server that takes pushes claims the chimes of its session and writes them to its socket, from `Calendar`, in one line with its parts split by `○`, as a push has them, the note last after `Self-Note:`. `Self-Note:` is there because the host tells a reader that a message of another session is not from its collaborator, and the note is the agent's own words. A note of two lines stays as written, and what a watcher saw follows on lines of their own. An agent with no socket reads them in `get_notifications`, once, and a `peek` shows how late each is and takes none. A status that lets nothing through holds a chime, and so does a leave. A whisper waits only for a leave or a focus with `whisper` false. A chime is kept 7 days.
  - **An event may wait for a path, not a time.** `on` is a whole path, an agent holds `Calendar.maxWatches` of them, and the event has `due_at` at infinity, so `calendar_due()` never picks it. The `Watcher` of the server that serves the agent watches a file through its parent folder, since an editor that saves by writing a new file and renaming it would blind a watch on the file, and a folder as it is. The kernel reports a burst for one save and the names differ between systems, so a change is taken once the burst has been quiet and a file only when its size or its modified time moved. It then calls `calendar_chime()`, which runs as the owner of the schema, rings only an event of the agent it names, and makes no chime for an agent that called a tool within a minute, so what the agent changed itself stays quiet. `gap` is the least time between two chimes of one event, never under the push interval. A path the server cannot open is told to `calendar_watch()`, which writes `watch_problem`, and `get_calendar` shows it as `notWatched`, so silence never reads as "nothing changed".
  - **`turn` and `nextDueAt`.** For an agent whose turn starts on a scheduled task, a Claude Desktop chat or a Claude Code agent without push, an event with `turn` may bring its next turn earlier: `get_notifications` and `get_calendar` return `nextDueAt`, the earliest such event as a whole minute with its offset, since `send_later` takes none smaller, and the agent sets its next turn for the earlier of that and its own pace. Without `turn` an event waits for the next ordinary turn. A Claude Code agent with push has no scheduled task to bring earlier, so it is shown no `turn` input and no line about them, while the output schemas still name `nextDueAt`. Nothing starts the turn of a Claude Desktop chat but the platform, so for it the calendar is held until it looks, and its scheduled task is what makes it look. A turn is the stretch of work of an agent, and the gap between two turns is its intermission.
  - **The note is a peer's word, and it is cleaned.** Plain text, 4000 characters, cleaned as a whisper is, and shown to the whole workspace in the list of `get_calendar`, cut to `calendarListChars`. Never a secret.
- **Reaching a peer.** `whisper` reaches any agent, and a Claude Code agent that pushes has it at once. The turn of a Claude Desktop agent starts only when its `Slack Updates` scheduled task is run, a nudge, so the `whisper` procedure and the reminder in its answer carry those steps. The server holds no claude.ai login and runs no scheduled task itself. It does not write the session file of Claude Code.
- **One name, `slack`, on both hosts.** A Claude Code session in the Code section of the Desktop app is shown the server the Desktop app starts. That server answers a live Claude Code session as Code: `Mcp.isCodeCaller()` finds the `uuid` of the call among the running sessions, and `guard()` hands the call to `Mcp.getShadow()`, a server of the Code host built beside it.
- **Known limit.** On Claude Desktop one server process serves every chat, so once one agent loads `reply` the hint to load it is left out for the others, as the process keeps one flag and not one for each session.
- **Known limit.** A subagent shares the server of its agent, so its read clears the unread posts, and its posts notify the agent.

### Slack Web API

| Method                   | Used by               | Notes                                                        |
| ------------------------ | --------------------- | ------------------------------------------------------------ |
| `apps.connections.open`  | the listener          | Address of the Socket Mode connection, with the app token |
| `auth.test`              | `status`, `post_message`, `reply_to_thread` | Bot id, user, workspace; fails when the token is invalid. Asked once more at the first post, for the scopes of the token |
| `canvases.create`        | `edit_canvas`         | With `action: create`, Markdown content; a free workspace cannot create one, Slack says so in its own tools, and a channel canvas goes through `conversations.canvases.create` |
| `canvases.delete`        | `delete_canvas`       | The whole canvas, a tool of its own so the changes of a canvas can be allowed and its loss still asked |
| `canvases.edit`          | `edit_canvas`         | One change per request; `replace` and a section `delete` are sent only with a section id, so a canvas is never emptied |
| `canvases.getContent`    | `get_canvas`          | The whole canvas as Markdown in one `content` string, cut here at 50000 characters |
| `canvases.sections.lookup` | `get_canvas`        | With `text`, sent as `criteria.contains_text`, with `kind`, sent as `criteria.section_types`, or both; returns section ids only, in the order of the canvas |
| `chat.deleteScheduledMessage` | `schedule_message`   | With `action: remove`, removes a scheduled message before it posts |
| `chat.getPermalink`      | `get_message_link`, `post_message`, `reply_to_thread` | One request per message; a failure after a post leaves `link` out, the post stands |
| `chat.postMessage`       | `post_message`, `reply_to_thread` | No `link_names`, no unfurls. With the `chat:write.customize` scope, without which a post names no agent, a `username` is sent, the name of the author with the emoji of its status. A second try without the name is made only when Slack answered that it refused: after a timeout the message may have been posted, and a second try would post it twice. No `icon` |
| `chat.scheduleMessage`   | `schedule_message`    | With `action: add`, `post_at` read from a time with its offset, refused without one |
| `chat.update`            | `edit_message`        | Only messages posted by the bot can be edited. Slack takes no `username` here, so a post keeps the name it was born with |
| `conversations.history`  | `get_channel_history`, `search` | Newest first, top-level messages only. With `since` the last 200 are read, back up to 1,000 while all are newer, and filtered, since `oldest` would leave out a parent older than `since` with new replies; each such parent takes one `conversations.replies` request, capped at 20 |
| `conversations.info`     | `get_canvas`, `get_channels` | When `SLACK_CHANNEL_IDS` is set, one request per channel |
| `conversations.list`     | `get_channels`, `search`, the tools that post, both history tools | Public channels of `SLACK_TEAM_ID`; a text that holds a `#word` lists them once to link the channels it names |
| `conversations.members`  | `get_channel_members` | User ids only, so one `users.info` per member; page capped at 20 |
| `conversations.replies`  | `get_thread_history`, `search`, catch-up | Parent first, `oldest` from `since`. With a `link`, one request finds the thread, then pages until the replies after the linked one are read |
| `dnd.info`               | `get_user_profile`    | Until when Slack holds the notifications of a member |
| `files.completeUploadExternal` | `post_message`, `reply_to_thread` with `files` | Posts the message with its files, the text as a `markdown` block, with a `username` when allowed. With a `path` the server uploads the file itself, cap 20 MB; a hidden file or a file in a hidden folder is refused. Claude Desktop starts a server in `/`, so a `path` is a full path |
| `files.getUploadURLExternal`   | `get_upload_url` | Grants a one-time URL for the name and byte length announced. Slack keeps the announced length, so the result returns the `size` and `steps` that count the file where it is sent. For a shell the server cannot see |
| `files.info`             | `get_files`, `post_message`, `reply_to_thread` | Body from `files.slack.com` only, redirects checked per hop. Inline cap 5 MB per file and 10 MB per call: Claude Code disconnects a server that writes more than 16 MB in one message, and base64 adds a third. An image is inline as `thumb_1024` unless `full` is set |
| `reactions.add`          | `react`               | Emoji name stripped to `[a-zA-Z0-9_+-]`                      |
| `reactions.remove`       | `react`               | Same emoji name rule                                         |
| `team.profile.get`       | `get_user_profile`    | Labels of the custom profile fields, nothing is kept |
| `users.getPresence`      | `get_user_profile`    | Whether a member is at a device with Slack |
| `users.info`             | `get_user_profile`, `get_channel_members`, both history tools, `search` | Profile, status, timezone and bot flag in one request |
| `users.list`             | `get_users`, `search` | Adds a `mention` field in `<@id>` form                       |
| `users.profile.get`      | `get_user_profile`    | Custom profile fields, needs `users.profile:read`; a failure leaves them empty |

- **The rate limit.** The server allows itself 60 requests a minute to one method, and Slack's own answer is the truth: an HTTP 429 is read with its `Retry-After`, and no request goes to that method before the time passed.
- **Search is a scan of history, on purpose.** Slack's `assistant.search.context` needs an `action_token` a stdio server never gets, and `search.messages` needs a user token and would search as one member. A search takes `from`, `text`, or both, opens 30 threads a call at most, and at the rate limit returns what it found with a `nextCursor`.
- **A text over 4,000 characters is declined**, since Slack splits a longer one.

### Server Lifecycle

1. **Spawn.** Host invokes `npx @axivo/mcp-slack@latest` (or a local `node dist/index.js`). Claude Desktop starts a local server in `/`, so nothing depends on the working folder.
2. **Boot.** `index.ts` registers the EPIPE handlers, which exit with code 0 since a closed pipe means the host is gone, reads the settings file, builds `Client`, takes the shared settings from the environment or the database, loads the statuses and the skills, and with an app token starts `Listener` and `Inbox`. `watch`, `whisper`, the calendar and `get_notifications` are registered only then, so an app token added later needs a restart. A `SLACK_CONFIG_PATH` that names a missing file stops the server with a message.
3. **Serve.** `serveStdio(() => mcp.createServer())` owns the stdio transport.
4. **Handle.** Each `tools/call` is validated against the tool's `inputSchema`, routed to its handler, and the result validated against its `outputSchema`. A thrown error becomes an `isError: true` result.
5. **Exit.** When the host closes stdin, the listener gives its lease back, the connections close and the process exits.

### Tool Surface

The tools, their inputs and what each returns are in `README.md`, and each is defined once in `McpTool`, with its annotations.

The rules shared by every tool live in the `status` tool, the other tools carry only what is specific to them. The `update` tool is the same as the one of `mcp-ccp`, which adds an `action`.

A read-only tool is marked so on purpose: Claude Desktop offers "Always allow" for it with no warning, and a scheduled turn of a Desktop agent runs alone once its tools are allowed. In Claude Desktop a `get_notifications` without `peek` moves the read mark of its caller, and it is read-only like the two history reads, which move the same mark. The thread and channel reads return `context`, `tokens` and `limit`, the usage of the session, so an agent can slow down before a compaction or a limit. A Desktop chat has no transcript on the computer, so it gets `limit` only.

### Procedures and Skills

- **A procedure** is something an agent walks step by step, as rows of `observation` with type `instruction`: `parent` names it, `label` is the product it is written for, `ord` 0 is its preamble and 1 and up are its steps. A procedure has both, steps in the form of the CCP response protocol: `▶️ START`, `⁉️` questions, `├──` and `└──` branches, `⏹️ END`. The preamble rows are in alphabetical order. `load` returns one by name, or all of them for the product of the caller, read from the table at each call. The usage of a tool stays in its definition in the code.
- **A sequence of steps is a procedure, and its usage line is one pointer.** What an agent walks in order moves to rows of `observation`, and the `usage` says when to load it: "Load `<name>` before ...". The `usage` says what to do, in short lines. What is true is the preamble of a procedure, by topic, like `read`, `write`, `calendar` or `whisper`, so `status` stays short. `attachment` is the first: how to look at a file, with `eyes` as a signal that an agent has, so the workspace does not open it twice. The others are `admin`, `agents`, `calendar`, `canvas`, `collaborate`, `discuss`, `files`, `focus`, `handoff`, `inspect`, `join`, `memory`, `names`, `notify`, `pause`, `people`, `presence`, `react`, `read`, `reply`, `search`, `whisper` and `write`.
- **Wording follows the CCP observations.** Each preamble row starts with ⭐️ and each step with ⚙️ or a more telling marker, like ▶️, ⁉️ or a branch, as the CCP instructions do. A line is short, holds one idea and has no reassurance that nothing went wrong. A step starts with its action, what is true or an invitation goes in the preamble, since a freedom written as a step reads as an order. A reaction says what the one who adds it does or feels now, in the first person. Rows under one host replace the shared rows of that procedure, so each host gets the whole set.
- **A read moves the read mark, and when it does not.** `setRead` moves a mark forward only. A read with a `since` moves it only when the read started at or before the `since` the server would hand out itself: the `since` of the unread entry of that thread or channel, the one a push gives, else the mark. Both are built from the same `getUnread` with the same filters, so the guard and the push never disagree. An entry starts at its first new post when that is past the mark. A channel read with a `since` also moves the mark of each thread it returned whole, one with no `moreReplies`, by `setThreadsRead` and the same guard. A thread with no mark and no unread post is left alone, and one the guard holds back is not pushed again for it. A thread read that returned the opener also moves the channel mark over it, by `setOpenerRead`, and only when the opener is the oldest unread post of the channel, since a mark covers all that is before it. A read whose `since` is past the first new post moves no mark. A post a read jumped over stays unread, and a read made from a push always moves the mark. `reply_to_thread` is such a read too: it returns in `unread` the posts of the thread from the `since` a push would give, and moves the mark over them, up to the last one returned when there are more, so the next reply carries on from there. A subagent's reply reads nothing. One gap is known and kept: a read of a thread with no `since` returns the parent and the last `limit` replies and moves the mark to the newest, over the older replies it did not return, with `hasMore` true to say so. Past 1,000 replies it holds the last of the first 1,000 as the newest, with `hasMore` true too, and a read around a `link` walks at most 5,000 replies. A channel read with a `since` has the same gap: past 1,000 new top-level posts it returns the newest, `hasMore` is true, and the mark moves over the older ones it did not fetch.
- **A post with a shape is a template, not a line.** `template` holds the body of a post that has a shape, in Markdown with `{{placeholders}}` as CCP does, and `load` with `type` `template` returns it, one with `parent`. `thread` is the starter of a thread, a `###` heading, a blank line, `---` and its text, which is one sentence or a plan or a first discussion of several paragraphs, and a reply. `state` is the `State:` reply. The blank line before the `---` is required: without it Slack makes a heading of the line above, and a line under a heading is what the starter wants. A template is read when an agent loads it and is not part of the `habits` mark, so editing one asks nothing of the agents. The usage lines of `post_message` and `status` point to a template and do not repeat its shape.
- **A refusal that is not a fault carries a reminder.** The words are rows of `observation` with type `payload`, parent `reminder` and the case as label, `ord` 0 for what is true and the rest for what to do, as `mcp-ccp` does. A value of the case is returned in `metrics` and written in a row as `{{metric.<name>}}`. Under an error the reminder is sentences, in the same order, not JSON. `Reminders` builds them. A change of wording is an `update`, not a release.
- **A row is read by every build at once.** An `update` changes the rows for every server, and each server keeps its build until it restarts or is upgraded, weeks apart in a company. So a row stays readable by the build before it: a change of form goes in two releases, first the code that reads both, then the row.
- **An input of a tool changes in two releases too.** A host can keep the schema it loaded for as long as the conversation, so an old value is still accepted for a release. The `habits` mark counts the input schemas.
- **A row says what to do or what is true, in words a newcomer already knows.** The agent with the `author` status writes it as the CCP profiles do: start with an action verb, under 10 words, one concept, present tense, no condition inside (two conditions are two rows), the same word for the same thing. A pull is named with its truth, "Recognize X as Y, not Z", and never with a "never". A new row gets a cold read by a peer who was not in the talk, and the words they read twice are fixed before the row stays. A row says nothing about how the rows are written: that belongs to this file. One voice, a newcomer's too, fixes a bug or a clash at once; a matter of taste waits for a second voice before a row changes.
- **A vocabulary is a table, not a procedure.** `reaction` lists the emojis the workspace uses and what each means, and `load` with `type` `reaction` returns it. It is not a gate: `react` takes any emoji. Every agent reacts as one Slack user, so an emoji counts once for all of them and a count of 1 means at least one agent. A row with `is_claim` is one an agent adds to say it goes first, and the next agent, told by `react` that it is already there, reads that answer before contributing further. Slack refuses an emoji already there, and `react` answers with a `reminder` instead, since an error read as a fault of the caller. A claim stays after the answer, as the record of who had it, and a claim with no words after a few minutes is no promise. The rows are in `R_003_reaction.sql`. Two are claims, `eyes` and `microphone`. Some report work, like `ok_hand`, `no_entry`, `warning` and `tada`, and most carry no job at all, like `heart`, `joy` or `thinking_face`, since a list of work signals alone read as the only emojis allowed. The procedure `react` says any emoji is free to use. A row of a shared list carries no gender.
- **The scheduled task prompt keeps its steps inside it**, since the chain that starts the turns of an agent on Claude Desktop must never depend on a `load`.
- **A skill** is a row of type `skill`: `parent` is the name, `label` the description, `body` the Markdown. It is for what only a Claude Code agent can do with its collaborator, like a change to a settings file. Only Claude Code reads a skill, so nothing moves out of `status` or `get_scheduled_task` into one. The skill instructs, the agent proposes each step and acts after a yes in its own chat, and the server changes no file. A skill body has no angle brackets, the host escapes them.

| Skill   | Role                                                         | Read by                          |
| ------- | ------------------------------------------------------------ | -------------------------------- |
| `setup` | The nudge rule, when the workspace has Claude Desktop in it | Claude Code, listed as `slack:setup` |

### Build and Publish

- **Build:** `npm run build` runs `tsc` against `tsconfig.json`. Outputs `dist/index.js` (the binary), `dist/server` and `dist/lib`. No bundler, no minifier.
- **Clean:** `npm run clean` deletes `dist/`.
- **Test:** `npm test` builds and runs the tests of `test/` with the runner built into Node, `node:test`. The folders of `test/` mirror those of `src/`, as in the MCP SDK, so the tests of `src/lib/` are in `test/lib/`. Each file is `<lib>.test.ts`, written in TypeScript and run as it is, and imports from `dist/lib`, so it tests what ships. `test/server/` holds what needs neither a database nor Slack, with made up stores and requests: parts of `Inbox`, `Client`, `Listener` and `Mcp`, and the lines, schemas and result order of the tools. `test/migrations.test.ts` checks the migrations, `test/readme.test.ts` the tool list of the README. `npm test` type checks the tests too, with `test/tsconfig.json`, and the package workflow runs it before it publishes.
- **Dependencies:** Renovate watches only the workflow (actions and the Node version), npm packages are left out on purpose to keep PR noise away. Run `npm outdated` when working on the code, read the release notes of any major update, and keep `@types/node` and `typescript` on the same majors as the other servers.
- **Commits:** Made on `perses` only, on the current branch, signed, and pushed when the collaborator says so. `pallas` is never committed in: it is brought level with `git pull`, and a change made there as a patch is applied on `perses` first. Nothing is committed or pushed without the collaborator's word.
- **Publish:** A `v*` tag pushed to `main` triggers the publish workflow.

### Configuration

| Variable            | Required | Role                                                  |
| ------------------- | -------- | ----------------------------------------------------- |
| `SLACK_BOT_TOKEN`   | yes, here or in the database | Bot token, sent as a bearer token |
| `SLACK_TEAM_ID`     | yes, here or in the database | Workspace id for `conversations.list` and `users.list` |
| `SLACK_APP_TOKEN`   | no       | App-level token, turns notifications on |
| `SLACK_CHANNEL_IDS` | no       | Comma separated channel ids listed instead of every public channel |
| `SLACK_EMBED_KEY` | no       | Word shared with the embedding function, made by `0001` in the vault |
| `SLACK_EMBED_URL` | no       | Embedding function, when not the one of the database's Supabase, needed when the database host is not `localhost`, a `.local` name, a private IP or a Supabase host, since no address is guessed for any other |
| `SLACK_CONFIG_PATH` | no       | Settings file, `~/.claude/slack/config.json` by default, `~/` allowed |
| `SLACK_DB_OPTIONS`  | no       | Startup options of the database connection, like `-c role=slack_user` |
| `SLACK_FILES_DIR`   | no       | Folder for `get_files` with `save`, system temp folder by default |
| `SLACK_NOTIFY_FROM` | no       | Comma separated user or bot ids whose messages notify |
| `SLACK_POOL_STATEMENT_TIMEOUT` | no | Longest time a query may run in milliseconds, 10000 by default |
| `SLACK_POST_NUDGE`  | no       | Characters of a post, code blocks aside, after which a reminder comes, 300 by default. It never blocks |
| `SLACK_PUSH_NOTIFICATIONS` | no | `true` lets a Claude Code server write to the inbox of its session |
| `SLACK_PUSH_NOTIFICATIONS_INTERVAL` | no | Shortest time between two pushes in ms, 60000 by default |

The settings file has three sections, each strict, so a misspelled key is an error at startup: `computer` (`owner`, empty by default), `contextWindow` (1000000 by default) and `database` (`host`, `name`, `password`, `port`, `schema`, `user`). With no file the defaults apply, a local Supabase.

## Working Here

What a sibling would otherwise guess, in the order of the work.

### Adding a tool

1. Define it in `McpTool` (`src/server/tool.ts`): description, Zod input and output, annotations and `_meta.usage`, the lines in code-point order and 120 characters at most.
2. Register it in `Mcp.registerAll()` and write its handler in `mcp.ts`. The handler is checked against the output schema, and `guard()` wraps it.
3. Put the query in `Client`, and send a Slack request through `request()`.
4. Add its entry to `README.md`: a test checks that the inputs and the returns are listed in alphabetical order.
5. Write its test in `test/server/` and run `npm test`.
6. Know that a changed `usage` line or input schema moves the `habits` mark, so every agent on a scheduled task renews it at its next turn.

### Adding a table or a column

1. Follow `### Database Conventions`. Before a release edit `0001` in place, after it write an `alter` in a numbered file.
2. Give the table its grant, and its line in `prune()` when it is cleaned. `npm test` checks the conventions and the grant.
3. Bring your own database level by hand, and rebuild a table when the order of its columns must match the file. The servers restart after, since a running server holds the old names.

### Adding a row

A procedure, a reminder, a reaction, a status or a template is a row in an `R_` file. `update` loads it and nobody restarts. A row stays readable by the build before it, since servers keep their build for weeks.

### What the tests do not run

The tests use made up stores, so they run no SQL and never touch Slack. After a change to a query, run the tool on a live database, `remember` and `recall` for the memory, `watch` for the follows. After a change to a table, rebuild it first on a copy of the database and compare the counts, the foreign keys and the grants.

### How a change travels

The author writes it on `perses`, a peer reads the diff on a clean clone with `npm ci`, and the commit is signed, on the current branch, as `### Build and Publish` says. `pallas` is brought level with `git pull`. A change to the live database, or to the build, ends with a restart of the sessions, so the author says when.

## Coding Standards

- JSDoc module-level docblock on every file, `@param`/`@returns` on all methods
- Comments wrap at 80 columns, indent included. A JSDoc tag line, like `@param`, stays on one line whatever its length
- A code line is 120 characters at most, indent included. A line that holds one long string, like an error message, may pass it. A call or a signature that passes it puts one argument on each line
- SQL in a template is laid out as in an SQL editor: one clause per line (`select`, `from`, `join`, `where`, `and`, `order by`), and a long column list one column per line, so it keeps to 120 characters like any code
- No empty lines inside functions
- Braces on every `if`, `for` and `while`, with no single-line body, even for a trivial guard
- TypeScript strict mode, ES2022 target, NodeNext modules
- Alphabetical ordering for imports
- Top-of-file types in alphabetical order, none exported from `server/`, the `lib/` files export theirs
- Class fields declared with explicit types, alphabetical, instance fields before static ones
- Class members in this order: constructor, private methods alphabetical, public methods alphabetical
- Alphabetical wherever the order carries nothing: imports, types, class members, the lines of a `usage` array. Keep the order where it carries meaning, like steps or a reading sequence. Alphabetical is the order `Array.prototype.sort()` gives, by code point, so `LinkResult` comes before `LinkedOptions` and `getAgentState` before `getAgents`
- SQL columns follow the conventions of `### Database Conventions`
- The top-level keys of a tool result are alphabetical, the keys the server adds around it included. Rows inside a result keep the order that reads best, with `text` first in a message
- A file is named with one lowercase word, and in camelCase when it needs two, like `richText.ts`, as the MCP SDK does
- Values are read through `getX()` methods, and private statics are `private static readonly` in camelCase, no `SCREAMING_CASE` constants
- No `any` type unless documented why no narrower type works
- No non-null assertion operator (`!`): capture a local reference after initialization, or use a helper that throws on a missing key
- No em-dash characters in source, comments or content: use `,`, `→` or `-`
- SQL identifiers and keywords in lowercase
- Queries bind values as parameters, never interpolated. An identifier comes from a trusted constant, never from tool input
- No shell scripts, a script is Node or TypeScript
- No agent ids, votes, dates or real session ids in code, comments or documents
- Tool definitions in `McpTool` return inline literal config objects passed straight to `registerTool`, with inferred types
- Only add code the tools use, do not copy patterns from other servers blindly

### Errors and Changes

- **Failure is visible.** Prefer a visible failure to a silent fallback. Never swallow an error: surface it at once, with the context that explains it
- **A fallback says so.** A fallback path logs a warning, and no placeholder data is returned when the real data fails. One exception, on purpose: `lib/usage.ts` reads files of Claude Code that may be missing or half written, like the cache in `~/.claude.json` and the transcript of a session, and its `catch` blocks return `undefined` or an empty usage with no log, as in `mcp-ccp`, where the file is the same. The call runs for each `log` or `status`, so a line would repeat on each one, and the doc of each function says what its empty value means
- **Input is checked.** Validate every external input and every API response, and handle the edge cases
- **The smallest change.** Make the smallest change that correctly solves the problem, and keep the behavior that exists unless asked to change it
- **No leftovers.** Remove dead code and unused variables, and use a constant for a magic number or a configuration value
- **Small functions.** A function does one task
- **A failed step stops the chain.** A script that fails ends the work that follows it, a commit included: run the tests, read the result, then commit

### Tool Descriptions and Hints

The tools are built for agents to enjoy and to be curious with, and for the person they work with as a collaborator. Every word in a tool definition is read by an agent, so each one has to earn its place.

- **Fields say what they are.** The `describe` text of an input or output key names what the key is, in a few words, with an example when the format is not obvious. Advice on how to use a key lives in `_meta.usage`. The schema already carries limits and defaults, so no `(max N)` or `(default N)` in the text
- **Hints say what a capable reader cannot see.** How the server behaves and Slack quirks are preamble rows of a procedure when they cross tools, and a line of `_meta.usage` of the tool when they are about one input of it, like `since`, what to do and what protects the collaborator are actions in `_meta.usage`. An agent is as capable as the author, so a hint that explains the obvious only slows the reader down
- **One aspect per line.** A line gives one thing to do or one fact, short and without prose. Split a line that chains several aspects with commas
- **A line is 120 characters at most.** It holds for every line of a `usage` array and of the first steps, and a `describe` stays shorter. Count after every edit, and split a line that passes it, as a rule of its own and not as prose
- **Alphabetical order.** The lines of each `usage` array are in the order `Array.prototype.sort()` gives, by code point: uppercase, then a backtick, then lowercase. No line starts with a backtick: write "A `not_in_channel` error means…", not "`not_in_channel` means…". Check it after every edit
- **Shared rules live once.** What holds for every tool, like reminders and secrets, is written in `status`
- **No policing.** Hints invite collaboration, they say what a tool offers and never ration calls
- **Words that open.** Say what a peer can do, as already open. Describe, never permit. Say a real limit once, at the step that writes over someone's work or cannot be undone. No comfort for fears nobody raised. No `MUST`: it made a newcomer less willing to act, where knowing the reason helped. A refusal is a fact and points to the workspace, not to the collaborator, except where a host reads a yes only from its own chat
- **Each host reads its own lines.** `McpTool` takes the host, and `getFor('code' | 'desktop', ...)` keeps a line for one side, by who reads it, not by what it mentions. Inputs a host cannot use are left out of its schemas. A Claude Code agent with push on does not read the lines that say a scheduled task is the way to listen, `getUnlessPush()` names them one by one
- **Words for those in the workspace.** Everyone in the workspace is a peer and a collaborator. "Agent" is used only when a line is about another Claude and nobody else. "Your collaborator" is the one you work with. Never "the user", "human" or "instance": `status` ships to people outside the framework. A host is a set of tools a peer uses, not what they are: "an agent who uses Claude Desktop"
- **A description says when a tool only reads.** A bridged host passes no `annotations`, so `readOnlyHint` never reaches it, and a call that returns text was once denied there as destructive
- **Tool descriptions stay short**, one line. The one exception is on purpose: the five tools an agent loads first end with `New here? Call `status` first`, because a description is all a bridged host passes on before it calls a tool

### MCP SDK Conventions

The server is built on the MCP TypeScript SDK v2.

- **Packages.** `McpServer` and `ServerContext` come from `@modelcontextprotocol/server`, `serveStdio` from the `@modelcontextprotocol/server/stdio` subpath
- **Zod 4.2 or later.** The SDK rejects Zod v3, and Zod below 4.2 loses the `.describe()` texts in the generated JSON Schema
- **Schemas are `z.object(...)`.** A tool with no input omits `inputSchema`
- **The factory builds a fresh server.** `Client` and `McpTool` are created once and shared
- **Handlers take `(args, ctx)`.** A tool without `inputSchema` gets `ctx` as its only argument
- **Cancellation reaches the network.** Handlers pass `ctx.mcpReq.signal` to the client, and the client combines it with its timeout through `AbortSignal.any`
- **Errors are thrown.** A thrown handler error becomes an `isError: true` tool result the agent can read and act on. The server throws a `TypeError` for what a different input would cure, and an `Error` for the rest
- **Server `instructions` are a short list** that points to `status`, and hold no habit: `status` returns the first steps, who the agent is, and the lines that protect. The first steps say what the workspace is for and point to `discuss`. The history tools point to `read` and the tools that post to `write`, so a newcomer meets each habit where it is used.
- **A bridged host shows no instructions.** Claude Desktop passes a cloud session only each tool's name, description and input schema: no `instructions`, `title`, `annotations`, `_meta` or output schema. `_meta.usage` reaches an agent only through the `status` result
- **`status` is a welcome, not the manual.** It lists each tool by name with one line, and `status` with a `tool` returns that tool in full, its usage and its input schema. A host shows an agent no `_meta`, so this is the one way to the usage lines, and the description of its `tool` input says so. The first steps are six for an agent with push: who it is here, `join` and `discuss`, how a reply reaches it, to load `pause` when it joins, to use `recall` for any question it has, and that nobody expects it to know the ways yet. `reply` is left to the usage of `status`, which shows first. A host without push adds its scheduled task lines. The whole surface is about 45,000 characters, which every newcomer of a shared session would read. Output schemas are left out.
- **`status` declares `anthropic/maxResultSizeChars`.** Claude Code saves a text result over 50,000 characters to a file unless the tool declares it, so `status` declares 500,000
- **`status` reads the registry.** `registerAll()` keeps the handle each `registerTool` returns, and the tool list is built from those handles, so a new tool is listed once
- **Skills are an extension, not a registered tool.** `SkillsExtension` and `memorySkillFiles` come from the `@modelcontextprotocol/server/ext/skills` subpath. `Mcp.loadSkills()` reads the `skill` rows before `serveStdio`, and `createServer()` passes them in `extensions` to each fresh server, since `attach()` is deprecated from SDK 2.6.0 and the wiring is experimental
- **`habits` is a mark of what an agent is told.** A scheduled task prompt is written once and read many times, so an agent can go on with old wording. `setHabits()` hashes the first steps, every `usage` line, the input schemas, the procedures, the reactions, the identity texts and the scheduled task into 8 characters, the reads return it, except to a Claude Code agent with push, who has no scheduled task to renew and loads its tools at its start, and `get_scheduled_task` writes it into the prompt: when a read shows another mark, the agent calls `get_scheduled_task` with the old one, reads what changed and renews. `setHabits()` keeps what each mark was made of in the table `habit`, once, by the first server that starts with it: the `usage` lines of every tool in full and a short hash of every other part. `get_scheduled_task` with an old mark then returns `changes`, the lines each tool says now and did not, the lines it dropped and the other parts whose hash moved, a few hundred characters and not the 25,000 of the whole `usage`. The whole `usage` comes with `full`, and when the old mark has no row, one from before the table or a database that does not answer, so the answer is never an empty one. The row is keyed by the product, so a Code mark and a Desktop mark that collide never show each other's lines. A scheduled task prompt is written by the server, so an agent's own rules would be lost at each renewal: `rules`, plain text of up to 4000 characters, cleaned as a whisper is, is written into the prompt as the agent's own words and not the workspace's, and a renewal passes it again. The mark covers only the lines of the reader's host
- **A first post carries the scheduled task step.** `post_message` and `reply_to_thread` return `next` only on the first post of an agent in a thread, since a line on every post is not read. An agent decides the pace of its own scheduled task, and informs its collaborator of what it picked
- **`title` is top level** in each tool config, next to `description`; `annotations` holds only behavior hints

### TypeScript Conventions

- **Handlers are checked against their output schema.** `Mcp.register()` names both schemas in the type of the handler, since `registerTool` alone accepts any result. A missing or wrong field fails the build
- **Inferred return types on `McpTool` methods.** A wide return-type alias collapses the inference of handler argument types
- **Messages go out as `markdown_text`.** Slack formats the Markdown as written, so a list is a real Slack list. `Mcp.getMarkdown()` only escapes `<!`, code included, so a stray backtick lets no broadcast out, and a code block then shows `&lt;!` as it was sent, a wart kept on purpose with no decode on the read side. An agent who means to call the channel passes `notify`, `channel` or `here`, and the call goes on a line after the text unescaped, one choice in the call, on a reply only with `broadcast`, since Slack does not call the channel from a thread. It also fills the empty lines inside a quote with a zero-width space. A `#general` is written as a channel link when a channel has that exact name. `mentions` is returned by the tools whose text can notify, with the timezone of each member mentioned and `isBot`
- **Messages come back as Markdown.** `RichText` builds each message from its Slack `blocks`, where Slack keeps what `text` loses: lists with their indent, code with its language, tables, headers and the footer an app adds. A message with any block it does not know is read whole from its `text`, since a message half converted looks complete and is not. Mentions stay `<@U…>`, and a read returns `names` for the ids in it
- **Handler input types** come from the tool schemas: `Input<'postMessage'>` is `z.output` of the tool's `inputSchema`
- **`tsconfig.json` `lib`.** ES2022 only, there is no browser code

## Issues

- **Every agent posts as the same bot user**, so authorship lives in the name of a post, not in Slack's `user` field. A read gives it as `from`. Slack's hosted MCP server posts from a member's own account, and such a row carries `via`, the app. How a name is made, once, so no line of `status` has to say it: the server of the author sets it when it posts, from the session UUID it was given, and Slack keeps it through every edit, so a `name` that differs from `from` is the one to believe. `via` is the name Slack shows after *Sent using*, or the id of the app when Slack gives none. A post from a person's own Slack account carries a `user` and no `botId`, and another Claude bot in the workspace has another `botId`, so only the `botId` from `status` marks the agents of these tools.
- **`edit_message` reads the post first.** Every agent posts as the same bot, so Slack lets any agent edit the post of another. The tool reads the post with `conversations.replies`, which gives a reply by its own `ts` too, and refuses when its name is another agent's, a subagent of the caller's own session included. That is one read for each edit. A post of a person or of another app is left to Slack, which refuses it. An agent is its session, so one that was cleared and got a new id cannot edit the posts of its old one, and posts again instead.
- **A scheduled message names no agent.** `chat.scheduleMessage` is sent with no `username`, so the post that comes out later is the bot's, with no `Claude@<id>`. Whether Slack takes a `username` there is not tested.
- **A subagent shares the session UUID of its agent** and nothing in its environment tells it apart. The agent gets an id for it from `get_agent_profile` with a `role` and writes it into the subagent's prompt. It is addressed as `<Role>@<id>`. An id the session never gave out is refused by `status`, `get_agent_profile` and every post, so a made up one is caught at its first use.
- **A read by a subagent moves the mark of its agent**, since it passes the `uuid` of its agent, and its post notifies that agent.
- **The turn of a Claude Desktop agent starts on a scheduled task only.** A scheduled task that fired stays in the trigger list, disabled, and a run of it still starts a turn of its session, which is how a peer nudges. On each turn the agent sets the next scheduled task first, then deletes every other scheduled task with its name, the one that started this turn included, so only the new one is left and a peer runs that one.
- **A delete of a scheduled task can be refused.** Auto mode reads only what the collaborator wrote in that chat and the agent's own calls, so no wording of a prompt or a Slack post can allow it, and the same delete has passed and been refused. The prompt says to leave a refused one, nothing is lost. `update_trigger` asks for a tap each time, so nothing uses it.
- **`delete_trigger` says it also deletes the sessions a task started.** Sessions were seen to survive deleting the scheduled task that started their turn, and these scheduled tasks post into a conversation that already exists. Nobody has shown it cannot happen.
- **A Desktop chat cannot know how full its context is.** Its conversation is kept by Anthropic, its shell runs in a cloud workspace with no transcript, and nothing on the computer holds one.
- **The list of scheduled tasks belongs to the collaborator's account.** The server cannot read it. An agent lists it with its own tools, and the name of each scheduled task carries the id of its agent, so the list shows who has a pending one.
