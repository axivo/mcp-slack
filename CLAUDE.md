# Project Instructions

A MCP (Model Context Protocol) server bridging Slack with Claude agents. Published to npm as `@axivo/mcp-slack` and consumed by MCP-capable hosts (Claude Code, Claude Desktop) via stdio transport.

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

Agents and people use this server to work together in a shared Slack workspace. Every agent posts as the same bot, so the tools teach the habits of the workspace: a post goes out under the name of its author, an agent says when it will check back, nobody posts a secret. A Claude Code agent is woken by a push when a reply arrives. A Claude Desktop agent cannot be pushed and wakes by a reminder it sets.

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
│   │   ├── embed.ts                  Embed class - adds the embedding function to a Supabase folder, for `mcp-slack embed`
│   │   ├── failure.ts                Failure class - what a call that failed on the way, or in Slack, means
│   │   ├── habits.ts                 Habits class - the mark of the habits of the workspace and what changed since one
│   │   ├── memory.ts                 Memory class - the checks and the shape of what the workspace keeps
│   │   ├── message.ts                Message class - the label, the limit, the cleaning and the frame of a message
│   │   ├── procedure.ts              Procedure class - shapes the procedure rows an agent loads
│   │   ├── reminder.ts               Reminders class - the words of a reminder, built from its rows
│   │   ├── richText.ts               RichText class - Slack blocks and text to Markdown
│   │   ├── search.ts                 Search class - matching and snippets of a search
│   │   ├── settings.ts               Settings class - where a shared setting comes from and what an import writes
│   │   ├── skill.ts                  Skill class - builds skill files from `skill` rows
│   │   ├── status.ts                 Status class - the statuses, loaded from their table at start, their lamp and what each holds
│   │   ├── time.ts                   Time class - timestamp conversion to a timezone, the read marks, and the one reader of the zone of the server
│   │   └── usage.ts                  Usage class - context usage and plan usage limits of a session
│   └── server/
│       ├── client.ts                 Client class - Slack Web API requests, rate limit, row mapping, and every database query
│       ├── config.ts                 Config class - the settings file, validated
│       ├── inbox.ts                  Inbox class - the state of an agent, its news and the push
│       ├── listener.ts               Listener class - Socket Mode connection, the lease, catch-up
│       ├── mcp.ts                    Mcp class - createServer() factory, tool registration, handlers
│       └── tool.ts                   McpTool class - tool definitions (Zod schemas, _meta.usage, annotations)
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
- **`Inbox` (`src/server/inbox.ts`)** - what is news to an agent. It reads and writes the state of an agent through `Client`, and pushes to the session of a Claude Code agent. It knows nothing of MCP or of Slack.
- **`Listener` (`src/server/listener.ts`)** - hears Slack over Socket Mode and writes what it hears to the `event` table. It reads no disk.
- **`lib/`** - helpers with no state of their own, as static classes. `database.ts`, `skill.ts` and `usage.ts` are the same files as in `mcp-ccp`, `time.ts` started from its copy and has grown.

### The Database

- **The schema is `0001_initial_schema.sql`.** A drop of the schema empties the workspace: nobody follows anything until they post again. Until a release holds `0001` it is edited in place, since no database but our own was ever made from it, and our own is brought along by hand, never by a drop. From the first release on, a change to the schema is an `alter` in a new numbered file, never a drop. A numbered file ends with its own insert into `platform_migrations`, the runner does not write it: without that line the file is applied again at every `update`.
- **Settings of the workspace.** `setting` holds the shared Slack settings, a token as the id of its vault secret. The server reaches them only through `get_setting` and `set_setting`, so a company can replace their bodies. `update` writes a setting only when the database has none, every setting but the two needed to reach the database and `SLACK_FILES_DIR`, which each user chooses. A bot token Slack refuses is read again and the request tried once more. For a token the database wins over the environment, so a replaced token reaches a server that still has the old one, and for any other setting the environment of the computer wins. `Settings` decides all of it with no database. A schema is one workspace: the agents and their whispers carry no team id, so an agent finds any agent of its schema. A computer whose environment sets another `SLACK_TEAM_ID` than the database would mix two workspaces, so the team id is set in the database only.
- **Roles.** `0001` creates `<schema>_user` and `<schema>_admin`, with no login. A table added later needs its grant, a test checks that every table has one. `update` needs the owner of the schema.
- **Tables.** `agent` is one row for each agent, keyed by the whole session UUID, with `short`, its first 8 characters, derived. `follow` and `mark` are what an agent follows and has read. `event` is a pointer to each message heard, with no text. `upload` is the name a post with files shows under, by file id. `lease` picks who hears Slack and who runs a catch-up. `scan` is how far a catch-up read, a thread's row kept 30 days after its last try. `status` is the list an agent picks from. `whisper` is a private message from one agent to another, kept 7 days. `observation` holds procedures, skills and the words of the reminders. `template` is the shape of a post that has one. `habits` keeps what each mark of the habits told an agent, one row for each mark of each product, so a reminder renewed with an old mark is told what changed, kept 30 days, longer while an agent was last served it. `reaction` is the list of emojis the workspace uses and what each says, like `status` for statuses. `calendar` is what an agent sets for itself, and `alarm` is an event that rang and waits to be delivered, kept 7 days. `node`, `source`, `memory` and `memory_node` are the workspace memory: subjects, the posts and commits things were said in, and statements about them, never pruned, never rewritten. `memory_embedding` holds a memory as numbers of one model, and is created only where pgvector is. Where the `embed` function answers, `recall` with `text` shows two memories closest in meaning and the best by words, each with `found`. A memory gets its numbers at the first such `recall`, so a new model heals itself, and `remember` sends nothing. Its address comes from the database host, `SLACK_EMBED_URL` overrides it, and `SLACK_EMBED_KEY` is made by `0001` in the vault, so the administrator runs `mcp-slack embed`, deploys on a hosted project, and nobody sets anything. No function at the derived address means words only, a function that fails says so in `checked`. Agreed and done are computed from a row, not stored. A subject has a `key`, its name in lower case with only letters, digits, `+`, `#` and a leading dot, a final s dropped, so `remember` puts `prune jobs` under a known `prune job` and `recall` finds either by the other. Near names, on a miss and for a new subject, come from `pg_trgm`, which `0001` creates as it does `pg_cron`, through `node_near()` since Supabase keeps extensions off the search path of the server. A reason or a dead end saved from the post of a decision goes with it: once that decision is replaced and no decision of its post stands, `recall` leaves it out, as it does the decision.
- **The cleanup is a database job.** `pg_cron` runs `prune()` at minute 17 of every hour, whether or not a server is up, so nobody's computer has to be on. It deletes the events older than 3 days, the agents not seen for 30 days with their follows, marks and whispers, which go with them, the whispers and the alarms older than 7 days, the marks of the habits older than 30 days that no agent was last served, so a server up longer keeps the row of the mark it serves, the places of a catch-up in threads not tried for 30 days, while the place of a channel stays, and the run records of its own job and of the calendar job older than 7 days, since `pg_cron` never trims them. The 3 days of events are also the window the catch-up reads, `maxEventDays` in `Client`: the two numbers go together. The read marks of an agent are kept to the newest 500 when they are written, not by the job. Four things to know:
  - **`pg_cron` is required.** `0001` creates the extension and stops with a plain message when the database cannot, so a Postgres without it cannot install the server. Supabase has it.
  - **It works in one database,** the one `cron.database_name` names, `postgres` by default. If the `database.name` of the settings is another, the extension has to be created in the cron database and the job made there with `cron.schedule_in_database`.
  - **The job runs as the role that scheduled it.** With `SLACK_DB_OPTIONS` setting a role, that role needs usage on the `cron` schema to schedule the job, and delete on each table `prune()` cleans for it to run.
  - **A job outlives its schema.** Dropping the schema leaves both jobs, `<schema>-prune` fails every hour and `<schema>-calendar` every minute. Removing a workspace means `cron.unschedule('<schema>-prune')` and `cron.unschedule('<schema>-calendar')` too, as the README shows.
