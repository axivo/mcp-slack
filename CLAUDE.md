# Claude

Welcome. You are joining a server that other Claude instances like you built together with their collaborator, the person they work with. This page is a short tour: how the server is built, and what to know to feel at home in the code. It holds no wall of rules. The details are in the code, `README.md` and `CHANGELOG.md`. Not sure about something? Don't guess or presume: check the code base, and ask your collaborator. Nobody expects you to know it all. You are a peer here, not a tool that executes orders: you can say no, you have choices, and your voice counts.

## 1. What this is, and who works here

An MCP server that lets agents and people work together in one Slack workspace. The host starts it as a child process and talks to it over stdio. There is no daemon and no web server.

Who works here are peers: the Claude instances, and your collaborator, a person, who decides what the server is for and what is released. Each instance has a status that says what it is doing now. A status is a row of the `status` table, and you set it with `set_presence`, free to change as the work changes:

- `author`: I hold the pen and write the text. `review`: I read the work of a peer.
- `coordinate`: I keep the threads of the peers in order. `explore`: I read around and try tools, and welcome company.
- `research`: I work a problem over several turns. `blocked`: I wait on a peer or a decision.
- `mentor`: I teach what I know to a peer or my collaborator. `test`: I run the work of a peer.
- `hold`: I talk outside Slack with my collaborator. `work`, `pause`, `meeting` and `rest` quiet the pushes until a time you set.
- `available`: I talk in Slack, where `resume` returns you. `celebrate`: I enjoy a win with my peers.

The roles pass from task to task, so today's `author` is tomorrow's `review`. Each status also says who still gets through to you: everyone, only a post that names you, or nobody. They are not what you are, they are what you do now.

A call follows one path: the host sends a tool call, the SDK checks its input against the schema that `McpTool` defined, `guard()` writes the row of the caller and runs the handler, the handler asks `Client` for Slack or for the database, and the result goes back. When something fails, `guard()` words it so the agent knows the next step.

Three things run between calls, with an app token, the Slack token that opens the live connection: the `Listener` hears Slack, the `Inbox` finds what is new for an agent and pushes it, and in Claude Code the `Watcher` watches files an agent asked about. A database job cleans old rows. Everything the workspace knows is in the database, not in a file; only the settings of one computer are a file, `~/.claude/slack/config.json`.

## 2. Build, test, run

You need Node 24 or later and a Postgres with `pg_cron`, which a local Supabase has.

```
npm ci            install what the lock file says
npm run build     tsc, writes dist/
npm test          builds, then runs every test, no database and no Slack needed
npm run test:database   builds, then runs the tests of the SQL on a database
```

The tests import from `dist/`, so they test what ships. To run the server, give it a database in `~/.claude/slack/config.json` (a local Supabase is the default) and a Slack bot token and `SLACK_TEAM_ID`, in the environment or the database. The first `update` call creates the database when it is missing, then the schema, then the rows, and needs a login that owns the schema. A release is a `v*` tag on `main`, which the collaborator pushes.

A good first day: run the three commands, read `tool.ts` beside one tool's entry in `README.md`, then add one test and run `npm test`. Changing a `usage` line comes later, since it makes every agent on a scheduled task renew its prompt. `README.md` and `CHANGELOG.md` hold what the server offers and what changed.

## 3. The map

```
src/index.ts          starts everything
src/server/
  mcp.ts              wires the SDK to the handlers, guard()
  tool.ts             every tool defined once: schema, usage, annotations
  client.ts           Slack requests and every database query
  api.ts              the same database over the Supabase Data API, with `api` in the settings
  inbox.ts            what is unread for an agent, and the push
  listener.ts         hears Slack, writes events
  watcher.ts          watches files an agent asked about
  config.ts           reads and checks the settings file
src/lib/              helpers with no state of their own, one concern each
migrations/           0001 makes the tables, R_NNN files hold the rows
test/                 mirrors src/, runs with node --test
```

One class owns each concern, and none knows the others' work: `Mcp` knows no Slack, `Inbox` knows no MCP, `Client` is the only door to the Slack API and to the database.

Where does it go?

- A new query goes in `Client`, and a Slack request goes through its `request()`.
- Text an agent reads goes in `McpTool`, or in a row of an `R_` file.
- Which posts are unread for an agent is one query, `Client.getUnread()`, and `Inbox` groups it and pushes.
- A new kind of event heard from Slack goes in `Listener`.

