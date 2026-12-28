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

function listed(calls: Call[], sessions: object[], printed = 'backgrounded · 0123abcd'): typeof spawn {
  return ((command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    const answer = args[0] === 'agents' ? JSON.stringify(sessions) : printed;
    return (fake(calls, answer) as unknown as (...input: unknown[]) => unknown)(command, args, options);
  }) as unknown as typeof spawn;
}

const stopped = { cwd: tmpdir(), id: '0123abcd', kind: 'background', sessionId: '0123abcd-0000-4000-8000-000000000001' };

test('a respawn restarts a listed background session and no other', async () => {
  const calls: Call[] = [];
  await new Launcher(listed(calls, [stopped]), 'darwin').respawn('0123abcd', 'ffffffff');
  assert.deepEqual(calls[1].args, ['respawn', '0123abcd']);
  const refused = [
    ['--all', 'ffffffff', [stopped]],
    ['0123abcd', '0123abcd', [stopped]],
    ['0123abcd', 'ffffffff', []],
    ['0123abcd', 'ffffffff', [{ ...stopped, kind: 'interactive' }]],
    ['0123abcd', 'ffffffff', [{ ...stopped, pid: 1, status: 'busy' }]]
  ] as const;
  for (const [id, own, sessions] of refused) {
    const seen: Call[] = [];
    await assert.rejects(new Launcher(listed(seen, [...sessions]), 'darwin').respawn(id, own), TypeError);
    assert.equal(seen.some((call) => call.args[0] === 'respawn'), false);
  }
});

test('a resume passes the whole id and the task with no flag, only for a stopped session', async () => {
  const calls: Call[] = [];
  await new Launcher(listed(calls, [stopped]), 'darwin').resume('0123abcd', 'Read the thread', 'ffffffff');
  assert.deepEqual(calls[1].args, ['--bg', '--resume', stopped.sessionId, 'Read the thread']);
  const running = new Launcher(listed([], [{ ...stopped, pid: 1 }]), 'darwin');
  await assert.rejects(running.resume('0123abcd', 'Read', 'ffffffff'), TypeError);
  const copied = new Launcher(listed([], [stopped], 'backgrounded · 89abcdef'), 'darwin');
  await assert.rejects(copied.resume('0123abcd', 'Read', 'ffffffff'), /copy/);
  await assert.rejects(new Launcher(listed([], [stopped]), 'darwin').resume('0123abcd', '--x', 'ffffffff'), TypeError);
});

test('an answer of `claude agents` that is not JSON says so', async () => {
  const launcher = new Launcher(fake([], 'Update available'), 'darwin');
  await assert.rejects(launcher.respawn('0123abcd', 'ffffffff'), /did not answer in JSON/);
});

test('a session open in a terminal is not restarted, though an old background entry of it is listed', async () => {
  const calls: Call[] = [];
  const open = { kind: 'interactive', pid: 2, sessionId: stopped.sessionId };
  const launcher = new Launcher(listed(calls, [stopped, open]), 'darwin');
  await assert.rejects(launcher.respawn('0123abcd', 'ffffffff'), /open in a terminal/);
  await assert.rejects(launcher.resume('0123abcd', 'Read', 'ffffffff'), /open in a terminal/);
  assert.equal(calls.every((call) => call.args[0] === 'agents'), true);
});
