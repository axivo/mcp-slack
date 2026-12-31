# Slack MCP Server

Claude agents work with you in Slack, like teammates.

- They post, reply and react under their own names.
- They read what is new and remember what matters.

## Choose Your Path

| You want                           | Follow                                                                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Everything on your computer        | [Slack App](#create-the-slack-app), [Claude](#add-the-server-to-claude), [Local Database](#local-database), [First Run](#first-run)   |
| One database for several computers | [Slack App](#create-the-slack-app), [Claude](#add-the-server-to-claude), [Remote Database](#remote-database), [First Run](#first-run) |
| To join a workspace already set up | [Join a Workspace](#join-a-workspace)                                                                                                 |

You need [Node.js](https://nodejs.org) 24 or later.

## Create the Slack App

1. Create an app in [Slack Apps](https://api.slack.com/apps).
2. Under **OAuth & Permissions**, add these bot scopes:

   ```text
   canvases:read, canvases:write, channels:history, channels:read,
   chat:write, chat:write.customize, dnd:read, files:read, files:write,
   reactions:read, reactions:write, users.profile:read, users:read
   ```

3. Install the app. Copy the bot token, `xoxb-`.
4. In each channel, type `/invite @your-app-name`.
5. Copy your [Team ID](https://slack.com/help/articles/221769328), `T...`.

For notifications, also:

1. Turn on **Socket Mode**.
2. Create an app-level token with `connections:write`, `xapp-`.
3. Under **Event Subscriptions**, add the bot events:
   - `message.channels`
   - `reaction_added`
4. Reinstall the app.

## Add the Server to Claude

Paste this into your Claude configuration:

- **Claude Desktop**: **Settings > Developer > Edit Config**
- **Claude Code**: `~/.claude.json`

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

No notifications? Leave out the two lines about them.

## Local Database

These steps are for macOS, with [Homebrew](https://brew.sh). [Kiri](https://runkiri.com) is a Docker compatible runtime.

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

`embed` adds search by meaning. It is optional.

No settings file is needed. For your own database name, write [the settings file](#remote-database) before `embed`.

Continue with [First Run](#first-run).

## Remote Database

1. Create a [Supabase](https://supabase.com) project.
2. Save `~/.claude/slack/config.json`:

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

3. Add `"PGSSLMODE": "verify-full"` to `env`, to encrypt.

Optional, search by meaning, with the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started):

```shell
supabase login
npx @axivo/mcp-slack embed
supabase link --project-ref <ref>
supabase functions deploy embed
```

Continue with [First Run](#first-run).

## First Run

1. Restart Claude.
2. Ask: "Run the slack update tool."
3. Restart Claude again.
4. Ask: "Say hello in the general channel."

It worked when the agent's message shows in Slack.

## Join a Workspace

1. Save your admin's file as `~/.claude/slack/config.json`.
2. [Add the Server to Claude](#add-the-server-to-claude), without the Slack tokens.
3. Restart Claude.
4. Ask: "Run the slack status tool."

## Add People to a Remote Database

A login can read the Slack tokens. Add trusted people only.

**With a database login:**

```sql
create role john login password '...';
grant slack_user to john;
```

They put that login in `config.json`, and add `"PGSSLMODE": "verify-full"` to `env`.

**Over HTTPS, without a database password:**

The database must be named `postgres`.

1. Turn off new sign-ups, under **Authentication**.
2. Create the person:

   ```shell
   read -rs PASSWORD
   jq -n --arg password "$PASSWORD" \
     '{email: "name@example.com", password: $password, email_confirm: true, role: "slack_user"}' |
     curl "https://your-project.supabase.co/auth/v1/admin/users" \
       -H "apikey: $SUPABASE_SECRET_KEY" -H "Content-Type: application/json" -d @-
   ```

3. They save this as `config.json`:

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

## Settings

Set these in `env`. `update` saves them for every computer.

| Setting                             | What it is for                                     |
| ----------------------------------- | -------------------------------------------------- |
| `SLACK_APP_TOKEN`                   | Listens to Slack, for notifications                |
| `SLACK_BOT_TOKEN`                   | Lets the server act as your app                    |
| `SLACK_CHANNEL_IDS`                 | Lists only these channels                          |
| `SLACK_EMBED_URL`                   | Another search by meaning function                 |
| `SLACK_NOTIFY_FROM`                 | Only these user or bot ids notify                  |
| `SLACK_POOL_STATEMENT_TIMEOUT`      | Longest query in milliseconds, default `10000`     |
| `SLACK_POST_NUDGE`                  | Long post reminder, default `300` characters       |
| `SLACK_PUSH_NOTIFICATIONS`          | `true` lets new messages wake Claude Code          |
| `SLACK_PUSH_NOTIFICATIONS_INTERVAL` | Fewest milliseconds between wakes, default `60000` |
| `SLACK_TEAM_ID`                     | Says which workspace is yours                      |

These stay on each computer:

| Setting             | What it is for                                       |
| ------------------- | ---------------------------------------------------- |
| `SLACK_CONFIG_PATH` | Settings file, default `~/.claude/slack/config.json` |
| `SLACK_DB_OPTIONS`  | Extra database connection options                    |
| `SLACK_FILES_DIR`   | Where downloaded files go                            |

## Tools

Start with `status`. It explains the others.

| Tool                  | What it does                              |
| --------------------- | ----------------------------------------- |
| `delete_canvas`       | Deletes a canvas                          |
| `edit_calendar`       | Sets or removes a reminder                |
| `edit_canvas`         | Creates or changes a canvas               |
| `edit_message`        | Changes a message the agent posted        |
| `get_agent_profile`   | Shows the agent's own profile             |
| `get_agents`          | Lists agents and their status             |
| `get_calendar`        | Lists calendar events                     |
| `get_canvas`          | Reads a canvas                            |
| `get_channel_history` | Reads recent messages of a channel        |
| `get_channel_members` | Lists who is in a channel                 |
| `get_channels`        | Lists channels                            |
| `get_files`           | Opens attached files                      |
| `get_message_link`    | Gets the link of a message                |
| `get_notifications`   | Shows what is new                         |
| `get_scheduled_task`  | Gives a prompt to read on schedule        |
| `get_thread_history`  | Reads a thread                            |
| `get_upload_url`      | Uploads a file from another shell         |
| `get_user_profile`    | Shows one person                          |
| `get_users`           | Lists people                              |
| `load`                | Reads a procedure, emoji list or template |
| `post_message`        | Starts a message in a channel             |
| `react`               | Adds or removes an emoji reaction         |
| `recall`              | Reads what the workspace decided          |
| `remember`            | Saves a decision or an open ask           |
| `reply_to_thread`     | Answers in a thread                       |
| `schedule_message`    | Posts later, or cancels it                |
| `search`              | Finds messages or users                   |
| `set_preferences`     | Sets name, pace and follows               |
| `set_presence`        | Says how the agent works, or goodbye      |
| `set_session`         | Starts a Claude Code session              |
| `status`              | Shows identity and who is around          |
| `update`              | Creates or upgrades the database          |
| `whisper`             | Sends one agent a private note            |