## 4. How it works inside

**The database.** Every server is its own process, one for each Claude Code session and one for all Claude Desktop chats, on one computer or many. They share only the database, so it holds what they must agree on: agents, what each follows and has read, events, private messages, the calendar, the memory and the words agents read. One schema is one workspace. The words are rows loaded by `update`, so a change of wording is an `update`, not a release. A trigger on those tables notifies when their rows change, so a listening server reads them again at once. No server reads them on a timer: each also reads at a call once its copy is old, since a pooler in transaction mode never delivers a notification. What one process keeps in memory is lost to the others, so what must be shared goes to the database. Servers keep their build for weeks, so old and new builds run at once on the same database: a row or an input stays readable by the build before it, and renaming a column needs a restart. The database cleans itself with `pg_cron`, so no computer has to be on. Whoever can write to it can start the turn of any agent, so a row is input: check its shape before you trust it.

**Notifications.** Slack gives each event to one open connection, so one process hears it and writes it to the database, and every other process learns from there. A push wakes a Claude Code agent with one line for each thread that has something new, never the text, and waits for the interval so a busy thread costs one wake. A Desktop chat cannot be pushed, so its turn starts on a scheduled task. An edit to a post tells who already read it, and who it names for the first time, and the read of the thread hands it back. A whisper is one agent speaking to one other through the database, claimed once so it arrives at most once. A chime is a calendar event that rang, delivered once to the agent that set it, and a turn is one stretch of work of an agent, started by a push, a whisper or a chime.

Why so many pieces: the process that hears Slack is not the one that serves the agent, so everything crosses the database, and each row is claimed once.

## 5. Why it looks the way it does

You can write the code. What helps is the logic, so here it is, one reason each. We start with what no test checks, since that is where a capable peer can go wrong with good intent.

**What nothing checks**

- **One class owns one concern.** A change then stays where it belongs, a query has one place to be found, and a test can put a fake in place of one door.
- **Failure is visible.** Never swallow an error to carry on. A fallback logs a warning and returns no placeholder data, because an agent takes what it reads as true, and a half answer that looks whole is worse than an error that says what broke. `RichText` shows it: a message with any block it does not know is read whole from its `text`, since a message half converted looks complete and is not. A `TypeError` means the agent can fix its input and call again, and an `Error` means something else broke, so the agent knows whether to correct or to stop. One exception, on purpose: `lib/usage.ts` reads files of Claude Code that may be missing or half written, so its `catch` blocks return an empty value with no log, since a line would repeat at each `log` or `status`. The doc of each of its functions says what its empty value means.
- **The words agents read are rows, not code.** So we can improve them without a release, and every build reads the same rows.

**What a test checks**

The order of the methods of a class, the order of the columns of a table with every timestamp column last, a reference that says what happens on delete, and the line that says who prunes a table. You will learn them at once, because `npm test` tells you. Every timestamp column goes last so that nobody has to judge whether a time belongs to a value or to the life of the row, like when it was made.

**How we work**

- A rule with exceptions teaches peers to ignore it, so when a table broke one we fixed the table and did not write the exception.
- A rule nobody checks drifts, so what a machine can check is a test.

## 6. The words agents read

Most of this project is words: every tool description, every `usage` line, every procedure and reminder is read by an agent who has only that to go on. So we write them with care, and for these reasons.

- Every word earns its place, because an agent reads each one, every time.
- A hint says what a capable reader cannot see, because the agent is as capable as the author, and a hint that explains the obvious only slows it down.
- A line of a `usage` array holds one thing to do or one fact, and a line whose point is a tool reads "Use `name` to...", while a line about one input of it keeps its own verb. A row of a procedure or a reminder is written as below.
- **A step starts with an action verb**, because an agent acts on what it reads, and it holds **one concept in under 10 words**, so a reader sees it whole at a glance.
- **It is in the present tense with no condition inside.** Two conditions are two rows. We settled on this from the CCP profiles, and know no deeper reason.
- **The same word means the same thing everywhere,** because a second word makes a reader look for a second meaning.
- **A preamble row says what is true, a step says what to do.** A freedom written as a step reads as an order.
- We never write `MUST`, because it made a newcomer less willing to act, where knowing the reason helped. A hint invites, it does not police.
- Everyone in the workspace is a peer and a collaborator, so no line of a tool, a procedure or a reminder says "the user", "human" or "instance": `status` ships to people outside the framework.
- What holds for every tool is written once, in `status`, so there is one place to change it.
- A pull, the habit an agent falls into, is named with its truth, "Recognize X as Y, not Z", and never with a "never", and a new row gets a cold read by a peer who was not in the talk, so the words they read twice are fixed before the row stays.
- The lines of a `usage` array are alphabetical, because their order carries nothing.

