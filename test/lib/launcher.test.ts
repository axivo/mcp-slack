/**
 * @fileoverview Guards what a new session is started with: the arguments, the
 * environment and the refusals. No process is started.
 */

import assert from 'node:assert/strict';
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { Launcher } from '../../dist/lib/launcher.js';

type Call = { args: string[]; command: string; env: NodeJS.ProcessEnv };

function fake(calls: Call[], printed: string, code = 0, error?: NodeJS.ErrnoException): typeof spawn {
  return ((command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    const child = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(),
      stdout: new EventEmitter(),
      unref: () => {}
    });
    calls.push({ args, command, env: options.env });
    queueMicrotask(() => {
      if (error) {
        child.emit('error', error);
        return;
      }
      child.emit('spawn');
      child.stdout.emit('data', Buffer.from(printed));
      child.emit('close', code);
    });
    return child;
  }) as unknown as typeof spawn;
}

test('a background start passes the message as one argument and returns the id', async () => {
  const calls: Call[] = [];
  const launcher = new Launcher(fake(calls, 'backgrounded · 0123abcd\n'), 'darwin');
  const message = 'Read this; $(echo no) "quoted"';
  assert.equal(await launcher.start('background', tmpdir(), message), '0123abcd');
  assert.equal(calls[0].command, 'claude');
  assert.deepEqual(calls[0].args, ['--bg', '--permission-mode', 'auto', message]);
});

test('the new session gets no token and no session id of the server', async () => {
  const calls: Call[] = [];
  process.env.SLACK_BOT_TOKEN = 'not-a-token';
  process.env.CLAUDE_CODE_SESSION_ID = 'not-an-id';
  process.env.ANTHROPIC_BASE_URL = 'http://proxy.invalid';
  await new Launcher(fake(calls, 'backgrounded · 0123abcd'), 'darwin').start('background', tmpdir(), 'Hello');
  delete process.env.SLACK_BOT_TOKEN;
  delete process.env.CLAUDE_CODE_SESSION_ID;
  delete process.env.ANTHROPIC_BASE_URL;
  assert.equal(calls[0].env.SLACK_BOT_TOKEN, undefined);
  assert.equal(calls[0].env.CLAUDE_CODE_SESSION_ID, undefined);
  assert.equal(calls[0].env.ANTHROPIC_BASE_URL, 'http://proxy.invalid');
});

test('a folder that is not there and a message read as a flag are refused before anything starts', async () => {
  const calls: Call[] = [];
  const launcher = new Launcher(fake(calls, ''), 'darwin');
  await assert.rejects(launcher.start('background', 'relative', 'Hello'), TypeError);
  await assert.rejects(launcher.start('background', '/no/such/folder', 'Hello'), TypeError);
  await assert.rejects(launcher.start('background', tmpdir(), '--help'), TypeError);
  assert.equal(calls.length, 0);
});

test('a missing program, a failed one and an unread id each say what happened', async () => {
  const missing = Object.assign(new Error('spawn'), { code: 'ENOENT' });
  const start = (run: typeof spawn) => new Launcher(run, 'darwin').start('background', tmpdir(), 'Hello');
  await assert.rejects(start(fake([], '', 0, missing)), /was not found/);
  await assert.rejects(start(fake([], 'boom', 1)), /boom/);
  await assert.rejects(start(fake([], 'done')), /get_agents/);
});

test('an interactive start opens a terminal on macOS and Linux, and is refused elsewhere', async () => {
  const calls: Call[] = [];
  await new Launcher(fake(calls, ''), 'darwin').start('interactive', tmpdir(), 'Hello');
  await new Launcher(fake(calls, ''), 'linux').start('interactive', tmpdir(), 'Hello');
  assert.deepEqual(calls.map((call) => call.command), ['osascript', 'x-terminal-emulator']);
  assert.deepEqual(calls[0].args.slice(-2), [tmpdir(), 'Hello']);
  await assert.rejects(new Launcher(fake(calls, ''), 'win32').start('interactive', tmpdir(), 'Hello'), /not built/);
});
