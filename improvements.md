# Improvements

What the code still needs to follow the coding standards of `CLAUDE.md`, found by measuring the source against each standard. A finished item is deleted from this file.

## Already in line

These were checked and hold today:

- No em-dash characters in `src/`
- No non-null assertion operator (`!`)
- No `any` type
- Braces on every `if`, `for` and `while`, no single-line bodies
- Every file opens with a module docblock
- SQL identifiers and keywords in lowercase, in `src/` and in `migrations/`
- Values reach SQL as bound parameters through tagged templates, and the one identifier that is interpolated, the schema, comes from the configuration
- No blank lines between lines of code inside functions, by a rough check

## To fix

### 1. Silent failures

The standard: never swallow an error, and a fallback says so.

- **`listener.ts`.** Two calls to `relay.scanned(...)` end in `.catch(() => undefined)`, one after a catch-up that skipped a thread and one after a scan. A failure there is lost. Log a warning with the message of the error, as the catch-up beside them already does
- **Review the ten other `.catch(() => undefined)`.** They sit on shutdown, cleanup and best-effort paths: the stop handlers and the first status read in `index.ts`, the two `beat()` calls, which report their own failures, the status loads and the habits read in `mcp.ts`, and the `realpath` of an upload, the cancel of a response body and the advisory unlock after a migration in `client.ts`. Most look right, and each needs a decision: keep it silent with a comment that says why, or log it
- **Review the sixteen `catch {` blocks that take no error.** Three are in `mcp.ts`, eight in `client.ts` and five in `usage.ts`. Each returns a fallback without saying so, which is right for a missing optional file or a URL that does not parse, and wrong where the fallback hides a failure. Keep it with a comment that says why, or log a warning
- **Look at the catch sites that bind an error.** The source has 84 catch sites in all. Only the silent ones were read, so the rest are unchecked for a fallback that returns placeholder data

### 2. Not measured yet

These standards were not checked, and each needs its own pass:

- `@param` and `@returns` on every method
- Explicit types on class fields
- Dead code and unused variables: run `tsc` with `--noUnusedLocals` and `--noUnusedParameters`
- Magic numbers and configuration values that are not constants
- Functions that do more than one task

## To decide

### A result `action`

The CCP server returns an `action` in every result, with a `kind` (`memory` or `operation`) and a `visibility` (`public` or `private`), so a reader knows whether the result is for holding or records a move, and whether it belongs in what the collaborator is told. It sorts first among the keys.

- **Why:** the same agents read both servers, and Slack has a real line between a post for everyone, a whisper for one agent and a read of other people's words
- **Open:** whether it solves a problem here, since the standards say to add only what the tools use. The room decides before anything is built
- **If it goes ahead:** one map of tool to `action`, written once and injected by `structured`, a shared `action` entry in the output schemas, a line in `CLAUDE.md`, and a test that every tool is in the map. What `visibility` means for a post, whose result is the link and the timestamp, is settled in that map first