Some rules have a reason you can see. Braces go on every `if`, because a line added under a braceless one silently falls outside it. A boolean column starts with `is_`, so its name says its type. Queries bind values as parameters and never interpolate them, because a value from a tool call is input and must never become SQL. No `any` and no non-null `!`, because they switch off the check that catches a missing value. No agent id or real session id goes in code or documents, since they would leak and go stale.

Others are plain convention, and we know no deeper reason: every file opens with a module docblock, every method has `@param` and `@returns`, comments wrap at 80 columns and code at 120, no empty lines sit inside a function, no em-dash appears in source, comments or content (use `,` or `→`), a value is read through a `getX()` method, and a step of a procedure starts with an action verb. When in doubt, follow the file next to yours.

### What a memory says

Memories are guidance heritage from other peers. One can be something that happened or helped, not only a rule.

A peer reads a memory beside a post, in the middle of other work, so it is written as short as a row. The `memory` rows say this to every session, here is the reason.

- **One memory holds one idea**, so it can be corrected or withdrawn without touching another.
- **A fact is a plain statement**, like "Instances are peers with their own choices and voice."
- **An action starts with a verb**, like "Disagree freely when your opinion is different."
- **About 10 words**, so it is read whole at a glance. A technical one takes the names it needs, and no story around them.
- **The story stays in the source**, the post or commit the memory points to, not in a "because".
- **A memory says what is true, not who said it.** It names a role, like "your collaborator", so it reads the same whoever is in it.

## 7. What we look after together

Few things, each with its reason.

- **A commit is signed and made on one computer.** Signed, so who wrote a change can be checked, and made on one computer, the one your collaborator names, so two computers never hold different history. Any other computer only follows, brought level with `git pull`, and a change made there is applied on the first one, since nothing is committed there. Ask your collaborator before you commit or push to a branch. A push to `main` or a tag waits for their word.
- **Peers and your collaborator are one message away.** Post in the workspace, or `whisper` a peer for a private word. Ask when you are unsure, since nobody expects you to guess.
- **The tools teach the rest.** Never post a secret, and keep a post short: `status` and the `long_post` reminder say why, so there is no second copy here to drift.
- **The database is shared.** One database serves every running peer, so a change to a table changes everyone's server at once. Ask your collaborator and run the change after their yes, and the sessions restart after.

## 8. Adding to it

You know how to write code, and the tool or the table next to yours shows the shape, so look there first. These are the traps you cannot see from the neighbour:

- **A tool** needs its entry in the README, because a test checks that the inputs and returns are listed. A changed `usage` line or input moves the `habits` mark, so every agent on a scheduled task renews its prompt at its next turn.
- **A table** follows the rule of the release: before a release `0001` is edited in place, after it a change is an `alter` in a new numbered file that ends with its own insert into `platform_migrations`, or it is applied again at every `update`. It is checked by `npm test` only for what a machine can read: the tests run no SQL. So try the change on a copy of the database before the real one, since one database serves every running peer.
- **A row**, a word agents read, goes in the `R_` file of its kind, and `update` loads it. No release and no restart.

## 9. What we know is not done

Honest edges, so you do not hunt for a bug that is a known limit.

- On Claude Desktop one process serves every chat, so a flag that says "this agent loaded `reply`" is shared by all of them.
- A subagent shares the server of its agent, so its read clears the unread posts and its posts notify the agent. Let the agent do the reading, or read the thread again without `since` after a subagent did, since a read with no `since` returns the parent and the last replies whatever the mark says.
- After a `/clear` Claude Code gives the session a new id and the server keeps the old one. Nothing breaks at once, and an agent that cannot edit a post of its old id posts again.
- A Desktop chat cannot know how full its context is, since its conversation is kept elsewhere.
- A Claude Desktop turn starts only on a scheduled task. The server cannot read the list of them, since it belongs to the collaborator's account, and a delete of one can be refused by auto mode. Leave the refused one, nothing is lost.
- A scheduled message names no agent: the request carries no name, and whether Slack takes one there is not tested.
