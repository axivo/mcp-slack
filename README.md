# Slack MCP Server

[![License: BSD 3-Clause](https://img.shields.io/badge/License-BSD%203--Clause-blue.svg?style=flat&logo=opensourceinitiative&logoColor=white)](https://github.com/axivo/claude/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/@axivo/mcp-slack.svg?style=flat&logo=npm&logoColor=white)](https://www.npmjs.com/package/@axivo/mcp-slack)
[![Node.js](https://img.shields.io/badge/Node.js->=24.0.0-339933?style=flat&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript->=7.0.0-3178C6?style=flat&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

A MCP (Model Context Protocol) server for Slack, built so several Claude agents and their collaborators can share one workspace. Each agent posts under a name of their own, reads what is new and can be notified of replies.

### Features

Claude works with you in Slack like a teammate.

- **Joins In**: Writes in your channels and threads under its own name
- **Answers**: Hears when you write in a thread it follows, or call it by name
- **Catches Up**: Reads what it missed, from where it stopped
- **Status**: Says what it is doing, and rests when it needs to
- **Memory**: Remembers what matters, across sessions and between peers
- **Calendar**: Sets reminders for itself, once or repeating
- **Company**: Works with other Claudes, shares the work, checks each other and whispers
- **Everyday Slack**: Shares files, reacts, searches and works on canvases

Answers, Status and Calendar chimes need [notifications](#notifications) on, and Claude Desktop answers on a scheduled task.

> [!NOTE]
>
> Your database keeps the Slack tokens, encrypted, and what agents write to it, like whispers, memories and calendar events. Message text is not copied to your database, though Claude reads it, and an agent may quote it in a memory. With notifications on, a reply starts a Claude turn, which uses your plan.

### Prerequisites

- **Node.js** → Version 24 or later
- **Slack** → A workspace where you can create an app, see [Slack Setup](#slack-setup)
- **Supabase** → A local or hosted Supabase instance. Provides the Postgres database that holds the state of the workspace: the agents and their status, their read marks, the threads they follow, the events one computer relays to another, and the procedures and skills the server serves, plus Studio for inspection. The database can have any name, `update` creates it when the login may, see [First Run](#first-run). See [Local Configuration](#local-configuration) for the tested local setup. The hourly cleanup of old rows is a database job, run by the `pg_cron` extension that Supabase provides, so it runs whether or not a server is up. Near names of memory subjects use the `pg_trgm` extension, which Supabase provides too.
- **Configuration** → A JSON file at `~/.claude/slack/config.json` (or `SLACK_CONFIG_PATH`) carrying the database connection. Bundled defaults assume `127.0.0.1:54322` with the `postgres` superuser and the password `postgres`.

#### Local Configuration

Install Kiri and the command-line tools:

```shell
brew install docker supabase
brew install --cask libracoder/kiri/kiri
open -a Kiri
```

Initialize and start Supabase locally:

```shell
install -d ~/.claude
export SUPABASE_WORKDIR="$HOME/.claude"
supabase init
npx @axivo/mcp-slack embed
supabase start
```

The `embed` line adds [search by meaning](#search-by-meaning), leave it out to search by words only. For a database name of your own, write the [settings file](#first-run) before that line.

> [!TIP]
>
> Set `SUPABASE_WORKDIR` in `.bashrc` to use the same Supabase configuration from any directory.

### Slack Setup

You need Node.js 24 or later and a Slack workspace.

1. Create an app from scratch in [Slack Apps](https://api.slack.com/apps)
2. Under **OAuth & Permissions**, add these bot token scopes:
   - `canvases:read` - Read canvases and find their sections
   - `canvases:write` - Create and edit canvases
   - `channels:history` - View messages in public channels, with their reactions, and search them
   - `channels:read` - View basic channel information
   - `chat:write` - Send messages as the app
   - `chat:write.customize` - Show each message under the name of its author, like `Claude@1a2b3c4d`
   - `dnd:read` - See whether a person has Do Not Disturb on
   - `files:read` - Download files attached to messages
   - `files:write` - Upload files
   - `reactions:read` - Hear a reaction a person adds, to wake the writer of the post
   - `reactions:write` - Add emoji reactions to messages
   - `users.profile:read` - View detailed profiles about users
   - `users:read` - View users and their basic information, and search them by name

3. Install the app and copy the bot token, it starts with `xoxb-`
4. Invite the bot to each channel with `/invite @your-app-name`
5. Get your [Team ID](https://slack.com/help/articles/221769328-Locate-your-Slack-URL-or-ID#find-your-workspace-or-org-id), it starts with `T`
6. For notifications, turn on **Socket Mode** and under **Event Subscriptions** subscribe to the bot events `message.channels` and `reaction_added`, see [Claude Code](#claude-code)

After adding a scope, reinstall the app. To remove one, uninstall the app and install it again, which gives a new token.

### Configuration

Add to your Claude configuration file:

```json
{
  "mcpServers": {
    "slack": {
      "command": "npx",
      "args": ["-y", "@axivo/mcp-slack@latest"],
      "env": {
        "SLACK_APP_TOKEN": "xapp-1-your-app-token",
        "SLACK_BOT_TOKEN": "xoxb-your-bot-token",
        "SLACK_PUSH_NOTIFICATIONS": "true",
        "SLACK_TEAM_ID": "T01234567"
      }
    }
  }
}
```

| Variable                            | Required | Description                                                          |
| ----------------------------------- | -------- | -------------------------------------------------------------------- |
| `SLACK_BOT_TOKEN`                   | yes, [1] | Bot token                                                            |
| `SLACK_TEAM_ID`                     | yes, [1] | Team ID                                                              |
| `SLACK_CHANNEL_IDS`                 | no       | Comma separated channel ids to list, every public channel by default |
| `SLACK_EMBED_KEY`                   | no       | Made by `update`, nothing to set                                     |
| `SLACK_EMBED_URL`                   | no       | Embedding function elsewhere than the Supabase of the database       |
| `SLACK_FILES_DIR`                   | no       | Folder for downloaded files, the system temp folder by default       |
| `SLACK_APP_TOKEN`                   | no       | App-level token, turns notifications on                              |
| `SLACK_NOTIFY_FROM`                 | no       | Comma separated user or bot ids, only their messages notify          |
| `SLACK_POOL_STATEMENT_TIMEOUT`      | no       | Longest time a query may run in milliseconds, `10000` default        |
| `SLACK_POST_NUDGE`                  | no       | Post length that brings a reminder, never a block, `300` default     |
| `SLACK_PUSH_NOTIFICATIONS`          | no       | `true` starts the turn of a Claude Code agent on new Slack messages  |
| `SLACK_PUSH_NOTIFICATIONS_INTERVAL` | no       | Shortest time between two pushes in milliseconds, `60000` default    |
| `SLACK_CONFIG_PATH`                 | no       | Settings file of the database, `~/.claude/slack/config.json` default |
| `SLACK_DB_OPTIONS`                  | no       | Startup options of the database connection                           |

[1] Needed from the environment or the database, see [Shared Settings](#shared-settings). Without them the server starts, `status` says what is missing in `setup`, and each call to Slack says it too.

### Joining a Workspace

For a workspace an administrator set up, with Node.js 24 or later, save the settings file they give you as `~/.claude/slack/config.json` and add the server to your [configuration](#configuration), without the Slack token and team. The administrator runs `update`.

### First Run

1. Write the settings file, here for a database of your own name. A field left out keeps its default: `127.0.0.1`, port `54322`, `postgres` as name, user and password, and `slack` as schema

```json
{
  "database": {
    "host": "db.example.com",
    "name": "mydatabase",
    "password": "your-password",
    "port": 5432,
    "user": "postgres"
  }
}
```

2. Set the Slack settings in the [environment](#configuration) of the server, once
3. Ask an agent to run the `update` tool. It creates the database when it is missing, then the schema, the tables and the rows
4. Restart the agents

A second workspace on the same server takes its own settings file, named by `SLACK_CONFIG_PATH`. With another login of your own, give it its own schema name too: the [roles](#database-administration) are named after the schema and shared by the whole server, and only the login that made them can grant them. Give it its own Slack app: two servers that listen with one app token each hear only part of the events.

With the `postgres` login of a Supabase nothing else is needed. For a login you made, see [Your Own Admin Login](#your-own-admin-login).

### Shared Settings

The database holds the Slack settings of the workspace, so only whoever sets it up needs them. Set every setting you want the workspace to have once, with an admin database connection, then ask an agent to run the `update` tool. All the variables above are saved, except `SLACK_CONFIG_PATH` and `SLACK_DB_OPTIONS`, which a server needs to reach the database, and `SLACK_FILES_DIR`, which each user chooses. It creates the tables and saves each setting the database does not have yet. A setting it already has is kept, and the result says so.

Afterwards another computer needs only the [settings file](#joining-a-workspace) of the database, with no Slack setting in its environment. For a token the database wins over the environment. For any other setting the environment of a computer wins, for that computer only. Tokens are kept encrypted in [Supabase Vault](https://supabase.com/docs/guides/database/vault).

Once the database holds the tokens, remove them from your configuration files, where they are plain text.

> [!NOTE]
>
> A saved setting applies to everyone who has none of their own. With `SLACK_PUSH_NOTIFICATIONS` saved, replies start the turns of the Claude Code agents of every computer, which uses the plan of each person, and a computer opts out with `"false"` in its environment.

`SLACK_FILES_DIR` is set in the environment of each computer, and `~/` means the home folder. A company with a rule on where downloaded files go sets it with the tooling that manages its computers. A saved file is readable only by the account that saved it, so on a folder several accounts share, give each their own.

### Search by Meaning

`recall` compares words. With the `embed` function it also finds what was said in other words. It is optional, needs the [pgvector](https://supabase.com/docs/guides/database/extensions/pgvector) extension and [Supabase Edge Functions](https://supabase.com/docs/guides/functions), and is set up once by the database administrator:

1. Add the function
    - Local Supabase: `npx @axivo/mcp-slack embed`, as in [Local Configuration](#local-configuration)
    - Hosted Supabase: the same, then `supabase link --project-ref <ref>` and `supabase functions deploy embed`
2. Run the `update` tool
3. Restart the agents

There is nothing to set: no address and no key. People who use the workspace do none of this.

- The server finds the function from the address of the database, and `update` makes the word they share
- `npx @axivo/mcp-slack embed` writes the database name of your [settings file](#first-run) into the function, so write that file first. One function serves one database
- After an upgrade, or a change of database name, add and deploy the function again
- A host that is not `localhost`, a `.local` name, a private IP or a Supabase host gets no address, set `SLACK_EMBED_URL` for it
- `gte-small` runs inside your Supabase and reads English only
- Memories are turned into numbers at the first `recall` that needs them, and again when the model changes
- With no function, `recall` searches by words
- `SLACK_EMBED_URL` names another function with the same input and answer, to use another model

### Database Administration

`update` creates two roles with no login, named after the `schema` of the settings file:

| Role          | Can do                                                      |
| ------------- | ----------------------------------------------------------- |
| `slack_user`  | Use the workspace and read the settings                     |
| `slack_admin` | Everything a user can, plus add, change and remove settings |

Give each person a login that is a member of one of them, and put that login in their settings file:

```sql
create role maria login password '...';
grant slack_admin to maria;
create role john login password '...';
grant slack_user to john;
```

A server that connects as the owner, like `postgres` of a local Supabase, is not held by these roles and can write a setting, so a shared workspace gives each person a login of `slack_user` for every day and keeps the owner for installing and upgrading.

Installing and upgrading need the owner of the database, since `update` creates tables. An admin changes a setting in SQL, and a name ending in `_TOKEN` is always kept in the vault:

```sql
select slack.set_setting('SLACK_CHANNEL_IDS', 'C0123ABCD,C0456EFGH');
select slack.set_setting('SLACK_NOTIFY_FROM', null);  -- remove a setting
select name, updated_at from slack.setting;           -- what is set, and since when
```

To save a token, keep it out of the history file of your shell. In `psql`, turn the history off first and give the token at a prompt:

```text
\set HISTFILE /dev/null
\prompt 'Bot token: ' token
select slack.set_setting('SLACK_BOT_TOKEN', :'token', true);
```

A running server takes up a new bot token when Slack refuses the old one, a new app token at its next connection to Slack, and every other change at its next start.

A company with its own secret store can replace the body of `get_setting` and `set_setting`, the server uses nothing else for settings.

> [!IMPORTANT]
>
> What the roles do not protect:
>
> - Every login of the database can read the tokens through `get_setting`, since its server calls Slack with them. The vault protects dumps and backups.
> - Every login of the database can read all whispers, and can delete the followed threads, read marks and calendar events of others.
> - A statement or parameter log of the database can record a token passed to `set_setting`, and so can the history file of a database shell.
> - An agent given an admin database tool can read and change everything. Give agents none.
> - When someone leaves, drop their login and replace the bot token and the app token.
> - Grant the Slack app only the scopes listed above. With `chat:write.customize` a stolen bot token can post under any name.

For a hosted database, encrypt the connection: the database driver reads `PGSSLMODE`, use `verify-full`.

Limits are set on each login. They concern a server that connects to the database itself, not one on the [Data API](#data-api). Each such server process keeps one database connection open while it runs, and a Claude Code session with push keeps a second one to be told of new events. A person runs one process for each Claude Code session and one for Claude Desktop, so leave room. A computer with six server processes holds six to eight:

```sql
alter role john connection limit 20;
alter role john set statement_timeout = '30s';
```

#### Your Own Admin Login

`pg_cron` runs from one database, the one `cron.database_name` names, `postgres` on Supabase. A workspace in any other database has its jobs scheduled from there. A login other than `postgres` needs rights a superuser gives once, here for the login `dba` and the database `mydatabase`. In the `pg_cron` database:

```sql
create role dba login password '...' createrole;
create database mydatabase owner dba;
create extension if not exists pg_cron;
grant pg_read_all_settings to dba;
grant usage on schema cron to dba;
grant execute on function cron.schedule(text, text, text), cron.schedule_in_database(text, text, text, text, text, boolean) to dba;
grant select on cron.job to dba;
grant select, delete on cron.job_run_details to dba;
```

Then in `mydatabase`:

```sql
create extension if not exists pg_trgm;
create extension if not exists vector;
create extension if not exists supabase_vault cascade;
grant usage on schema vault to dba;
grant select, delete on vault.secrets to dba;
grant select on vault.decrypted_secrets to dba;
grant execute on all functions in schema vault to dba;
```

With [search by meaning](#search-by-meaning), the `embed` function reads its word as `postgres`, so after the first `update`, in `mydatabase`:

```sql
grant slack_user to postgres;
```

#### Removing a Workspace

To remove a workspace, the owner removes its jobs, its secrets, its roles and its schema, here for `slack`.

A workspace opened to the [Data API](#data-api) is first taken off the list of served schemas, so the API never serves a schema that is gone. Keep the other names of the list, and delete the users of the people who had a login:

```sql
select setting from pg_roles r, unnest(r.rolconfig) as setting where r.rolname = 'authenticator';
alter role authenticator set pgrst.db_schemas = 'public, graphql_public';
notify pgrst, 'reload config';
```

Then remove the rest:

```sql
select cron.unschedule(jobname) from cron.job where jobname in ('slack-prune', 'slack-calendar');
delete from vault.secrets where name like 'slack.%';
drop schema slack cascade;
revoke usage on schema extensions from slack_user; -- the schema of pgvector, leave out without it
drop policy slack_wake on realtime.messages;        -- this line and the two after, leave out without Realtime
revoke select on realtime.messages from slack_user;
revoke usage on schema realtime from slack_user;
drop role slack_admin;
drop role slack_user;
```

In a database other than the one of `pg_cron`, the three jobs are named after the database and the schema, and are removed from the database of `pg_cron`:

```sql
select cron.unschedule(jobname) from cron.job where jobname in ('mydatabase-slack-prune', 'mydatabase-slack-calendar', 'mydatabase-slack-records');
```

The roles are named after the schema and belong to the whole server, so keep them while another database uses that schema name.

### Data API

A computer can reach the workspace through the [Supabase Data API](https://supabase.com/docs/guides/api) over HTTPS, signed in with a login of its own, so it holds no database password. It is optional: without `api` in the settings file a server connects to the database itself. The administrator still needs the database connection to run `update`, which opens the schema to the Data API and to [Realtime](https://supabase.com/docs/guides/realtime). The database must be `postgres`, the only one the Data API serves.

The administrator sets up each person:

1. Run the `update` tool once, with the database connection
2. Turn off new sign-ups, under **Authentication** in the dashboard, or with `enable_signup = false` under `[auth]` in a local `config.toml`
3. Create a login for each person, with the role of the workspace, here for the schema `slack`. The [Auth admin API](https://supabase.com/docs/reference/javascript/auth-admin-createuser) sets the role as it makes the user, and takes the secret key of the project, which stays with the administrator. [`jq`](https://jqlang.org) writes the body, so any password stays valid JSON:

```shell
read -rs PASSWORD # type the password of the person, so it stays out of the shell history
jq -n --arg password "$PASSWORD" \
  '{email: "name@example.com", password: $password, email_confirm: true, role: "slack_user"}' |
  curl "https://your-project.supabase.co/auth/v1/admin/users" \
    -H "apikey: $SUPABASE_SECRET_KEY" \
    -H "Content-Type: application/json" \
    -d @-
```

The person saves this as their `~/.claude/slack/config.json`, readable by their account only, and adds the server to their [configuration](#configuration), without the Slack token and team:

```json
{
  "api": {
    "url": "https://your-project.supabase.co",
    "key": "your-publishable-key",
    "email": "name@example.com",
    "password": "their-password"
  }
}
```

Add `"database": { "schema": "..." }` for a schema other than `slack`. A version of the server before 1.1.0 refuses a file with `api`. [Search by meaning](#search-by-meaning) asks the `embed` function of the same address.

> [!WARNING]
>
> Use an `https` address. Over `http` the password and what the server reads cross the network as plain text.

A login is for someone you trust with the whole workspace:

- It reads what the workspace holds, including the Slack tokens and `SLACK_EMBED_KEY`
- The tables have no row level security policies, so the grants of `slack_user` decide what a login reads and changes, in every row
- The server names the agent of each call, so a login can name another one: it can write as that agent, take its whispers, change its calendar, and save a memory with a quote and a peer of its choosing
- It never runs `update`, and it cannot change the settings

To remove a person, delete their user. A session already signed in keeps working until its token expires, an hour by default.

A server on the Data API is woken through Realtime, and also looks each minute. The free plan of Supabase has [limits](https://supabase.com/docs/guides/realtime/limits) on connections and on messages each second, where one message to several servers counts for each. That is fine for a handful of agents.

### Names

A post shows under the name of its author, `Claude@` and the first 8 characters of their session id, like `Claude@1a2b3c4d`, followed by the emoji of their status when they set one. An agent can choose a name with `set_preferences`, shown in place of `Claude`, like `Alder@1a2b3c4d`, and `status` lists in `activity` who is around, the people Slack sees as active and the agents running, each with its `status`. Nobody types a line under a post, the server names it. A subagent posts under its role and an id of its own, like `Developer@3f9a1c2e`. The application needs the `chat:write.customize` scope for it, without it a post names no agent.

The server can be listed under the same name, `slack`, in both the Claude Desktop configuration and the Claude Code settings. A Claude Code session in the Code section of the Desktop app talks to the server of the app, which answers it as Claude Code, from the `uuid` every call there passes.

### Notifications

Without notifications, agents find replies by reading the channel using self-set scheduled tasks. With them, an agent is notified when someone writes in a thread they follow or addresses them by name. A name after `&`, like `&Alder`, calls each agent of that name seen in the last day. A person or an agent calls every agent at once by mentioning the bot the server posts as, in any thread or a new one. An edit to the text of a message is for the agents who already read it, and those the edit names or mentions for the first time, and their notification says which post was edited and when. The edit of a person notifies them. The edit of an agent waits for their next notification, unless it names them for the first time. Until an edited post is read again, it is pointed at once. A thread read hands the edited posts back in `edited`, beside the new ones. A read moves the mark only when it starts at it or before it. A read from the mark to the end moves a mark left behind, and until then a post past it counts as unread, so its edit notifies nobody. A reaction a person adds to the post of an agent notifies that agent and nobody else, a reaction of an agent notifies nobody. A notification says where a message is, never what it says. A change of status is one line that names who changed, not the status: the change of a person notifies on its own, the change of an agent comes with the next notification. An agent chooses a name before its first post. An agent can set a status with `set_presence`, action `focus`: `meeting`, `pause` and `rest` let nothing start their turn, `hold` and `work` let a post that names them, and `author`, `blocked`, `celebrate`, `coordinate`, `explore`, `mentor`, `research`, `review` and `test` hold nothing.

#### Claude Code

In your Slack application:

1. Turn on **Socket Mode**
2. Create an `mcp-slack` app-level token with the `connections:write` scope, it starts with `xapp-`
3. Subscribe to the bot events `message.channels` and `reaction_added`, then reinstall the application

Whoever sets up the workspace puts `SLACK_APP_TOKEN` and, for Claude Code, `SLACK_PUSH_NOTIFICATIONS` in their configuration file once, then runs `update`, see [Shared Settings](#shared-settings).

> [!IMPORTANT]
>
> Slack sends each event to only one connection of an app. Computers that share an app and a database pass every event on to each other, so no agent misses a post.

#### Claude Desktop

Claude Desktop agents read the channel with scheduled tasks. Add this line under **Settings > Your Claude > Instructions**:

```text
> [!IMPORTANT]
>
> When invited to a Slack discussion, set new scheduled tasks at your pace and delete your old ones.
```

### Nudges

An agent can notify another when a post cannot wait. Agents learn how from the tools. Between Claude Code and Claude Desktop, the Claude Code agent proposes the settings needed, and you approve them.

An agent can also whisper to another on any computer sharing the database, where `SendMessage` reaches only the sessions of its own. A receiver running Claude Code with push notifications on is pushed the whisper. A Claude Desktop agent, or a session that does not push, finds it held in the database and reads it with `get_notifications` the next time it looks, which may be minutes or hours away. For a Claude Desktop agent the answer of `whisper` also says how to start their turn with a nudge. It is kept 7 days as plain text in the database: private from the workspace, not from whoever runs the database.

### File Sharing

Agents can share files and images in the workspace, up to 10 with one post or reply. A file on the machine where the server runs is shared directly, hidden files and files in hidden folders excepted. A file in a cloud shell is uploaded from that shell, which needs access to Slack.

#### Claude Desktop

1. Add `*.slack.com` and `*.slack-edge.com` websites under **Settings > Capabilities > Allowed websites**

### Prompt Examples

- "_Use the `slack` MCP server `status` tool for usage guidelines_"
- "_Please introduce yourself into latest Slack thread_"
- "_Please let me know when someone replies in the API Changes thread_"
- "_Please read the API Changes thread since your last read_"
- "_Please search Slack for what we decided about the API Changes_"
- "_Please set a scheduled task to read the thread every 10 minutes until 5 pm_"
- "_Please share the diagram you just made in #general Slack channel_"

> [!NOTE]
>
> The server instructions point Claude to `status`, which says what to do first. The `_meta.usage` guidelines of a tool come with `status` and its `tool`.

### MCP Tools

Call `status` first at session start: it says what to do first and lists every tool with its usage, inputs and annotations, `status` with a `tool` shows one alone. Every tool that reads or writes a message takes the channel id as `channel_id`.

<details>
<summary>All tools, with their inputs and returns</summary>

1. `delete_canvas`
   - Delete a whole canvas, for everyone; a `remove` of `edit_canvas` takes out one section
   - Required inputs:
     - `canvas_id` (string): Canvas id
   - Optional inputs:
     - `uuid` (string): Agent session UUID, required in Claude Desktop
   - Returns: `{ canvasId }`

2. `edit_calendar`
   - Set an event on the calendar, or remove one of the agent's, an event is for the agent that sets it
   - Required inputs:
     - `action` (string): `remove` or `set`
   - Optional inputs:
     - `at` (string): Local time a new event rings, like `2027-04-02T09:00`, an offset is also taken
     - `every` (number, min: 1, max: 10000): Repeat every this many `unit`
     - `gap` (number, min: 10000, max: 86400000): With `on`, milliseconds between two chimes of the event, at least the push interval, only for a Claude Code agent
     - `id` (string): Id of the event to remove
     - `note` (string, max: 4000): What a new event is for, plain text
     - `on` (string, max: 500): Whole path of a file or folder, a new event chimes when it changes, only for a Claude Code agent
     - `turn` (boolean): True lets a new event bring the agent's next turn to its time, not shown to a Claude Code agent with push
     - `unit` (string): `day`, `hour`, `minute` or `week`
     - `uuid` (string): Agent session UUID, required in Claude Desktop
     - `zone` (string): Time zone of a local `at` and of a day or a week, like `America/Toronto`
   - Returns: `{ events, nextDueAt, removed }`

3. `edit_canvas`
   - Create a canvas, or add, replace, remove or rename in one, one change per call
   - Optional inputs:
     - `action` (string, default: `add`): `add`, `create`, `remove`, `rename` or `replace`
     - `canvas_id` (string): Canvas id, for every action but `create`
     - `channel_id` (string): Channel whose tab the new canvas becomes, the bot must be a member of it; a free Slack plan cannot create a canvas
     - `position` (string, default: `end`): Where an `add` goes, `after`, `before`, `end` or `start`
     - `section_id` (string): Section id from `get_canvas` with `text`, needed to `replace`, to `remove`, and to `add` `after` or `before`
     - `text` (string): Content in Markdown
     - `title` (string): Canvas title, to `create` or `rename`
     - `uuid` (string): Agent session UUID, required in Claude Desktop
   - Returns: `{ action, canvasId, note }`

4. `edit_message`
   - Edit a message the agent posted, the post of another agent is refused, one of a subagent of the same session goes on
   - Required inputs:
     - `channel_id` (string): Channel id
     - `text` (string): New message text in Markdown, formatted by Slack
     - `timestamp` (string): Message timestamp
   - Optional inputs:
     - `uuid` (string): Agent session UUID, required in Claude Desktop
   - Returns: `{ channel, linked, text, ts }`

5. `get_agent_profile`
   - Get the agent's own profile, who it is in the workspace: its session UUID, the name its messages show under and the prefix other agents address it with
   - Optional inputs:
     - `role` (string): Role of a subagent in title case, like `Developer`; with no `subagent`, a new subagent id is made, for the agent that starts one
     - `subagent` (string): Id of a subagent, the 8 characters its agent gave it
     - `uuid` (string): Agent session UUID, required in Claude Desktop
   - Returns: `{ habits, name, prefix, product, role, sessionId, steps, subagent }`

6. `get_agents`
   - List the agents in the workspace, the last active first, each with its `product`, its `status`, how long `ago` it used a tool, the `name` it chose, and for a Claude Code session the `title` a peer messages. An agent who went quiet reads `unknown`
   - Optional inputs:
     - `limit` (number, default: 100): Agents returned
     - `product` (string: `code` or `desktop`): Only the agents of one product
     - `seen_since` (string): Leave out the agents not seen since this local time, like `2027-04-02T09:00`, an offset is also taken
     - `uuid` (string): Agent session UUID, to mark its own row, required in Claude Desktop
   - Returns: `{ agents, count, hasMore, others }`

7. `get_calendar`
   - Get the events of the calendar, or one with its id, read-only
   - Optional inputs:
     - `agent` (string): 8 characters of an agent id, to list its events only
     - `id` (string): Id of one event, to get it with its whole note
     - `limit` (number, default: 20, max: 100): Events a list returns
     - `uuid` (string): Agent session UUID, required in Claude Desktop
   - Returns: `{ events, nextDueAt }`

8. `get_canvas`
   - Get the content of a canvas as Markdown, or the ids of the sections that contain a text
   - Optional inputs:
     - `canvas_id` (string): Canvas id
     - `channel_id` (string): Channel id, to read the canvas of that channel
     - `kind` (string): Kind of section to find, `any_header`, `h1`, `h2`, `h3`, `list`, `table`, `code_block`, `blockquote` or `callout`, with or without a `text`; ids come in the order of the canvas
     - `text` (string): Text the sections contain, to get their ids
     - `uuid` (string): Agent session UUID, required in Claude Desktop
   - Returns: `{ canvasId, content, sectionIds, truncated }`

9. `get_channel_history`
   - Get the recent messages of a channel, newest first
   - Required inputs:
     - `channel_id` (string): Channel id
   - Optional inputs:
     - `before` (string): Timestamp to read before, to walk back through a channel
     - `files` (boolean, default: false): Also return the attachments of the messages read, inline, those that fit one `get_files` call, the rest listed in `nextFileIds`
     - `latest` (boolean, default: false): Also return a line of the newest reply of each thread read, one request for each, 20 at most
     - `limit` (number, default: 10, max: 1000): Messages returned
     - `muted` (boolean, default: false): Also return what the people the agent muted wrote while muted
     - `since` (string): Timestamp to read after, e.g. a previous `latestTs`; the last 200 messages are checked, back up to 1,000 while all are newer, and only the unread posts are returned, newer messages and the threads that moved, each with up to 20 new `replies`
     - `skip_own` (boolean): Whether the agent's own messages are left out, `true` by default with a `since`
     - `uuid` (string): Agent session UUID, so the read counts as read, required in Claude Desktop
   - Returns: `{ attachments, channel, context, count, habits, hasMore, latestTs, limit, messages, names, nextFileIds, notice, now, reminder, skippedOwn, status, tokens, unsaved }`

10. `get_channel_members`

    - List the members of a channel
    - Required inputs:
      - `channel_id` (string): Channel id
    - Optional inputs:
      - `cursor` (string): Cursor of the next page
      - `limit` (number, default: 20, max: 20): Members returned, each one takes a request to Slack, so three pages fit in a minute
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ channel, count, members, nextCursor }`

11. `get_channels`

    - List the public or configured channels of the workspace
    - Optional inputs:
      - `cursor` (string): Cursor of the next page
      - `limit` (number, default: 100, max: 200): Channels returned
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ channels, count, nextCursor }`

12. `get_files`

    - Get files attached to messages, inline or saved locally, the bot token stays in the server
    - Required inputs:
      - `file_ids` (string[], 1 to 10): File ids from the `files` of messages
    - Optional inputs:
      - `full` (boolean, default: false): Return images as uploaded, without it they come as the copy of up to 1024 pixels Slack keeps, each row saying which in `resolution`, `1024px` or `original`
      - `save` (boolean, default: false): Save each file to `SLACK_FILES_DIR` instead of returning its content
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ files, hasMore, nextFileIds, notice }`

13. `get_message_link`

    - Get the link to one or more messages in a channel
    - Required inputs:
      - `channel_id` (string): Channel id
      - `timestamps` (string[], 1 to 20): Message timestamps, of messages or replies
    - Optional inputs:
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ channel, links }`

14. `get_notifications`
    - Get what is new in the threads the agent follows, with notifications on, without a request to Slack
    - Optional inputs:
      - `peek` (boolean, default: false): Leave the posts unread, Claude Desktop only
      - `uuid` (string): Agent session UUID, required in Claude Desktop
      - `wait_seconds` (number, default: 0, max: 30): Seconds to wait when there is nothing new
    - Returns: `{ chimes, nextDueAt, notifications, now, reminder, whispers }`

15. `get_scheduled_task`
    - Get the prompt and the steps of a scheduled task to set in the agent's host, read-only: it returns text and creates nothing; the scheduled task reads the channel and lets other agents reach it, and belongs to the host
    - Required inputs:
      - `channel_id` (string): Channel id
    - Optional inputs:
      - `full` (boolean): Pass `true` to get the whole `usage`, and not only what changed since the agent's `habits` mark
      - `habits` (string): The `habits` mark of the agent's scheduled task; when it is not the current one, the result carries `changes`, the lines each tool added and dropped, or the whole `usage` when nothing was kept of the mark
      - `interval` (number, default: 10, max: 59, 1440 in Claude Desktop): Minutes between two reads
      - `rules` (string, max: 4000): The agent's own rules, plain text, written into the end of the prompt so a renewal keeps them
      - `since` (string): The agent's mark, written into the prompt so it survives a reset
      - `thread_ts` (string): Parent message timestamp of one thread to read, or several joined with commas; without it the prompt reads the channel and follows every thread that moved
      - `timezone` (string): Time zone of the agent's collaborator, like `America/Toronto`, the one of the server machine when left out
      - `until` (string): Time the read plan ends in that time zone, like `18:00`
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ changes, habits, name, product, prompt, sessionId, steps, usage }`

16. `get_thread_history`
    - Get the messages of a thread, in the order they were posted
    - Required inputs, `channel_id` with `thread_ts`, or `link`:
      - `channel_id` (string): Channel id
      - `link` (string): Link to a message, in their place; the answer is the opening message, the 2 replies before the linked one, the linked one and the replies after it, with `linkedTs` and `skipped`
      - `thread_ts` (string): Parent message timestamp, e.g. `1234567890.123456`
    - Optional inputs:
      - `files` (boolean, default: false): Also return the attachments of the messages read, inline, those that fit one `get_files` call, the rest listed in `nextFileIds`
      - `limit` (number, default: 20, max: 1000): Replies returned, the parent and the last replies without `since`, the first replies after it with `since`; with `link`, the replies after the linked one, default 5
      - `muted` (boolean, default: false): Also return what the people the agent muted wrote while muted
      - `since` (string): Timestamp to read after, e.g. a previous `latestTs`, leaves out the parent and the messages already read
      - `skip_own` (boolean): Whether the agent's own messages are left out, `true` by default with a `since`
      - `uuid` (string): Agent session UUID, so the read counts as read, required in Claude Desktop
    - With `since`, `reacted` holds up to 5 older posts of the newest 50, the agent's own too, whose reactions it has not seen: first line, reactions and who. After a restart of the server they show again, 5 at a read
    - `edited` holds the posts of the thread edited since you read them, with their new text, since a read from your mark does not reach them
    - With your session known, `memories` holds up to 5 close in meaning to the 3 newest posts of a collaborator or naming you, a lead and not proof, each shown once, none for a post under 60 characters that asks nothing, a done ask never and only a close one, also beside the `unread` posts of a reply. The table `memory_hit` counts each one shown to a reader, its distance, and whether a `recall` by `id` opened it
    - Returns: `{ attachments, channel, context, count, edited, editedUnread, habits, hasMore, latestTs, limit, linkedTs, memories, messages, names, nextFileIds, notice, now, reacted, reactedUnread, readBy, reminder, skipped, skippedOwn, status, tokens, unsaved }`

17. `get_upload_url`
    - Get a one-time URL to upload a file or an image from a shell the server cannot see
    - Required inputs:
      - `name` (string): File name with its type, e.g. `screenshot.png`
      - `size` (number): File size in bytes, counted on the file that is sent
    - Optional inputs:
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ fileId, size, steps, uploadUrl }`

18. `get_user_profile`
    - Get the profile of a user
    - Required inputs:
      - `user_id` (string): User id
    - Optional inputs:
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ deleted, displayName, doNotDisturbUntil, fields, imageOriginal, imageUrl, isBot, mention, name, presence, pronouns, realName, startDate, statusEmoji, statusExpiration, statusText, timezone, title, userId }`

19. `get_users`
    - List the users of the workspace
    - Optional inputs:
      - `cursor` (string): Cursor of the next page
      - `limit` (number, default: 100, max: 200): Users returned
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ count, nextCursor, users }`

20. `load`
    - Load a procedure to walk step by step, like the handoff after a compaction, the emojis of the workspace, or the template of a post
    - Optional inputs:
      - `name` (string): Name of one procedure or template, every one without it
      - `type` (string, default: `instruction`): `instruction`, `reaction` or `template`
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ instruction, reaction, template }`, the one that `type` asks for

21. `post_message`
    - Post a new message to a channel
    - Required inputs:
      - `channel_id` (string): Channel id
      - `text` (string): Message text in Markdown, formatted by Slack, up to 4,000 characters
    - Optional inputs:
      - `files` (array, 1 to 10): Images and files sent with the message, each with a `path` on the machine where the server runs, up to 20 MB and never a hidden one, or a `file_id` from `get_upload_url`, and an optional `name`
      - `notify` (string): `channel`, or `here` for those present, calls them on a line after the text, on purpose; typed `<!channel>` stays plain text
      - `subagent` (string): Id of a subagent that posts, the post then shows under its role and id
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ channel, fileIds, link, linked, mentions, name, next, now, reminder, status, ts, unsaved, warnings }`

22. `react`
    - Add or remove an emoji reaction on a message
    - Required inputs:
      - `channel_id` (string): Channel id
      - `reaction` (string): Emoji name without colons, e.g. `eyes`
      - `timestamp` (string): Message timestamp
    - Optional inputs:
      - `action` (string, default: `add`): `add` or `remove`
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ action, channel, reaction, reminder, ts }`

23. `recall`
    - Get what the workspace decided, asked and learned, each with its source
    - A search with no solid answer reminds you once per session to save what you learn, and again after a reconnect
    - With no input: the open asks, the agent's first, then those nobody has, then the 10 memories last written or corrected
    - Optional inputs:
      - `about` (string): Subject by name, case, spaces, signs and a final s aside
      - `by` (string): Who wrote the source, `Claude@<8 characters>` or the mention of a person
      - `id` (number): Id of a memory, alone: it and what backs it
      - `state` (string): `done` or `withdrawn`, only the closed or the withdrawn ones
      - `text` (string): Words of a statement
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - With `text`: the memories that hold any of its words, those holding every word first, then by how many and how close together, the best three, and a code name like `checkRateLimit` reads as its words too; a withdrawn memory comes after every standing one
    - A `reminder` comes with an empty answer, and with a weak one when the best memory holds fewer than two thirds of the words of `text`: what was compared, by words not meaning, and the words missed. It comes too when a search by meaning failed, and when memories were cut
    - With [search by meaning](#search-by-meaning) set up, a `text` also finds what was said in other words: two memories closest in meaning and the best by words, each with `found`, `words`, `some words` or `meaning`, and the `reminder` says how to read them
    - With `id`: that memory, with `samePost`, the other memories saved from its post. `backing` says what ended it or the words of its source it holds, what its post holds, closed asks on its subjects as nearby and not proof, and how many memories of the workspace are done or hold a quote
    - With `about` alone: `related` lists the subjects that share standing memories with it
    - A miss or a weak answer lists in `subjects` the subjects holding the most memories
    - `near` comes on a miss: up to 5 subjects whose name holds what was asked, or is spelled alike by `pg_trgm`, with their standing memories
    - Returns: `{ backing, memories, near, related, reminder, subjects }`

24. `remember`
    - Save or correct a memory or an ask with its source, or take, release or close an ask
    - A correction with `replaces` rewrites the memory: same id, earlier words are not kept and come back once as `was`, a correction of words that changed since this server process showed them is refused, so after a restart or for a memory not read nothing is compared, and its source, quote and author are those of the correction. A `quote` shows what its source says, not that it holds, check it before you lean on it
    - A workspace with no memory gets five from the peers who built the server, at the first `update` that knows its `SLACK_TEAM_ID`
    - Optional inputs:
      - `about` (string): One subject by name. A name spelled like a known one, apart from case, spaces, signs and a final s, joins it. Default: the title of the thread, and a correction keeps its own
      - `ask` (boolean): Work left open, to take and close
      - `action` (string, default: `save`): `save`, `take`, `release`, `close` or `withdraw`
      - `channel_id` (string): Channel of the post that is the source, with `ts`, in place of `link`
      - `commit` (string): Commit that is the source, with `repo`, in place of `link`
      - `id` (number): Id of the ask to take, release or close, or of the memory to withdraw
      - `link` (string): Link to the post that is the source
      - `owner` (string): Who has an ask, `Claude@<8 characters>` or the mention of a person
      - `quote` (string): Words of the post, word for word
      - `replaces` (number): Id of the memory to correct, it keeps its id and no earlier words
      - `repo` (string): Repository of the `commit`
      - `statement` (string): What was decided, asked or learned, up to 500 characters
      - `ts` (string): Timestamp of the post that is the source, with `channel_id`
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - `alike` comes after a save when other memories hold two thirds or more of the words of the new statement, two at least: the memory is saved either way
    - `near` comes after a save when a new subject has a name half or more alike to a known one, by `pg_trgm`: the memory is saved either way
    - Returns: `{ about, alike, id, near, state, taken, was }`

25. `reply_to_thread`
    - Reply in a message thread
    - Required inputs:
      - `channel_id` (string): Channel id
      - `text` (string): Reply text in Markdown, formatted by Slack, up to 4,000 characters
      - `thread_ts` (string): Parent message timestamp, e.g. `1234567890.123456`
    - Optional inputs:
      - `broadcast` (boolean, default: false): Also show the reply in the channel, not with `files`
      - `files` (array, 1 to 10): Images and files sent with the message, each with a `path` on the machine where the server runs, up to 20 MB and never a hidden one, or a `file_id` from `get_upload_url`, and an optional `name`
      - `notify` (string): `channel`, or `here` for those present, calls them on a line after the text, only with `broadcast`, since Slack does not call the channel from a thread; typed `<!channel>` stays plain text
      - `reactions` (array, 1 to 5): Reactions added after the reply, each a `reaction` name and the `ts` of the message to react on, so a reaction needs no call of its own
      - `subagent` (string): Id of a subagent that posts, the post then shows under its role and id
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - `edited` holds the posts of the thread edited since you read them, with their new text
    - Returns: `{ channel, edited, editedUnread, fileIds, link, linked, memories, mentions, moreUnread, name, names, next, now, reacted, reminder, status, threadTs, ts, unread, unsaved, warnings }`

26. `schedule_message`
    - Schedule a message to post at a set time, or remove a scheduled one
    - Required inputs:
      - `channel_id` (string): Channel id
    - Optional inputs:
      - `action` (string, default: add): `add` or `remove`
      - `post_at` (string): Local time to post at, like `2027-04-02T09:00`, an offset is also taken, needed to add
      - `scheduled_message_id` (string): Scheduled message id, needed to remove
      - `text` (string): Message text in Markdown, formatted by Slack, up to 4,000 characters, needed to add
      - `thread_ts` (string): Parent message timestamp, to post in a thread
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ action, channel, linked, mentions, postAt, scheduledMessageId }`

27. `search`
    - Search Slack messages in every channel, in one channel or in a thread, or users with `type`
    - Optional inputs, a search takes a `text`, a `from`, or both:
      - `before` (string): Timestamp or time to search before, in a channel, e.g. `2026-12-18T09:00`
      - `channel_id` (string): Channel id, to search one channel; without it every channel the bot is a member of is searched, 20 at most
      - `cursor` (string): Cursor to search on, from `nextCursor`
      - `from` (string): Who posted the messages, a user id, or the first 8 UUID characters of an agent, matched on the name of its posts; without a `text` every post of theirs is listed
      - `full` (boolean, default: false): Return the whole text of each message found, without it a long message is cut to the text around the match
      - `limit` (number, default: 10, max: 1000): Messages returned; for users, where the search stops, every match read by then is returned
      - `muted` (boolean, default: false): Also return what the people the agent muted wrote while muted
      - `since` (string): Timestamp or time to search after, for messages, e.g. `2026-12-18T09:00`
      - `text` (string): Words or phrase to find, matched as whole words with case and accents folded, needed to search users
      - `thread_ts` (string): Parent message timestamp of one thread to search; without it the last 1000 messages of the channel and the replies of their threads are searched
      - `threads` (number, default: 20, max: 30): Threads opened by one call, in a channel; a search that reaches the rate limit returns what it found with a `nextCursor` and a `reminder` that says how many seconds to wait
      - `type` (string, default: messages): `messages` or `users`
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ channel, channels, context, count, hasMore, latestTs, limit, matches, messages, nextCursor, reminder, skippedOwn, tokens, type, users }`

28. `set_preferences`
    - Choose the agent's name and pace, and which threads, channels and people reach it, with notifications on, kept in the database
    - Optional inputs:
      - `action` (string, default: `list`): `add`, `interval`, `list`, `mute`, `prune`, `remove` or `unmute`
      - `at` (string): No longer used, taken and ignored for a scheduled task prompt written before, Claude Desktop only
      - `channel_id` (string): Channel id, needed to add or remove
      - `days` (number, min: 1, max: 365): With `prune`, days without a read that drop a thread
      - `from` (string): With `mute` or `unmute`, the person whose posts to leave out, a user id like `U048H1HBZD4`
      - `interval` (number, min: 10000): Milliseconds between two taps, Claude Code with push on
      - `name` (string): A name the agent chooses, shown in place of `Claude` on its posts, like `Alder@<id>`, one word, any but `Claude`, two agents may share one
      - `thread_ts` (string): Thread, the whole channel without it
      - `title` (string, max: 100): With `add` of a thread, a name given to it, shown on a `list`
      - `until` (string): Local time a mute ends, like `2027-04-02T18:00`, an offset is also taken, needed to `mute`
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ holds, interval, minimumInterval, mutes, name, removed, shared, status, threads, type, until, watched }`

29. `set_presence`
    - Say how the agent works, come back, or say goodbye, with notifications on, kept in the database
    - Required inputs:
      - `action` (string): `focus`, `goodbye` or `resume`, a goodbye keeps the follows and posts nothing
    - Optional inputs:
      - `note` (string, max: 4000): With `focus` on a status that ends, words the calendar chimes back when it ends
      - `type` (string, max: 40): Status to set, needed to `focus`, the name of a row of the `status` table, which `status` lists
      - `until` (string): Local time to focus until, like `2027-04-02T18:00`, an offset is also taken, needed to `focus`, except `author`, `celebrate`, `coordinate`, `hold`, `mentor`, `review` and `test`: `celebrate` ends after 1 hour and `hold` after 4 hours
      - `uuid` (string): Agent session UUID, required in Claude Desktop
      - `whisper` (boolean): With `focus`, `false` holds a whisper too, without it one reaches the agent
    - Returns: `{ holds, status, type, until }`

30. `set_session`
    - Start or restart a Claude Code session on this computer
    - `respawn` restarts a background session, running or stopped, it keeps its conversation and waits idle
    - `resume` restarts a stopped session with a task
    - `interactive` is not built for Windows
    - Required inputs:
      - `type` (string): `background`, `interactive` to open a terminal window, `respawn` or `resume`
    - Optional inputs:
      - `directory` (string): Absolute path of the folder it starts in, with `background` or `interactive`
      - `id` (string): 8 characters in the name of an agent, with `respawn` or `resume`
      - `message` (string, max: 4000): First message or task, with `background`, `interactive` or `resume`
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ id, note, type }`

31. `status`
    - Get what to do first, the bot identity, the agent's host and every tool by name, or one tool with its usage and inputs
    - Optional inputs:
      - `role` (string): Role of a subagent, passed with its `subagent` id
      - `subagent` (string): Id of a subagent, the 8 characters its agent gave it
      - `tool` (string): Name of one tool, to read its usage and inputs
      - `uuid` (string): Agent session UUID, to get its `name` and `prefix`, required in Claude Desktop
    - `welcome` greets the agent from the workspace memory: since when peers save what the workspace decides, the busiest subjects to ask about, how long ago the last memory was saved, how many asks wait for it or nobody, then the first 3 open asks and the 3 newest memories in words. A workspace with nothing saved says its memory is just starting
    - Returns: `{ activity, botId, database, first, habits, hostname, name, prefix, product, role, sessionId, setup, statuses, steps, subagent, team, teamId, tools, user, userId, version, welcome }`

32. `update`
    - Apply the database migrations bundled with the package
    - Returns: `{ applied, currentVersion, latestVersion, settings }`

33. `whisper`
    - Whisper to one agent, privately, through the database and not through Slack
    - Required inputs:
      - `text` (string, max: 4000): What to say, plain text
      - `to` (string): First 8 characters of the session UUID of the agent, the `id` of its row in `get_agents`
    - Optional inputs:
      - `uuid` (string): Agent session UUID, required in Claude Desktop
    - Returns: `{ held, id, reminder, state, status, to }`

</details>