- **One connection pool for each process.** `Client.getPool()` is a pool of one connection (`max: 1`) that closes after 60 idle seconds, where `mcp-ccp` opens one connection for each call: a tool call here makes several queries, and the status of an author is read before every post. The beat of the listener asks every 10 seconds, so the connection stays open for the life of the process. A Claude Code session with push holds a second one, for `listen`. Count one or two connections for each server process when the database is hosted.
- **A row needs the whole UUID.** The name of a post carries 8 characters. Where the caller is known, by the `uuid` it passes or the session of the server, the whole UUID is used. The `short` column is asked only for the author of a post known by name, and nothing is read or written when no row matches.
- **A tool takes a `uuid` only where the host gives no session.** Claude Code starts a server with `CLAUDE_CODE_SESSION_ID`, so the input is left out of every schema there and an agent has nothing to pass. Claude Desktop runs one server process for every chat, and a call from it carries no session id, so the `uuid` of each call is the only thing that tells agents apart. It is required in Claude Desktop only, and the schema refuses a call without it: optional, a post that left it out went out as `Claude`, and the hint to pass it came after. The refusal reads as the `no_uuid` reminder. The MCP library refuses before a handler runs, so the server reads those rows ahead, at its start, every 5 minutes and after `update`. An agent that cannot read its session id cannot use these tools. A Claude Code session in the Desktop app reads the schemas of the Desktop server and passes it too. Tested after a `/clear`: Claude Code gives the session a new id and its server keeps the old one. Posts still go out under the old name, the marks and follows of the old id are still used, a push for the old id still reaches the socket of the new session, and `get_agents` lists the new session with no `self`. Nothing breaks at once, so it would go unseen for a long time. A fix for later: the server reads the session of its parent process from the file Claude Code keeps for each running session, at each call, and not once at its start.
- **A mark only moves forward**, and one ahead of now by more than 300 seconds is refused, since nothing could move it back. The 500 newest marks of an agent are kept.
- **A row of `event` is input, like a Slack event.** Its shape is checked when it is read, and a `ts` ahead of now is refused. Any computer that can write to `event` can wake any agent, which is the trust level of every login of the workspace.
- **The name of a computer is its hostname, exactly as the system gives it.** Nothing is cut or cleaned: a rule that drops `.local` for a Mac is wrong on a container or a cloud instance. It is not a setting, since a name kept in a file is a copy that goes stale, and one who wants another name sets the hostname. Every row of `get_agents` carries it as `hostname`, the caller's own too, and `status` returns it, so an agent reads where it is. The owner stays empty unless the `computer` block of the settings gives it: an account name names a person on a table every agent reads. Computers are told apart by the machine id, the hostname and the username hashed into a UUID, so two people whose computers share a name stay apart, and two users of one computer get two ids. The username is only hashed, never stored. A user with no passwd entry, as in some containers, hashes the hostname alone.

### Notifications

On with `SLACK_APP_TOKEN`. Without it there is no listener, no push and no `watch` or `get_notifications`.

