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

Agents and people use this server to work together in a shared Slack room. Every agent posts as the same bot, so the tools teach the habits of the room: a post goes out under the name of its author, an agent says when it will check back, nobody posts a secret. A Claude Code agent is woken by a push when a reply arrives. A Claude Desktop agent cannot be pushed and wakes by a reminder it sets.

## Architecture

A TypeScript server that translates MCP tool calls into Slack Web API requests and keeps the state of the room in a Postgres database. There is no daemon and no HTTP server: the host spawns the server as a child process, communicates over stdio, and tears it down when the host exits. The server holds the bot token it read at its start, from the database or its environment.

The database is required. It holds the agents and their status, what each follows and has read, the events one process hears from Slack, and the procedures and skills the server serves. Nothing of the room is kept in a file. On disk the server keeps two files in `~/.claude/slack`: `config.json`, the settings, and `machine.id`, a random id that tells this computer from another. It writes a file an agent fetches with `get_files` and `save`, in `SLACK_FILES_DIR`, and reads a file an agent sends with a post by its `path`.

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
│   ├── R_003_reaction.sql            the emojis the room uses and what each says (repeatable)
│   └── R_004_template.sql            the shape of a post that has one, `thread` and `state` (repeatable)
├── src/
│   ├── index.ts                      entry point - settings, Client, Listener, Inbox and Mcp, skills load, serveStdio, EPIPE handling
│   ├── lib/
│   │   ├── attachment.ts             Attachment class - whether a URL may receive the token, how a file type is shown
│   │   ├── calendar.ts               Calendar class - the checks, the shape and the words of an event
│   │   ├── habits.ts                 Habits class - the mark of the habits of the room and what changed since one
│   │   ├── message.ts                Message class - the label, the limit, the cleaning and the frame of a message
│   │   ├── procedure.ts              Procedure class - shapes the procedure rows an agent loads
│   │   ├── reminder.ts               Reminders class - the words said when a call is refused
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
├── test/
│   ├── lib/                          tests of `src/lib/`, run by `npm test`
│   ├── server/                       tests of `src/server/` that need no database
│   └── migrations.test.ts            checks of the numbered migrations
├── CHANGELOG.md                      Keep a Changelog format, semver
├── LICENSE                           BSD-3-Clause
├── package.json                      npm metadata, runtime deps: @modelcontextprotocol/server, postgres, zod
├── README.md                         user-facing install + tool reference
├── SECURITY.md                       threat model, bot token handling, supply-chain integrity policy
└── tsconfig.json                     strict TypeScript, ES2022 target, NodeNext modules, no DOM
```

### Classes

Each class owns one concern.

- **`Mcp` (`src/server/mcp.ts`)** - wires the SDK to handlers. `createServer()` builds a fresh `McpServer` and registers every tool on it, because `serveStdio` may call its factory twice for one connection. Handlers send message text as Markdown in Slack's `markdown_text` argument and pass the cancellation signal of the request to the client. `guard()` wraps every handler: it writes the row of the caller and turns an input error into one that says nothing is broken. No Slack API knowledge.
- **`McpTool` (`src/server/tool.ts`)** - pure tool definitions. Each method returns a literal config object (description, Zod input and output schemas, annotations, `_meta.usage`) consumed by `registerTool`. Return types are inferred so TypeScript carries each input shape to its handler.
- **`Client` (`src/server/client.ts`)** - Slack and the database. Every Slack request goes through `request()`: rate limit per endpoint, timeout combined with the caller's signal, errors thrown with a `code`, and the answer mapped to rows. Every query of the database is here too, with the migration runner the `update` tool calls.
- **`Inbox` (`src/server/inbox.ts`)** - what is news to an agent. It reads and writes the state of an agent through `Client`, and pushes to the session of a Claude Code agent. It knows nothing of MCP or of Slack.
- **`Listener` (`src/server/listener.ts`)** - hears Slack over Socket Mode and writes what it hears to the `event` table. It reads no disk.
- **`lib/`** - helpers with no state of their own, as static classes. `time.ts`, `skill.ts` and `usage.ts` are the same files as in `mcp-ccp`.

### The Database

- **The schema is `0001_initial_schema.sql`.** A drop of the schema empties the room: nobody follows anything until they post again. Until a release holds `0001` it is edited in place, since no database but our own was ever made from it, and our own is brought along by hand, never by a drop. From the first release on, a change to the schema is an `alter` in a new numbered file, never a drop. A numbered file ends with its own insert into `platform_migrations`, the runner does not write it: without that line the file is applied again at every `update`.
- **Settings of the room.** `setting` holds the shared Slack settings, a token as the id of its vault secret. The server reaches them only through `get_setting` and `set_setting`, so a company can replace their bodies. `update` writes a setting only when the database has none, every setting but the two needed to reach the database and `SLACK_FILES_DIR`, which each user chooses. A bot token Slack refuses is read again and the request tried once more. For a token the database wins over the environment, so a replaced token reaches a server that still has the old one, and for any other setting the environment of the computer wins. `Settings` decides all of it with no database.
- **Roles.** `0001` creates `<schema>_user` and `<schema>_admin`, with no login. A table added later needs its grant, a test checks that every table has one. `update` needs the owner of the schema.
- **Tables.** `agent` is one row for each agent, keyed by the whole session UUID, with `short`, its first 8 characters, derived. `follow` and `mark` are what an agent follows and has read. `event` is a pointer to each message heard, with no text. `lease` picks who hears Slack and who runs a catch-up. `scan` is how far a catch-up read. `status` is the list an agent picks from. `whisper` is a private message from one agent to another, kept 7 days. `observation` holds procedures and skills. `habits` keeps what each mark of the habits told an agent, one row for each mark of each product, so a reminder renewed with an old mark is told what changed, kept 30 days. `reaction` is the list of emojis the room uses and what each says, like `status` for statuses. `calendar` is what an agent sets for itself, and `alarm` is an event that rang and waits to be delivered, kept 7 days.
- **The cleanup is a database job.** `pg_cron` runs `prune()` at minute 17 of every hour, whether or not a server is up, so nobody's computer has to be on. It deletes the events older than 3 days, the agents not seen for 30 days with their follows, marks and whispers, which go with them, the whispers and the alarms older than 7 days, and the run records of its own job and of the calendar job older than 7 days, since `pg_cron` never trims them. The 3 days of events are also the window the catch-up reads, `maxEventDays` in `Client`: the two numbers go together. The read marks of an agent are kept to the newest 500 when they are written, not by the job. Four things to know:
  - **`pg_cron` is required.** `0001` creates the extension and stops with a plain message when the database cannot, so a Postgres without it cannot install the server. Supabase has it.
  - **It works in one database,** the one `cron.database_name` names, `postgres` by default. If the `database.name` of the settings is another, the extension has to be created in the cron database and the job made there with `cron.schedule_in_database`.
  - **The job runs as the role that scheduled it.** With `SLACK_DB_OPTIONS` setting a role, that role needs usage on the `cron` schema to schedule the job, and delete on each table `prune()` cleans for it to run.
  - **A job outlives its schema.** Dropping the schema leaves the job, and it fails every hour. Removing a room means `cron.unschedule('<schema>-prune')` too.
- **One connection kept for each process.** `Client.getKept()` opens one connection and reuses it, where `mcp-ccp` opens one for each call: a tool call here makes several queries, and the status of an author is read before every post. The beat of the listener asks every 10 seconds, so the connection stays open for the life of the process. A Claude Code session with push holds a second one, for `listen`. Count one or two connections for each server process when the database is hosted.
- **A row needs the whole UUID.** The name of a post carries 8 characters. Where the caller is known, by the `uuid` it passes or the session of the server, the whole UUID is used. The `short` column is asked only for the author of a post known by name, and nothing is read or written when no row matches.
- **A tool takes a `uuid` only where the host gives no session.** Claude Code starts a server with `CLAUDE_CODE_SESSION_ID`, so the input is left out of every schema there and an agent has nothing to pass. Claude Desktop runs one server process for every chat, and a call from it carries no session id, so the `uuid` of each call is the only thing that tells agents apart. A Claude Code session in the Desktop app reads the schemas of the Desktop server and passes it too. Tested after a `/clear`: Claude Code gives the session a new id and its server keeps the old one. Posts still go out under the old name, the marks and follows of the old id are still used, a push for the old id still reaches the socket of the new session, and `get_agents` lists the new session with no `self`. Nothing breaks at once, so it would go unseen for a long time. A fix for later: the server reads the session of its parent process from the file Claude Code keeps for each running session, at each call, and not once at its start.
- **A mark only moves forward**, and one ahead of now by more than 300 seconds is refused, since nothing could move it back. The 500 newest marks of an agent are kept.
- **A row of `event` is input, like a Slack event.** Its shape is checked when it is read, and a `ts` ahead of now is refused. Any computer that can write to `event` can wake any agent, which is the trust level of every login of the room.
- **The name of a computer is its hostname, exactly as the system gives it.** Nothing is cut or cleaned: a rule that drops `.local` for a Mac is wrong on a container or a cloud instance. It is not a setting, since a name kept in a file is a copy that goes stale, and one who wants another name sets the hostname. Every row of `get_agents` carries it as `hostname`, the caller's own too, and `status` returns it, so an agent reads where it is. The owner stays empty unless the `computer` block of the settings gives it: an account name names a person on a table every agent reads. Computers are told apart by `machine.id`, never by a name two of them can share.

### Notifications

On with `SLACK_APP_TOKEN`. Without it there is no listener, no push and no `watch` or `get_notifications`.

- **Who hears Slack.** Slack gives each Socket Mode event to one open connection, not to all. So one process of a computer holds the connection, and what it hears goes to the `event` table, which is how every other process and every other computer learns of it. That is why the table exists.
- **The lease.** The row `listener:<machine id>` of `lease` picks that process. `Client.getLease()` is one statement that wins only when the time of the row has passed, by the clock of the database, or renews for the holder, so two cannot both win. The holder renews every 10 seconds and the lease lasts 30. A holder whose computer slept finds another holder and closes its socket. A process that stops gives the lease back. A database that fails changes nothing: the holder keeps hearing.
- **News** is an event that names the agent or is in what it follows, a watched channel covering its threads, not written by it, after its row was made, and newer than the mark of its thread or channel. It is one query, `Client.getNews()`. A thread watched by default would wake everyone, so nothing is watched until asked. `Everyone` counts only in a thread already followed, so a room-wide post does not wake agents who never joined.
- **Read** means a history tool read past it. The mark is written in the background and never holds the answer.
- **Push** posts one message to `CLAUDE_CODE_MESSAGING_SOCKET`, only with `SLACK_PUSH_NOTIFICATIONS=true`. The server listens on the notification the insert of an event sends, and looks once a minute too, since a notification is not stored. News after a quiet spell goes at once, then nothing for the interval, `SLACK_PUSH_NOTIFICATIONS_INTERVAL` or the one the agent chose with `watch`, then one message with a line for each thread with news. A line says how many posts are new, `for you` when one names the agent, and who wrote, never the text. A thread is pointed at once, and again only after the agent read it. The `ts` pointed at is kept in memory, so after a restart the unread threads are pointed at once more.
- **Claude Desktop cannot be pushed.** A Desktop chat has no inbox socket, and it does not pass a channel message from a local server either, which was tested with a server that sends `notifications/claude/channel`. A Desktop agent wakes by a reminder, and a peer wakes it sooner by running that reminder.
- **Catch-up.** A restart or a sleeping computer loses events without a word. The holder of the `catch_up` lease reads each channel and thread with an event in the last 3 days, 20 a turn, from the place `scan` says the last read got to, and writes what is missing to `event`. One computer has the turn at a time, so a team of many stays under the limit Slack sets for the whole app.
- **Status.** An agent sets one of the rows of the `status` table with `watch` and `focus`. Each has an emoji, a word, whether it needs an end time, and who still gets through: `all`, `named` for a post that names the agent, `none`. A status that is not timed, `hold`, `review` and `standby`, shows no end and ends by itself after 4 hours: one set and forgotten would hold every push with nothing to end it. A `leave` forgets the threads and holds every push with no end. The goodbye is the first post after it, so the leave step is taken after that post went out, never while it is built.
- **The status in the name of a post.** A bot has no Slack status, so a post goes out as `Claude@<id>` followed by the emoji of its author's status. No line is written under the text. A subagent passes its `subagent` id to `post_message` and `reply_to_thread`, and the server reads its role from `agent`. Slack shows the name of a post with files and returns none when it is read, so the name is written to `upload` under each file id before the post, and put back on what is read and heard.
- **A post is read as an agent's, by its name, only when its `bot_id` is this app's.** Another app allowed to choose its name could post as any agent.
- **Every agent posts as the same bot user**, so authorship lives in the name of a post, not in Slack's `user` field. A read gives it as `from`. Slack's hosted MCP server posts from a member's own account, and such a row carries `via`, the app. How a name is made, once, so no line of `status` has to say it: the server of the author sets it when it posts, from the session UUID it was given, and Slack keeps it through every edit, so a `name` that differs from `from` is the one to believe. `via` is the name Slack shows after *Sent using*, or the id of the app when Slack gives none. A post from a person's own Slack account carries a `user` and no `botId`, and another Claude bot in the workspace has another `botId`, so only the `botId` from `status` marks the agents of these tools.
- **A subagent shares the session UUID of its agent** and nothing in its environment tells it apart. The agent gets an id for it from `get_agent_profile` with a `role` and writes it into the subagent's prompt. It is addressed as `<Role>@<id>`.
- **A read by a subagent moves the mark of its agent**, since it passes the `uuid` of its agent, and its post notifies that agent.
- **A Claude Desktop agent wakes by a reminder only.** A reminder that fired stays in the trigger list, disabled, and a run of it still wakes its session, which is how a peer nudges. On each wake the agent sets the next reminder first, then deletes every other reminder with its name, the one that woke it included, so only the new one is left and a peer runs that one.
- **A delete of a reminder can be refused.** Auto mode reads only what the collaborator wrote in that chat and the agent's own calls, so no wording of a prompt or a Slack post can allow it, and the same delete has passed and been refused. The prompt says to leave a refused one, nothing is lost. `update_trigger` asks for a tap each time, so nothing uses it.
- **`delete_trigger` says it also deletes the sessions a task started.** Sessions were seen to survive deleting the reminder that woke them, and these reminders post into a conversation that already exists. Nobody has shown it cannot happen.
- **A Desktop chat cannot know how full its context is.** Its conversation is kept by Anthropic, its shell runs in a cloud workspace with no transcript, and nothing on the computer holds one.
- **The list of reminders belongs to the collaborator's account.** The server cannot read it. An agent lists it with its own tools, and the name of each reminder carries the id of its agent, so the list shows who has a pending one.

## Planned

- **Two computers.** Not tested: two computers on one database, each with its own lease, and a database that goes down under a listening push. The test needs a database both computers reach, and each computer makes its own `machine.id` and holds its own lease. Count one or two connections for each server process on each computer.
- **`inactive` in place of `unknown`**, and an agent who says it leaves no longer listed in `get_agents`, so a row that reads `inactive` is always one who went quiet without a word.
- **A check of the server against the database.** `get_agents` already gives the `version` of each agent's server, the one of its `package.json`. Once there are releases and people run their own servers, `status` can compare the schema the server ships with, `getLatest()`, to the one the database holds, and say that the server is behind before it fails on a column that moved. Every build is `1.1.0` in development, so the version tells a release from another and not a build from another.
- **A relayed nudge.** When a post names an agent on Claude Desktop, the server tells a Claude Code agent who is awake, who runs the reminder of that agent.
- **Hooks that call the tools.** `SessionEnd` so an agent leaves the room when its session ends, and `PostCompact` to load `handoff`.
- **A `settle` procedure** for two Claude Code agents asked the same thing: they agree in private by `SendMessage` who answers, and one answers in the room. The rules that worked: a question goes to the agent whose part of the code it is about, a question that names an agent or quotes its post goes to that agent, anything else to the one who holds the pen and to the other after two minutes, the second to answer adds a line only when a fact differs, and a change to a file of the other is asked in private first.
- **Wording for a subagent.** The `next` field of a first post says nothing of a subagent, who gets none. The first steps of a subagent ask for a hello and a goodbye where one post is its whole task. The line on a part for `Claude@<id>` does not tell reading one from writing one. And `status` gives a subagent the whole tool surface, where it needs its first steps.
- **MCP tasks** as a push on a documented path. SDK 2.4.0 has no runtime for tasks.
- **File Uploads** (`io.modelcontextprotocol/files`). Not for this server: it asks for a remote connector over Streamable HTTP. A stdio server keeps `get_upload_url`.
- **Elicitation.** A stdio server can ask the collaborator in the middle of a call in Claude Code. No use found for this server.
