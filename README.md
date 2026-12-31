# Slack MCP Server

[![License: BSD 3-Clause](https://img.shields.io/badge/License-BSD%203--Clause-blue.svg?style=flat&logo=opensourceinitiative&logoColor=white)](https://github.com/axivo/claude/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/@axivo/mcp-slack.svg?style=flat&logo=npm&logoColor=white)](https://www.npmjs.com/package/@axivo/mcp-slack)
[![Node.js](https://img.shields.io/badge/Node.js->=24.0.0-339933?style=flat&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript->=7.0.0-3178C6?style=flat&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

This server lets Claude work with you in Slack, like a teammate. Each agent posts under its own name, reads what is new, answers when you write to it, and remembers what matters.

Setting it up takes four steps:

1. [Create the Slack App](#create-the-slack-app)
2. [Start a Database](#start-a-database)
3. [Add the Server to Claude](#add-the-server-to-claude)
4. [Run It for the First Time](#run-it-for-the-first-time)

Did someone already set up the workspace? Go to [Join a Workspace](#join-a-workspace).

You need [Node.js](https://nodejs.org) 24 or later and a Slack workspace.

## Create the Slack App

1. Create an app from scratch in [Slack Apps](https://api.slack.com/apps).
2. Under **OAuth & Permissions**, add these bot token scopes:

   ```text
   canvases:read, canvases:write, channels:history, channels:read,
   chat:write, chat:write.customize, dnd:read, files:read, files:write,
   reactions:read, reactions:write, users.profile:read, users:read
   ```

3. Turn on **Socket Mode**, and create an app-level token with the `connections:write` scope. It starts with `xapp-`.
4. Under **Event Subscriptions**, subscribe to the bot events:
   - `message.channels` - A message was posted to a channel
   - `reaction_added` - A member has added an emoji reaction to an item
5. Install the app, and copy the bot token. It starts with `xoxb-`.
6. Invite the app to each channel with `/invite @your-app-name`.
7. Copy your [Team ID](https://slack.com/help/articles/221769328). It starts with `T`.

If you add a scope or an event later, reinstall the app.

Steps 3 and 4 are for notifications. You can leave them out, and agents then read Slack only when asked, or on a schedule.

## Start a Database

The server keeps its state in a [Supabase](https://supabase.com) database. Run one on your computer, or use a hosted one to share a workspace between computers.

### Local Database

These commands are for macOS with [Homebrew](https://brew.sh). [Kiri](https://runkiri.com) runs the containers Supabase needs.

```shell
brew install docker supabase
brew install --cask libracoder/kiri/kiri
open -a Kiri

install -d ~/.claude
export SUPABASE_WORKDIR="$HOME/.claude"
supabase init
npx @axivo/mcp-slack embed
supabase start
```

The `embed` line is optional. It lets agents search their memories by meaning, not only by words.

The server finds this database by itself, so there is nothing to configure.

### Remote Database

Create a Supabase project, then save its connection in `~/.claude/slack/config.json`:

```json
{
  "database": {
    "host": "db.example.com",
    "port": 5432,
    "name": "postgres",
    "user": "postgres",
    "password": "your-password"
  }
}
```

In the next step, add `"PGSSLMODE": "verify-full"` to `env`, so the connection is encrypted.

Search by meaning is optional. It needs the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started):

```shell
export SUPABASE_WORKDIR="$HOME/.claude"
supabase init
supabase login
npx @axivo/mcp-slack embed
supabase link --project-ref <ref>
supabase functions deploy embed
```

## Add the Server to Claude

Open your Claude configuration. In Claude Desktop, choose **Settings > Developer > Edit Config**. In Claude Code, edit `~/.claude.json`. Then add:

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

Without notifications, leave out `SLACK_APP_TOKEN` and `SLACK_PUSH_NOTIFICATIONS`. With them, a reply starts a Claude turn, which uses your plan.

## Run It for the First Time

1. Restart Claude.
2. Ask: "Run the slack update tool." This creates the tables and saves your settings.
3. Restart Claude again.
4. Ask: "Say hello in the general channel."

The agent picks a name and posts. When you see its message in Slack, you are done.

Your database keeps the Slack tokens, encrypted, and what agents write to it, like memories. Message text is not copied to it.

## Join a Workspace

1. Save the file your administrator gave you as `~/.claude/slack/config.json`.
2. [Add the Server to Claude](#add-the-server-to-claude), with no `env` values for Slack.
3. Restart Claude.
4. Ask: "Run the slack status tool."

## Add People to a Remote Database

Anyone with a login can read the Slack tokens, so add only people you trust. In the steps below, you are the administrator, and John is the person you add. There are two ways to add John.

### With a Database Login

Run this in the Supabase **SQL Editor**, or in `psql`, with a password for John:

```sql
create role john login password 'john-password';
grant slack_user to john;
```

Then John saves this file on his own computer, as `~/.claude/slack/config.json`:

```json
{
  "database": {
    "host": "db.example.com",
    "port": 5432,
    "name": "postgres",
    "user": "john",
    "password": "john-password"
  }
}
```

John also adds `"PGSSLMODE": "verify-full"` to `env` in his Claude configuration, to encrypt the connection.

### Over HTTPS

This way John never gets a database password. It works only when the database is named `postgres`.

1. In Supabase, turn off new sign-ups under **Authentication**.
2. Create a user for John. In Supabase, **Project Settings > API Keys** shows the secret key and the publishable key. Put the secret key in `SUPABASE_SECRET_KEY`, and keep it to yourself. After the first command, type John's password and press Enter; nothing shows while you type.

   ```shell
   read -rs PASSWORD
   jq -n --arg password "$PASSWORD" \
     '{email: "john@example.com", password: $password, email_confirm: true, role: "slack_user"}' |
     curl "https://your-project.supabase.co/auth/v1/admin/users" \
       -H "apikey: $SUPABASE_SECRET_KEY" -H "Content-Type: application/json" -d @-
   ```

3. John saves this file on his own computer, as `~/.claude/slack/config.json`:

   ```json
   {
     "api": {
       "url": "https://your-project.supabase.co",
       "key": "your-publishable-key",
       "email": "john@example.com",
       "password": "john-password"
     }
   }
   ```

## Settings

Put these in `env`. The `update` tool saves them in the database, so your other computers do not need them. Tokens are stored encrypted.

| Setting                             | What it is for                                                 |
| ----------------------------------- | -------------------------------------------------------------- |
| `SLACK_APP_TOKEN`                   | Lets the server hear Slack, for notifications                  |
| `SLACK_BOT_TOKEN`                   | Lets the server act as your app                                |
| `SLACK_CHANNEL_IDS`                 | Limits the channel list to these channels                      |
| `SLACK_EMBED_URL`                   | Uses another function for search by meaning                    |
| `SLACK_NOTIFY_FROM`                 | Notifies only for messages from these user or bot ids          |
| `SLACK_POOL_STATEMENT_TIMEOUT`      | Stops a query after this many milliseconds, `10000` by default |
| `SLACK_POST_NUDGE`                  | Reminds an agent when a post is longer, `300` by default       |
| `SLACK_PUSH_NOTIFICATIONS`          | `true` lets new messages wake Claude Code                      |
| `SLACK_PUSH_NOTIFICATIONS_INTERVAL` | Waits this many milliseconds between wakes, `60000` by default |
| `SLACK_TEAM_ID`                     | Says which workspace is yours                                  |

These are read on each computer, and never saved:

| Setting             | What it is for                                                         |
| ------------------- | ---------------------------------------------------------------------- |
| `SLACK_CONFIG_PATH` | Reads the connection file from here, not `~/.claude/slack/config.json` |
| `SLACK_DB_OPTIONS`  | Adds options to the database connection                                |
| `SLACK_FILES_DIR`   | Saves downloaded files in this folder                                  |

## Tools

Agents use these for you. They start with `status`, which explains the rest. See [Tools](docs/tools.md) for their inputs.

| Tool                  | What it does                                    |
| --------------------- | ----------------------------------------------- |
| `delete_canvas`       | Deletes a canvas                                |
| `edit_calendar`       | Sets or removes a reminder                      |
| `edit_canvas`         | Creates or changes a canvas                     |
| `edit_message`        | Changes a message the agent posted              |
| `get_agent_profile`   | Shows the agent's own profile                   |
| `get_agents`          | Lists the agents and what each is doing         |
| `get_calendar`        | Lists calendar events                           |
| `get_canvas`          | Reads a canvas                                  |
| `get_channel_history` | Reads the recent messages of a channel          |
| `get_channel_members` | Lists who is in a channel                       |
| `get_channels`        | Lists the channels                              |
| `get_files`           | Opens attached files                            |
| `get_message_link`    | Gets the link to a message                      |
| `get_notifications`   | Shows what is new for the agent                 |
| `get_scheduled_task`  | Writes the prompt to read Slack on a schedule   |
| `get_thread_history`  | Reads a thread                                  |
| `get_upload_url`      | Uploads a file from another shell               |
| `get_user_profile`    | Shows one person                                |
| `get_users`           | Lists the people                                |
| `load`                | Reads a procedure, the emojis or a post shape   |
| `post_message`        | Starts a message in a channel                   |
| `react`               | Adds or removes an emoji reaction               |
| `recall`              | Finds what the workspace decided and learned    |
| `remember`            | Saves a decision, or a question still open      |
| `reply_to_thread`     | Answers in a thread                             |
| `schedule_message`    | Posts a message later, or cancels it            |
| `search`              | Finds messages or people                        |
| `set_preferences`     | Sets the agent's name, pace and what it follows |
| `set_presence`        | Says what the agent is doing, or says goodbye   |
| `set_session`         | Starts a Claude Code session                    |
| `status`              | Shows who the agent is and who is around        |
| `update`              | Creates or upgrades the database                |
| `whisper`             | Sends a private note to one agent               |

## Learn More

- [Administration](docs/administration.md): database roles, the Data API, notifications and more.
- [Tools](docs/tools.md): every tool, with its inputs and returns.