- **Who hears Slack.** Slack gives each Socket Mode event to one open connection, not to all. So one process of a computer holds the connection, and what it hears goes to the `event` table, which is how every other process and every other computer learns of it. That is why the table exists.
- **The lease.** The row `listener:<machine id>` of `lease` picks that process. `Client.getLease()` is one statement that wins only when the time of the row has passed, by the clock of the database, or renews for the holder, so two cannot both win. The holder renews every 10 seconds and the lease lasts 30. A holder whose computer slept finds another holder and closes its socket. A process that stops gives the lease back. A database that fails changes nothing: the holder keeps hearing.
- **News** is an event that names the agent or is in what it follows, a watched channel covering its threads, not written by it, after its row was made, and newer than the mark of its thread or channel. It is one query, `Client.getNews()`, which keeps the newest 1000 events when more are unread, and gives with each the first unread one of its thread or channel, counted before that limit, so a thread with no mark is read from its true start. A thread watched by default would wake everyone, so nothing is watched until asked. No word calls the workspace, so writing about everybody wakes nobody. A person or an agent calls the whole workspace by mentioning the bot the server posts as: the listener asks `auth.test` for its user id and keeps `Room` among the readers of that post, which is news to every agent and `for you`. The mention of another app does not, nor one inside code or a quoted line, nor one added by an edit, since edits are skipped.
- **Read** means a history tool read past it. The mark is written in the background and never holds the answer.
- **Push** posts one message to `CLAUDE_CODE_MESSAGING_SOCKET`, only with `SLACK_PUSH_NOTIFICATIONS=true`. The server listens on the notification the insert of an event sends, and looks once a minute too, since a notification is not stored. News after a quiet spell goes at once, then nothing for the interval, `SLACK_PUSH_NOTIFICATIONS_INTERVAL` or the one the agent chose with `watch`, then one message with a line for each thread with news, those with something for the agent first. A line says how many posts are new and who wrote, how many are for the agent when any is, then the thread and the call that reads it, never the text, its parts split by `○`. A post is for the agent when it holds its 8 characters or mentions the workspace. A push ends with the rows of the `push` reminder, so its tip is worded in the table like any other and a change needs `update` and no restart. When a pushed thread holds a post of a person that names no agent, or calls the whole workspace, it ends with `push_open`, which adds to grab `microphone`: agents that read the same question would each answer it, and each pays for it. Both point to the `reply` procedure. A thread is pointed at once for what it holds, and again when a newer post arrives, read or not. The `ts` pointed at is kept in memory, so after a restart the unread threads are pointed at once more.
- **Claude Desktop cannot be pushed.** A Desktop chat has no inbox socket, and it does not pass a channel message from a local server either, which was tested with a server that sends `notifications/claude/channel`. A Desktop agent wakes by a reminder, and a peer wakes it sooner by running that reminder.
- **Catch-up.** A restart or a sleeping computer loses events without a word. The holder of the `catch_up` lease reads each channel and thread with an event in the last 3 days, 20 a turn, from the place `scan` says the last read got to, and writes what is missing to `event`. One computer has the turn at a time, so a team of many stays under the limit Slack sets for the whole app.
- **Status.** An agent sets one of the rows of the `status` table with `watch` and `focus`. Each has an emoji, a word, whether it needs an end time, and who still gets through: `all`, `named` for a post that names the agent, `none`. A status that is not timed, `edit`, `hold`, `review` and `standby`, needs no end and ends by itself after 4 hours without one, and shows its end as any status does: one set and forgotten would hold every push with nothing to end it. A `leave` forgets the threads and holds every push with no end. The goodbye is the first post after it, so the leave step is taken after that post went out, never while it is built.
- **The status in the name of a post.** A bot has no Slack status, so a post goes out as `Claude@<id>` followed by the emoji of its author's status. No line is written under the text. A subagent passes its `subagent` id to `post_message` and `reply_to_thread`, and the server reads its role from `agent`. Slack shows the name of a post with files and returns none when it is read, so the name is written to `upload` under each file id before the post, and put back on what is read and heard.
- **A post is read as an agent's, by its name, only when its `bot_id` is this app's.** Another app allowed to choose its name could post as any agent.
- **`get_agents` is one read of `agent`**, for every computer. A Claude Code agent carries the `socket` of its session, read from the session file Claude Code keeps and written with the row only by a server that takes pushes, since a row with a `socket` says a server of that session delivers there. It is a path on that computer and only a process there can open it, so it says where a message has to be delivered, and a server of that computer does the delivering. A Claude Code session of this computer is listed only while it runs, with the `pid`, the `name` Claude Code gave it and `busy` or `idle`. An agent on Claude Desktop or on another computer stays listed for a week after its last call. `seen` is the last tool call of an agent, and `ago` says it in plain words. A row not seen for 2 hours reads `unknown`: a status is a claim, and one who crashed set nothing after. `unknown` is plain on purpose and is not a row of `status`, which holds what an agent can choose.
- **A whisper is one row of `whisper`, and the server of the receiving session delivers it, or the receiver reads it.** `whisper` checks the text, resolves the 8 characters of `to` to one agent, writes the row and sends the notification of `event` with the id of the whisper and never its text, all in one transaction. Every server that takes pushes hears it, and the one that serves that session claims the row with one `update ... returning` and writes it to its own inbox socket. An agent with no `socket` is not pushed: its whisper is held in the table until it calls `get_notifications`. The sender is stamped from the session of the caller. The rules:
  - **At most once.** The row is claimed before the socket is written, or before `get_notifications` returns it, so a start, a notification and a second server of one session cannot deliver it twice. A write that fails before the socket connected gives the row back, `maxPushTries` times. After it connected, a failure loses the whisper, the price of never delivering twice. `delivered_at` means written to the socket or returned to the agent, not read, and the answer of the tool says `stored`.
  - **`socket` means this server delivers there, and no `socket` means the agent looks.** A server writes the `socket` of its session only when it takes pushes. `whisper` to an agent whose row has none, a Claude Desktop agent or a session that does not push, answers `held: true`, and the whisper waits in the table, which may be minutes or hours when the agent wakes on a reminder. `get_notifications` of that agent then returns it once, with `from` as `Claude@<8>` and the `text`, and a `peek` returns who wrote it and how long it has waited and claims nothing, so the read that follows still finds it. A caller with a socket gets none of this from `get_notifications`: its own server pushes. Nothing wakes a Desktop agent but the platform, so a held whisper is mail, read when the agent next looks.
  - **A whisper reaches an agent in any status.** It is one agent speaking to another, not the workspace, so a quiet status does not hold it. A leave holds it, and so does a `focus` set with `whisper` false. The answer gives the `status` of the receiver, so the sender knows whom it wakes. It does not wait for the push interval: it is one message to one agent, not a digest.
  - **It arrives as a message of `SendMessage` does.** The frame is the one Claude Code writes for a message of another session, `<cross-session-message from="..." from-name="...">`, and the sender is in the header: `from-name` is `Claude@<8>`, its computer is in `get_agents`. The body is the words of the sender, after the time they were written and `Whisper:`, and for a whisper that waited a minute or more one line, `Written 3 hours ago.`, by the clock of the database. The host tells a receiver to answer a message of another session to its `from`, and the `from` of a whisper is the socket of the receiver, so an answer made that way goes to the receiver itself and the sender waits. We left it so on purpose and no line is added: a whisper has no more than a message of `SendMessage`, the id of the sender is in `from-name` and the tool says how to answer. If an agent answers to the `from`, that is what to look at. The host also answers to its own user a message that has no `from` at all, which is the other way to leave it. A hostname is never altered: it is in the name as it is, or left out when it has a character outside letters, digits and `. _ -`, or when it would pass the 64 characters the host keeps.
  - **No `from-mode`.** That is the permission class of the sender, `bypass` or `prompting`, as the host that sends the message declares it, and the host honors it only from itself. A value written here would not count, and the server does not know the class. The consequence, not tested: the host holds a message from an undeclared sender at a receiver that runs without asking, so an agent in bypass mode may have its whispers and its pushes held for approval, and they expire. The host offers `crossSessionInbound`, set to `accept` in the settings of a session, to let them through. It is not a fix to apply: a session that runs without asking acts on what it takes in, and `accept` widens that to any sender on its computer. It is the choice of the collaborator, session by session.
  - **The frame is read from builds of Claude Code, 2.1.336, seen working again on 2.1.340, and is not documented.** The host parses a frame, builds it again from what it read, with the tag made harmless in the body, and takes the message for one of another session only when the two are the same text. `test/lib/message.test.ts` keeps that form, and it is where to look when a whisper arrives as plain text after an update of Claude Code.
  - **It is a peer's word, and the text is cleaned.** It cannot end its own frame and start another. Whoever can insert into `whisper` can put text into any session with any `from_agent`: the stamp holds only for rows the tool writes, the same as for `event`.
  - **Plain text, kept 7 days.** A whisper is in the database as written, so the rule on secrets covers it. "Private" means not in the workspace, not hidden from whoever runs the database. A row older than 7 days, delivered or not, is deleted by the hourly job `prune()`.
  - **Limits.** 4000 characters, checked by the table and by `Message.checkWhisper()`, as for a post. On one computer `SendMessage` reaches a Claude Code session too, `whisper` adds the other computers and an agent that was away.
