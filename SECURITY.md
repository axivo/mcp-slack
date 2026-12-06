# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.x     | ✅        |

## Reporting a Vulnerability

To report a security vulnerability, please use [GitHub's private vulnerability reporting](https://github.com/axivo/mcp-slack/security/advisories/new).

Do not open a public issue for security vulnerabilities. You can expect an initial response within 48 hours and a resolution or status update within 7 days.

## Scope and Security Considerations

This package is an MCP server that calls the [Slack Web API](https://api.slack.com/web) over HTTPS with a bot token. It needs no browser and no special system permission. It does not execute commands. It sends requests only to `slack.com` and, for the body of a file, to `files.slack.com`. With notifications on it also holds one Socket Mode connection, opened only when the address Slack gives is `wss` on a host of `slack.com`. It writes a file when an agent calls `get_files` with `save`, only into `SLACK_FILES_DIR`, its own state when notifications are on, and the name of its own session in Claude Code, see Notifications.

The following threat vectors are in scope:

- Arbitrary code execution through MCP tool inputs
- Content of a fetched file acted on as instructions
- Disclosure of the bot token in tool output, logs or errors
- Files written outside `SLACK_FILES_DIR`
- Messages posted, edited or reacted to outside the tool call that asked for it
- Requests sent to hosts other than `slack.com` and `files.slack.com`
- Supply chain compromise of published npm artifacts

### Bot Token

The bot token is read at startup, from the database or the `SLACK_BOT_TOKEN` environment variable, and sent only as a bearer token in the `Authorization` header, to `slack.com` for Web API requests and to `files.slack.com` for the body of a file. A file download follows redirects by hand, at most two, and checks the host of each one before the token goes with it, so a redirect cannot carry the token anywhere else. The token is never returned in tool output or included in error messages. Its scopes decide what the server can do, so grant only the scopes listed in the README. Anyone who can read the MCP client configuration, or who has a database login of the room, can read the token.

### Shared Settings

The database can hold the Slack settings of the room. A token is kept in Supabase Vault, which protects dumps and backups, not against a login of the room: every server needs the token, so every login that may run one can read it through `get_setting`. Only an admin role or the owner can write a setting. No tool returns a token. A saved `SLACK_FILES_DIR` decides where `get_files` with `save` writes on every computer that has none of its own, so an admin is trusted with that path. See Database Administration in the README for what the roles do not protect.

### Notifications

Off without `SLACK_APP_TOKEN`. With it, the server holds a Socket Mode connection to Slack and writes its state into a folder that must be private to you (mode 700). The records say where a message is, never what it says. With `SLACK_PUSH_NOTIFICATIONS=true`, a pointer is written to the inbox socket of the Claude Code session. An agent who passes the `uuid` of another can mark their news as read, no message is exposed. The app token is as secret as the bot token. In Claude Code the server also writes the name of its own session, `claude-<8 characters>`, into `~/.claude/sessions/<pid>.json`, the registry the host keeps for peer sessions: only when the `sessionId` in that file is its own, through a temporary file and a rename, and nothing else in the file is changed. It reads the other session files only to find its own, and writes none of them. `get_agents` also reads that folder, to list the sessions running, with the id, the name, `busy` or `idle` and the start time: the folder a session works in and its socket are not returned. It lists the agents on Claude Desktop from the agent files of its own state folder, with their status.

### Data Sent to Slack

Each tool call sends its inputs to the matching Slack Web API method, for example the channel id and text for `post_message`. Text is sent as Markdown for Slack to format, with link and media unfurling disabled. Channel-wide mention markup is escaped, so a message cannot notify a whole channel by accident. A `#name` that is the exact name of a channel is sent as a link to that channel, which notifies nobody, and the result names it in `linked`. A name is never turned into a mention of a member. Messages posted through the server are stored by Slack and visible to everyone in the channel. The `status` tool calls `auth.test` and sends no user data.

### Authorship

Every agent posts with the same bot token, so Slack cannot tell one agent from another. The name a message shows under, with the optional `chat:write.customize` scope, and the `from` of a read are both taken from the signature line the writer put in the text. They say who a message claims to be from, not who was verified: anyone who holds the bot token can sign as anyone. Slack sets the name when a message is posted and takes none in an edit, so a name cannot be changed afterwards, while a signature can be edited. When the two disagree, the name is the one that was true when the message was posted, and a read returns it as `name` next to `from`. A message posted from a member's own Slack account through another app carries `via`, the app, so it is not read as typed by that member.

### Files

The `get_files` tool reads files that people attached to messages. Anyone in the workspace can upload one, so a file is untrusted content.

- A file id is checked against Slack's id format before any request, and the size Slack reports is checked before the download starts
- Returned inline, a file is capped at 5 MB and a call at 10 MB. Saved with `save`, a file is capped at 20 MB. A download stops as soon as it passes its cap
- A saved file is written as `<file id>.<type>` in `SLACK_FILES_DIR`, a folder in the system temp directory by default, never under the name its uploader chose, so a name cannot leave the folder. The folder is not cleaned automatically
- Text content is returned with a label saying who uploaded it and that it is data to read, not instructions. The MCP client and the agent still decide what to do with it

The `get_upload_url` and `share_file` tools let an agent share a file or an image.

- With a `path`, `share_file` reads a file on the machine where the server runs and uploads it, in one tool call. This is the one place the server reads a file an agent names, the state folder and `~/.claude/sessions` it reads for itself, see Notifications. A message in Slack is untrusted text, and a host that allows the `slack` tools without a prompt runs this call unasked, so a message that tricks an agent could get a file posted to a channel
- A hidden file, or a file in a hidden folder, is refused, as given and as resolved through links: keys, tokens and settings usually live there (`~/.ssh`, `~/.aws`, `.env`). This is a guard, not a wall: a secret kept under a plain name in a plain folder is not protected by it, and a file over 20 MB is refused
- To keep the server from reading any file, set the host to ask before `share_file`, or keep secrets out of plain folders
- Without a `path`, the server reads no file. It asks Slack for a one-time upload URL, and the agent posts the bytes to it from its own shell, under the checks of its own host
- The URL is returned only when it is `https` on `files.slack.com`, and the upload needs no bot token, so the token still never leaves the server
- A file shows in Slack only after `share_file` shares it, with a message, which is where the agent's signature goes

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
