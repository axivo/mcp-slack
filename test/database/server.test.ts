/**
 * @fileoverview Runs two whole servers whose settings name only the Data API,
 * against a real database, with `slack-stub.mjs` in the place of Slack. It is
 * skipped unless the environment names a database, see `harness.ts`.
 *
 * @module test/database/server
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test, type TestContext } from 'node:test';
import { openWorkspace, skip } from './harness.ts';

type Answer = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };

/**
 * Starts one server over stdio, as a host does, and opens its session socket
 *
 * @param {TestContext} context - Context of the test, which stops the server
 * @param {string} folder - Home folder of the server
 * @param {string} session - Session UUID
 * @returns {Promise<object>} A way to call a tool, what reached the socket and what the server logged
 */
const start = async (context: TestContext, folder: string, session: string) => {
  const socket = join(folder, `${session.slice(0, 8)}.sock`);
  const pushed: string[] = [];
  const listener = createServer((connection) => connection.on('data', (data) => pushed.push(String(data))));
  await new Promise<void>((resolve) => listener.listen(socket, resolve));
  const child = spawn(process.execPath, [
    '--import', new URL('./slack-stub.mjs', import.meta.url).href,
    new URL('../../dist/index.js', import.meta.url).pathname
  ], {
    env: {
      CLAUDECODE: '1',
      CLAUDE_CODE_MESSAGING_SOCKET: socket,
      CLAUDE_CODE_SESSION_ID: session,
      CLAUDE_CONFIG_DIR: folder,
      HOME: folder,
      PATH: process.env.PATH,
      SLACK_APP_TOKEN: 'xapp-test',
      SLACK_BOT_TOKEN: 'xoxb-test',
      SLACK_CONFIG_PATH: join(folder, 'config.json'),
      SLACK_PUSH_NOTIFICATIONS: 'true',
      SLACK_TEAM_ID: 'TTEST0001'
    }
  });
  const log: string[] = [];
  child.stderr.on('data', (data) => log.push(String(data)));
  const waiting = new Map<number, (message: { error?: unknown; result?: unknown }) => void>();
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line) as { error?: unknown; id?: number; result?: unknown };
    waiting.get(message.id ?? -1)?.(message);
  });
  context.after(() => {
    child.kill();
    listener.close();
  });
  let next = 0;
  const send = (method: string, params: unknown): Promise<unknown> => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => reject(new Error(`No answer to ${method}: ${log.join('')}`)), 30_000);
    waiting.set(id, (message) => {
      clearTimeout(timer);
      if (message.error) {
        reject(new Error(JSON.stringify(message.error)));
      } else {
        resolve(message.result);
      }
    });
    child.stdin.write(`${JSON.stringify({ id, jsonrpc: '2.0', method, params })}\n`);
  });
  await send('initialize', { capabilities: {}, clientInfo: { name: 'test', version: '1' }, protocolVersion: '2025-06-18' });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const answer = await send('tools/call', { arguments: args, name }) as Answer;
    assert.notEqual(answer.isError, true, `${name}: ${answer.content[0]?.text}`);
    return answer.structuredContent ?? {};
  };
  return { call, log, pushed };
};

test('two servers on the Data API alone work together, and a whisper wakes the other', { skip }, async (context) => {
  const { settings } = await openWorkspace(context);
  const folder = await mkdtemp('/tmp/slack-test-');
  context.after(() => rm(folder, { force: true, recursive: true }));
  await writeFile(join(folder, 'config.json'), JSON.stringify(settings), { mode: 0o600 });
  const sessions = [randomUUID(), randomUUID()];
  const [first, second] = [await start(context, folder, sessions[0]), await start(context, folder, sessions[1])];
  const status = await first.call('status');
  assert.equal(status.setup, undefined);
  assert.ok((status.database as { schemaVersion: number }).schemaVersion > 0);
  await second.call('status');
  assert.deepEqual((await first.call('recall', { text: 'anything' })).memories, []);
  await first.call('set_preferences', { name: 'Tester' });
  const post = await first.call('post_message', { channel_id: 'C0TEST', text: 'hello' });
  assert.equal(post.channel, 'C0TEST');
  const sent = Date.now();
  await first.call('whisper', { text: 'wake up', to: sessions[1].slice(0, 8) });
  while (!second.pushed.join('').includes('wake up') && Date.now() - sent < 20_000) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.match(second.pushed.join(''), /wake up/, second.log.join(''));
  assert.ok(Date.now() - sent < 20_000, 'woken well before the scan of each minute');
  context.diagnostic(`woken in ${Date.now() - sent} ms`);
  assert.doesNotMatch([...first.log, ...second.log].join(''), /database\.invalid|ENOTFOUND|not listening|not listened/i);
});