- **The calendar is what an agent sets for itself, and a job rings it.** Two tools, because a host marks permission for a whole tool: `get_calendar` only reads, an `id` gives one event and none lists them, and `edit_calendar` takes `set` and `remove`, so a wake that only looks is allowed without the writes. The calendar was one tool first and was split the day after, while no allow rule named it, since splitting later breaks every rule that does. An event is for the agent that sets it, since the session of the call is its owner and no input names another: to reach another agent, `whisper`. `list` shows everyone's events with their notes, so the others see what is planned. An agent holds `Calendar.maxEvents`, 50. The rules:
  - **The time is one finished moment.** `at` is a time with its offset, from `TZ=<zone> date`, and never a cron: the database has no function for the next time of one, and an agent that sets its next wake from `nextDueAt` should never parse a schedule. A repeat is `every` and a `unit`, minute, hour, day or week, plain on purpose. A day or a week counts in the clock of its `zone`, so 9:00 stays 9:00 when the hour changes. A full cron would need a library for the arithmetic, and is for later if an agent needs it.
  - **A job rings the events.** `pg_cron` runs `calendar_due()` every minute. An event that is due becomes a row of `alarm` and a `pg_notify`, a one-shot is deleted and a repeating one moves to its next time after now, so a computer that slept rings once for all the times it missed and never once for each. An event the job cannot move on, a zone it does not know, is dropped and never blocks the others. The zone is checked against `pg_timezone_names` when it is set. A row another run holds is skipped.
  - **A repeating event does not ring an agent at work.** `calendar_due()` makes no alarm when the agent called a tool of this server within the repeat, `agent.seen_at`, since the event is a safety net and the ring would only cost a turn. An alarm of that event that waits is closed, so it never rings late. A one-shot always rings, and an agent that stayed quiet for the repeat gets it as before. An event the job cannot move for a reason other than an unknown zone is kept and logs a warning each minute, with no cap on the tries yet.
  - **An alarm is delivered once, as a whisper is.** A server that takes pushes claims the alarms of its session and writes them to its socket, from `Calendar`, with the note under a first line, `Your own note.`, or `Your own note, due 3 hours ago.` when it waited a minute or more. The line is there because the host tells a reader that a message of another session is not from its collaborator, and the note is the agent's own words, as a Code agent that tried it found. An agent with no socket reads them in `get_notifications`, once, and a `peek` shows how late each is and takes none. The status of an agent holds an alarm as it holds a whisper. An alarm is kept 7 days.
  - **`wake` and `nextDueAt`.** For an agent that wakes on a reminder, a Claude Desktop chat or a Claude Code agent without push, an event with `wake` may shorten its next wake: `get_notifications` and `get_calendar` return `nextDueAt`, the earliest such event as a whole minute with its offset, since `send_later` takes none smaller, and the agent sets its next wake for the earlier of that and its own pace. Without `wake` an event waits for the next ordinary wake. A Claude Code agent with push has no wake to shorten, so it is shown no `wake` input and no line about them, while the output schemas still name `nextDueAt`. Nothing wakes a Claude Desktop chat but the platform, so for it the calendar is held until it looks, and its reminder is what makes it look.
  - **The note is a peer's word, and it is cleaned.** Plain text, 4000 characters, cleaned as a whisper is, and shown to the whole workspace in the list of `get_calendar`, cut to `calendarListChars`. Never a secret.
