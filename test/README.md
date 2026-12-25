# Slack MCP Server Tests

Unit tests for the helpers the server is built on. Each test calls a helper with a known input and checks what comes back, so a change that breaks one is caught before the build reaches an agent.

### Running the Tests

Build the server and run every test with the runner built into Node:

```shell
npm test
```

A test file is TypeScript and Node runs it as it is, with no extra dependency. `npm test` type checks the tests first, with `test/tsconfig.json`.

### Layout

The folders of `test/` mirror those of `src/`, as in the MCP TypeScript SDK. The tests of `src/lib/` are in `test/lib/`, one file for each source file, named `<file>.test.ts`.

A test imports from `dist/`, not from `src/`, so it tests the code that ships:

```ts
import { Time } from '../../dist/lib/time.js';
```

### What Is Tested

The helpers of `src/lib/`, which need no database and no Slack:

| File                  | What it checks                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `attachment.test.ts`  | A file passes only from the host of Slack, and its type says how it comes                 |
| `calendar.test.ts`    | An event is checked, its note cleaned, and a chime says how late it is                    |
| `database.test.ts`    | A database error says what happened and what to do, others are left                       |
| `embed.test.ts`       | The function is declared once and copied, and its address found from the database         |
| `failure.test.ts`     | A call Slack did not answer says whether it may have gone through                         |
| `habits.test.ts`      | Two marks of the habits are compared, lines added and removed by tool                     |
| `memory.test.ts`      | An owner and a quote are checked, a title is cut, a long answer fits                      |
| `message.test.ts`     | A whisper is framed, an author left out of a read, readers of a post, a workspace mention |
| `procedure.test.ts`   | Procedure rows are shaped into a preamble and numbered steps                              |
| `reminder.test.ts`    | A reminder has its preamble and numbered steps, and a refusal its label                   |
| `richText.test.ts`    | Slack blocks and Slack text come back as Markdown                                         |
| `search.test.ts`      | A search matches whole words, and a hit is cut to a snippet                               |
| `settings.test.ts`    | Where a setting comes from, and that a token is never printed                             |
| `skill.test.ts`       | A skill row becomes a `SKILL.md` file with its front matter                               |
| `status.test.ts`      | The statuses are loaded and found by name and emoji                                       |
| `statusEmpty.test.ts` | Before the statuses are loaded, the lamp is still Available                               |
| `time.test.ts`        | A UTC time is written with the offset of a timezone, a local time given its offset        |
| `usage.test.ts`       | The context usage and the plan usage limits are read from their files                     |

`database.test.ts`, `skill.test.ts` and `usage.test.ts` are the same files as in `mcp-ccp`, as the source files they test are.

`usage.test.ts` sets `HOME` and `TMPDIR` to a new folder before it reads anything, so it never touches the files of the computer, sees no refresh lock of a running server, and starts no `claude` process.

The part of `src/server/` that needs no database, with a store that is made up in the test:

| File                      | What it checks                                                                                                                                  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/client.test.ts`   | A post with files carries its text as Markdown, unread posts past the limit keep the newest                                                            |
| `server/config.test.ts`   | Where the settings file is found, `~/` and the default file included, and a schema name that is not a lowercase name is refused                 |
| `server/inbox.test.ts`    | A whisper or a chime held for an agent with no socket is looked at, read once, cleaned, and a channel read moves the threads it returned whole  |
| `server/listener.test.ts` | A first message waits for the name of its member, and not for long, who can call the workspace                                                  |
| `server/mcp.test.ts`      | A read carries one reminder, and the one left out does not count as shown, a long post is nudged                                                |
| `server/tool.test.ts`     | The lines an agent reads are 120 characters at most, in order, none opens with a backtick, a session UUID is required in Claude Desktop only    |

### What Is Not Tested

Two files stand beside the folders: `migrations.test.ts` checks the shape of the migrations, and `readme.test.ts` that the tool list of the README matches the tools.

`Client` is tested only for a post with files and the query of its unread posts, `Listener` only the name of a first message and the workspace mention, `Mcp` only the reminders of a read and a post, and `Inbox` the held whispers, the push line and the read marks. They need a database or Slack, so they are checked by hand against a running server.

### Tests on a Database

The files of `test/database/` run the SQL functions on a real database, over SQL and over the Data API. Without a database they are skipped. Name one with three variables:

```shell
SLACK_TEST_CONFIG=~/test.json \
SLACK_TEST_API_URL=http://127.0.0.1:54321 \
SLACK_TEST_API_KEY=sb_publishable_... \
npm test
```

The settings file holds a `database` and no `api`, for a local or a hosted Supabase. Each test makes a schema with a random name through `harness.ts`, with its own roles and logins, and removes it after. Every function of `R_005_function.sql` needs a test here, which `migrations.test.ts` checks.

### Adding a Test

1. Create `test/<folder>/<file>.test.ts`, where `<folder>` is the folder of the source file under `src/`
2. Import `describe` and `test` from `node:test`, `assert` from `node:assert/strict`, and the code from `dist/`
3. Run `npm test`
