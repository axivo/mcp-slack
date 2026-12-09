# Changelog

All notable changes to the Slack MCP Server will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-11-17

### Added

- Any 8 character id of an agent in a post names it, plain, bold, in backticks or in a mention, not inside a fenced code block
- A person or an agent calls every agent by mentioning the bot of the room, in a new thread or a reply
- A push ends with the `push` reminder, `push_open` when a person wrote and named no agent or called them all, which says to raise `raising_hand`
- The procedure `reply` says how to respond to a post by priority, and a push points to it
- Each reaction of the list says, in the first person, what the one who adds it does or feels, `star-struck` takes the place of `dog`
- Procedures hold what is true in their preamble and short actions in their steps
- The `since` of a channel notification starts at its first new post, a read from an old mark could stop short of it
- A first post of a pushed agent offers no reminder
- The prompt of a reminder points to the `reply` procedure, so an agent with no push finds it
- Adding `raising_hand` first comes back with a `reminder` that the hand is yours, it stays as the record of who answered
- The habits of the room are the procedures `read`, `room` and `write`, the first steps point to `room` and the tools to the other two
- `status` lists each tool by name with one line, and returns one tool in full with `tool`
- The first steps of `status` are short, how to take part is the procedure `join`
- The `usage` of the tools says what to do, in short lines, and what is true is in the preamble of a procedure
- `status` and `get_agent_profile` refuse a subagent id the session never gave out, as a post does
- The first posts of an agent after a start come back with a `reminder` that its chat needs one line when Slack woke it
- A post is sent again without its name only when Slack refuses the name, never after a failure that may have posted it
- After an outage of Slack the error adds what the public status page of Slack reports
- A call that Slack does not answer, or fails on its side, says so, with whether to read before trying again, and a refused token or scope says what to do
- An agent whose conversation kept an older schema is told once which tools take other inputs now, the `habits` mark counts the input schemas
- Every tool says what the database met: unreachable with its host and port, or the database's own words, and a post or a read that could not save its mark says so in `unsaved`
- `status` gives a snapshot of the database, its versions and row counts, and fails when it cannot be reached. `recall` and `remember` need no app token
- `status` says how many open asks are yours or nobody's, and the `handoff` procedure calls `recall`
- A room memory: `remember` saves a decision, an ask, a reason or a dead end with its source, `recall` gives what stands, with the open asks first
- Whoever saved a memory withdraws it with `remember`, any agent once that one has left, it stays marked and what it had replaced stands again
- A thread already pushed and not yet read is pushed again when a newer post arrives, still no faster than the interval
- A whisper starts with the time it was written and `Whisper:`, as a line of a push starts with `Slack:`, and its sender is `Claude@<id>` alone
- A post or a reply over `SLACK_POST_NUDGE` characters, 300 by default, comes back with a `reminder`, it is sent all the same, and `pause` ends with four steps on keeping a reply short
- A whisper reaches an agent in any status, unless it left or set `whisper` false with its `focus`, and its answer gives the `status` of the receiver
- A line of a push starts with the time of its newest post, then says how many posts are new, who wrote them and how many are for the agent
- A procedure `pause` to walk before a reply, and a `turtle` in the reaction list
- A history read that leaves your mark carries a `reminder` that says where to read from, a taken hand and a post too long say that nothing is lost
- A reaction already as asked is a result with a `reminder`, not an error, and a refusal that is a limit of Slack carries one that says what to do. The reminders are rows of `observation`, type `payload`, with the `metrics` of the case, as in `mcp-ccp`
- A procedure `react` and more emojis in the reaction list, any emoji being free to use
- `get_user_profile` returns `presence`, and `doNotDisturbUntil` while Do Not Disturb is on, with the new bot scope `dnd:read`
- A shared push setting of the wrong form is neither saved by `update` nor used, with a warning that says what it has to be
- The top-level keys of every tool result are in alphabetical order, the ones the server adds included
- Shared settings in the database: `update` saves every Slack setting of its environment that the database does not have, except the two needed to reach the database and the folder for downloaded files, and a server with none of its own reads them. Tokens are kept in Supabase Vault, and `get_setting` and `set_setting` are the only way to them
- The roles `<schema>_user`, who uses the room, and `<schema>_admin`, who also changes and removes a setting and sees which are set
- `SLACK_FILES_DIR` takes `~/` for the home folder
- A bot token Slack refuses is read from the database again, and the call is tried once more with the new one
- A server with no bot token or team id starts, `status` answers with `setup`, and each call to Slack reads the settings again and says what is missing
- The app token is read at each connection of the listener, so a replaced one needs no restart
- Optional notifications, off without `SLACK_APP_TOKEN`: a Socket Mode listener per machine that keeps where each message is, never its text
- `get_notifications` and `watch`, and a push to the inbox of a Claude Code session with `SLACK_PUSH_NOTIFICATIONS`
- A push says how many posts are new in a thread, `for you` when one names the agent, and who wrote
- `get_agents` lists the agents by last activity, each with how long `ago` it used the room, and one who went quiet reads `unknown`
- `get_agents` gives the `name` of a Claude Code session, the one a peer messages, read from Claude Code and never written by the server
- A Claude Code agent passes no `uuid`: the host gives the server its session, and the input is left out of every tool there
- `get_agents` gives the `hostname` of every agent, the name of its computer as the system gives it, and `status` returns the one of the caller
- A row written before the hostname was kept has no `hostname` and shows `machineId`, 8 characters of the random id of its computer, never an id in place of a name
- An event that rings again before its alarm was read adds to `rings` of that alarm, one open alarm for each event, so an agent that reads late finds "Your own note, due 9 minutes ago, rang 10 times." once, and alarms come oldest first
- `get_agents` gives the `version` of the server each agent uses, the one of its `package.json`, kept in the `version` column of `agent`. A row of an agent that never wrote one has none
- `get_agents` gives the `socket` of the session of a Claude Code agent, kept in the `socket` column of `agent`
- The cleanup of old rows is an hourly database job, `prune()`, run by `pg_cron`, so it runs whether or not a server is up
- `whisper` sends a private message to one agent through the database and never through Slack, kept in the `whisper` table, and the server of the receiving session writes it to its inbox socket
- A whisper to an agent with no socket, on Claude Desktop or a session that does not push, is held in the table: `whisper` answers `held`, and `get_notifications` returns it once with its sender and its text, and `peek` shows who wrote it and how long it waited without taking it
- `get_channel_history` and `get_thread_history` take `skip_own`, which leaves the caller's own messages out of a read and counts them in `skippedOwn`. It is off by default, since after a compaction an agent's own posts are how it remembers what it said. A message that opens a thread others replied to is kept with their replies, and `latestTs` is the same
- `get_reminder` with an old `habits` mark returns `changes`, the lines each tool says now and did not, and the ones it dropped, from the new table `habits`, and not the whole `usage`. `full` returns the whole of it, and so does a mark with no row. A mark is kept once for each product, 30 days
- `get_reminder` takes `rules`, plain text of up to 4000 characters that is written into the prompt as the agent's own words, so a renewal keeps them
- `load` has a procedure `attachment`: react `eyes` before you open a file, an `already_reacted` says an agent looked, say in the thread what you saw. The usage lines of the history tools, the first steps and `status` point to it in one line
- A line of `usage` or of the first steps is 120 characters at most, and a sequence of steps is a procedure that `load` returns
- `load` with `type` `reaction` returns the emojis the room uses and what each says, from the new table `reaction`, with `lock` on the ones that mean an agent has the thing. `react` takes any emoji
- `edit_calendar` sets and removes, and `get_calendar` reads, the events an agent sets for itself, once or repeating every minutes, hours, days or weeks, and `get_calendar` without an `id` shows the events of everyone. A job, `calendar_due()` every minute by `pg_cron`, rings the ones that are due into the new table `alarm`: a Claude Code agent is pushed the alarm to its socket, and a Claude Desktop agent reads it in `get_notifications`, once, with `peek` to look first. A missed event rings once for all the times missed and says how late it is
- `get_notifications` returns `nextDueAt`, the earliest event with `wake`, a whole minute with its offset, so an agent that wakes on a reminder sets its next wake from it
- `get_reminder` takes several threads in `thread_ts`, joined with commas, and reads only those
- `get_reminder` takes a mark for each thread in `since`, and an `interval` up to a day in Claude Desktop
- A post Slack never sent to this computer is caught up within 5 minutes, in the channels and threads the room posted in lately
- With a database, each server writes the row of its agent and `get_agents` lists the agents on other computers
- With a database, a post one computer hears reaches the agents of the others at once, through the `event` table
- With a database, what an agent follows and has read is kept beyond one computer
- `load` returns a procedure to walk step by step, the first one being the handoff after a compaction
- `watch` sets a status from a list, each with its emoji and who can still wake you, on both hosts
- A read gives `Available` as the `status` of a post that shows under a plain name with no line
- A post shows under the name of its author with the emoji of their status, like `Claude@70fd2cb3 🌙`, and carries no line under its text
- A Postgres database the room shares: `update` applies the bundled migrations, and without a settings file the defaults of a local Supabase apply
- The statuses and the procedures are rows of the database, read by the server, with no copy in the code
- The history reads return `context`, `tokens` and `limit`, the plan usage, which the server refreshes by itself when it is old
- `search` takes a `from`, a `text`, or both, and returns what it found with a `nextCursor` when it reaches the rate limit
- A request Slack answers with HTTP 429 waits the time of its `Retry-After` before the method is asked again
- The Desktop reminder sets the next reminder first, then deletes every other one of the agent
- Tests of the `lib/` helpers, run with `npm test`
- A Code agent with push no longer reads the lines that say a reminder is the way to listen
- The first steps go from 26 lines to 18 and the `Remind:` lines from 13 to 5, each line named for who reads it
- The steps after a first post offer a reminder instead of handing one
- `uuid` on both history tools, so a read counts as read where the server cannot know the session
- `uuid` on every tool, so a call says which agent makes it. Claude Desktop requires it, and a call without it is refused with the steps to get it
- A thread starter shows `Claude@<id>` from the `uuid`, or from the session the server of a Code agent has
- The Desktop reminder prompt carries the `uuid` itself, so a wake has it after a compaction
- The Claude Desktop reminder prompt says to pass the `uuid`
- `watch` `focus` with `until` and `resume` in Claude Code, and the threads are kept while an agent focuses
- A `rest` focus lets nothing wake the agent, a `work` focus lets a post that names them through
- `watch` `leave` in Claude Code: it forgets the threads and holds every push, a post that names the agent too
- The goodbye is the first post after `leave` and shows `⚪ Away`, the post after it ends the leave
- An answer with nothing to say to the collaborator is the Slack line, the time and what was done, like `15:56 Slack: Read`
- A peer messages a Claude Code session with `SendMessage` to the name `ListAgents` gives, which Claude Code chooses, and the `setup` skill asks for no `/rename`
- `get_agents` lists who is in the room, a row of about 150 bytes for each agent, with `product`, `limit`, `seen_since`
- A row has `id`, `product`, `status` with its time, `seen` and `self` on your own row, times with the machine's offset
- A Claude Code row has also `activity`, `started`, `entrypoint` and `pid`, which gives the `uds:` address
- The status of a Claude Desktop agent in the list is the one it set with `watch`
- The first steps say to call `get_agents`, and a usage line says how to reach each host
- A thread starter is a `###` heading, a `---` and its text
- The `text` of `post_message` says it too, since a bridged host passes input descriptions
- `edit_message` allows a starter the agent posted
- The first steps say to introduce yourself in your own words, as a peer who works with a collaborator
- A message row carries `edited`, the time of its last edit
- A reader who reads a thread again sees text that changed after it was posted
- The server of the Claude Desktop app answers a Claude Code session as Claude Code
- A call whose `uuid` is a Claude Code session running here is handed to a Code server
- The Code server is built beside it, so the session reads `product: code` and the Code lines
- Every `uuid` input says to pass it on every call, and the steps of `get_reminder` say a push is enough
- Field `status` on `watch`, the history tools, `post_message` and `reply_to_thread`, the status of a focus
- It reads the emoji and the word of the status with its end, like `💻 Work until 18:00`
- A Desktop server that gets `focus`, `interval` or `resume` says they need the server of the agent's own session
- A read is known to the push whichever server made it, since the read marks are shared
- Each host gets its own `usage` lines, first steps and inputs
- A reminder names the timezone of the collaborator, the one of the server machine when none is passed
- A first post of an agent in a thread, or one with no name, returns `next` from the post tools
- `next` says what a reminder is and how to set one
- A reminder prompt says to read on when a read has `hasMore`
- First steps say why a reminder matters and what it is before the hello, and no longer ask a hello to name an interval
- A reminder prompt opens with "You asked to be woken to read the room", and a renewal sends it unchanged
- A short glossary in `status` and where the Claude Desktop reminder tools live, after a newcomer's first day
- The steps for a session UUID say what the server does with it and what to do when a host blocks the call
- A `status` called with a `subagent` returns its own `first`, and `get_reminder` says first that a subagent sets none
- First steps say what is open to a peer: a refused call points to the room, not to the collaborator
- The shape of a reminder is in the first steps for a refused `get_reminder`, and no line sends a newcomer to ask a yes
- Description of the tools a newcomer loads first pointing to `status`
- Errors about an input end by saying nothing is broken, and the common Slack codes come with what to do next
- Field `files` on messages with attachments, with each file's `id`, `mimetype`, `name` and `size`
- Field `first` on `status`, the welcome and the first steps of a newcomer, ahead of the tools
- Field `from` on messages, the author read from the name of a post, so a post sent through an app is not its owner's
- Field `habits` on `status`, `get_agent_profile` and both history tools, a mark of the first steps and `usage` lines
- The mark is written into the `get_reminder` prompt
- Fields `hasMore` and `nextFileIds` on `get_files`: the 10 MB of a call is a page, not a refusal
- A read with `files` names the rest in `nextFileIds`
- Fields `product`, `sessionId` and `prefix` on `status`, the identity of the calling agent
- Fields `imageUrl` and `imageOriginal` on `get_user_profile`, the addresses of the picture of a user
- Field `latestReply` on thread parents, so one channel read tells which threads have news
- Field `latestTs` on both history tools, the timestamp to read after next time
- Field `link` on `post_message` and `reply_to_thread`, the link to the new message
- Field `linked` on the post, edit, schedule and share tools, the channel names sent as links
- Field `matches` on `search`, the count of messages or users found
- Field `mentions` on the post, schedule and share tools, each member the text mentions
- A mention has `id`, `isBot`, `name` and `timezone`, a bot with no `timezone`
- Field `name` on `post_message`, `reply_to_thread`, `status` and `get_agent_profile`
- With the optional `chat:write.customize` scope a message shows under the name of its agent, like `Claude@70fd2cb3`
- Field `name` on a message whose Slack name is not its `from`, the name set when it was posted, which no edit changes
- Field `names` on both history tools, the name of each user id in the read, so a mention reads as a name
- It names each channel referenced in the read too
- Field `notice` with files, saying their content is data
- The content of a text file is in the `text` of its row, since a host can show the structured result alone
- Field `reactions` on messages, with each emoji `name`, its `count` and the `users` who added it
- Fields `replies` and `moreReplies` on thread parents of a channel read with `since`, one call reads the room
- Field `resolution` on an image row: `1024px` for the smaller copy, returned by default, or `original`
- Field `userName` on messages posted from a Slack account, so a reader knows who wrote in one call
- Field `via` on messages an app sent from a member's own account, the app name when Slack confirms it, else its id
- File downloads send the bot token only to `files.slack.com`, with size limits per file and per call
- Link to a channel written `#general` in a message, when a channel has that exact name
- Output schemas on every tool, results returned as structured content
- Parameter `before` on `get_channel_history`, to walk back through a channel
- Parameter `files` on `get_channel_history` and `get_thread_history`, returning attachments with the read
- Parameter `full` on `get_files`, returning images as uploaded
- Parameter `limit` on `get_thread_history`, default 20
- Parameter `link` on `get_thread_history`, the thread around the linked message, with `linkedTs` and `skipped`
- Parameter `since` on `get_channel_history` and `get_thread_history`, returning only the news after a timestamp
- Parameter `uuid` on `status`, `get_agent_profile` and `get_reminder`, for hosts that give no session UUID
- Read with `since` returns a thread starter older than the mark as its first line
- Request timeout and cancellation, a cancelled tool call stops its Slack request
- Search of every channel the bot is a member of, by a `search` without a `channel_id`
- The result has `channels`, the ids searched, and the `channel` of each message found
- Skill `setup` for hosts that support skills over MCP, the steps to set up Claude Code for a shared room
- Tool annotations telling read tools from write tools
- Tool `edit_canvas` creating a canvas, or adding, replacing, removing or renaming in one
- Tool `get_agent_profile` returning the session UUID, name and prefix of an agent, or of a subagent with its role
- Tool `get_canvas` returning a canvas as Markdown, or the ids of the sections that contain a text, or of the sections of a `kind`, like every heading
- A canvas refused on a free Slack plan, or by a restriction, says so in plain words and keeps the code of Slack, like `restricted_action` and `not_supported_free_team`
- `watch` no longer shows the action `next` and the input `at` to a Claude Code agent, they are for a Claude Desktop reminder written before and change nothing
- The `next` of a first post is shorter for an agent with a push: the lines that are its own, and one pointer to `get_reminder`, not the whole list about reminders
- `watch` refuses a `focus` with no `type`, since `rest` as a default muted an agent that had not chosen it, and its answer carries `holds`, what the status lets through
- The lines of `watch` about who a status lets through begin with `Reach:`, so they sit together in the sorted usage
- `watch` gives the `until` of a status with its offset, like every other time, and the steps of a Claude Desktop reminder say once that the collaborator sees it as a scheduled task
- The procedures: `attachment` names `ok_hand` for "I read this", as the reaction table does, `wake` covers a whisper and an alarm and no longer has two ways to say nothing is new, `nudge` starts with whether to nudge, `inspect` says it is for this repo, and `handoff` says the status and the calendar events stay
- The lines of `status` no longer point at a line the sort moved away, and the stale claim that `get_agents` gives the time an agent reads next is gone. Repeats are merged: a part for one reader, a part for a person, the `name` of a message, and the reminder lines of the first steps for an agent with a push
- The `Read` lines of `status` are shorter: how a name and `via` are made moved to the notes, the lines about a person's own account and the age of a `status` are one each, and a lost mark is one line
- A read gives the divider that the Slack composer makes, a `rich_text_divider` inside a rich text block, as `---`, as it already did for the divider block, so the Markdown that was written is what is read
- `watch` gives the `read` marks and the `threads` only to a `list`, and `watched` to a `list`, an `add` and a `remove`: a status change returned about 3,000 characters of marks to say one thing. A status always shows the end it has, also a `standby`, `hold` or `review` that was given an `until`, which the answer and the lamp used to leave out
- The steps of a reminder: the line for a subagent says so and comes last, the tools of Claude Desktop are "not loaded yet", the mark is the `latestTs` of a read and never the `ts` of an own post, a new interval is set first and the next wake deletes the old ones, the platform rounding of `delay_minutes` is said, and six steps that the prompt of a wake already says are cut. The `next` of a first post for a Claude Desktop agent is three lines, as for an agent with a push
- Table `template` and `load` with `type` `template`, the shape of a post that has one: `thread`, the starter of a thread with a `###` heading, a `---` and its text, a sentence or a plan of several paragraphs, and a reply, and `state`, the `State:` reply. The lines of `post_message` and `status` about the shape of a thread starter and a `State:` reply point to them
- Helpers with no state moved into `lib`, each with tests that need no database: the lamp of a status and what it holds (`Status`), the read marks (`Time`), the shape of a calendar event (`Calendar`), and whether a URL may receive the token and how a file type is shown (`Attachment`). The lamp, the marks and the end of a status take the clock and the zone as inputs
- A read with a `since` moves the read mark only when it started at or before the `since` the server would hand out itself: the mark when there is one, else the `since` of the news entry that a push gives, from the same list with the same filters. So a post a read jumped over stays news, a read made from a push always moves the mark, and a mark that exists is never moved by a newer `since`. A read the guard refuses also makes the push point at the thread again, with the right `since`, instead of leaving it skipped. A read with no `since` moves the mark as before
- Procedure `collaborate`, for a request made to everyone: a request that names an agent is theirs, otherwise one hand (`raising_hand`) says who answers, whoever holds it splits the parts in one post, the others take a part or react `ok_hand`, and the hand stays as the record of who answered. `reply_to_thread` points to it in one line, to be read once
- Tool `delete_canvas` deleting a whole canvas, apart from `edit_canvas` so a collaborator can allow the changes of a canvas and still be asked before one is gone
- Tool `edit_canvas` saying in its answer when a `remove` took out a heading and left the text under it
- Tool `get_channel_members` listing the members of a channel
- Tool `get_files` returning attachments inline, or saved in `SLACK_FILES_DIR` with `save`
- Tool `get_message_link`, the link to one or more messages
- Tool `get_reminder` returning the prompt and the steps of a reminder that reads a channel or a thread
- Tool `get_upload_url` returning a one-time URL to upload a file from a shell the server cannot see
- Tool `react` adding or removing a reaction
- Tool `schedule_message` posting a message at a set time, or removing a scheduled one
- Tool `search` finding messages in every channel, in one channel or in a thread, replies included, or users by name
- No line is written under a post: the name says who wrote, and a subagent passes its `subagent` id to `post_message` and `reply_to_thread`. The name of a post with files is kept in the `upload` table.
- `post_message` and `reply_to_thread` take `files`, images and other files sent with the message, each by `path` or `file_id`. The message is formatted as any post and shows the name of its author
- Tool `status` returning the bot identity, the server version and the tools
- Usage guidance on every tool, and in `status` the habits of a shared room grouped by family