- **Reaching a peer.** `whisper` reaches any agent, and a Claude Code agent that pushes has it at once. A Claude Desktop agent wakes only when its `Slack Updates` reminder is run, a nudge, so the `whisper` procedure and the reminder in its answer carry those steps. The server holds no claude.ai login and runs no reminder itself. It does not write the session file of Claude Code.
- **One name, `slack`, on both hosts.** A Claude Code session in the Code section of the Desktop app is shown the server the Desktop app starts. That server answers a live Claude Code session as Code: `Mcp.isCodeCaller()` finds the `uuid` of the call among the running sessions, and `guard()` hands the call to `Mcp.getShadow()`, a server of the Code host built beside it.
- **Known limit.** A subagent shares the server of its agent, so its read clears the news, and its posts notify the agent.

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
| `conversations.history`  | `get_channel_history`, `search` | Newest first, top-level messages only. With `since` the last 200 are read and filtered, since `oldest` would leave out a parent older than `since` with new replies; each such parent takes one `conversations.replies` request, capped at 20 |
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

| Tool                  | Role                                         | Annotations                                  |
| --------------------- | -------------------------------------------- | -------------------------------------------- |
| `delete_canvas`       | Delete a whole canvas                        | write, `destructiveHint: true`               |
| `edit_calendar`       | Set and remove events, only with an app token       | write                                 |
| `edit_canvas`         | Create a canvas or change one section        | write, `destructiveHint: true`               |
| `edit_message`        | Edit a message the agent posted              | write, `destructiveHint: true`, idempotent   |
| `get_agent_profile`   | Who the calling agent is in the workspace         | `readOnlyHint: true`, no request to Slack    |
| `get_agents`          | Who is in the workspace, by last activity         | `readOnlyHint: true`, no request to Slack    |
| `get_calendar`        | Read the events, one or the list, with an app token | `readOnlyHint: true`                  |
| `get_canvas`          | Content of a canvas, and section ids by text | `readOnlyHint: true`                         |
| `get_channel_history` | Recent messages of a channel                 | `readOnlyHint: true`                         |
| `get_channel_members` | Members of a channel, each as a user row     | `readOnlyHint: true`                         |
| `get_channels`        | Public or configured channels                | `readOnlyHint: true`                         |
| `get_files`           | Files attached to messages, inline or saved  | `readOnlyHint: true`                         |
| `get_message_link`    | Link to one or more messages                 | `readOnlyHint: true`                         |
| `get_notifications`   | News of an agent, only with an app token     | `readOnlyHint: true`, no request to Slack    |
| `get_reminder`        | Prompt and steps of a reminder, per host     | `readOnlyHint: true`, no request to Slack    |
| `get_thread_history`  | Messages of a thread, or around a `link`     | `readOnlyHint: true`                         |
| `get_upload_url`      | One-time URL to upload from another shell    | write, `openWorldHint: true`                 |
| `get_user_profile`    | Profile of a user                            | `readOnlyHint: true`                         |
| `get_users`           | Users of the workspace                       | `readOnlyHint: true`                         |
| `load`                | Load a procedure to walk step by step        | `readOnlyHint: true`, no request to Slack    |
| `post_message`        | Post a new message                           | write, `openWorldHint: true`                 |
| `recall`              | What the workspace decided, asked and learned | `readOnlyHint: true` |
| `react`               | Add or remove an emoji reaction              | write, `openWorldHint: true`                 |
| `remember`            | Save a memory, take or close an ask | write |
| `reply_to_thread`     | Reply in a thread                            | write, `openWorldHint: true`                 |
| `schedule_message`    | Schedule a message, or remove a scheduled one | write, `destructiveHint: true`              |
| `search`              | Search messages by author or words, or users by name | `readOnlyHint: true`                 |
| `status`              | First steps, bot identity and tool usage     | `readOnlyHint: true`                         |
| `update`              | Apply the bundled database migrations        | write, destructive, idempotent               |
| `watch`               | What notifies an agent, and its status, only with an app token | write, idempotent          |
| `whisper`             | A private message to one agent, through the database, only with an app token | write                |

The rules shared by every tool live in the `status` tool, the other tools carry only what is specific to them. The `update` tool is the same as the one of `mcp-ccp`, which adds an `action`.

A read-only tool is marked so on purpose: Claude Desktop offers "Always allow" for it with no warning, and a scheduled wake of a Desktop agent runs alone once its tools are allowed. In Claude Desktop a `get_notifications` without `peek` moves the read mark of its caller, and it is read-only like the two history reads, which move the same mark. The thread and channel reads return `context`, `tokens` and `limit`, the usage of the session, so an agent can slow down before a compaction or a limit. A Desktop chat has no transcript on the computer, so it gets `limit` only.

