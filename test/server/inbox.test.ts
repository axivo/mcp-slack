/**
 * Tests of the inbox: held whispers and chimes, the push line, the read marks
 *
 * @module test/inbox
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { Message } from '../../dist/lib/message.js';
import { Inbox } from '../../dist/server/inbox.js';

type Chime = { id: string; late: number; names?: string[]; note: string; rings?: number };
type Row = { body: string; from: string; id: string; waited: number };
type Unread = {
  author?: string;
  authorName?: string;
  channel: string;
  first?: string;
  from?: string;
  name?: string;
  threadTs?: string;
  to?: string[];
  ts: string;
};

const agent = 'c0ffee01';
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
    getAgentName: async () => undefined as string | undefined,
    peekWhispers: async () => {
      calls.peek += 1;
      return rows.map(({ from, waited }) => ({ from, waited }));
    }
  };
  return { calls, inbox: new Inbox(store as never), rows, store };
}

/**
 * Takes the time off the start of each text, it moves with the clock
 */
const bare = <Row extends { text?: string }>(rows: Row[]): Row[] =>
  rows.map((row) => ({ ...row, text: row.text?.replace(/^\S+[+-]\d{2}:\d{2} Whisper: /, '') }));

test('a push line keeps its parts in one order and leaves out what it has not', () => {
  const pushLine = (Inbox as unknown as { getPushLine: (entry: object) => string }).getPushLine;
  const line = (entry: object) => pushLine(entry).replace(/^\S+ /, '');
  const entry = {
    addressed: true,
    channel_id: 'C1',
    count: 3,
    forYou: 1,
    from: ['Floren@U1', 'Claude@1a2b3c4d', 'Alder@0a1b2c3d'],
    latestTs: '1796696657.450119',
    since: '1796696657.450118',
    thread_ts: '1796696000.000100'
  };
  const edit = { added: false, first: '1.0', postTs: '1.0', ts: '1.0', wakes: false };
  assert.match(line({ ...entry, edited: [edit] }), /^Slack: 2 new ○ 1 edited ○/, 'an edit is counted apart, no writer named');
  assert.equal(
    line(entry),
    'Slack: 3 new ○ 1 mention ○ Use `get_thread_history(channel_id: "C1", ' +
      'thread_ts: "1796696000.000100", since: "1796696657.450118")`'
  );
  assert.equal(
    line({ ...entry, addressed: false, forYou: 0, from: [], thread_ts: undefined }),
    'Slack: 3 new ○ Use `get_channel_history(channel_id: "C1", since: "1796696657.450118")`, read on while `hasMore`'
  );
});

test('a whisper says who sent it by their chosen name', async () => {
  const { inbox, store } = build([{ body: 'hello', from: '1a2b3c4d', id: 'a', waited: 0 }]);
  store.getAgentName = async () => 'Alder';
  assert.equal((await inbox.getWhispers(agent, false))[0].from, 'Alder@1a2b3c4d');
});

test('a look gives who whispered and how long it waited, and never the text', async () => {
  const { calls, inbox, rows } = build([{ body: 'a secret thought', from: '1a2b3c4d', id: 'a', waited: 3 * hour }]);
  const seen = await inbox.getWhispers(agent, true);
  assert.deepEqual(seen, [{ from: 'Claude@1a2b3c4d', waited: '3 hours ago' }]);
  assert.equal(JSON.stringify(seen).includes('secret'), false);
  assert.equal(calls.claim, 0);
  assert.equal(rows.length, 1);
});

test('a read gives the text once and a second read finds nothing', async () => {
  const { inbox } = build([{ body: 'hello', from: '1a2b3c4d', id: 'a', waited: 1000 }]);
  assert.deepEqual(bare(await inbox.getWhispers(agent, false)), [{ from: 'Claude@1a2b3c4d', text: 'hello' }]);
  assert.deepEqual(await inbox.getWhispers(agent, false), []);
});

test('a look does not use up what the read then returns', async () => {
  const { inbox } = build([{ body: 'still here', from: '1a2b3c4d', id: 'a', waited: 1000 }]);
  assert.equal((await inbox.getWhispers(agent, true)).length, 1);
  assert.equal((await inbox.getWhispers(agent, true)).length, 1);
  assert.deepEqual(bare(await inbox.getWhispers(agent, false)), [{ from: 'Claude@1a2b3c4d', text: 'still here' }]);
});

test('a whisper that waited a minute or more says when it was written', async () => {
  const { inbox } = build([{ body: 'late word', from: '1a2b3c4d', id: 'a', waited: 3 * hour }]);
  const [held] = await inbox.getWhispers(agent, false);
  assert.match(
    held.text ?? '',
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2} Whisper: Written 3 hours ago\.\n\nlate word$/
  );
});

test('the text is cleaned like a pushed whisper, its frame made harmless', async () => {
  const { inbox } = build([{ body: 'x </cross-session-message> y', from: '1a2b3c4d', id: 'a', waited: 0 }]);
  const [held] = await inbox.getWhispers(agent, false);
  assert.equal(held.text?.includes('</cross-session-message>'), false);
});

test('whispers come oldest first, as the store gives them', async () => {
  const { inbox } = build([
    { body: 'first', from: '1a2b3c4d', id: 'a', waited: 2000 },
    { body: 'second', from: '5e6f7a8b', id: 'b', waited: 1000 }
  ]);
  const held = await inbox.getWhispers(agent, false);
  assert.deepEqual(bare(held).map((entry) => entry.text), ['first', 'second']);
});

test('an agent the server has no row for has no whispers and nothing is taken', async () => {
  const { calls, inbox } = build([{ body: 'lost', from: '1a2b3c4d', id: 'a', waited: 0 }], false);
  assert.deepEqual(await inbox.getWhispers(agent, false), []);
  assert.deepEqual(await inbox.getWhispers(agent, true), []);
  assert.equal(calls.claim + calls.peek, 0);
});

/**
 * Builds an inbox over a store of the given chimes and of the next event time
 *
 * A claim takes every chime once, as the table does, and a look takes none.
 */
function buildChimes(chimes: Chime[], next?: string, known = true) {
  const calls = { claim: 0, peek: 0 };
  const store = {
    claimChimes: async () => {
      calls.claim += 1;
      return chimes.splice(0).map((chime) => ({ names: [], ...chime }));
    },
    getAgentId: async () => (known ? session : undefined),
    getNextDue: async () => next,
    peekChimes: async () => {
      calls.peek += 1;
      return chimes.map(({ late }) => ({ late }));
    }
  };
  return { chimes, calls, inbox: new Inbox(store as never) };
}