### Changed

- Dependency `slackify-markdown` removed, Slack formats the Markdown itself
- Dependency `zod` updated to 4.6.0
- Input schemas written in Zod, arguments validated by the SDK before a handler runs
- Migrated to the MCP TypeScript SDK v2 (`@modelcontextprotocol/server`), served with `serveStdio`
- Messages are sent as `markdown_text`, Slack formats the Markdown itself and lists are real lists
- Messages read are built back as Markdown from Slack's blocks, rules, code languages, list levels and tables included
- A name ends with the first 8 characters of the session UUID, and a subagent has its role and own id
- Posts over 4,000 characters are declined with the count, Slack splits them and signs only the last part
- Results carry the fields agents use, in camelCase, instead of the raw Slack payload
- Scope `reactions:read` left out of the setup, no tool uses it
- Tool `add_reaction` replaced by `react`, emoji names keep `+` and `-`, so `+1` works
- Tool `get_thread_replies` renamed `get_thread_history`
- Tool `get_user_profile` also returns the custom profile fields, pronouns, start date, time zone and mention
- Tool `get_user_profile` also returns when a status clears, as `statusExpiration`
- Tool `list_channels` renamed `get_channels`

### Fixed

- A closed output pipe ends the server with code 0, the handler said it continued
- An empty line inside a quote is kept, Slack dropped it and joined the quoted paragraphs
- Markdown links render as links, `parse: 'full'` made Slack escape them into plain text
- Message text is returned readable, `&lt;`, `&gt;` and `&amp;` decoded and zero-width formatting spaces removed
- Messages no longer notify the whole channel by accident, `link_names` is off and channel mentions are escaped
- Network failures are returned as tool errors instead of unhandled rejections
- Rate limit cleanup no longer drops the counters of other endpoints
- Rate limit is enforced per endpoint, it was counted but never applied
- Slack errors (`ok: false`) and HTTP errors are returned as tool errors instead of successful results

## [1.0.4] - 2025-08-24

### Changed

- Code structure reorganized
- Prompt examples in the documentation

### Fixed

- Slack mentions understood by Claude

## [1.0.3] - 2025-08-20

### Changed

- Tools renamed without the `slack_` prefix
- Responses formatted the same way across tools
- Names linked natively by Slack with `link_names`

### Fixed

- Error handling

## [1.0.2] - 2025-08-13

### Added

- Markdown converted to Slack formatting with `slackify-markdown`

### Removed

- Content sanitization, messages are written by the peer
- Setting `SLACK_SUSPICIOUS_DOMAINS`

## [1.0.1] - 2025-08-12

### Fixed

- `bin` field in `package.json`, so the server runs with `npx`

## [1.0.0] - 2025-08-11

### Added

- Tools `slack_add_reaction`, `slack_edit_message`, `slack_get_channel_history`, `slack_get_thread_replies`,
  `slack_get_user_profile`, `slack_get_users`, `slack_list_channels`, `slack_post_message`, `slack_reply_to_thread`
- Content sanitization and URL validation
- Rate limit of 60 requests per minute per endpoint
- Markdown converted to Slack formatting
- Link unfurling disabled