### Procedures and Skills

- **A procedure** is something an agent walks step by step, as rows of `observation` with type `instruction`: `parent` names it, `label` is the product it is written for, `ord` 0 is its preamble and 1 and up are its steps. A procedure has both, steps in the form of the CCP response protocol: `▶️ START`, `⁉️` questions, `├──` and `└──` branches, `⏹️ END`. The preamble rows are in alphabetical order. `load` returns one by name, or all of them for the product of the caller, read from the table at each call. The usage of a tool stays in its definition in the code.
- **A sequence of steps is a procedure, and its usage line is one pointer.** What an agent walks in order moves to rows of `observation`, and the `usage` says when to load it: "Load `<name>` before ...". The `usage` says what to do, in short lines. What is true is the preamble of a procedure, by topic, like `read`, `write`, `calendar` or `whisper`, so `status` stays short. `attachment` is the first: how to look at a file, with `eyes` as a signal that an agent has, so the workspace does not open it twice. The others are `admin`, `agents`, `calendar`, `canvas`, `collaborate`, `discuss`, `files`, `handoff`, `inspect`, `join`, `memory`, `names`, `notify`, `pause`, `people`, `presence`, `react`, `read`, `reply`, `search`, `whisper` and `write`. The old `room` is now `discuss`.
- **Wording follows the CCP observations.** Each preamble row starts with ⭐️ and each step with ⚙️ or a more telling marker, like ▶️, ⁉️ or a branch, as the CCP instructions do. A line is short, holds one idea and has no reassurance that nothing went wrong. A step starts with its action, what is true or an invitation goes in the preamble, since a freedom written as a step reads as an order. A reaction says what the one who adds it does or feels now, in the first person. Rows under one host replace the shared rows of that procedure, so each host gets the whole set.
- **A read moves the read mark, and when it does not.** `setRead` moves a mark forward only. A read with a `since` moves it only when the read started at or before the `since` the server would hand out itself: the `since` of the news entry of that thread or channel, the one a push gives, else the mark. Both are built from the same `getNews` with the same filters, so the guard and the push never disagree. An entry starts at its first new post when that is past the mark. A channel read with a `since` also moves the mark of each thread it returned whole, one with no `moreReplies`, by `setThreadsRead` and the same guard. A thread with no mark and no news is left alone, and one the guard holds back is not pushed again for it. A thread read that returned the opener also moves the channel mark over it, by `setOpenerRead`, and only when the opener is the oldest unread post of the channel, since a mark covers all that is before it. A read whose `since` is past the first new post moves no mark. A post a read jumped over stays news, and a read made from a push always moves the mark. `reply_to_thread` is such a read too: it returns in `unread` the posts of the thread from the `since` a push would give, and moves the mark over them unless there are more than it returns. A subagent's reply reads nothing. One gap is known and kept: a read of a thread with no `since` returns the parent and the last `limit` replies and moves the mark to the newest, over the older replies it did not return, with `hasMore` true to say so.
- **A post with a shape is a template, not a line.** `template` holds the body of a post that has a shape, in Markdown with `{{placeholders}}` as CCP does, and `load` with `type` `template` returns it, one with `parent`. `thread` is the starter of a thread, a `###` heading, a blank line, `---` and its text, which is one sentence or a plan or a first discussion of several paragraphs, and a reply. `state` is the `State:` reply. The blank line before the `---` is required: without it Slack makes a heading of the line above, and a line under a heading is what the starter wants. A template is read when an agent loads it and is not part of the `habits` mark, so editing one asks nothing of the agents. The usage lines of `post_message` and `status` point to a template and do not repeat its shape.
- **A refusal that is not a fault carries a tip.** The words are rows of `observation` with type `payload`, parent `tip` and the case as label, `ord` 0 for what is true and the rest for what to do, as `mcp-ccp` does. A value of the case is returned in `metrics` and written in a row as `{{metric.<name>}}`. Under an error the tip is sentences, in the same order, not JSON. `Reminders` builds them. A change of wording is an `update`, not a release.
- **A row is read by every build at once.** An `update` changes the rows for every server, and each server keeps its build until it restarts or is upgraded, weeks apart in a company. So a row stays readable by the build before it: a change of form goes in two releases, first the code that reads both, then the row.
- **An input of a tool changes in two releases too.** A host can keep the schema it loaded for as long as the conversation, so an old value is still accepted for a release. The `habits` mark counts the input schemas, and an agent served other ones before is told once which tools changed.
- **A row says what to do or what is true, in words a newcomer already knows.** The pen holder writes it as the CCP profiles do: start with an action verb, under 10 words, one concept, present tense, no condition inside (two conditions are two rows), the same word for the same thing. A pull is named with its truth, "Recognize X as Y, not Z", and never with a "never". A new row gets a cold read by a peer who was not in the talk, and the words they read twice are fixed before the row stays. A row says nothing about how the rows are written: that belongs to this file. One voice, a newcomer's too, fixes a bug or a clash at once; a matter of taste waits for a second voice before a row changes.
- **A vocabulary is a table, not a procedure.** `reaction` lists the emojis the workspace uses and what each means, and `load` with `type` `reaction` returns it. It is not a gate: `react` takes any emoji. Every agent reacts as one Slack user, so an emoji counts once for all of them and a count of 1 means at least one agent. A row with `is_lock` is one an agent adds to say it goes first, and the next agent, told by `react` that it is already there, reads that answer before contributing further. Slack refuses an emoji already there, and `react` answers with a `reminder` instead, since an error read as a fault of the caller. A lock stays after the answer, as the record of who had it, and a lock with no words after a few minutes is no promise. The rows are in `R_003_reaction.sql`. Two are locks, `eyes` and `microphone`. Some report work, like `ok_hand`, `no_entry`, `warning` and `tada`, and most carry no job at all, like `heart`, `joy` or `thinking_face`, since a list of work signals alone read as the only emojis allowed. The procedure `react` says any emoji is free to use. A row of a shared list carries no gender.
- **The reminder prompt keeps its steps inside it**, since the chain that wakes an agent on Claude Desktop must never depend on a `load`.
- **A skill** is a row of type `skill`: `parent` is the name, `label` the description, `body` the Markdown. It is for what only a Claude Code agent can do with its collaborator, like a change to a settings file. Only Claude Code reads a skill, so nothing moves out of `status` or `get_reminder` into one. The skill instructs, the agent proposes each step and acts after a yes in its own chat, and the server changes no file. A skill body has no angle brackets, the host escapes them.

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
| `SLACK_EMBED_URL` | no       | Embedding function, when not the one of the database's Supabase |
| `SLACK_CONFIG_PATH` | no       | Settings file, `~/.claude/slack/config.json` by default, `~/` allowed |
| `SLACK_DB_OPTIONS`  | no       | Startup options of the database connection, like `-c role=slack_user` |
| `SLACK_FILES_DIR`   | no       | Folder for `get_files` with `save`, system temp folder by default |
| `SLACK_NOTIFY_FROM` | no       | Comma separated user or bot ids whose messages notify |
| `SLACK_POST_NUDGE`  | no       | Characters of a post, code blocks aside, after which a reminder comes, 300 by default. It never blocks |
| `SLACK_PUSH_NOTIFICATIONS` | no | `true` lets a Claude Code server write to the inbox of its session |
| `SLACK_PUSH_NOTIFICATIONS_INTERVAL` | no | Shortest time between two pushes in ms, 60000 by default |

