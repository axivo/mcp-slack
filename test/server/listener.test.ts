/**
 * Tests of what the listener writes for a message
 *
 * @module test/listener
 * @author AXIVO
 * @license BSD-3-Clause
 */

import type {
  ChannelArchiveMessageEvent,
  ChannelJoinMessageEvent,
  ChannelNameMessageEvent,
  ChannelPurposeMessageEvent,
  ChannelTopicMessageEvent
} from '@slack/types';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Listener } from '../../dist/server/listener.js';

type Handled = { handle: (socket: object, data: string) => Promise<void> };
type Record = { name?: string; ts: string };

/**
 * Builds a listener that keeps what it would write, and sends it one message
 * of a member
 */
async function post(getName: () => Promise<string | undefined>): Promise<Record[]> {
  const written: Record[] = [];
  const listener = Object.assign(
    new Listener({ appToken: async () => '', getName }),
    { write: (record: Record) => written.push(record) }
  );
  const handle = (listener as unknown as Handled).handle.bind(listener);
  await handle(
    { close: () => undefined, send: () => undefined },
    JSON.stringify({ payload: { event: { channel: 'C1', text: 'hi', ts: '1.1', type: 'message', user: 'U1' } } })
  );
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
  const listener = Object.assign(
    new Listener({ appToken: async () => '', getBotId: async () => 'U0WORK1', getNamed: (username) => username }),
    { write: (record: { to: string[] }) => written.push(record) }
  );
  const handle = (listener as unknown as Handled).handle.bind(listener);
  const senders = [{ user: 'U1' }, { bot_id: 'B1', username: 'Claude@1a2b3c4d' }, { bot_id: 'B2' }];
  for (const [index, sender] of senders.entries()) {
    await handle(
      { close: () => undefined, send: () => undefined },
      JSON.stringify({
        payload: { event: { channel: 'C1', text: '<@U0WORK1> hi', ts: `1.${index}`, type: 'message', ...sender } }
      })
    );
  }
  assert.deepEqual(written.map((record) => record.to), [['Workspace'], ['Workspace'], []]);
});

test('a channel call calls the workspace from a reply sent to the channel too, and from no other reply', async () => {
  const written: { to: string[] }[] = [];
  const listener = Object.assign(
    new Listener({ appToken: async () => '', getBotId: async () => 'U0WORK1' }),
    { write: (record: { to: string[] }) => written.push(record) }
  );
  const handle = (listener as unknown as Handled).handle.bind(listener);
  const replies = [{ subtype: 'thread_broadcast' }, {}];
  for (const [index, reply] of replies.entries()) {
    const event = {
      channel: 'C1',
      text: '<!channel> hi',
      thread_ts: '1.0',
      ts: `1.${index + 1}`,
      type: 'message',
      user: 'U1',
      ...reply
    };
    await handle({ close: () => undefined, send: () => undefined }, JSON.stringify({ payload: { event } }));
  }
  assert.deepEqual(written.map((record) => record.to), [['Workspace'], []]);
});

