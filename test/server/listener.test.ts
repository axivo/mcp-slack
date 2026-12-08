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