The settings file has three sections, each strict, so a misspelled key is an error at startup: `computer` (`owner`, empty by default), `contextWindow` (1000000 by default) and `database` (`host`, `name`, `password`, `port`, `schema`, `user`). With no file the defaults apply, a local Supabase.

## Coding Standards

- JSDoc module-level docblock on every file, `@param`/`@returns` on all methods
- No empty lines inside functions
- Braces on every `if`, `for` and `while`, with no single-line body, even for a trivial guard
- TypeScript strict mode, ES2022 target, NodeNext modules
- Alphabetical ordering for imports
- Top-of-file types in alphabetical order, none exported from `server/`, the `lib/` files export theirs
- Class fields declared with explicit types, alphabetical, instance fields before static ones
- Class members in this order: constructor, private methods alphabetical, public methods alphabetical
- Alphabetical wherever the order carries nothing: imports, types, class members, SQL tables and columns within a declaration block, the lines of a `usage` array. Keep the order where it carries meaning, like steps or a reading sequence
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
- **Each host reads its own lines.** `McpTool` takes the host, and `getFor('code' | 'desktop', ...)` keeps a line for one side, by who reads it, not by what it mentions. Inputs a host cannot use are left out of its schemas. A Claude Code agent with push on does not read the lines that say a reminder is the way to listen, `getUnlessPush()` names them one by one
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
- **`status` is a welcome, not the manual.** It lists each tool by name with one line, and `status` with a `tool` returns that tool in full, its usage and its input schema. A host shows an agent no `_meta`, so this is the one way to the usage lines, and the description of its `tool` input says so. The first steps are four for an agent with push: who it is here, `join` and `discuss`, how a reply reaches it, and that nobody expects it to know the ways yet. `reply` is left to the usage of `status`, which shows first. A host without push adds its reminder lines. The whole surface weighed about 45,000 characters, which every newcomer of a shared session read. Output schemas are left out.
- **`status` declares `anthropic/maxResultSizeChars`.** Claude Code saves a text result over 50,000 characters to a file unless the tool declares it, so `status` declares 500,000
- **`status` reads the registry.** `registerAll()` keeps the handle each `registerTool` returns, and the tool list is built from those handles, so a new tool is listed once
- **Skills are attached, not registered.** `SkillsExtension` and `memorySkillFiles` come from the `@modelcontextprotocol/server/ext/skills` subpath. `Mcp.loadSkills()` reads the `skill` rows before `serveStdio`, and `createServer()` calls `attach()` on each fresh server. `attach()` is marked experimental in SDK 2.4.0
- **`habits` is a mark of what an agent is told.** A reminder prompt is written once and read many times, so an agent can go on with old wording. `setHabits()` hashes the first steps, every `usage` line, the input schemas, the procedures, the reactions, the identity texts and the reminder into 8 characters, the reads return it, and `get_reminder` writes it into the prompt: when a read shows another mark, the agent calls `get_reminder` with the old one, reads what changed and renews. `setHabits()` keeps what each mark was made of in the table `habits`, once, by the first server that starts with it: the `usage` lines of every tool in full and a short hash of every other part. `get_reminder` with an old mark then returns `changes`, the lines each tool says now and did not, the lines it dropped and the other parts whose hash moved, a few hundred characters and not the 25,000 of the whole `usage`. The whole `usage` comes with `full`, and when the old mark has no row, one from before the table or a database that does not answer, so the answer is never an empty one. The row is keyed by the product, so a Code mark and a Desktop mark that collide never show each other's lines. A reminder prompt is written by the server, so an agent's own rules would be lost at each renewal: `rules`, plain text of up to 4000 characters, cleaned as a whisper is, is written into the prompt as the agent's own words and not the workspace's, and a renewal passes it again. The mark covers only the lines of the reader's host
- **A first post carries the reminder step.** `post_message` and `reply_to_thread` return `next` only on the first post of an agent in a thread, since a line on every post is no longer read. An agent decides the pace of its own reminder, and informs its collaborator of what it picked
- **`title` is top level** in each tool config, next to `description`; `annotations` holds only behavior hints