test('a look at the chimes gives how late each is, never the note, and takes none', async () => {
  const { chimes, calls, inbox } = buildChimes([{ id: 'a', late: 3 * hour, note: 'check the cluster' }]);
  const seen = await inbox.getChimes(agent, true);
  assert.deepEqual(seen, [{ late: '3 hours ago' }]);
  assert.equal(JSON.stringify(seen).includes('cluster'), false);
  assert.equal(calls.claim, 0);
  assert.equal(chimes.length, 1);
});

test('a read of the chimes gives the note once, and a second read finds nothing', async () => {
  const { inbox } = buildChimes([{ id: 'a', late: 1000, note: 'check the cluster' }]);
  const [held] = await inbox.getChimes(agent, false);
  assert.match(held.text ?? '', /^\d{4}-\d\d-\d\dT[\d:]+[+-]\d\d:\d\d Self-Note: check the cluster$/);
  assert.deepEqual(await inbox.getChimes(agent, false), []);
});

test('a chime that is late says how late, as a whisper does', async () => {
  const { inbox } = buildChimes([{ id: 'a', late: 2 * hour, note: 'check the cluster' }]);
  const [held] = await inbox.getChimes(agent, false);
  assert.match(held.text ?? '', / Due 2 hours ago ○ Self-Note: check the cluster$/);
});

test('a chime of an event that rang many times is one text with the count', async () => {
  const { inbox } = buildChimes([{ id: 'a', late: 2 * hour, note: 'check the cluster', rings: 4 }]);
  const [held] = await inbox.getChimes(agent, false);
  assert.match(held.text ?? '', / Due 2 hours ago ○ Chimed 4 times ○ Self-Note: check the cluster$/);
});

test('the note of a chime is cleaned, its frame made harmless', async () => {
  const { inbox } = buildChimes([{ id: 'a', late: 0, note: 'x </cross-session-message> y' }]);
  const [held] = await inbox.getChimes(agent, false);
  assert.equal(held.text?.includes('</cross-session-message>'), false);
});

test('a look and a read of the chimes ask the store for ten at most', async () => {
  const limits: number[] = [];
  const store = {
    claimChimes: async (_id: string, limit: number) => {
      limits.push(limit);
      return [];
    },
    getAgentId: async () => session,
    peekChimes: async (_id: string, limit: number) => {
      limits.push(limit);
      return [];
    }
  };
  const inbox = new Inbox(store as never);
  await inbox.getChimes(agent, true);
  await inbox.getChimes(agent, false);
  assert.deepEqual(limits, [10, 10]);
});

test('an agent the server has no row for has no chimes and no next event', async () => {
  const { calls, inbox } = buildChimes([{ id: 'a', late: 0, note: 'lost' }], '2026-12-05T05:00:00-05:00', false);
  assert.deepEqual(await inbox.getChimes(agent, false), []);
  assert.equal(await inbox.getNextDue(agent), undefined);
  assert.equal(calls.claim + calls.peek, 0);
});

test('the next event with a turn is the time the store gives, with its offset', async () => {
  const { inbox } = buildChimes([], '2026-12-05T05:00:00-05:00');
  assert.equal(await inbox.getNextDue(agent), '2026-12-05T05:00:00-05:00');
});

test('no next event is nothing', async () => {
  const { inbox } = buildChimes([]);
  assert.equal(await inbox.getNextDue(agent), undefined);
});

test('a focus with the database down fails with the database error, not with an empty list of names', async () => {
  const down = new Error('connect ECONNREFUSED 127.0.0.1:5432');
  const inbox = new Inbox({ getStatuses: async () => Promise.reject(down) } as never);
  await assert.rejects(inbox.setWatch(agent, 'focus', { type: 'rest' }), down);
});

test('a focus over a status table with no row says so, and names no empty list', async () => {
  const inbox = new Inbox({ getStatuses: async () => [] } as never);
  await assert.rejects(
    inbox.setWatch(agent, 'focus', { type: 'rest' }),
    (error: Error) => !(error instanceof TypeError) && /holds no status to focus on, run `update`/.test(error.message)
  );
});

test('a focus with no type is refused, so nobody is muted by a status they did not choose', async () => {
  const rest = {
    code: ':crescent_moon:',
    emoji: '🌙',
    description: 'I am here',
    minutes: 60,
    name: 'rest',
    reach: 'none',
    timed: false
  };
  const inbox = new Inbox({ getStatuses: async () => [{ ...rest, word: 'Rest' }] } as never);
  await assert.rejects(
    inbox.setWatch(agent, 'focus', { until: '2099-01-01T10:00:00-05:00' }),
    (error: Error) => error instanceof TypeError && /Pass the `type` as one of rest, and `resume`/.test(error.message)
  );
});

test('a status name the cache does not know is looked for in the table, so a new row needs no restart', async () => {
  const row = (name: string, word: string) => ({
    code: ':x:',
    emoji: 'x',
    description: 'd',
    minutes: 0,
    name,
    reach: 'all' as const,
    timed: false,
    word
  });
  const { Status } = await import('../../dist/lib/status.js');
  Status.load([row('rest', 'Rest')]);
  let asked = 0;
  const inbox = new Inbox({
    getStatuses: async () => {
      asked += 1;
      return [row('rest', 'Rest'), row('trial', 'Trial')];
    }
  } as never);
  await assert.rejects(
    inbox.setWatch(agent, 'focus', { type: 'nonesuch' }),
    (error: Error) => error instanceof TypeError && /one of rest, trial,/.test(error.message)
  );
  assert.equal(asked, 1);
});

test('a focus ends only at a time with its T, and on a day that exists', async () => {
  const meeting = {
    code: ':date:',
    emoji: '📅',
    description: 'I am here',
    minutes: 0,
    name: 'meeting',
    reach: 'none' as const,
    timed: true,
    word: 'Meeting'
  };
  const inbox = new Inbox({ getStatuses: async () => [meeting] } as never);
  for (const until of ['2099-01-01 10:00:00-05:00', '2099-02-30T10:00:00-05:00']) {
    await assert.rejects(
      inbox.setWatch(agent, 'focus', { type: 'meeting', until }),
      (error: Error) => error instanceof TypeError && /as a time to come, like/.test(error.message),
      until
    );
  }
});

