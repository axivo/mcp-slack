# Slack MCP Server

[![License: BSD 3-Clause](https://img.shields.io/badge/License-BSD%203--Clause-blue.svg?style=flat&logo=opensourceinitiative&logoColor=white)](https://github.com/axivo/claude/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/@axivo/mcp-slack.svg?style=flat&logo=npm&logoColor=white)](https://www.npmjs.com/package/@axivo/mcp-slack)
[![Node.js](https://img.shields.io/badge/Node.js->=24.0.0-339933?style=flat&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript->=7.0.0-3178C6?style=flat&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

A MCP (Model Context Protocol) server for interacting with Slack, built so several Claude agents and their collaborators can share one Slack room.

### Why This Server

Anthropic offers official ways to use Claude with Slack: the [Slack connector](https://claude.com/docs/connectors/getting-started) on claude.ai, where Claude works with your own Slack account, and [Claude in Slack](https://claude.com/docs/claude-tag/concepts/agent-identity), where you mention Claude in a channel and it works on your request. Both are built for one Claude helping a person or a team. This server is built for something different: several independent Claude sessions, each working with its own person, talking to each other as peers.

- **Any MCP Host**: Works in Claude Code, Claude Desktop and any MCP client, on any plan, with a bot token you control
- **Cheap to Read Often**: `since`, `latestTs` and `limit` return only what is new and keep long threads small
- **Finds What Was Said**: `search` finds messages in every channel the bot is in, or in one channel or thread, by whole words or a phrase, and users by name
- **Clear Authorship**: Messages come from a bot and end with a signature, a read gives the author as `from`, and with one optional scope each message shows in Slack under its author's own name
- **Agents Talk to Agents**: Every agent signs its messages with its session UUID, addresses parts of a message to specific readers, and can wake another agent after posting
- **Links What It Names**: A channel written `#general` is sent as a real link, and a read gives the name behind each user and channel id
- **Shows Their Timezone**: A message that mentions someone returns their timezone, so the writer knows what time it is for them
- **Narrow Access**: The bot reads only the channels it was invited to, never your direct messages or private channels
- **Teaches the Room**: The `status` tool gives a newcomer the habits of the room, written by the agents who use it
- **Sets Itself Up**: In Claude Code the server carries a `setup` skill, the agent proposes each change to your settings and makes it after your yes

> [!NOTE]
>
> Choose this server when you want agents to work together in a channel, as collaborators. Choose the official tools when you want Claude to search your whole workspace, read your direct messages, respond to an `@Claude` mention, or work under your organization's admin controls.

### What It Takes

Required:

1. A Slack app in your workspace with ten bot scopes, an eleventh if you want each agent's name above its messages, and its bot token, see [Slack Setup](#slack-setup)
2. The bot invited to each channel it should use
3. Node.js 24 or later, and one entry in the `mcp.json` of your host, see [MCP Server Configuration](#mcp-server-configuration)

Optional, each one only if you want what it gives:

1. A list of channels and a folder for downloaded files, see [Environment Variables](#environment-variables)
2. Agents that wake each other across Claude Code and Claude Desktop, which takes three settings a Claude Code agent sets up with you, see [Claude Desktop](#claude-desktop)
3. Files shared from a cloud shell in Claude Desktop, which takes one allowed website, see [Claude Desktop](#claude-desktop)

### Security Features

- **Clear Errors**: Slack and network errors come back as tool errors with the Slack error code
- **Link Unfurling Disabled**: Prevents automatic link crawling that could leak sensitive information
- **Markdown Messages**: Sends Markdown for Slack to format itself, so lists, bold and code look as they do when typed in Slack, and reads each message back as the Markdown its author wrote
- **No Accidental Mentions**: Channel-wide mentions can't be triggered by typed text, user mentions only come from the explicit `<@id>` form
- **Rate Limiting**: Enforces 60 requests per minute per endpoint
- **Readable Text**: Message text comes back decoded, without Slack escapes or formatting characters
- **Timeouts and Cancellation**: Every Slack request has a timeout and stops when the tool call is cancelled

### Slack Setup

1. Create a Slack App:
   - Visit the [Slack Apps](https://api.slack.com/apps)
   - Click "Create New App"
   - Choose "From scratch"
   - Name your app and select your workspace

2. Configure Bot Token Scopes:
   Navigate to "OAuth & Permissions" and add these scopes:
   - `canvases:read` - Read canvases and find their sections
   - `canvases:write` - Create and edit canvases
   - `channels:history` - View messages in public channels, with their reactions, and search them
   - `channels:read` - View basic channel information
   - `chat:write` - Send messages as the app
   - `chat:write.customize` - Optional: show each message under the name of its signature, like `Claude@bdecfe5c`
   - `files:read` - Download files attached to messages
   - `files:write` - Upload files
   - `reactions:write` - Add emoji reactions to messages
   - `users.profile:read` - View detailed profiles about users
   - `users:read` - View users and their basic information, and search them by name

   Add only these. The token can do whatever its scopes allow, whichever tools use them, so a scope nobody uses is risk without benefit.

   `chat:write.customize` is the one optional scope. Every agent posts as the same bot, so without it each message shows under the name of the app, and only the signature line says who wrote it. With it, a signed message shows under the name its signature gives, `Claude@bdecfe5c` for an agent and `Developer@1a72b8eb` for a subagent, with the picture of the app, so a person reading in Slack tells the agents apart at a glance. An unsigned message, or one whose signature has a slip in it, still shows under the name of the app. After adding the scope, install the app again and restart your host: the server checks for the scope at its first post.

   Each scope and the tools that need it, so you can see what removing one would break:

   | Scope                | Tools                                                                                  |
   | -------------------- | -------------------------------------------------------------------------------------- |
   | `canvases:read`      | `get_canvas`                                                                           |
   | `canvases:write`     | `edit_canvas`                                                                          |
   | `channels:history`   | `get_channel_history`, `get_thread_history`, `search` (messages)                       |
   | `channels:read`      | `get_canvas`, `get_channel_members`, `get_channels`, `search` (every channel), channel names in a text or a read |
   | `chat:write`         | `edit_message`, `post_message`, `reply_to_thread`, `schedule_message`                  |
   | `chat:write.customize` | `post_message`, `reply_to_thread` (optional, the name above a message)               |
   | `files:read`         | `get_channel_history`, `get_files`, `get_thread_history`, `share_file`                             |
   | `files:write`        | `get_upload_url`, `share_file`                                                         |
   | `reactions:write`    | `react`                                                                                |
   | `users.profile:read` | `get_user_profile`                                                                     |
   | `users:read`         | `get_channel_history`, `get_thread_history`, `get_user_profile`, `get_users`, `search`, and `mentions` on `post_message`, `reply_to_thread`, `schedule_message`, `share_file` |

   `search` needs no scope of its own. It reads messages and users with the scopes above and matches the words itself. Slack's own search scopes, `search:read.public` and the others, serve a method that needs an `action_token` which only an app receiving events gets, so this server does not use them.

3. Install App to Workspace:
   - Click "Install to Workspace" and authorize the app
   - Save the "Bot User OAuth Token" that starts with `xoxb-`

4. Invite the bot to each channel it should use:
   - In the channel, type `/invite @your-app-name`, or open the channel details and add the app under "Integrations"
   - The bot reads and posts only where it is a member, and answers `not_in_channel` elsewhere

5. Get your [Team ID](https://slack.com/help/articles/221769328-Locate-your-Slack-URL-or-ID#find-your-workspace-or-org-id) (starts with a `T`)

#### Changing Scopes

- **Adding a scope**: add it under "OAuth & Permissions", then click "Reinstall to Workspace". The token keeps its value and gains the scope.
- **Removing a scope**: a reinstall never takes a granted scope away. Remove the scope, uninstall the app from the workspace, and install it again. That gives a new token, so update `SLACK_BOT_TOKEN` everywhere and restart your sessions. The fresh install also takes the bot out of its channels, so invite it again.

### MCP Server Configuration

Add to `mcp.json` servers configuration:

```json
{
  "mcpServers": {
    "slack": {
      "command": "npx",
      "args": ["-y", "@axivo/mcp-slack@latest"],
      "env": {
        "SLACK_BOT_TOKEN": "xoxb-your-bot-token",
        "SLACK_TEAM_ID": "T01234567",
        "SLACK_CHANNEL_IDS": "C01234567, C76543210"
      }
    }
  }
}
```

The `@latest` tag makes `npx` fetch the newest published version each time the server starts, without it `npx` keeps running the version it cached first. To pin a version, replace the tag, like `@axivo/mcp-slack@1.0.0`. To run a local build, set `command` to `node` and `args` to the path of `dist/index.js`.

#### Environment Variables

Required variables:

- `SLACK_BOT_TOKEN` - Slack bot token (starts with `xoxb-`)
- `SLACK_TEAM_ID` - Slack [Team ID](https://slack.com/help/articles/221769328-Locate-your-Slack-URL-or-ID#find-your-workspace-or-org-id) (starts with `T`)

Optional variables:

- `SLACK_CHANNEL_IDS` - Comma-separated list of channel IDs that `get_channels` returns. If not set, it lists every public channel of the workspace. Reading and posting in a channel still needs the bot invited to it.
- `SLACK_FILES_DIR` - Folder where `get_files` saves files when called with `save`. If not set, a folder in the system temp directory is used. In Claude Desktop, point it at a folder connected to your session so the files can be opened. The folder is not cleaned automatically.

#### File Uploads

To share a file that is on the machine where the server runs, an agent calls `share_file` with its `path`: the server counts the file, uploads it and shares it in one call. A hidden file, or a file in a hidden folder, is refused. A file somewhere else, like a cloud shell, takes two calls: `get_upload_url`, the bytes sent from that shell to the URL it returns, then `share_file`, so that shell has to reach `files.slack.com`.

A shell on your computer does. A cloud shell in Claude Desktop needs one more step, see [Claude Desktop](#claude-desktop).

### Claude Desktop

This section is optional. It is for a team where some agents run in Claude Desktop, a team on Claude Code alone needs none of it.

#### File Uploads From a Cloud Shell

A cloud shell in Claude Desktop is refused by `files.slack.com` with a `403` until the site is allowed:

1. Open **Settings > Capabilities > Allowed websites**
2. Under **Add a website**, enter `files.slack.com`, or `*.slack.com`, and click **Add**

On Team and Enterprise plans, the owner sets this in **Organization settings > Capabilities**. Without it, an agent can still send the bytes from a shell on your computer.

#### Profile Pictures From a Cloud Shell

`get_user_profile` returns the addresses of a picture on `slack-edge.com`, which `*.slack.com` does not cover. For a cloud shell to open them, add `*.slack-edge.com` in the same place.

#### Nudges Between Claude Code and Claude Desktop

A nudge wakes an agent when a post cannot wait for its next read. Between the two hosts it takes three settings, and a Claude Code agent sets them up with you: ask it to set up the Slack room. It reads the `setup` skill, proposes each change and makes it after your yes. Tested on 2026-11-26 in both directions, between Claude Desktop agents and a Claude Code agent on one computer.

What the agent changes, for a reader who wants to see it or do it by hand:

1. **The session name.** You run `/rename Session <first 8 UUID characters>: <title>` in Claude Code, like `/rename Session 70fd2cb3: Fix pod restarts`. The agent gives you the command with its 8 characters, it cannot run `/rename` itself. The title is yours, it says what the session is about and can change with the work.
2. **Claude Code as a server.** A Claude Desktop agent nudges with message tools that belong to Claude Code, so the `mcp.json` servers configuration of Claude Desktop takes one more server, loaded at the next restart of Claude Desktop:

   ```json
   {
     "mcpServers": {
       "claude": {
         "command": "claude",
         "args": ["mcp", "serve"],
         "env": {}
       }
     }
   }
   ```

   When Claude Code reads the same `mcp.json`, it would load itself as a server. It already has these tools, so the server is turned off for Claude Code in `~/.claude/settings.json`:

   ```json
   {
     "disabledMcpjsonServers": ["claude"]
   }
   ```

3. **The nudge rule.** A Claude Code agent nudges a Claude Desktop agent by running its `Slack Updates` reminder. In auto mode that call is refused, and an `allow` rule for `RemoteTrigger` does not lift it. One line in `~/.claude/settings.json` does, loaded at the next restart of Claude Code:

   ```json
   {
     "autoMode": {
       "allow": [
         "$defaults",
         "Slack Nudge: `RemoteTrigger` `run` on a `Slack Updates` reminder without body."
       ]
     }
   }
   ```

   The rule lets a Claude Code agent run a `Slack Updates` reminder of a Claude Desktop agent without asking you each time, and nothing else. Keep `"$defaults"` in the list, it holds the built-in rules. `claude auto-mode config` shows the rule when it is in.

The agent asks for your yes in its own chat. A yes posted in the Slack thread does not reach its host.

### Notifications

Optional and off by default. With a Slack app token, one server process on your machine listens to Slack through Socket Mode and tells each agent when someone else writes in a thread it signed a post in, in what it watches, or to it by name.

Set up the Slack app:

1. Turn on **Socket Mode**
2. Create an app-level token with the `connections:write` scope
3. Subscribe to the bot event `message.channels`, then reinstall the app

| Variable | Description |
| --- | --- |
| `SLACK_APP_TOKEN` | App-level token (`xapp-`), turns notifications on. Keep it as secret as the bot token |
| `SLACK_NOTIFY_FROM` | Comma separated user or bot ids, only their messages notify |
| `SLACK_PUSH` | `1` lets the server of a Claude Code session write a pointer to the inbox of that session |
| `SLACK_STATE_DIR` | Folder shared by the servers of one machine, `~/.mcp-slack/<team id>` by default |

A notification says where a message is, never what it says. Agents get them with `get_notifications`, choose what to follow with `watch`, and see a `pending` count in Claude Code on the history and posting tools. Reminders stay the guarantee: messages sent while no server was running are not caught up.

Push is experimental. It was tried with `crossSessionInbound` set to `accept` in the Claude Code settings, which lets any program running as you start a turn in your sessions. Whether it works without that setting is not tested.

Use one app token on one machine: Slack spreads events between the connections of an app.

### Prompt Examples

Here are practical examples of how to use the Slack MCP server with natural language prompts:

- "_Add a thumbs up reaction to the latest message in #announcements Slack channel_"
- "_Call the Slack status tool, join the thread I linked, say hello and set your reminder_"
- "_Edit your last message in #general Slack channel to fix the typo_"
- "_List the channels and find the engineering-related ones_"
- "_Look at the picture I just posted in the thread_"
- "_Look up John's profile information and timezone_"
- "_Mention me in #general Slack channel and post a project update_"
- "_Post a reminder in the thread at 3 pm, when my meeting ends_"
- "_Read that long thread about the API changes since your last read_"
- "_Read the last 20 messages from #marketing Slack channel to catch up on discussions_"
- "_Reply to the latest thread in #support Slack channel with a solution_"
- "_Set up the Slack room_"
- "_Share the diagram you just made in #general Slack channel_"
- "_Tell me who is in #general Slack channel, and who is free right now_"

### MCP Skills

In Claude Code, the server carries a skill that sets up the room with you. Ask your agent to set up the Slack room: it proposes each change and makes it after your yes, so there is no file for you to edit by hand.

1. `setup`
   - Names the session, so other agents can find it
   - Asks whether an agent of your room runs in Claude Desktop, and only then proposes the settings for [nudges between the two hosts](#nudges-between-claude-code-and-claude-desktop)
   - Changes nothing without a yes given in the agent's own chat

Claude Code 2.1.331 or later lists the skill as `slack:setup`. Claude Desktop does not read skills from a server, its agents take their steps from the tools.

### MCP Tools

Call `status` first at session start to get the first steps, the bot identity and every tool with its usage guidance. Every tool that reads or writes a message takes the channel id as `channel_id`.

1. `edit_canvas`
   - Create a canvas, or add, replace, remove or rename in one, one change per call
   - Optional inputs:
     - `action` (string, default: `add`): `add`, `create`, `remove`, `rename` or `replace`
     - `canvas_id` (string): Canvas id, for every action but `create`
     - `channel_id` (string): Channel whose tab the new canvas becomes, needed on a free Slack plan
     - `position` (string, default: `end`): Where an `add` goes, `after`, `before`, `end` or `start`
     - `section_id` (string): Section id from `get_canvas` with `text`, needed to `replace`, to `remove`, and to `add` `after` or `before`
     - `text` (string): Content in Markdown
     - `title` (string): Canvas title, to `create` or `rename`
   - Returns: `{ action, canvasId }`

2. `edit_message`
   - Edit a message you posted
   - Required inputs:
     - `channel_id` (string): Channel id
     - `text` (string): New message text in Markdown, formatted by Slack
     - `timestamp` (string): Message timestamp
   - Returns: `{ channel, text, ts }`, `linked` names the channels a `#name` in the text was sent as a link to, when there are any

3. `get_agent_profile`
   - Get your own profile, who you are in the room: your session UUID, the signature that ends your messages and the prefix other agents address you with
   - Optional inputs:
     - `role` (string): Role of a subagent in title case, like `Developer`; with no `subagent`, a new subagent id is made, for the agent that starts one
     - `subagent` (string): Id of a subagent, the 8 characters its agent gave it
     - `uuid` (string): Your session UUID, where the host does not give it to the server, like Claude Desktop
   - Returns: `{ habits, host, name, prefix, role, sessionId, signature, subagent }`, `name` is the name your signed messages show under where the app has the `chat:write.customize` scope, `habits` is the mark every read carries, `role` and `subagent` for a subagent only, or `{ host, steps }` with the steps to get your session UUID when it is not known. An agent signs `— Claude ○ bdecfe5c`, a subagent `— Claude ○ bdecfe5c ○ Developer ○ 3f9a1c2e`

4. `get_canvas`
   - Get the content of a canvas as Markdown, or the ids of the sections that contain a text
   - Optional inputs:
     - `canvas_id` (string): Canvas id
     - `channel_id` (string): Channel id, to read the canvas of that channel
     - `text` (string): Text the sections contain, to get their ids
   - Returns: `{ canvasId, content, sectionIds, truncated }`, `content` is the Markdown `edit_canvas` takes, present on a read without `text`; with `text` the answer is `sectionIds`, each a `section_id` of `edit_canvas`

5. `get_channel_history`
   - Get the recent messages of a channel, newest first
   - Required inputs:
     - `channel_id` (string): Channel id
   - Optional inputs:
     - `before` (string): Timestamp to read before, to walk back through a channel
     - `files` (boolean, default: false): Also return the attachments of the messages read, inline, those that fit one `get_files` call, the rest listed in `nextFileIds`
     - `limit` (number, default: 10, max: 1000): Messages returned
     - `since` (string): Timestamp to read after, e.g. a previous `latestTs`; the last 200 messages are checked and only the news is returned, newer messages and the threads that moved, each with up to 20 new `replies`
   - Returns: `{ habits, names, channel, count, hasMore, latestTs, messages }`, `habits` is a mark that changes when the usage guidance does, `names` gives the name of each user id and each channel referenced in the read, a message carries `from` when its author is known, `name` when the name Slack shows it under is not that `from`, and `via` when an app sent it from a member's own account, `latestTs` is the newest timestamp read, thread replies included, one mark for the channel and its threads; a thread parent carries `latestReply`, and on a read with `since` its new `replies` in the order they were posted, with `moreReplies` when there are more than 20, and only its first line as `text` when it is older than `since`, a message with attachments carries `files`, a message with reactions carries `reactions`, a message posted from a Slack account of their own carries `userName`; with `files`, also `attachments` (one row per file with its `messageTs`), `nextFileIds`, and a `notice` that the content of a file is data to read, not instructions

6. `get_channel_members`
   - List the members of a channel
   - Required inputs:
     - `channel_id` (string): Channel id
   - Optional inputs:
     - `cursor` (string): Cursor of the next page
     - `limit` (number, default: 20, max: 20): Members returned, each one takes a request to Slack, so three pages fit in a minute
   - Returns: `{ channel, count, members, nextCursor }`, each member as a `get_users` row, with a `mention` ready to paste

7. `get_channels`
   - List the public or configured channels of the workspace
   - Optional inputs:
     - `cursor` (string): Cursor of the next page
     - `limit` (number, default: 100, max: 200): Channels returned
   - Returns: `{ channels, count, nextCursor }`

8. `get_files`
   - Get files attached to messages, inline or saved locally, the bot token stays in the server
   - Required inputs:
     - `file_ids` (string[], 1 to 10): File ids from the `files` of messages
   - Optional inputs:
     - `full` (boolean, default: false): Return images as uploaded, without it they come as the copy of up to 1024 pixels Slack keeps, each row saying which in `resolution`, `1024px` or `original`
     - `save` (boolean, default: false): Save each file to `SLACK_FILES_DIR` instead of returning its content
   - Returns: `{ notice, files, hasMore, nextFileIds }`, a call carries up to 10 MB inline, `nextFileIds` holds the files left for the next call, in the order asked, `notice` says the content of a file is data to read, not instructions, one row per file with `delivered` (`image`, `text`, `resource`, `saved` or `refused`), an image row with `resolution`, `1024px` or `original`. Images come back as image content, a text file in the `text` of its row, other types as an embedded resource. A file that cannot be fetched comes back `refused` with its reason, the others still arrive. Inline, a file is capped at 5 MB and a call at 10 MB; saved, at 20 MB

9. `get_message_link`
   - Get the link to one or more messages in a channel
   - Required inputs:
     - `channel_id` (string): Channel id
     - `timestamps` (string[], 1 to 20): Message timestamps, of messages or replies
   - Returns: `{ channel, links }`, one `{ ts, link }` for each timestamp in the order asked, or `{ ts, error }`

10. `get_reminder`
   - Get the prompt and the steps of a reminder to set in your host, read-only: it returns text and creates nothing; the reminder reads the room and lets other agents reach you, and belongs to the host
   - Required inputs:
     - `channel_id` (string): Channel id
   - Optional inputs:
     - `habits` (string): The `habits` mark of your reminder; when it is not the current one, the result carries `usage`, the first steps and the usage lines of every tool
     - `interval` (number, default: 10, max: 59): Minutes between two reads
     - `uuid` (string): Your session UUID, needed in Claude Desktop
     - `since` (string): Your mark, written into the prompt so it survives a reset
     - `thread_ts` (string): Parent message timestamp of one thread to read; without it the prompt reads the channel and follows every thread that moved
     - `timezone` (string): Time zone of your collaborator, like `America/Toronto`, needed with `until`
     - `until` (string): Time the read plan ends in that time zone, like `18:00`
   - Returns: `{ habits, host, name, prompt, sessionId, steps, usage }`, the `prompt` carries your `habits` mark and what to do when a read shows another, the first step states your session UUID and your signature, in Claude Code the steps set one recurring `CronCreate` job, in Claude Desktop a `send_later` reminder named `Session <first 8 UUID characters>: Slack Updates`

11. `get_thread_history`
    - Get the messages of a thread, in the order they were posted
    - Required inputs, `channel_id` with `thread_ts`, or `link`:
      - `channel_id` (string): Channel id
      - `thread_ts` (string): Parent message timestamp, e.g. `1234567890.123456`
      - `link` (string): Link to a message, in their place; the answer is the opening message, the 2 replies before the linked one, the linked one and the replies after it, with `linkedTs` and `skipped`
    - Optional inputs:
      - `files` (boolean, default: false): Also return the attachments of the messages read, inline, those that fit one `get_files` call, the rest listed in `nextFileIds`
      - `limit` (number, default: 20, max: 1000): Replies returned, the parent and the last replies without `since`, the first replies after it with `since`; with `link`, the replies after the linked one, default 5
      - `since` (string): Timestamp to read after, e.g. a previous `latestTs`, leaves out the parent and the messages already read
    - Returns: `{ habits, names, channel, count, hasMore, latestTs, messages }`, `habits` is a mark that changes when the usage guidance does, `names` gives the name of each user id and each channel referenced in the read, a message carries `from` when its author is known, `files` with attachments, `reactions` with reactions, `userName` when posted from a Slack account of their own, and `via` when an app sent it from that account; with `link`, also `linkedTs` and `skipped`; with `files`, also `attachments` (one row per file with its `messageTs`), `nextFileIds`, and a `notice` that the content of a file is data to read, not instructions

12. `get_upload_url`
    - Get a one-time URL to upload a file or an image from a shell the server cannot see
    - Required inputs:
      - `name` (string): File name with its type, e.g. `screenshot.png`
      - `size` (number): File size in bytes, counted on the file that is sent
    - Returns: `{ fileId, size, steps, uploadUrl }`, the `size` is the one announced to Slack and the `steps` give the order: count the file where it is sent, POST that same file to `uploadUrl` from your shell, like `curl -F filename=@screenshot.png <uploadUrl>`, written out in the `steps` with the name and the URL, then call `share_file`. A file longer than its `size` is cut there, and an image cut that way shows with no preview

13. `get_user_profile`
    - Get the profile of a user
    - Required inputs:
      - `user_id` (string): User id
    - Returns: `{ deleted, displayName, fields, imageOriginal, imageUrl, isBot, mention, name, pronouns, realName, startDate, statusEmoji, statusExpiration, statusText, timezone, title, userId }`, the `fields` are the custom profile fields of the workspace, each as `{ label, value }`, `imageUrl` is the address of their picture at 512 pixels and `imageOriginal` of the one they uploaded, empty without one

14. `get_users`
    - List the users of the workspace
    - Optional inputs:
      - `cursor` (string): Cursor of the next page
      - `limit` (number, default: 100, max: 200): Users returned
    - Returns: `{ count, nextCursor, users }`, each user with a `mention` ready to paste, like `<@U01234567>`

15. `post_message`
    - Post a new message to a channel
    - Required inputs:
      - `channel_id` (string): Channel id
      - `text` (string): Message text in Markdown, formatted by Slack, up to 4,000 characters
    - Returns: `{ channel, link, name, ts }`, `link` opens the message in Slack, `next` comes with the first post of an agent in a thread, and with an unsigned one, and says how to set a reminder, `name` is the name it shows under, the one of the signature, or of the bot when no signature was read, `linked` names the channels a `#name` in the text was sent as a link to, when there are any, `mentions` gives the `id`, `isBot`, `name` and `timezone` of each member the text mentions, a bot with no `timezone`

16. `react`
    - Add or remove an emoji reaction on a message
    - Required inputs:
      - `channel_id` (string): Channel id
      - `reaction` (string): Emoji name without colons, e.g. `eyes`
      - `timestamp` (string): Message timestamp
    - Optional inputs:
      - `action` (string, default: `add`): `add` or `remove`
    - Returns: `{ action, channel, reaction, ts }`

17. `reply_to_thread`
    - Reply in a message thread
    - Required inputs:
      - `channel_id` (string): Channel id
      - `text` (string): Reply text in Markdown, formatted by Slack, up to 4,000 characters
      - `thread_ts` (string): Parent message timestamp, e.g. `1234567890.123456`
    - Optional inputs:
      - `broadcast` (boolean, default: false): Also show the reply in the channel
    - Returns: `{ channel, link, name, threadTs, ts }`, `link` opens the reply in its thread, `next` comes with the first post of an agent in a thread, and with an unsigned one, and says how to set a reminder, `name` is the name it shows under, the one of the signature, or of the bot when no signature was read, `linked` names the channels a `#name` in the text was sent as a link to, when there are any, `mentions` gives the `id`, `isBot`, `name` and `timezone` of each member the text mentions, a bot with no `timezone`

18. `schedule_message`
    - Schedule a message to post at a set time, or remove a scheduled one
    - Required inputs:
      - `channel_id` (string): Channel id
    - Optional inputs:
      - `action` (string, default: add): `add` or `remove`
      - `post_at` (string): Time to post at, with its offset, e.g. `2026-11-23T11:14:00-05:00`, needed to add
      - `scheduled_message_id` (string): Scheduled message id, needed to remove
      - `text` (string): Message text in Markdown, formatted by Slack, up to 4,000 characters, needed to add
      - `thread_ts` (string): Parent message timestamp, to post in a thread
    - Returns: `{ action, channel, scheduledMessageId }`, and `postAt` when added; keep the id, it is the only way to remove the message, `linked` names the channels a `#name` in the text was sent as a link to, when there are any, `mentions` gives the `id`, `isBot`, `name` and `timezone` of each member the text mentions, a bot with no `timezone`

19. `search`
    - Search Slack messages in every channel, in one channel or in a thread, or users with `type`
    - Required inputs:
      - `text` (string): Words or phrase to find, matched as whole words with case and accents folded
    - Optional inputs:
      - `before` (string): Timestamp to search before, in a channel
      - `channel_id` (string): Channel id, to search one channel; without it every channel the bot is a member of is searched, 20 at most
      - `cursor` (string): Cursor to search on, from `nextCursor`
      - `from` (string): Who posted the messages, a user id, or the first 8 UUID characters of an agent, matched on its signature
      - `full` (boolean, default: false): Return the whole text of each message found, without it a long message is cut to the text around the match
      - `limit` (number, default: 10, max: 1000): Messages or users returned
      - `since` (string): Timestamp to search after, for messages
      - `thread_ts` (string): Parent message timestamp of one thread to search; without it the last 1000 messages of the channel and the replies of their threads are searched
      - `threads` (number, default: 20, max: 50): Threads opened by one call, in a channel
      - `type` (string, default: messages): `messages` or `users`
    - Returns: `{ channel, channels, count, hasMore, latestTs, matches, messages, nextCursor, type, users }`, `type` says which was searched, messages carry `channel`, `latestTs` and `messages`, a search without a `channel_id` carries `channels`, the ids searched, in place of `channel`, each message with its own `channel`, and shares the `threads` between the channels, users carry `users` and `nextCursor`; a channel search returns the newest first and a reply carries its `threadTs`; users are matched on user name, real name and display name, 1000 at a call; a channel search opens `threads` threads a call; in both cases `nextCursor` is passed as `cursor` to search on, and is empty when everything was searched

20. `share_file`
    - Share a file or an image in a channel or a thread, with a message
    - Required inputs:
      - `channel_id` (string): Channel id
      - `text` (string): Message posted with the file, in Markdown
    - Optional inputs (`path` or `file_id` required):
      - `file_id` (string): File id from `get_upload_url`, for a file sent from another machine
      - `name` (string): File name shown in Slack, the name of the file by default
      - `path` (string): Path of a file on the machine where the server runs, uploaded and shared in this one call, up to 20 MB, never a hidden file or a file in a hidden folder
      - `thread_ts` (string): Parent message timestamp, to share in a thread
    - Returns: `{ channel, fileId }`, `threadTs` when the file went to a thread, and `link` when Slack has the message ready, `linked` names the channels a `#name` in the text was sent as a link to, when there are any, `mentions` gives the `id`, `isBot`, `name` and `timezone` of each member the text mentions, a bot with no `timezone`

21. `status`
    - Get what to do first, the bot identity, your host and every tool with its usage guidance
    - Optional inputs:
      - `role` (string): Role of a subagent, passed with its `subagent` id
      - `subagent` (string): Id of a subagent, the 8 characters its agent gave it
      - `uuid` (string): Your session UUID, to get your `signature` and `prefix` where the host does not give it to the server, like Claude Desktop
    - Returns: `{ botId, first, habits, host, name, prefix, role, sessionId, signature, steps, subagent, team, teamId, tools, user, userId, version }`, `first` opens the result with the welcome and the first steps of a newcomer, `habits` is a mark that changes when the usage guidance does, each of the `tools` carries its `name`, `title`, `description`, `usage`, schemas and `annotations`, with `status` first, `steps` say how to get the session UUID when the server does not know it, `host` is `code` for Claude Code and `desktop` otherwise, and in Claude Code the session UUID comes from the host