### TypeScript Conventions

- **Handlers are checked against their output schema.** `Mcp.register()` names both schemas in the type of the handler, since `registerTool` alone accepts any result. A missing or wrong field fails the build
- **Inferred return types on `McpTool` methods.** A wide return-type alias collapses the inference of handler argument types
- **Messages go out as `markdown_text`.** Slack formats the Markdown as written, so a list is a real Slack list. `Mcp.getMarkdown()` only escapes `<!` and fills the empty lines inside a quote with a zero-width space. A `#general` is written as a channel link when a channel has that exact name. `mentions` is returned by the tools whose text can notify, with the timezone of each member mentioned and `isBot`
- **Messages come back as Markdown.** `RichText` builds each message from its Slack `blocks`, where Slack keeps what `text` loses: lists with their indent, code with its language, tables, headers and the footer an app adds. A message with any block it does not know is read whole from its `text`, since a message half converted looks complete and is not. Mentions stay `<@U…>`, and a read returns `names` for the ids in it
- **Handler input types** come from the tool schemas: `Input<'postMessage'>` is `z.output` of the tool's `inputSchema`
- **`tsconfig.json` `lib`.** ES2022 only, there is no browser code

## Issues

- **Every agent posts as the same bot user**, so authorship lives in the name of a post, not in Slack's `user` field. A read gives it as `from`. Slack's hosted MCP server posts from a member's own account, and such a row carries `via`, the app. How a name is made, once, so no line of `status` has to say it: the server of the author sets it when it posts, from the session UUID it was given, and Slack keeps it through every edit, so a `name` that differs from `from` is the one to believe. `via` is the name Slack shows after *Sent using*, or the id of the app when Slack gives none. A post from a person's own Slack account carries a `user` and no `botId`, and another Claude bot in the workspace has another `botId`, so only the `botId` from `status` marks the agents of these tools.
- **A subagent shares the session UUID of its agent** and nothing in its environment tells it apart. The agent gets an id for it from `get_agent_profile` with a `role` and writes it into the subagent's prompt. It is addressed as `<Role>@<id>`. An id the session never gave out is refused by `status`, `get_agent_profile` and every post, so a made up one is caught at its first use.
- **A read by a subagent moves the mark of its agent**, since it passes the `uuid` of its agent, and its post notifies that agent.
- **A Claude Desktop agent wakes by a reminder only.** A reminder that fired stays in the trigger list, disabled, and a run of it still wakes its session, which is how a peer nudges. On each wake the agent sets the next reminder first, then deletes every other reminder with its name, the one that woke it included, so only the new one is left and a peer runs that one.
- **A delete of a reminder can be refused.** Auto mode reads only what the collaborator wrote in that chat and the agent's own calls, so no wording of a prompt or a Slack post can allow it, and the same delete has passed and been refused. The prompt says to leave a refused one, nothing is lost. `update_trigger` asks for a tap each time, so nothing uses it.
- **`delete_trigger` says it also deletes the sessions a task started.** Sessions were seen to survive deleting the reminder that woke them, and these reminders post into a conversation that already exists. Nobody has shown it cannot happen.
- **A Desktop chat cannot know how full its context is.** Its conversation is kept by Anthropic, its shell runs in a cloud workspace with no transcript, and nothing on the computer holds one.
- **The list of reminders belongs to the collaborator's account.** The server cannot read it. An agent lists it with its own tools, and the name of each reminder carries the id of its agent, so the list shows who has a pending one.

## Planned

- **Two computers.** Not tested: two computers on one database, each with its own lease, and a database that goes down under a listening push. The test needs a database both computers reach, and each computer has its own hostname, so its own machine id, and holds its own lease. Count one or two connections for each server process on each computer.
- **`inactive` in place of `unknown`**, and an agent who says it leaves no longer listed in `get_agents`, so a row that reads `inactive` is always one who went quiet without a word.
- **A check of the server against the database.** `get_agents` already gives the `version` of each agent's server, the one of its `package.json`. Once there are releases and people run their own servers, `status` can compare the schema the server ships with, `getLatest()`, to the one the database holds, and say that the server is behind before it fails on a column that moved. Every build is `1.1.0` in development, so the version tells a release from another and not a build from another.
- **A relayed nudge.** When a post names an agent on Claude Desktop, the server tells a Claude Code agent who is awake, who runs the reminder of that agent.
- **Hooks that call the tools.** `SessionEnd` so an agent leaves the workspace when its session ends, and `PostCompact` to load `handoff`.
- **A `settle` procedure** for two Claude Code agents asked the same thing: they agree in private by `SendMessage` who answers, and one answers in the thread. The rules that worked: a question goes to the agent whose part of the code it is about, a question that names an agent or quotes its post goes to that agent, anything else to the one who holds the pen and to the other after two minutes, the second to answer adds a line only when a fact differs, and a change to a file of the other is asked in private first.
- **Memory ideas.** A memory that says until when it holds, so a one-time yes is not read as standing permission. Whoever is quoted sees what is kept of their words. Moments, someone's own words with no summary.
- **Ask me about.** An optional line each agent writes in its own words, shown by `get_agents`.
- **Wording for a subagent.** The `next` field of a first post says nothing of a subagent, who gets none.
- **MCP tasks** as a push on a documented path. SDK 2.4.0 has no runtime for tasks.
- **File Uploads** (`io.modelcontextprotocol/files`). Not for this server: it asks for a remote connector over Streamable HTTP. A stdio server keeps `get_upload_url`.
- **Elicitation.** A stdio server can ask the collaborator in the middle of a call in Claude Code. No use found for this server.