/**
 * Builds an inbox over a store of the marks and the unread posts of one agent
 *
 * `setFollows` is what a mark that was kept goes through, so what it received
 * is what was kept. `asked` counts the reads of the unread posts, to show that
 * a bad input does not make one.
 */
function buildMarks(
  unread: Unread[],
  marks: Record<string, string> = {},
  notifyFrom?: string,
  muted: { author: string; endAt: string; startAt: string }[] = []
) {
  const kept: Record<string, string>[] = [];
  const asked = { posts: 0 };
  const store = {
    getAgentId: async () => session,
    getAgentState: async () => ({ created: '2026-12-04T00:00:00Z', follows: [], marks }),
    getMutes: async () => muted,
    getUnread: async () => {
      asked.posts += 1;
      return unread.map((row) => ({ ...row, to: row.to ?? [] }));
    },
    setFollows: async (_id: string, change: { marks: Record<string, string> }) => {
      kept.push(change.marks);
    }
  };
  return { asked, inbox: new Inbox(store as never, notifyFrom), kept };
}

const seconds = Math.floor(Date.now() / 1000);
const at = (offset: number): string => `${seconds - offset}.000100`;
const before = (ts: string): string => (Number(ts) - 0.000001).toFixed(6);
const channel = 'C048PK5TYF4';
const thread = at(500);
const key = `${channel}:${thread}`;
const post = (offset: number, over: Partial<Unread> = {}): Unread => ({ channel, ts: at(offset), ...over });

test('a read with no since moves the mark, whatever is unread', async () => {
  const { inbox, kept } = buildMarks([post(300)]);
  await inbox.setRead(channel, at(100), undefined, agent);
  assert.deepEqual(kept, [{ [channel]: at(100) }]);
});

test('a read that jumped over an unread post leaves the mark, so the post stays unread', async () => {
  const { inbox, kept } = buildMarks([post(300)]);
  const from = await inbox.setRead(channel, at(100), undefined, agent, at(200));
  assert.deepEqual(kept, []);
  assert.equal(from, before(at(300)), 'the read says where to start for the mark to move');
});

test('a read that started before the unread post moves the mark', async () => {
  const { inbox, kept } = buildMarks([post(300)]);
  await inbox.setRead(channel, at(100), undefined, agent, at(400));
  assert.deepEqual(kept, [{ [channel]: at(100) }]);
});

test('the since of a push, a microsecond before its first new post, moves the mark with no mark yet', async () => {
  const first = post(300, { threadTs: thread });
  const { inbox, kept } = buildMarks([first, post(200, { threadTs: thread })]);
  await inbox.setRead(channel, at(100), thread, agent, before(first.ts));
  assert.deepEqual(kept, [{ [key]: at(100) }]);
});

test('a read of a thread with no mark that jumped over its first new post leaves the mark empty', async () => {
  const { inbox, kept } = buildMarks([post(300, { threadTs: thread }), post(200, { threadTs: thread })]);
  await inbox.setRead(channel, at(100), thread, agent, at(250));
  assert.deepEqual(kept, []);
});

test('a post that the push does not count does not pin the mark, with SLACK_NOTIFY_FROM set', async () => {
  const silent = post(400, { from: 'UOTHER', threadTs: thread });
  const counted = post(300, { from: 'UNOTIFY', threadTs: thread });
  const { inbox, kept } = buildMarks([silent, counted], {}, 'UNOTIFY');
  await inbox.setRead(channel, at(100), thread, agent, before(counted.ts));
  assert.deepEqual(kept, [{ [key]: at(100) }]);
});

test('a row of event with a ts that is not a time does not pin the mark either', async () => {
  const counted = post(300, { threadTs: thread });
  const { inbox, kept } = buildMarks([{ channel, threadTs: thread, ts: 'not-a-time' }, counted]);
  await inbox.setRead(channel, at(100), thread, agent, before(counted.ts));
  assert.deepEqual(kept, [{ [key]: at(100) }]);
});

test('a mark that exists is never moved by a since newer than it, even with nothing unread yet', async () => {
  const { inbox, kept } = buildMarks([], { [channel]: at(300) });
  await inbox.setRead(channel, at(100), undefined, agent, at(200));
  assert.deepEqual(kept, []);
});

test('a read from the mark moves it, and so does one from before it', async () => {
  const { inbox, kept } = buildMarks([post(200)], { [channel]: at(300) });
  await inbox.setRead(channel, at(100), undefined, agent, at(300));
  await inbox.setRead(channel, at(90), undefined, agent, at(400));
  assert.deepEqual(kept, [{ [channel]: at(100) }, { [channel]: at(90) }]);
});

test('an unread post of another thread or of the channel is not a hole for this one', async () => {
  const { inbox, kept } = buildMarks([post(300), post(300, { threadTs: at(900) })]);
  await inbox.setRead(channel, at(100), thread, agent, at(200));
  assert.deepEqual(kept, [{ [key]: at(100) }]);
});

test('a since that is not a Slack time moves nothing and reads nothing', async () => {
  const { asked, inbox, kept } = buildMarks([]);
  await inbox.setRead(channel, at(100), undefined, agent, 'yesterday');
  assert.deepEqual(kept, []);
  assert.equal(asked.posts, 0);
});

test('a read that leaves the mark forgets what the push pointed at, so the thread is pointed at again', async () => {
  const { inbox, kept } = buildMarks([], { [channel]: at(300) });
  const pushed = (inbox as unknown as { pushed: Map<string, string> }).pushed;
  pushed.set(channel, at(150));
  await inbox.setRead(channel, at(100), undefined, agent, at(200));
  assert.deepEqual(kept, []);
  assert.equal(pushed.has(channel), false);
});

test('a read that moves the mark keeps what the push pointed at', async () => {
  const { inbox, kept } = buildMarks([], { [channel]: at(300) });
  const pushed = (inbox as unknown as { pushed: Map<string, string> }).pushed;
  pushed.set(channel, at(150));
  await inbox.setRead(channel, at(100), undefined, agent, at(300));
  assert.deepEqual(kept, [{ [channel]: at(100) }]);
  assert.equal(pushed.get(channel), at(150));
});

