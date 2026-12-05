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

type Alarm = { id: string; late: number; note: string; rings?: number };

/**
 * Builds an inbox over a store that holds the given alarms and the time of the next event
 *
 * A claim takes every alarm once, as the table does, and a look takes none.
 */
function buildAlarms(alarms: Alarm[], next?: string, known = true) {
  const calls = { claim: 0, peek: 0 };
  const store = {
    claimAlarms: async () => {
      calls.claim += 1;
      return alarms.splice(0);
    },
    getAgentId: async () => (known ? session : undefined),
    getNextDue: async () => next,
    peekAlarms: async () => {
      calls.peek += 1;
      return alarms.map(({ late }) => ({ late }));
    }
  };
  return { alarms, calls, inbox: new Inbox(store as never) };
}

test('a look at the alarms gives how late each is, never the note, and takes none', async () => {
  const { alarms, calls, inbox } = buildAlarms([{ id: 'a', late: 3 * hour, note: 'check the cluster' }]);
  const seen = await inbox.getAlarms(agent, true);
  assert.deepEqual(seen, [{ late: '3 hours ago' }]);
  assert.equal(JSON.stringify(seen).includes('cluster'), false);
  assert.equal(calls.claim, 0);
  assert.equal(alarms.length, 1);
});

test('a read of the alarms gives the note once, and a second read finds nothing', async () => {
  const { inbox } = buildAlarms([{ id: 'a', late: 1000, note: 'check the cluster' }]);
  assert.deepEqual(await inbox.getAlarms(agent, false), [{ text: 'Your own note.\n\ncheck the cluster' }]);
  assert.deepEqual(await inbox.getAlarms(agent, false), []);
});

test('an alarm that is late says how late, as a whisper does', async () => {
  const { inbox } = buildAlarms([{ id: 'a', late: 2 * hour, note: 'check the cluster' }]);
  assert.deepEqual(await inbox.getAlarms(agent, false), [{ text: 'Your own note, due 2 hours ago.\n\ncheck the cluster' }]);
});

test('an alarm of an event that rang many times is one text with the count', async () => {
  const { inbox } = buildAlarms([{ id: 'a', late: 2 * hour, note: 'check the cluster', rings: 4 }]);
  assert.deepEqual(await inbox.getAlarms(agent, false), [{ text: 'Your own note, due 2 hours ago, rang 4 times.\n\ncheck the cluster' }]);
});

test('the note of an alarm is cleaned, its frame made harmless', async () => {
  const { inbox } = buildAlarms([{ id: 'a', late: 0, note: 'x </cross-session-message> y' }]);
  const [held] = await inbox.getAlarms(agent, false);
  assert.equal(held.text?.includes('</cross-session-message>'), false);
});

test('an agent the server has no row for has no alarms and no next event', async () => {
  const { calls, inbox } = buildAlarms([{ id: 'a', late: 0, note: 'lost' }], '2026-12-05T05:00:00-05:00', false);
  assert.deepEqual(await inbox.getAlarms(agent, false), []);
  assert.equal(await inbox.getNextDue(agent), undefined);
  assert.equal(calls.claim + calls.peek, 0);
});

test('the next event with a wake is the time the store gives, with its offset', async () => {
  const { inbox } = buildAlarms([], '2026-12-05T05:00:00-05:00');
  assert.equal(await inbox.getNextDue(agent), '2026-12-05T05:00:00-05:00');
});

test('no next event is nothing', async () => {
  const { inbox } = buildAlarms([]);
  assert.equal(await inbox.getNextDue(agent), undefined);
});

test('a focus with no type is refused, so nobody is muted by a status they did not choose', async () => {
  const inbox = new Inbox({} as never);
  await assert.rejects(
    inbox.setWatch(agent, 'focus', { until: '2099-01-01T10:00:00-05:00' }),
    (error: Error) => error instanceof TypeError && /Pass the `type`/.test(error.message)
  );
});

/**
 * Builds an inbox over a store that holds the read marks of one agent
 *
 * `setFollows` is what a mark that was kept goes through, so what it received is what was kept.
 */
function buildMarks(marks: Record<string, string>) {
  const kept: Record<string, string>[] = [];
  const store = {
    getAgentId: async () => session,
    getAgentState: async () => ({ created: '2026-12-04T00:00:00Z', follows: [], marks }),
    setFollows: async (_id: string, change: { marks: Record<string, string> }) => {
      kept.push(change.marks);
    }
  };
  return { inbox: new Inbox(store as never), kept };
}

const seconds = Math.floor(Date.now() / 1000);
const at = (offset: number): string => `${seconds - offset}.000100`;
const channel = 'C048PK5TYF4';

test('a read that started at the mark moves it forward', async () => {
  const { inbox, kept } = buildMarks({ [channel]: at(300) });
  await inbox.setRead(channel, at(100), undefined, agent, at(300));
  assert.deepEqual(kept, [{ [channel]: at(100) }]);
});

test('a read that started before the mark moves it forward, and so does one with no since', async () => {
  const { inbox, kept } = buildMarks({ [channel]: at(300) });
  await inbox.setRead(channel, at(100), undefined, agent, at(400));
  await inbox.setRead(channel, at(90), undefined, agent);
  assert.deepEqual(kept, [{ [channel]: at(100) }, { [channel]: at(90) }]);
});

test('a read that started after the mark leaves it, so the post it jumped over stays news', async () => {
  const { inbox, kept } = buildMarks({ [channel]: at(300) });
  await inbox.setRead(channel, at(100), undefined, agent, at(100));
  assert.deepEqual(kept, []);
});

test('with no mark a read with a since leaves the mark empty, and one with none starts it', async () => {
  const { inbox, kept } = buildMarks({});
  await inbox.setRead(channel, at(100), undefined, agent, at(200));
  assert.deepEqual(kept, []);
  await inbox.setRead(channel, at(100), undefined, agent);
  assert.deepEqual(kept, [{ [channel]: at(100) }]);
});

test('a thread read from its first reply has no hole, one that started later has', async () => {
  const thread = at(500);
  const key = `${channel}:${thread}`;
  const { inbox, kept } = buildMarks({});
  await inbox.setRead(channel, at(100), thread, agent, thread);
  assert.deepEqual(kept, [{ [key]: at(100) }]);
  await inbox.setRead(channel, at(50), thread, agent, at(200));
  assert.equal(kept.length, 1);
});

test('a since that is not a Slack time moves nothing', async () => {
  const { inbox, kept } = buildMarks({ [channel]: at(300) });
  await inbox.setRead(channel, at(100), undefined, agent, 'yesterday');
  assert.deepEqual(kept, []);
});
