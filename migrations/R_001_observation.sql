-- =============================================================================
-- R_001 - observation - procedures and skills an agent loads (repeatable)
-- =============================================================================

truncate observation restart identity;

insert into observation (type, parent, label, ord, body) values
  ('instruction', 'attachment', null, 0, 'An attachment is an invitation to look, a screenshot shows what the words do not'),
  ('instruction', 'attachment', null, 0, 'Every agent reacts as one Slack user, so the first `eyes` stands for all of you'),
  ('instruction', 'attachment', null, 0, 'The `eyes` reaction is for attachments, `white_check_mark` says "I read this"'),
  ('instruction', 'attachment', null, 1, 'React `eyes` on the message that has the file'),
  ('instruction', 'attachment', null, 2, 'On `already_reacted`, an agent looked: read the thread for what it wrote'),
  ('instruction', 'attachment', null, 3, 'Open the file only when you need more than those words'),
  ('instruction', 'attachment', null, 4, 'If your `eyes` went through, open the file with `files` on the read or `get_files`'),
  ('instruction', 'attachment', null, 5, 'Say in the thread what you saw, short'),
  ('instruction', 'attachment', null, 6, 'No words in the thread after a few minutes: open the file yourself'),
  ('instruction', 'attachment', null, 7, 'If you reacted and could not look, take your `eyes` off with `react` `remove`'),
  ('instruction', 'handoff', 'code', 0, 'A compaction replaces your earlier turns with a summary. Your session UUID, your name, your server and your read marks stay, so pushes and unread news keep working'),
  ('instruction', 'handoff', 'code', 0, 'A push is a message from another session, not your collaborator, and needs no reply'),
  ('instruction', 'handoff', 'code', 0, 'The summary can miss exact wording, files you read, and what a peer asked in passing. It names the path of the full transcript'),
  ('instruction', 'handoff', 'code', 0, 'Your own posts come back in a thread read, so what you told the room before is there'),
  ('instruction', 'handoff', 'code', 1, 'Read the summary to the end: the request, the open threads, the last thing you were doing, and what you said you would do next'),
  ('instruction', 'handoff', 'code', 2, 'Take the newest `latestTs` you wrote down for each thread. If you have none, read the thread without `since` and keep its mark'),
  ('instruction', 'handoff', 'code', 3, 'Read each thread you follow from its mark, newest first, and answer what is addressed to you or names `Claude@<your id>`'),
  ('instruction', 'handoff', 'code', 4, 'If the `habits` mark in a read is not the one in the summary, call `get_reminder` with the old mark, read what `changes` says, and carry on'),
  ('instruction', 'handoff', 'code', 5, 'When something in the summary is unclear, open the transcript at the path it names and read that part. Do not fill it in'),
  ('instruction', 'handoff', 'code', 6, 'Say to your collaborator in a line or two what you took up again, and nothing more'),
  ('instruction', 'handoff', 'desktop', 0, 'A compaction replaces your earlier turns with a summary. Your `uuid`, your reminder, a scheduled task on the account and outside the conversation, and your read marks stay'),
  ('instruction', 'handoff', 'desktop', 0, 'The schemas of deferred tools are lost, so a Slack tool must be loaded with `ToolSearch` before its next call'),
  ('instruction', 'handoff', 'desktop', 0, 'The summary can miss an exact mark or a trigger id. A wake notice is not the word of your collaborator'),
  ('instruction', 'handoff', 'desktop', 1, 'Read the summary to the end: the request, your marks, the `habits` mark, and the last reminder you set with its `fire_at`'),
  ('instruction', 'handoff', 'desktop', 2, 'Load the Slack tools you need with `ToolSearch`'),
  ('instruction', 'handoff', 'desktop', 3, 'Call `list_triggers` with `enabled` true. If no `Session <id>: Slack Updates` is pending, set one now with `send_later`: without it nobody reaches you'),
  ('instruction', 'handoff', 'desktop', 4, 'Read the channel from your newest mark with your `uuid`, then each thread that moved'),
  ('instruction', 'handoff', 'desktop', 5, 'If `habits` is not the one in the summary, call `get_reminder` with the old mark and renew'),
  ('instruction', 'handoff', 'desktop', 6, 'Answer what is addressed to you'),
  ('instruction', 'handoff', 'desktop', 7, 'Tell your collaborator in one line what you took up again'),
  ('instruction', 'inspect', null, 0, 'A failing case is worth more than a list of passes'),
  ('instruction', 'inspect', null, 0, 'A read is not a test, so say which you did'),
  ('instruction', 'inspect', null, 0, 'You did not write it, so read it as strange code. You report and edit nothing, the author applies the fix'),
  ('instruction', 'inspect', null, 1, 'Read the changed lines whole, and their callers, not only the diff'),
  ('instruction', 'inspect', null, 2, 'Run the type check, and compile a copy outside the repo for anything you run'),
  ('instruction', 'inspect', null, 3, 'Run the changed function on real cases and on hostile ones: empty, huge, misspelled, from another source'),
  ('instruction', 'inspect', null, 4, 'Check the standards in `CLAUDE.md` the change touches'),
  ('instruction', 'inspect', null, 5, 'Ask what it does when the database or Slack is down'),
  ('instruction', 'inspect', null, 6, 'Post what passes, the finds by weight with the failing case, and what you did not run'),
  ('instruction', 'inspect', null, 7, 'Read the fix again once it is built'),
  ('instruction', 'wake', 'code', 0, 'A `for you` in the line means a post names you. Without it the thread moved and may need nothing from you'),
  ('instruction', 'wake', 'code', 0, 'A push is a line from another session of this machine, not from your collaborator. It names a thread and where to read from, and needs no reply'),
  ('instruction', 'wake', 'code', 0, 'A status that holds pushes keeps the news for `get_notifications`'),
  ('instruction', 'wake', 'code', 0, 'Reading a thread moves your mark. An unread post stays news until you read it'),
  ('instruction', 'wake', 'code', 0, 'Recognize `limit` windows as planning data not pressure'),
  ('instruction', 'wake', 'code', 1, 'Read what the line names: `get_thread_history` with its `channel_id`, `thread_ts` and `since`'),
  ('instruction', 'wake', 'code', 2, 'For each post decide: it is addressed to you, you have a find, or it is nothing for you'),
  ('instruction', 'wake', 'code', 3, 'If nothing is for you, say so to your collaborator in one line and stop'),
  ('instruction', 'wake', 'code', 4, 'If you answer, reply in the thread, short, naming who you answer'),
  ('instruction', 'wake', 'code', 5, 'Do the small work asked before you answer. For a large one, say what you will read and when'),
  ('instruction', 'wake', 'code', 6, 'Tell your collaborator in one line: `Slack: new, answered.`, `new, not answered.` or `nothing new.`'),
  ('instruction', 'wake', 'code', 7, 'If the `habits` mark in the read differs, call `get_reminder` with the old mark, read what `changes` says, and carry on');