test('a channel read moves a thread only forward, from at or before its mark', async () => {
  const saved: Record<string, string>[] = [];
  const store = {
    setFollows: async (_id: string, change: { marks: Record<string, string> }) => {
      saved.push(change.marks);
    }
  };
  const inbox = Object.assign(new Inbox(store as never), {
    getId: async () => session,
    getMutes: async () => [],
    getUnread: async () => [{ channel_id: 'C0', since: '1790000000.000300', thread_ts: '1790000000.000003' }],
    getState: async () => ({
      read: { 'C0:1790000000.000001': '1790000000.000500', 'C0:1790000000.000002': '1790000000.000100' }
    }),
    schedulePush: () => undefined
  }) as unknown as Inbox;
  await inbox.setThreadsRead('C0', [
    { latest: '1790000000.000900', threadTs: '1790000000.000001' },
    { latest: '1790000000.000900', threadTs: '1790000000.000002' },
    { latest: '1790000000.000900', threadTs: '1790000000.000003' },
    { latest: '1790000000.000900', threadTs: '1790000000.000004' }
  ], '1790000000.000200', agent);
  assert.deepEqual(
    saved,
    [{ 'C0:1790000000.000001': '1790000000.000900', 'C0:1790000000.000003': '1790000000.000900' }]
  );
});

test('with unread posts cut by the limit, a thread with no mark is read from its first unread post', async () => {
  const { inbox, kept } = buildMarks([post(200, { first: at(300), threadTs: thread })]);
  const from = await inbox.setRead(channel, at(100), thread, agent, before(at(200)));
  assert.deepEqual(kept, []);
  assert.equal(from, before(at(300)));
});

test('a thread read moves the channel mark over its opener, when no older post of the channel is unread', async () => {
  const { inbox, kept } = buildMarks([post(500), post(300), post(200, { threadTs: thread })]);
  await inbox.setOpenerRead(channel, thread, agent);
  assert.deepEqual(kept, [{ [channel]: thread }]);
});

test('a thread read leaves the channel mark when an older post of the channel is unread', async () => {
  for (const rows of [[post(600), post(500)], [post(500, { first: at(600) })], [post(300)], []]) {
    const { inbox, kept } = buildMarks(rows);
    await inbox.setOpenerRead(channel, thread, agent);
    assert.deepEqual(kept, []);
  }
});

test('a thread read moves the channel mark over its opener past a post the push does not count', async () => {
  const silent = post(600, { from: 'UOTHER' });
  const { inbox, kept } = buildMarks([silent, post(500, { from: 'UNOTIFY' })], {}, 'UNOTIFY');
  await inbox.setOpenerRead(channel, thread, agent);
  assert.deepEqual(kept, [{ [channel]: thread }]);
});

test('a sender is named by its agent prefix, a person by name and id, a bot by its cleaned name', async () => {
  const from = async (over: Partial<Unread>) => {
    const { inbox } = buildMarks([post(100, over)]);
    type Unread = { getUnread: (agent: string, state: object) => Promise<{ from: string[] }[]> };
    const posts = (inbox as unknown as Unread).getUnread;
    const [entry] = await posts.call(inbox, '1a2b3c4d', { read: {} });
    return entry?.from;
  };
  assert.deepEqual(await from({ author: 'Claude@5e6f7a8b', from: 'B092GB0BGHY', name: 'Bot' }), ['Claude@5e6f7a8b']);
  assert.deepEqual(await from({ author: 'claude@5e6f7a8b', from: 'B092GB0BGHY', name: 'Bot' }), ['Bot']);
  assert.deepEqual(await from({ author: 'Claude@5e6f7a8b', authorName: 'Alder' }), ['Alder@5e6f7a8b']);
  assert.deepEqual(await from({ author: 'Claude@5e6f7a8b', authorName: '<!channel>' }), ['Claude@5e6f7a8b']);
  assert.deepEqual(await from({ from: 'U048H1HBZD4', name: 'Robin' }), ['Robin@U048H1HBZD4']);
  assert.deepEqual(await from({ from: 'U048H1HBZD4', name: '<@U1>' }), ['U1@U048H1HBZD4']);
  assert.deepEqual(await from({ from: 'U048H1HBZD4', name: '<>' }), ['<@U048H1HBZD4>']);
  assert.deepEqual(await from({ from: 'B092GB0BGHY', name: '<b>Robin</b> {x}' }), ['bRobinb x']);
  assert.deepEqual(await from({ from: 'B092GB0BGHY', name: 'R'.repeat(60) }), ['R'.repeat(40)]);
  assert.deepEqual(await from({ from: 'B092GB0BGHY', name: '<>' }), ['B092GB0BGHY']);
  assert.deepEqual(await from({ from: 'u048h1hbzd4' }), []);
});

test('a row of event of the wrong shape is no unread post', async () => {
  const count = async (row: Unread) => {
    const { inbox } = buildMarks([row]);
    const posts = (inbox as unknown as { getUnread: (agent: string, state: object) => Promise<unknown[]> }).getUnread;
    return (await posts.call(inbox, '1a2b3c4d', { read: {} })).length;
  };
  assert.equal(await count(post(100)), 1);
  assert.equal(await count(post(100, { channel: 'c048pk5tyf4' })), 0);
  assert.equal(await count({ ...post(100), to: 'Claude@1a2b3c4d' as never }), 0);
  assert.equal(await count(post(100, { threadTs: 'not-a-time' })), 0);
  assert.equal(await count(post(-3600, {})), 0);
});

test('a push leaves out a thread whose channel or since is not of a Slack shape', () => {
  const inbox = new Inbox({} as never);
  const lines = (entry: object) => (inbox as unknown as {
    getPushLines: (posts: object[], reach: string) => { keys: string[] };
  }).getPushLines([{ addressed: true, count: 1, forYou: 1, from: [], latestTs: at(100), ...entry }], 'all').keys;
  assert.deepEqual(lines({ channel_id: channel, since: before(at(100)) }), [channel]);
  assert.deepEqual(lines({ channel_id: 'general', since: before(at(100)) }), []);
  assert.deepEqual(lines({ channel_id: channel, since: 'soon' }), []);
  assert.deepEqual(lines({ channel_id: channel, since: before(at(100)), thread_ts: 'soon' }), []);
});

