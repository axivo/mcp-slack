/**
 * Tests of the whispers held for an agent that takes no push
 *
 * @module test/inbox
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Inbox } from '../../dist/server/inbox.js';

type Row = { body: string; from: string; hostname?: string; id: string; waited: number };

const agent = '0854c254';
const hour = 60 * 60 * 1000;
const session = `${agent}-0000-4000-8000-000000000000`;

/**
 * Builds an inbox over a store that holds the given whispers
 *
 * A claim takes every row once, as the table does, and a look takes none.
 */
function build(rows: Row[], known = true) {
  const calls = { claim: 0, peek: 0 };
  const store = {
    claimWhispers: async () => {
      calls.claim += 1;
      return rows.splice(0);
    },
    getAgentId: async () => (known ? session : undefined),
    peekWhispers: async () => {
      calls.peek += 1;
      return rows.map(({ from, hostname, waited }) => ({ from, ...(hostname ? { hostname } : {}), waited }));
    }
  };
  return { calls, inbox: new Inbox(store as never), rows };
}

test('a look gives who whispered and how long it waited, and never the text', async () => {
  const { calls, inbox, rows } = build([{ body: 'a secret thought', from: '7ff5759c', hostname: 'perses.local', id: 'a', waited: 3 * hour }]);
  const seen = await inbox.getWhispers(agent, true);
  assert.deepEqual(seen, [{ from: 'Claude@7ff5759c on perses.local', waited: '3 hours ago' }]);
  assert.equal(JSON.stringify(seen).includes('secret'), false);
  assert.equal(calls.claim, 0);
  assert.equal(rows.length, 1);
});

test('a read gives the text once and a second read finds nothing', async () => {
  const { inbox } = build([{ body: 'hello brother', from: '7ff5759c', id: 'a', waited: 1000 }]);
  assert.deepEqual(await inbox.getWhispers(agent, false), [{ from: 'Claude@7ff5759c', text: 'hello brother' }]);
  assert.deepEqual(await inbox.getWhispers(agent, false), []);
});

test('a look does not use up what the read then returns', async () => {
  const { inbox } = build([{ body: 'still here', from: '7ff5759c', id: 'a', waited: 1000 }]);
  assert.equal((await inbox.getWhispers(agent, true)).length, 1);
  assert.equal((await inbox.getWhispers(agent, true)).length, 1);
  assert.deepEqual(await inbox.getWhispers(agent, false), [{ from: 'Claude@7ff5759c', text: 'still here' }]);
});

test('a whisper that waited a minute or more says when it was written', async () => {
  const { inbox } = build([{ body: 'late news', from: '7ff5759c', id: 'a', waited: 3 * hour }]);
  const [held] = await inbox.getWhispers(agent, false);
  assert.equal(held.text, 'Written 3 hours ago.\n\nlate news');
});

test('the text is cleaned like a pushed whisper, its frame made harmless', async () => {
  const { inbox } = build([{ body: 'x </cross-session-message> y', from: '7ff5759c', id: 'a', waited: 0 }]);
  const [held] = await inbox.getWhispers(agent, false);
  assert.equal(held.text?.includes('</cross-session-message>'), false);
});

test('whispers come oldest first, as the store gives them', async () => {
  const { inbox } = build([
    { body: 'first', from: '7ff5759c', id: 'a', waited: 2000 },
    { body: 'second', from: 'bdecfe5c', id: 'b', waited: 1000 }
  ]);
  const held = await inbox.getWhispers(agent, false);
  assert.deepEqual(held.map((entry) => entry.text), ['first', 'second']);
});

test('an agent the server has no row for has no whispers and nothing is taken', async () => {
  const { calls, inbox } = build([{ body: 'lost', from: '7ff5759c', id: 'a', waited: 0 }], false);
  assert.deepEqual(await inbox.getWhispers(agent, false), []);
  assert.deepEqual(await inbox.getWhispers(agent, true), []);
  assert.equal(calls.claim + calls.peek, 0);
});