test('a notice of a join, a new name, purpose or topic notifies nobody, and an archive notifies', async () => {
  const written: { ts: string }[] = [];
  const listener = Object.assign(
    new Listener({ appToken: async () => '' }),
    { write: (record: { ts: string }) => written.push(record) }
  );
  const handle = (listener as unknown as Handled).handle.bind(listener);
  const base = {
    channel: 'C1',
    channel_type: 'channel',
    event_ts: '1.0',
    team: 'T1',
    type: 'message',
    user: 'U1'
  } as const;
  const join: ChannelJoinMessageEvent = { ...base, inviter: 'U2', subtype: 'channel_join', text: 'joined', ts: '1.1' };
  const name: ChannelNameMessageEvent = {
    ...base,
    name: 'new',
    old_name: 'old',
    subtype: 'channel_name',
    text: 'renamed',
    ts: '1.2'
  };
  const purpose: ChannelPurposeMessageEvent = {
    ...base,
    purpose: 'p',
    subtype: 'channel_purpose',
    text: 'set',
    ts: '1.3'
  };
  const topic: ChannelTopicMessageEvent = { ...base, subtype: 'channel_topic', text: 'set', topic: 't', ts: '1.4' };
  const archive: ChannelArchiveMessageEvent = { ...base, subtype: 'channel_archive', text: 'archived', ts: '1.5' };
  for (const event of [join, name, purpose, topic, archive]) {
    await handle({ close: () => undefined, send: () => undefined }, JSON.stringify({ payload: { event } }));
  }
  assert.deepEqual(written.map((record) => record.ts), ['1.5']);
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
  const handle = (listener as unknown as Handled).handle.bind(listener);
  const event = JSON.stringify({
    payload: { event: { channel: 'C1', text: 'hi', ts: '1.1', type: 'message', user: 'U1' } }
  });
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
  const getMissedMessages = async () => ({
    messages: [{ text: 'hi', ts: '5.000100', type: 'message', user: 'U1' }],
    more: false
  });
  const listener = Object.assign(
    new Listener({ appToken: async () => '', getMissedMessages: getMissedMessages as never, relay }),
    { owner: true }
  );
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

test('a catch-up saves the place of a thread that failed as it was, and of one read as the scan start', async () => {
  const places: unknown[][] = [];
  const logged: string[] = [];
  let refuse = false;
  const relay = {
    lease: async () => true,
    plan: async () => [{ channel: 'C1', oldest: '1.000000' }, { channel: 'C2', oldest: '1.000000' }],
    release: async () => undefined,
    scanned: async (channel: string, threadTs?: string, ts?: string) => {
      places.push([channel, threadTs, ts]);
      if (refuse) {
        throw new Error('database down');
      }
    },
    set: async () => undefined
  };
  const getMissedMessages = async (channel: string) => {
    if (channel === 'C1') {
      throw new Error('channel_not_found');
    }
    return { messages: [], more: false };
  };
  const listener = Object.assign(new Listener({ appToken: async () => '', getMissedMessages, relay }), { owner: true });
  const catchUp = (listener as unknown as { catchUp: () => Promise<void> }).catchUp.bind(listener);
  const error = console.error;
  console.error = (...parts: unknown[]) => {
    logged.push(parts.join(' '));
  };
  await catchUp();
  refuse = true;
  await catchUp();
  await sleep(20);
  console.error = error;
  assert.deepEqual(places[0], ['C1', undefined, undefined]);
  assert.deepEqual(places[1].slice(0, 2), ['C2', undefined]);
  assert.match(String(places[1][2]), /^\d+\.\d{6}$/);
  assert.equal(places.length, 4);
  assert.ok(logged.includes('Listener scan place of C1 not saved: database down'));
  assert.ok(logged.includes('Listener scan place of C2 not saved: database down'));
});

test('a reaction of a person wakes the writer of the post alone, and one of this app wakes nobody', async () => {
  const written: object[] = [];
  const listener = Object.assign(
    new Listener({
      appToken: async () => '',
      getBotId: async () => 'U0WORK1',
      getNamed: (username) => username,
      getPost: async (_channel, ts) => ({ thread_ts: '1.000001', username: ts === '1.000002' ? 'Claude@1a2b3c4d' : undefined })
    }),
    { write: (record: object) => written.push(record) }
  );
  const handle = (listener as unknown as Handled).handle.bind(listener);
  const cases = [['U1', '1.000002', 'message'], ['U0WORK1', '1.000002', 'message'], ['U1', '1.000009', 'message'], ['U1', '1.000002', 'file']];
  for (const [index, [user, ts, type]] of cases.entries()) {
    const event = { event_ts: `2.00000${index}`, item: { channel: 'C1', ts, type }, type: 'reaction_added', user };
    await handle({ close: () => undefined, send: () => undefined }, JSON.stringify({ payload: { event } }));
  }
  assert.deepEqual(written, [
    { channel: 'C1', from: 'U1', name: undefined, reaction: true, threadTs: '1.000001', to: ['Claude@1a2b3c4d'], ts: '2.000000' }
  ]);
});

/**
 * Sends a listener one edit of a post, and keeps what it would write
 */
async function edit(before: string, text: string, readers: string[] = ['Claude@1a2b3c4d']): Promise<object[]> {
  const written: object[] = [];
  const listener = Object.assign(
    new Listener({
      appToken: async () => '',
      getCalled: async (names) => names.includes('Linden') ? ['Claude@b8ba3167'] : [],
      getReadBy: async (_channel, thread) => thread ? readers : []
    }),
    { write: (record: object) => written.push(record) }
  );
  const handle = (listener as unknown as Handled).handle.bind(listener);
  const message = { edited: { ts: '9.000001', user: 'U1' }, text, thread_ts: '1.000001', ts: '2.000001', user: 'U1' };
  const event = { channel: 'C1', message, previous_message: { text: before }, subtype: 'message_changed', type: 'message' };
  await handle({ close: () => undefined, send: () => undefined }, JSON.stringify({ payload: { event } }));
  return written;
}

test('an edited text wakes those who read the post, and carries the time of the post', async () => {
  const [record] = await edit('You should a notification', 'You should get a notification') as {
    postTs: string; threadTs: string; to: string[]; ts: string;
  }[];
  assert.deepEqual(record.to, ['Claude@1a2b3c4d']);
  assert.equal(record.postTs, '2.000001');
  assert.equal(record.threadTs, '1.000001');
  assert.equal(record.ts, '9.000001');
});

test('a link preview leaves the text as it was, and wakes nobody', async () => {
  assert.deepEqual(await edit('see https://example.com', 'see https://example.com'), []);
});

test('an edit of a post nobody read wakes nobody, unless it names one', async () => {
  assert.deepEqual(await edit('hi', 'hello', []), []);
  const [record] = await edit('hi', 'hi &5e6f7a8b', []) as { to: string[] }[];
  assert.equal(record.to.length, 1);
});

test('an edit that corrects a mistyped name wakes the one it names, fixing other words does not', async () => {
  const [record] = await edit('&Libden we have a plan?', '&Linden we have a plan?', []) as { added: string[]; to: string[] }[];
  assert.deepEqual([record.added, record.to], [['Claude@b8ba3167'], ['Claude@b8ba3167']]);
  assert.deepEqual(await edit('&Linden we hav a plan?', '&Linden we have a plan?', []), []);
});