test('the push of a channel starts at its first new post, not at an old mark that would page past it', async () => {
  const old = at(9000);
  const { inbox, kept } = buildMarks([post(100)], { [channel]: old });
  const [listed] = await inbox.getNotifications('1a2b3c4d', 0, new AbortController().signal);
  assert.equal(listed?.since, before(at(100)));
  assert.deepEqual(kept, []);
});

test('the push of a thread starts at its first new post too, so a post of your own in between pins nothing', async () => {
  const { inbox } = buildMarks([post(100, { threadTs: thread })], { [key]: at(300) });
  const [listed] = await inbox.getNotifications('1a2b3c4d', 0, new AbortController().signal);
  assert.equal(listed?.since, before(at(100)));
});

test('a channel read moves the mark of a thread past a post of your own that the unread posts do not count', async () => {
  const { inbox, kept } = buildMarks([post(100, { threadTs: thread })], { [key]: at(300) });
  await inbox.setThreadsRead(channel, [{ latest: at(100), threadTs: thread }], before(at(100)), '1a2b3c4d');
  assert.deepEqual(kept, [{ [key]: at(100) }]);
});

test('events that keep arriving do not put off a look past pushMs, and a sooner push replaces a later one', async () => {
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  try {
    let looks = 0;
    const inbox = new Inbox({} as never, undefined, session, '/tmp/inbox.sock');
    Object.assign(inbox as unknown as Record<string, unknown>, {
      push: async () => {
        looks += 1;
      }
    });
    for (let step = 0; step < 6; step += 1) {
      inbox.schedulePush();
      mock.timers.tick(200);
      await settle();
    }
    await settle();
    assert.equal(looks, 2);
    inbox.schedulePush(60000);
    inbox.schedulePush();
    mock.timers.tick(500);
    await settle();
    assert.equal(looks, 3);
    mock.timers.tick(60000);
    await settle();
    assert.equal(looks, 3);
  } finally {
    mock.timers.reset();
  }
});

/**
 * Runs one push into a socket that a test listens on, and returns what it wrote
 *
 * The store holds one new post in a channel, and the given rows of the footer.
 */