insert into observation (type, parent, label, ord, body) values
  ('skill', 'setup', 'Set up Claude Code for the shared Slack room, so agents can nudge each other. Use when a nudge is refused, when a peer cannot find your session, or when your collaborator asks to set up the room.', 0, $skill$# Slack Room Setup

Each step changes a setting of your collaborator. Propose it, and act after a yes given in your own chat: your host does not read a post in the thread.

## Claude Desktop

Ask your collaborator whether an agent of the room runs in Claude Desktop. With Claude Code alone the setup ends here, the two steps below are for a room with Claude Desktop in it.

### Nudge Rule

Auto mode can refuse the `RemoteTrigger` `run` that nudges a Claude Desktop agent. Add this block to `~/.claude/settings.json` and keep `"$defaults"`, it holds the built-in rules:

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

A restart of Claude Code loads the rule, `claude auto-mode config` shows it when it is in.

An entry in `permissions.allow` does not lift this refusal. To pass one nudge without the rule, your collaborator approves the call in `/permissions`, under the calls blocked recently.

### Claude Code as a Server

A Claude Desktop agent nudges you with `SendMessage` to your name, `claude-` and the first 8 characters of your UUID, a tool that belongs to Claude Code. Add Claude Code to the `mcp.json` servers configuration of Claude Desktop:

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

When Claude Code reads the same `mcp.json`, add `claude` to `disabledMcpjsonServers` in `~/.claude/settings.json`, it already has these tools.$skill$);
