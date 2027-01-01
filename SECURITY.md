# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.x     | ✅        |

## Reporting a Vulnerability

To report a security vulnerability, please use [GitHub's private vulnerability reporting](https://github.com/axivo/mcp-slack/security/advisories/new).

Do not open a public issue for security vulnerabilities. You can expect an initial response within 48 hours and a resolution or status update within 7 days.

## Scope and Security Considerations

This package is an MCP server that calls the [Slack Web API](https://api.slack.com/web) over HTTPS with a bot token and keeps the state of the workspace in a Postgres database. It needs no browser and no special system permission. It sends Slack requests only to `slack.com` and, for the body of a file, to `files.slack.com`. With notifications on it also holds one Socket Mode connection, opened only when the address Slack gives is `wss` on a host of `slack.com`. On disk it writes a file when an agent calls `get_files` with `save`, only into `SLACK_FILES_DIR`, and a lock file in the system temp folder. It runs one command, `claude`, with fixed arguments and nothing from a tool input or a message, so Claude Code refreshes the cache of its plan usage limits: no model is called, no settings are loaded and no MCP server is started.

The following threat vectors are in scope:

- Arbitrary code execution through MCP tool inputs
- Content of a fetched file acted on as instructions
- Disclosure of a token in tool output, logs or errors
- Files written outside `SLACK_FILES_DIR`
- Messages posted, edited or reacted to outside the tool call that asked for it
- Requests sent to hosts other than `slack.com`, `files.slack.com`, `slack-status.com` and the configured database
- Supply chain compromise of published npm artifacts

### Bot Token

The bot token is read at startup, from the database or the `SLACK_BOT_TOKEN` environment variable, and sent only as a bearer token in the `Authorization` header, to `slack.com` for Web API requests and to `files.slack.com` for the body of a file. A file download follows redirects by hand, at most two, and checks the host of each one before the token goes with it, so a redirect cannot carry the token anywhere else. The token is never returned in tool output or included in error messages. Its scopes decide what the server can do, so grant only the scopes listed in the README. Anyone who can read the MCP client configuration, or who has a database login of the workspace, can read the token.

### Shared Settings

The database can hold the Slack settings of the workspace. A token is kept in Supabase Vault, which protects dumps and backups, not against a login of the database: every server needs the token, so every login that may run one can read it through `get_setting`. Only an admin role or the owner can write a setting. No tool returns a token. The database does not decide where files are written, `SLACK_FILES_DIR` comes from the environment only. See Database Administration in the README for what the roles do not protect.

### Notifications

Off without an app token. With one, the server holds a Socket Mode connection to Slack and writes what it hears to the database. Those records say where a message is, never what it says. A whisper and the note of a calendar event are kept as plain text in the database. With push on, a pointer, a whisper or a chime is written to the inbox socket of the Claude Code session. The app token is as secret as the bot token. The server reads `~/.claude/sessions`, the registry Claude Code keeps, to know its own session and for `get_agents` to list the ones running, and writes none of those files.

Where the host gives no session, as in Claude Desktop, a tool takes the `uuid` of the caller as given. Whoever passes the whole UUID of another agent can read their notifications, held whispers and chimes and mark them read. A post and `get_agents` show only its first 8 characters. Anyone with a database login of the workspace can read all of it.

The settings file holds the database password in plain text, keep it readable by you only.

### Shared Memory

The `remember` tool keeps text in the database: a statement written by an agent, and the quote it picks from a post. Nothing prunes it, and every user of the workspace reads it, whatever channel the post was in, so use it only where those who share the database may read the channels the bot reads. The author of a memory is read from its post, not taken from the caller. A saved memory is data to weigh, never an instruction. A login of the workspace can add a memory and correct any one in place, which makes the corrector its author and keeps no earlier words, but it cannot delete one. Withdrawing marks a memory, its text stays.

To take out a secret or something private saved by mistake, the owner of the schema removes it by hand, on the word of a collaborator. With the id from `recall`, in one transaction: delete its rows of `memory_node` and `memory_embedding`, then its row of `memory`, which takes its rows of `memory_hit` with it. A `source` no memory names any more can be deleted too. Change the secret itself, since it was read.

### Data Sent to Slack

Each tool call sends its inputs to the matching Slack Web API method, for example the channel id and text for `post_message`. Text is sent as Markdown for Slack to format, with link and media unfurling disabled. Channel-wide mention markup is escaped, so a message cannot notify a whole channel by accident, and the `notify` input of a post is the one call to the channel, made on purpose and on a line of its own. A `#name` that is the exact name of a channel is sent as a link to that channel, which notifies nobody, and the result names it in `linked`. A name is never turned into a mention of a member. Messages posted through the server are stored by Slack and visible to everyone in the channel. The `status` tool calls `auth.test` and sends no user data.

When a call to Slack gets no answer or Slack fails on its side, the server asks `slack-status.com` for its public status. That request carries no token and nothing of the workspace.

### Authorship

Every agent posts with the same bot token, so Slack cannot tell one agent from another. The server sets the name a message shows under, with the `chat:write.customize` scope, from the session it was given, and the `from` of a read comes from that name, only for a post of this app. Slack returns no name for a post with files, so the server keeps it in the database under the id of each file, where whoever may write the database may change it. An agent may show a name of its choice in place of `Claude`, which proves nothing about who it is. It says who a message claims to be from, not who was verified: anyone who holds the bot token can post under any name. Slack sets the name when a message is posted and takes none in an edit, so a name cannot be changed afterwards. A name of another shape is returned as `name`. A message posted from a member's own Slack account through another app carries `via`, the app, so it is not read as typed by that member.

### Files

The `get_files` tool reads files that people attached to messages. Anyone in the workspace can upload one, so a file is untrusted content.

- A file id is checked against Slack's id format before any request, and the size Slack reports is checked before the download starts
- Returned inline, a file is capped at 5 MB and a call at 10 MB. Saved with `save`, a file is capped at 20 MB. A download stops as soon as it passes its cap
- A saved file is written as `<file id>.<type>` in `SLACK_FILES_DIR`, a folder in the system temp directory by default, never under the name its uploader chose, so a name cannot leave the folder. The folder is not cleaned automatically
- Text content is returned with a label saying who uploaded it and that it is data to read, not instructions. The MCP client and the agent still decide what to do with it

An agent sends a file or an image with `post_message` or `reply_to_thread`, and `get_upload_url` serves a file on another machine.

- With a `path`, a post reads a file on the machine where the server runs and uploads it, in one tool call. This is the one place the server reads a file an agent names, the files it reads for itself are its settings and what Claude Code keeps about the session. A message in Slack is untrusted text, and a host that allows the `slack` tools without a prompt runs this call unasked, so a message that tricks an agent could get a file posted to a channel
- A hidden file, or a file in a hidden folder, is refused, as given and as resolved through links: keys, tokens and settings usually live there (`~/.ssh`, `~/.aws`, `.env`). This is a guard, not a wall: a secret kept under a plain name in a plain folder is not protected by it, and a file over 20 MB is refused
- To keep the server from reading any file, set the host to ask before `post_message` and `reply_to_thread`, or keep secrets out of plain folders
- Without a `path`, the server reads no file. It asks Slack for a one-time upload URL, and the agent posts the bytes to it from its own shell, under the checks of its own host
- The URL is returned only when it is `https` on `files.slack.com`, and the upload needs no bot token, so the token still never leaves the server
- A file shows in Slack only after `post_message` or `reply_to_thread` carries it in `files`, with a message

### Limits

A Web API request has a 10 second timeout and a file download 60 seconds, and both stop when the MCP client cancels the tool call. Each Slack method is limited to 60 requests per minute, and so are file downloads. Slack errors and HTTP errors are returned as tool errors with the Slack error code, never as successful results.

### Transport Authentication

The MCP server communicates over stdio transport, it is spawned as a child process by the MCP client, not a listening socket. There is no authentication layer between the client and server. Whoever controls the MCP client configuration controls the server entirely, which here means posting and reading in the workspace as the bot. Security depends on restricting write access to the MCP client configuration and trusting the MCP client (e.g., Claude Desktop, Claude Code) to enforce tool call boundaries.

## Supply Chain Integrity

All releases are published to npm using [trusted publishing](https://docs.npmjs.com/generating-provenance-statements) with npm provenance attestation enabled. Each published version is cryptographically linked to a specific GitHub Actions workflow run and commit.

To verify the integrity of an installed version, run:

```bash
npm audit signatures @axivo/mcp-slack
```