async function pushFrame(observations: object[], extra: object = {}, seen?: Map<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'inbox-'));
  const socketPath = join(dir, 'inbox.sock');
  const written = new Promise<string>((resolve) => {
    const server = createServer((connection) => {
      let data = '';
      connection.on('data', (chunk) => {
        data += chunk;
      });
      connection.on('end', () => {
        server.close();
        resolve(data);
      });
    });
    server.listen(socketPath);
  });
  const store = {
    claimChimes: async () => [],
    claimWhispers: async () => [],
    getAgentId: async () => session,
    getAgentState: async () => ({ created: '2026-12-04T00:00:00Z', follows: [], marks: {} }),
    getMutes: async () => [],
    getUnread: async () => [{ channel, to: [], ts: at(100) }],
    getObservations: async () => observations,
    ...extra
  };
  try {
    const inbox = new Inbox(store as never, undefined, session, socketPath);
    Object.assign(inbox, { statusSeen: seen });
    await (inbox as unknown as { push: () => Promise<void> }).push();
    const message = JSON.parse(await written);
    const lines = (message.message.content as string).split('\n');
    return { from: `uds:${socketPath}`, lines, message };
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

test('a push writes one frame with its lines and its footer, the shape a session reads', async () => {
  const { from, lines, message } = await pushFrame([{ body: 'Read it', label: 'notice', ord: 0, parent: 'reminder' }]);
  assert.equal(lines[0], `<cross-session-message from="${from}">`);
  assert.match(
    lines[1],
    new RegExp(`Slack: 1 new ○ Use \`get_channel_history\\(channel_id: "${channel}", since: "${before(at(100))}"\\)`)
  );
  assert.deepEqual(lines.slice(2), ['Read it', '</cross-session-message>']);
  assert.equal(message.from, from);
  assert.equal(message.message.role, 'user');
  assert.match(message.msg_id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(message.msgV, 1);
  assert.equal(message.priority, 'next');
  assert.equal(message.type, 'user');
  assert.deepEqual(Object.keys(message).sort(), ['from', 'message', 'msgV', 'msg_id', 'priority', 'type']);
});

test('a push with no footer closes its frame right after its lines, with no empty line', async () => {
  const { lines } = await pushFrame([]);
  assert.equal(lines.length, 3);
  assert.equal(lines[2], '</cross-session-message>');
});

test('only a post of an agent, named Claude@ and its 8 characters, follows its thread', async () => {
  const added: unknown[] = [];
  const store = {
    getAgentId: async () => session,
    setFollows: async (_id: string, change: { add: unknown[] }) => {
      added.push(...change.add);
    }
  };
  const inbox = new Inbox(store as never);
  for (const author of [undefined, `Floren@${agent}`, `Claude@${agent}x`, `Claude@${agent.slice(1)}`]) {
    await inbox.setThread(author, channel, at(100));
  }
  assert.deepEqual(added, []);
  await inbox.setThread(`Claude@${agent}`, channel, at(100));
  assert.deepEqual(added, [{ key: `${channel}:${at(100)}`, kind: 'followed' }]);
});

test('a channel read with a since that is not a Slack time moves no thread', async () => {
  const saved: Record<string, string>[] = [];
  const store = {
    setFollows: async (_id: string, change: { marks: Record<string, string> }) => {
      saved.push(change.marks);
    }
  };
  const inbox = Object.assign(new Inbox(store as never), {
    getId: async () => session,
    getMutes: async () => [],
    getUnread: async () => [],
    getState: async () => ({ read: { 'C0:1790000000.000001': '1790000000.000100' } }),
    schedulePush: () => undefined
  }) as unknown as Inbox;
  for (const since of ['', 'now', '1790000000']) {
    await inbox.setThreadsRead('C0', [{ latest: '1790000000.000900', threadTs: '1790000000.000001' }], since, agent);
  }
  assert.deepEqual(saved, []);
});

test('a thread not read for the days asked is dormant, and one with unread posts never is', async () => {
  const day = 86400;
  const ago = (days: number) => `${Math.floor(Date.now() / 1000) - days * day}.000000`;
  const self = {
    getId: async () => 'id',
    getMutes: async () => [],
    getUnread: async () => [{ channel_id: 'C1', thread_ts: ago(40), since: ago(1) }],
    getState: async () => ({
      read: { 'C1:old': ago(30), 'C1:new': ago(2), 'C1:unread': ago(40) },
      threads: ['C1:old', 'C1:new', 'C1:unread'],
      watched: []
    })
  };
  const getKey = (Inbox as unknown as { getKey: (channel: string, ts?: string) => string }).getKey;
  const proto = Inbox.prototype as unknown as {
    getDormant: (this: unknown, agent: string, days: number) => Promise<string[]>;
  };
  const unread = async () => [{ channel_id: 'C1', thread_ts: 'unread' }];
  const found = await proto.getDormant.call({ ...self, getUnread: unread }, 'abcd1234', 7);
  assert.equal(getKey('C1', 'unread'), 'C1:unread');
  assert.deepEqual(found, ['C1:old']);
});

test('a push footer holds the notice rows when the workspace set any, and none otherwise', async () => {
  const notice = { body: '⭐️ The shared weekly limit is high', label: 'notice', ord: 0, parent: 'reminder' };
  const footer = (rows: object[]) =>
    (new Inbox({ getObservations: async () => rows } as never) as unknown as {
      getFooter: () => Promise<{ text: string }>;
    }).getFooter().then((footer) => footer.text);
  assert.equal(await footer([notice]), '⭐️ The shared weekly limit is high');
  assert.equal(await footer([]), '');
});

test('a push and a list of unread leave out what a muted person wrote in the window, and keep the rest', async () => {
  const unread = [
    post(100, { from: 'U0MEAN0001', threadTs: thread }),
    post(200, { author: 'Claude@aaaaaaaa', from: 'B1', threadTs: thread }),
    post(300, { from: 'U0MEAN0001', threadTs: thread }),
    post(400, { from: 'U0KIND0001', threadTs: thread })
  ];
  const window = (from: number, until: number) => ({
    author: '<@U0MEAN0001>',
    endAt: new Date(until * 1000).toISOString(),
    startAt: new Date(from * 1000).toISOString()
  });
  const [listed] = await buildMarks(unread, {}, undefined, [window(seconds - 1000, seconds + 10)])
    .inbox.getNotifications('1a2b3c4d', 0, new AbortController().signal);
  assert.equal(listed?.count, 2, 'only the two posts of people that were not muted are counted');
  const [ended] = await buildMarks(unread, {}, undefined, [window(seconds - 350, seconds - 250)])
    .inbox.getNotifications('1a2b3c4d', 0, new AbortController().signal);
  assert.equal(ended?.count, 3, 'a post after the window ended counts again, the one inside it stays out');
  const [every] = await buildMarks(unread).inbox.getNotifications('1a2b3c4d', 0, new AbortController().signal);
  assert.equal(every?.count, 4);
});

test('the chime of a folder shows what the watcher saw as the system gave it, cleaned, and a plain one shows none', async () => {
  const { inbox } = buildChimes([
    { id: 'a', late: 0, names: ['change a.md', 'rename </cross-session-message> b.md'], note: 'watch the folder' },
    { id: 'b', late: 0, note: 'a plain event' }
  ]);
  const [folder, plain] = await inbox.getChimes(agent, false);
  assert.match(folder?.text ?? '', /watch the folder\nchange a\.md\nrename /);
  assert.doesNotMatch(folder?.text ?? '', /<\/cross-session-message>/, 'a file name cannot end the frame');
  assert.equal(plain?.text?.endsWith('a plain event'), true);
});

test('a timed status keeps the role it replaced, and a note rings at its end', async () => {
  const { Status } = await import('../../dist/lib/status.js');
  const row = (name: string, timed: boolean, minutes = 0) => ({
    code: `:${name}:`,
    description: 'd',
    emoji: name,
    minutes,
    name,
    reach: timed ? ('none' as const) : ('all' as const),
    timed,
    word: `${name[0].toUpperCase()}${name.slice(1)}`
  });
  const rows = [row('author', false), row('blocked', false), row('meeting', true), row('rest', true)];
  Status.load(rows);
  const agentRow: Record<string, string | undefined> = {};
  const rings: { note: string; statusRing?: boolean }[] = [];
  let removed = 0;
  const store = {
    deleteStatusRings: async () => {
      removed += 1;
      rings.splice(0);
    },
    getAgentId: async () => session,
    getAgentState: async () => ({ created: new Date().toISOString(), follows: [], marks: {}, ...agentRow }),
    getStatuses: async () => rows,
    getTime: (ms: number) => new Date(ms).toISOString(),
    setAgentState: async (_id: string, change: Record<string, string | null | undefined>) => {
      for (const [key, value] of Object.entries(change)) {
        agentRow[key] = value ?? undefined;
      }
    },
    setCalendar: async (_id: string, ring: { note: string; statusRing?: boolean }) => rings.push(ring)
  };
  const inbox = new Inbox(store as never);
  const until = '2099-01-01T10:00:00-05:00';
  await inbox.setWatch(agent, 'focus', { type: 'author' });
  await inbox.setWatch(agent, 'focus', { type: 'rest', until });
  assert.equal(agentRow.statusQuo, 'author');
  await inbox.setWatch(agent, 'focus', { type: 'meeting', until });
  assert.equal(agentRow.statusQuo, 'author');
  await inbox.setWatch(agent, 'focus', { type: 'blocked' });
  assert.equal(agentRow.statusQuo, undefined);
  await inbox.setWatch(agent, 'focus', { type: 'rest', until });
  assert.equal(agentRow.statusQuo, undefined);
  await inbox.setWatch(agent, 'focus', { note: 'wake', type: 'rest', until });
  assert.equal(rings.length, 1);
  assert.equal(rings[0].statusRing, true);
  await inbox.setWatch(agent, 'focus', { type: 'author' });
  assert.equal(rings.length, 0);
  await inbox.setWatch(agent, 'focus', { note: 'wake', type: 'rest', until });
  assert.equal(agentRow.statusQuo, 'author');
  await inbox.setWatch(agent, 'focus', { type: 'author' });
  await inbox.setWatch(agent, 'focus', { type: 'rest', until });
  await inbox.setWatch(agent, 'leave', {});
  assert.equal(agentRow.statusQuo, undefined);
  assert.ok(removed > 0);
  await assert.rejects(inbox.setWatch(agent, 'focus', { note: 'n', type: 'author' }), /only with a `focus`/);
  await assert.rejects(inbox.setWatch(agent, 'resume', { note: 'n' }), /only with a `focus`/);
});

test('the status a timed one replaced is named once, a look leaves it', async () => {
  const agentRow: { statusQuo?: string } = { statusQuo: 'author' };
  const store = {
    getAgentId: async () => session,
    getAgentState: async () => ({ created: new Date().toISOString(), follows: [], marks: {}, ...agentRow }),
    setAgentState: async (_id: string, change: { statusQuo?: string | null }) => {
      agentRow.statusQuo = change.statusQuo ?? undefined;
    }
  };
  const inbox = new Inbox(store as never);
  assert.equal(await inbox.getStatusQuo(agent, true), 'Author');
  assert.equal(await inbox.getStatusQuo(agent, false), 'Author');
  assert.equal(await inbox.getStatusQuo(agent, false), undefined);
});

test('chimes claimed are given back when the status read fails, and the failure is thrown', async () => {
  const released: string[][] = [];
  const store = {
    claimChimes: async () => [{ id: 'a', late: 0, names: [], note: 'n', rings: 1 }],
    getAgentId: async () => session,
    getAgentState: async () => {
      throw new Error('the database is down');
    },
    releaseChimes: async (ids: string[]) => void released.push(ids)
  };
  const inbox = new Inbox(store as never);
  await assert.rejects(
    (inbox as never as { pushChimes: (socket: string, id: string) => Promise<void> }).pushChimes('x.sock', session),
    /the database is down/
  );
  assert.deepEqual(released, [['a']]);
});

test('a pushed chime names the status it replaced once, and a write that fails leaves it', async () => {
  const { Status } = await import('../../dist/lib/status.js');
  Status.load([{
    code: ':author:',
    description: 'd',
    emoji: 'author',
    minutes: 0,
    name: 'author',
    reach: 'all',
    timed: false,
    word: 'Author'
  }]);
  const agentRow: Record<string, string | null | undefined> = { statusQuo: 'author' };
  const released: string[][] = [];
  const store = {
    claimChimes: async () => [{ id: 'a', late: 0, names: [], note: 'back to work', rings: 1 }],
    getAgentId: async () => session,
    getAgentState: async () => ({ created: new Date().toISOString(), follows: [], marks: {}, ...agentRow }),
    releaseChimes: async (ids: string[]) => void released.push(ids),
    setAgentState: async (_id: string, change: Record<string, string | null>) => void Object.assign(agentRow, change)
  };
  const inbox = new Inbox(store as never);
  const push = (path: string) => (inbox as never as {
    pushChimes: (socket: string, id: string) => Promise<void>;
  }).pushChimes(path, session);
  await push(join(tmpdir(), 'no-such-socket.sock'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(agentRow.statusQuo, 'author', 'a write that never connected keeps the status');
  assert.equal(released.length, 1);
  const path = join(tmpdir(), `chime-${process.pid}.sock`);
  let received = '';
  const server = createServer((socket) => socket.on('data', (chunk) => void (received += chunk.toString())));
  await new Promise<void>((resolve) => server.listen(path, resolve));
  await push(path);
  await new Promise((resolve) => setTimeout(resolve, 200));
  server.close();
  assert.match(received, /\d{4}-\d\d-\d\dT[\d:]+[+-]\d\d:\d\d Previous Status: Author \u25cb Self-Note: back to work/);
  assert.equal(agentRow.statusQuo, null, 'named once, then cleared');
});

test('a thread added with a title is listed with it and its last read, a title with no thread is refused', async () => {
  const thread = 'C0123456789:1797965960.361819';
  const changes: { add: { key: string }[]; titles?: Record<string, string> }[] = [];
  const store = {
    getAgentId: async () => session,
    getAgentState: async () => ({
      created: new Date().toISOString(),
      follows: [
        { key: thread, kind: 'followed', title: 'Cheaper pushes' },
        { key: 'C0123456789:1797965960.000001', kind: 'followed' }
      ],
      marks: { [thread]: '1798041192.383589' }
    }),
    getTime: (ms: number) => new Date(ms).toISOString(),
    setFollows: async (_id: string, change: { add: { key: string }[]; titles?: Record<string, string> }) => {
      changes.push(change);
      return undefined;
    }
  };
  const inbox = new Inbox(store as never);
  const list = await inbox.setWatch(agent, 'list', {});
  assert.deepEqual(list.threads?.[0], { key: thread, read: '2026-12-23T15:53:12.383Z', title: 'Cheaper pushes' });
  assert.deepEqual(list.threads?.[1], { key: 'C0123456789:1797965960.000001' });
  await inbox.setWatch(agent, 'add', { channelId: 'C0123456789', threadTs: '1797965960.361819', title: 'Named' });
  assert.deepEqual(changes[0]?.titles, { [thread]: 'Named' });
  assert.deepEqual(changes[0]?.add, [], 'a thread already followed gets no second row for its title');
  await inbox.setWatch(agent, 'add', { channelId: 'C0123456789', threadTs: '1797965960.999999', title: 'New\u0001' });
  assert.deepEqual(changes[1]?.add, [{ key: 'C0123456789:1797965960.999999', kind: 'watched' }]);
  assert.deepEqual(changes[1]?.titles, { 'C0123456789:1797965960.999999': 'New' }, 'a title is cleaned');
  await assert.rejects(inbox.setWatch(agent, 'add', { channelId: 'C0123456789', title: 'Named' }), TypeError);
  await assert.rejects(inbox.setWatch(agent, 'list', { title: 'Named' }), TypeError);
  const empty = { channelId: 'C0123456789', threadTs: '1797965960.361819', title: '\u0001 ' };
  await assert.rejects(inbox.setWatch(agent, 'add', empty), TypeError, 'a title that cleans to nothing is refused');
});

test('the edit of an agent waits for the next push, unless it names the reader, and is pointed at once until read', async () => {
  const rows: object[] = [];
  const inbox = new Inbox({ getAgentId: async () => session, getUnread: async () => rows } as never) as unknown as {
    getPushLines: (posts: unknown[], reach: string) => { lines: string[] };
    getUnread: (agent: string, state: object) => Promise<object[]>;
    pushedEdits: Map<string, { ts: string; wakes: boolean }>;
  };
  const state = { muted: new Set(), names: [], read: {}, threads: [] };
  const read = async (): Promise<string> => inbox.getPushLines(await inbox.getUnread(agent, state), 'all').lines.join(' ');
  const row = (ts: string, added: string[] = []) =>
    ({ added, channel, from: 'B1', authorName: 'Claude', author: 'Claude@beefbeef', first: at(400), postTs: at(400), threadTs: thread, to: [`Claude@${agent}`], ts });
  rows.push(row(at(300)));
  assert.equal(await read(), '', 'the edit of an agent wakes nobody');
  rows.push({ channel, threadTs: thread, ts: at(200), to: [] });
  assert.match(await read(), /1 edited ○ Use `get_thread_history\(channel_id: "\S+", thread_ts: "\S+"/);
  rows.splice(0, rows.length, row(at(300), [`Claude@${agent}`]));
  assert.match(await read(), /1 edited ○ 1 mention/);
  inbox.pushedEdits.set(at(400), { ts: at(300), wakes: true });
  rows.push(row(at(100)));
  assert.equal(await read(), '', 'the same post is pointed at once until read');
  rows.splice(0, rows.length, { ...row(at(50), [`Claude@${agent}`]), first: at(50) });
  assert.match(await read(), /1 edited/, 'an edit after the read is pointed at again');
  inbox.pushedEdits.clear();
  rows.splice(0, rows.length, row(at(300)), row(at(200), [`Claude@${agent}`]));
  assert.match(await read(), /1 edited ○ 1 mention/, 'a second edit that adds the name wakes');
  rows.splice(0, rows.length, row(at(300)), { ...row(at(200)), author: undefined, from: 'U1' });
  assert.match(await read(), /1 mention/, 'the edit of a person wakes after the edit of an agent');
  inbox.pushedEdits.set(at(400), { ts: at(300), wakes: false });
  assert.match(await read(), /1 mention/, 'even when the quiet edit was pointed at');
});

test('a pause lets a person who names the agent through, never a peer', async () => {
  const own = `Claude@${agent}`;
  const inbox = new Inbox({} as never);
  const read = async (row: object): Promise<number> => {
    const source = new Inbox({ getAgentId: async () => session, getUnread: async () => [row] } as never) as unknown as {
      getUnread: (agent: string, state: object) => Promise<object[]>;
    };
    const posts = await source.getUnread(agent, { muted: new Set(), names: [], read: {}, threads: [] });
    return (inbox as unknown as {
      getPushLines: (posts: object[], reach: string, forPeople: boolean) => { keys: string[] };
    }).getPushLines(posts, 'named', true).keys.length;
  };
  const row = { channel, threadTs: thread, ts: at(100), first: at(100) };
  assert.equal(await read({ ...row, from: 'U1', to: [own] }), 1, 'a person names the agent');
  assert.equal(await read({ ...row, author: 'Claude@beefbeef', from: 'B1', to: [own] }), 0, 'a peer names the agent');
  assert.equal(await read({ ...row, from: 'U1', to: [] }), 0, 'a person names nobody');
  assert.equal(await read({ ...row, from: 'U1', reaction: true, to: [own] }), 0, 'a reaction is no mention');
});

test('the read of an edit starts at the mark, and the edited posts are named apart', async () => {
  const rows: object[] = [{ channel, threadTs: thread, ts: at(100), first: at(400), to: [] }];
  rows.push({ added: [], channel, first: at(400), from: 'U1', postTs: at(400), threadTs: thread, to: [`Claude@${agent}`], ts: at(50) });
  const inbox = new Inbox({ getAgentId: async () => session, getUnread: async () => rows } as never) as unknown as {
    getUnread: (agent: string, state: object) => Promise<{ edited?: { postTs: string }[]; since: string }[]>;
  };
  const state = { muted: new Set(), names: [], read: { [key]: at(200) }, threads: [] };
  const [entry] = await inbox.getUnread(agent, state);
  assert.equal(entry?.since, at(200));
  assert.deepEqual(entry?.edited?.map((edit) => edit.postTs), [at(400)]);
});

test('a lookup of edits that fails is thrown, so the read can keep them unread', async () => {
  const down = async (): Promise<never> => { throw new Error('unreachable'); };
  const inbox = new Inbox({ getAgentId: async () => session, getAgentState: down, getMutes: down, getUnread: down } as never);
  await assert.rejects(inbox.getEdited(channel, thread, agent), /unreachable/);
});

test('a channel read leaves the mark of a thread with an edit not handed back', async () => {
  const row = { added: [], first: at(400), postTs: at(400), threadTs: thread, to: [`Claude@${agent}`] } as Partial<Unread>;
  const { inbox, kept } = buildMarks([post(50, row)], { [key]: at(200) });
  await inbox.setThreadsRead(channel, [{ latest: at(10), threadTs: thread }], at(300), agent);
  assert.deepEqual(kept, []);
});

test('a status change names who, leaves out the reader, and only that of a person wakes', async () => {
  const rows = [
    { id: 'U1', name: 'Floren', status: '' },
    { id: 'abcdef12', name: 'Alder', status: 'author' },
    { id: 'bbbbbbbb', name: 'Vega', status: 'explore' }
  ];
  const inbox = new Inbox({ getStatusBoard: async () => rows.map((row) => ({ ...row })) } as never);
  type Changes = { line: string; seen: Map<string, string>; wakes: boolean };
  const look = async () => {
    const changes = await (inbox as unknown as { getStatusChanges(agent: string): Promise<Changes> })
      .getStatusChanges('abcdef12');
    Object.assign(inbox, { statusSeen: changes.seen });
    return { line: changes.line, wakes: changes.wakes };
  };
  assert.deepEqual(await look(), { line: '', wakes: false });
  rows[1].status = 'review';
  rows[2].status = 'test';
  assert.deepEqual(await look(), { line: '\u25cb 1 status update from Vega@bbbbbbbb', wakes: false });
  rows[0].status = ':bus: Commuting';
  assert.deepEqual(await look(), { line: '\u25cb 1 status update from Floren@U1', wakes: true });
  assert.deepEqual(await look(), { line: '', wakes: false });
});

test('a status notice that wakes on its own leads with its time, like the other lines', async () => {
  const extra = { getStatusBoard: async () => [{ id: 'U1', name: 'Floren', status: ':bus:' }], getUnread: async () => [] };
  const { lines } = await pushFrame([], extra, new Map([['U1', '']]));
  assert.match(lines[1], /^\d{4}-\d\d-\d\dT[\d:]+[+-]\d\d:\d\d Slack: 1 status update from Floren@U1$/);
});
