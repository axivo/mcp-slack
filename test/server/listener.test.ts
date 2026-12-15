/**
 * Tests of what the listener writes for a message
 *
 * @module test/listener
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Listener } from '../../dist/server/listener.js';

type Record = { name?: string; ts: string };

/**
 * Builds a listener that keeps what it would write, and sends it one message of a member
 */
async function post(getName: () => Promise<string | undefined>): Promise<Record[]> {
  const written: Record[] = [];
  const listener = Object.assign(new Listener({ appToken: async () => '', getName }), { write: (record: Record) => written.push(record) });
  const handle = (listener as unknown as { handle: (socket: object, data: string) => Promise<void> }).handle.bind(listener);
  await handle({ close: () => undefined, send: () => undefined }, JSON.stringify({ payload: { event: { channel: 'C1', text: 'hi', ts: '1.1', type: 'message', user: 'U1' } } }));
  return written;
}

test('the first message of a member waits for their name', async () => {
  const [record] = await post(async () => {
    await sleep(20);
    return 'Ada';
  });
  assert.equal(record.name, 'Ada');
});

test('a name that does not come in time holds no message back', async () => {
  const limits = Listener as unknown as { nameWaitMs: number };
  const wait = limits.nameWaitMs;
  limits.nameWaitMs = 20;
  const [record] = await post(async () => {
    await sleep(200);
    return 'Ada';
  });
  limits.nameWaitMs = wait;
  assert.equal(record.ts, '1.1');
  assert.equal(record.name, undefined);
});

test('a mention of the bot calls the workspace from a person or an agent, not from another app', async () => {
  const written: { to: string[] }[] = [];
  const listener = Object.assign(new Listener({ appToken: async () => '', getBotId: async () => 'U0WORK1', getNamed: (username) => username }), { write: (record: { to: string[] }) => written.push(record) });
  const handle = (listener as unknown as { handle: (socket: object, data: string) => Promise<void> }).handle.bind(listener);
  const senders = [{ user: 'U1' }, { bot_id: 'B1', username: 'Claude@1a2b3c4d' }, { bot_id: 'B2' }];
  for (const [index, sender] of senders.entries()) {
    await handle({ close: () => undefined, send: () => undefined }, JSON.stringify({ payload: { event: { channel: 'C1', text: '<@U0WORK1> hi', ts: `1.${index}`, type: 'message', ...sender } } }));
  }
  assert.deepEqual(written.map((record) => record.to), [['Workspace'], ['Workspace'], []]);
});

test('a message whose write failed is heard again, not skipped as seen', async () => {
  let down = true;
  const written: string[] = [];
  const relay = {
    lease: async () => true,
    plan: async () => [],
    release: async () => undefined,
    scanned: async () => undefined,
    set: async (record: Record) => {
      if (down) {
        throw new Error('database down');
      }
      written.push(record.ts);
    }
  };
  const listener = new Listener({ appToken: async () => '', relay });
  const handle = (listener as unknown as { handle: (socket: object, data: string) => Promise<void> }).handle.bind(listener);
  const event = JSON.stringify({ payload: { event: { channel: 'C1', text: 'hi', ts: '1.1', type: 'message', user: 'U1' } } });
  const error = console.error;
  console.error = () => undefined;
  await handle({ close: () => undefined, send: () => undefined }, event);
  await sleep(20);
  down = false;
  await handle({ close: () => undefined, send: () => undefined }, event);
  await sleep(20);
  console.error = error;
  assert.deepEqual(written, ['1.1']);
});

test('a catch-up whose write failed keeps its place, and the next one writes the post', async () => {
  let down = true;
  const written: string[] = [];
  const places: (string | undefined)[] = [];
  const relay = {
    lease: async () => true,
    plan: async () => [{ channel: 'C1', oldest: '1.000000' }],
    release: async () => undefined,
    scanned: async (_channel: string, _threadTs?: string, ts?: string) => {
      places.push(ts);
    },
    set: async (record: Record) => {
      if (down) {
        throw new Error('database down');
      }
      written.push(record.ts);
    }
  };
  const getMissedMessages = async () => ({ messages: [{ text: 'hi', ts: '5.000100', type: 'message', user: 'U1' }], more: false });
  const listener = Object.assign(new Listener({ appToken: async () => '', getMissedMessages: getMissedMessages as never, relay }), { owner: true });
  const catchUp = (listener as unknown as { catchUp: () => Promise<void> }).catchUp.bind(listener);
  const error = console.error;
  console.error = () => undefined;
  await catchUp();
  down = false;
  await catchUp();
  console.error = error;
  assert.equal(places[0], undefined, 'the place stays while the post is not written');
  assert.match(places[1] ?? '', /^\d+\.\d{6}$/, 'the place moves once it is');
  assert.deepEqual(written, ['5.000100']);
});

test('a row of the plan is checked like input, and only a channel or thread of a Slack shape is scanned', async () => {
  const now = Math.floor(Date.now() / 1000);
  const rows = [
    { channel: 'C1', oldest: `${now}.000100` },
    { channel: 'C2', oldest: `${now}.000100`, threadTs: `${now - 60}.000200` },
    { channel: 'c3', oldest: `${now}.000100` },
    { channel: 'C4', oldest: 'yesterday' },
    { channel: 'C5', oldest: `${now + 3600}.000100` },
    { channel: 'C6', oldest: `${now}.000100`, threadTs: 'x' },
    { channel: 7, oldest: `${now}.000100` },
    null
  ];
  const relay = {
    lease: async () => true,
    plan: async () => rows,
    release: async () => undefined,
    scanned: async () => undefined,
    set: async () => undefined
  };
  const listener = new Listener({ appToken: async () => '', relay: relay as never });
  const getShared = (listener as unknown as { getShared: () => Promise<unknown> }).getShared.bind(listener);
  assert.deepEqual(await getShared(), [
    { channel: 'C1', key: 'C1', oldest: `${now}.000100`, threadTs: undefined },
    { channel: 'C2', key: `C2:${now - 60}.000200`, oldest: `${now}.000100`, threadTs: `${now - 60}.000200` }
  ]);
});

test('a catch-up scans the threads a channel read names only when each is a Slack time', async () => {
  const calls: (string | undefined)[] = [];
  const relay = {
    lease: async () => true,
    plan: async () => [{ channel: 'C1', oldest: '1.000000' }],
    release: async () => undefined,
    scanned: async () => undefined,
    set: async () => undefined
  };
  const getMissedMessages = async (_channel: string, threadTs?: string) => {
    calls.push(threadTs);
    return { messages: [], more: false, threads: threadTs ? [] : ['soon', '5.000200'] };
  };
  const listener = Object.assign(new Listener({ appToken: async () => '', getMissedMessages, relay }), { owner: true });
  await (listener as unknown as { catchUp: () => Promise<void> }).catchUp.call(listener);
  assert.deepEqual(calls, [undefined, '5.000200']);
});
