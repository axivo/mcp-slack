/**
 * @fileoverview Runs the functions of posts, follows and leases on a real
 * database, over SQL and over the Data API. It is skipped unless the
 * environment names a database, see `harness.ts`.
 *
 * @module test/database/post
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Listener } from '../../dist/server/listener.js';
import { openWorkspace, skip } from './harness.ts';

test('follow_save, follow_held, read_by, edit_save, event_save and unread_list work over either way', { skip }, async (context) => {
  const { direct, member, outsider, seed, team } = await openWorkspace(context);
  for (const [index, client] of [direct, member].entries()) {
    const id = randomUUID();
    const own = `Claude@${id.slice(0, 8)}`;
    const channel = `C${index}`;
    const created = await client.setFollows(id, {
      add: [{ key: `${channel}:1.000001`, kind: 'followed' }, { key: channel, kind: 'watched' }],
      marks: {},
      remove: [],
      titles: { [`${channel}:1.000001`]: 'a title' }
    });
    assert.match(created ?? '', /Z$/);
    const state = await client.getAgentState(id);
    assert.deepEqual(state?.follows.map((follow) => follow.title).filter(Boolean), ['a title']);
    await client.setEvent(team, { channel, to: [], ts: '2.000001' });
    await client.setEvent(team, { channel, to: [], ts: '2.000001' });
    await client.setEvent(team, { author: own, channel, to: [], ts: '2.000002' });
    await client.setEvent(team, { channel, from: 'U1', name: 'n', threadTs: '1.000001', to: [own], ts: '3.000001' });
    const unread = await client.getUnread(id, own);
    assert.deepEqual(unread, await direct.getUnread(id, own));
    assert.deepEqual(unread.map((row) => [row.ts, row.threadTs, row.from]),
      [['2.000001', undefined, undefined], ['3.000001', '1.000001', 'U1']]);
    await client.setFollows(id, { add: [], marks: { [channel]: '2.000001' }, remove: [{ key: channel, kind: 'watched' }] });
    await client.setFollows(id, { add: [], marks: { [channel]: '1.000001' }, remove: [] });
    assert.equal((await client.getAgentState(id))?.marks[channel], '2.000001', 'a mark never goes back');
    assert.deepEqual(await client.getReadBy(channel, '', '2.000001'), [own]);
    assert.deepEqual(await client.getReadBy(channel, '', '2.000001', id.slice(0, 8)), []);
    const held = client as unknown as { isFollowed(short: string, channel: string, thread: string): Promise<boolean> };
    assert.equal(await held.isFollowed(id.slice(0, 8), channel, '1.000001'), true);
    assert.equal(await held.isFollowed(id.slice(0, 8), channel, '9.000001'), false);
  }
  for (const [index, client] of [direct, member].entries()) {
    const writer = randomUUID();
    const follower = randomUUID();
    const channel = `CR${index}`;
    const space = `${team}R${index}`;
    for (const id of [writer, follower]) {
      await client.setFollows(id, { add: [{ key: channel, kind: 'watched' }], marks: {}, remove: [] });
    }
    const author = `Claude@${writer.slice(0, 8)}`;
    await client.setEvent(team, { channel, from: 'U1', reaction: true, threadTs: '1.000001', to: [author], ts: '5.000001' });
    const woken = await client.getUnread(writer, author);
    assert.deepEqual(woken.map((row) => [row.ts, row.reaction]), [['5.000001', true]]);
    assert.deepEqual(await client.getUnread(follower, `Claude@${follower.slice(0, 8)}`), [], 'a follower is not woken');
    await client.setEvent(space, { channel, reaction: true, threadTs: '1.000001', to: [author], ts: '9.000001' });
    assert.deepEqual(await client.getScans(space, randomUUID()), [], 'a reaction is not a message to catch up from');
    await client.setEvent(team, { channel, from: 'U1', postTs: '6.000001', threadTs: '6.000001', to: [author], ts: '7.000001' });
    const edited = (await client.getUnread(writer, author)).find((row) => row.ts === '7.000001');
    assert.deepEqual([edited?.postTs, edited?.first], ['6.000001', '6.000001'], 'the read starts at the post edited');
    const seen = await client.getUnread(follower, `Claude@${follower.slice(0, 8)}`);
    assert.deepEqual(seen, [], 'an edit wakes only those it names');
    await client.setEvent(`${space}E`, { channel, postTs: '6.000001', to: [author], ts: '8.000001' });
    assert.deepEqual(await client.getScans(`${space}E`, randomUUID()), [], 'an edit is not a message to catch up from');
  }
  const busy = randomUUID();
  await member.setFollows(busy, { add: [{ key: 'CBUSY', kind: 'followed' }], marks: {}, remove: [] });
  await seed(async (tx) => {
    await tx`
      insert into event (team_id, channel_id, ts, to_names)
      select ${team}, 'CBUSY', n || '.000001', '{}'
      from generate_series(1, 1002) n
    `;
  });
  const newest = await member.getUnread(busy, 'Claude@busy');
  assert.deepEqual([newest.length, newest[0]?.ts, newest.at(-1)?.ts], [1000, '3.000001', '1002.000001'],
    'past the limit the newest are kept, oldest first');
  await assert.rejects(outsider.getUnread(busy, 'Claude@busy'), /permission denied/);
});

test('lease_take, lease_release, scan_due and scan_save work over either way', { skip }, async (context) => {
  const { direct, member, team } = await openWorkspace(context);
  for (const [index, client] of [direct, member].entries()) {
    const name = `job${index}`;
    const first = randomUUID();
    const second = randomUUID();
    assert.equal(await client.getLease(team, name, first, 60), true);
    assert.equal(await client.getLease(team, name, first, 60), true);
    assert.equal(await client.getLease(team, name, second, 60), false);
    await client.setLease(team, name, first);
    assert.equal(await client.getLease(team, name, second, 60), true);
    const space = `${team}${index}`;
    await client.setEvent(space, { channel: `CS${index}`, threadTs: '1.000001', to: [], ts: '2.000001' });
    const due = await client.getScans(space, first);
    assert.deepEqual(due, [
      { channel: `CS${index}`, oldest: '2.000001' },
      { channel: `CS${index}`, oldest: '1.000001', threadTs: '1.000001' }
    ]);
    assert.equal(await client.getScans(space, second), undefined);
    await client.setScan(space, `CS${index}`, '1.000001', '2.000001');
    await client.setScan(space, `CS${index}`, '1.000001');
    await client.setLease(space, 'catch_up', first);
    const again = await client.getScans(space, second);
    assert.deepEqual(again?.at(-1), { channel: `CS${index}`, oldest: '2.000001', threadTs: '1.000001' });
  }
});

test('event_save and whisper_send notify the channel the servers listen on', { skip }, async (context) => {
  const { direct, member, team } = await openWorkspace(context);
  let heard = 0;
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1000));
  await direct.listen(() => {
    heard += 1;
  });
  await settle();
  const to = randomUUID();
  await member.setAgent({ hostname: 'host', id: to, machineId: randomUUID(), owner: 'me', product: 'code' });
  let before = heard;
  await member.setEvent(team, { channel: 'CNOTE', to: [], ts: '1.000001' });
  await settle();
  assert.equal(heard, before + 1, 'a new post notifies once');
  before = heard;
  await member.setWhisper(randomUUID(), to.slice(0, 8), 'hello');
  await settle();
  assert.equal(heard, before + 1, 'a whisper notifies once');
});

test('wake_servers wakes a server on the Data API for a post, a whisper and a changed row', { skip }, async (context) => {
  const { direct, member, outsider, seed, team } = await openWorkspace(context);
  const heard = { event: 0, rows: 0 };
  const until = async (done: () => boolean): Promise<boolean> => {
    for (const limit = Date.now() + 10_000; !done() && Date.now() < limit;) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return done();
  };
  const join = async (listen: () => Promise<void>): Promise<void> => {
    await listen().catch(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await listen();
    });
  };
  await join(() => member.listen(() => {
    heard.event += 1;
  }));
  await join(() => member.listenRows(() => {
    heard.rows += 1;
  }));
  assert.equal(heard.rows, 1, 'joining reads the rows once');
  const to = randomUUID();
  await direct.setAgent({ hostname: 'host', id: to, machineId: randomUUID(), owner: 'me', product: 'code' });
  await member.setEvent(team, { channel: 'CWAKE', to: [], ts: '1.000001' });
  assert.equal(await until(() => heard.event === 1), true, 'a post over the Data API');
  await direct.setWhisper(randomUUID(), to.slice(0, 8), 'hello');
  assert.equal(await until(() => heard.event === 2), true, 'a whisper over SQL');
  await seed(async (tx) => {
    await tx`delete from status where false`;
  });
  assert.equal(await until(() => heard.rows === 2), true, 'a change of the rows');
  await seed(async (tx) => {
    const [made] = await tx`
      select prosecdef, proconfig
      from pg_proc
      where oid = 'wake_servers'::regproc
    `;
    assert.deepEqual([made?.prosecdef, made?.proconfig], [true, ['search_path=""']]);
  });
  await assert.rejects(outsider.listen(() => undefined), /Realtime refused/);
});

test('a login with no way to the database reads the settings and the state of the workspace', { skip }, async (context) => {
  const { direct, member } = await openWorkspace(context);
  assert.deepEqual(await member.getSetting('SLACK_EMBED_KEY'), await direct.getSetting('SLACK_EMBED_KEY'));
  assert.deepEqual(await member.getDatabase(), await direct.getDatabase());
});

test('an edit reaches who read the post before it, and nobody else, over a real database', { skip }, async (context) => {
  const { direct, team } = await openWorkspace(context);
  const reader = randomUUID();
  const later = randomUUID();
  const channel = 'CEDIT';
  const own = (id: string): string => `Claude@${id.slice(0, 8)}`;
  for (const id of [reader, later]) {
    await direct.setAgent({ hostname: 'host', id, machineId: randomUUID(), owner: 'me', product: 'code' });
    await direct.setFollows(id, { add: [{ key: `${channel}:1.000001`, kind: 'followed' }], marks: {}, remove: [] });
  }
  const written: Promise<void>[] = [];
  const listener = Object.assign(
    new Listener({ appToken: async () => '', getReadBy: (where, thread, ts) => direct.getReadBy(where, thread, ts) }),
    { write: (record: Parameters<typeof direct.setEvent>[1]) => written.push(direct.setEvent(team, record)) }
  ) as unknown as { handle: (socket: object, data: string) => Promise<void> };
  const edit = async (at: string, before: string, text: string): Promise<void> => {
    const message = { edited: { ts: at }, text, thread_ts: '1.000001', ts: '2.000001', user: 'U1' };
    const event = { channel, message, previous_message: { text: before }, subtype: 'message_changed', type: 'message' };
    await listener.handle({ close: () => undefined, send: () => undefined }, JSON.stringify({ payload: { event } }));
    await Promise.all(written);
  };
  const edits = async (id: string): Promise<string[]> =>
    (await direct.getUnread(id, own(id))).filter((row) => row.postTs).map((row) => row.ts);
  await edit('3.000001', 'a', 'b');
  assert.deepEqual([await edits(reader), await edits(later)], [[], []], 'an edit before any read tells nobody');
  await direct.setFollows(reader, { add: [], marks: { [`${channel}:1.000001`]: '3.000001' }, remove: [] });
  await edit('4.000001', 'b', 'c');
  assert.deepEqual([await edits(reader), await edits(later)], [['4.000001'], []], 'only who read is told');
  await edit('5.000001', 'c', 'd');
  assert.deepEqual(await edits(reader), ['4.000001', '5.000001'], 'a second edit before the read counts too');
  await direct.setFollows(reader, { add: [], marks: { [`${channel}:1.000001`]: '5.000001' }, remove: [] });
  assert.deepEqual(await edits(reader), []);
  await edit('6.000001', 'd', 'e');
  assert.deepEqual(await edits(reader), ['6.000001'], 'an edit after the read of an edit tells again');
  const mine = { edited: { ts: '7.000001' }, text: 'f', thread_ts: '1.000001', ts: '2.000002', user: 'U1' };
  const added = { added: [own(later)], channel, from: 'U1', name: 'x', postTs: '2.000002', threadTs: '1.000001', to: [own(later)], ts: mine.edited.ts };
  await direct.setEvent(team, added);
  const rows = (await direct.getUnread(later, own(later))).filter((row) => row.postTs);
  assert.deepEqual(rows.map((row) => row.added), [[own(later)]], 'who the edit added is kept');
});
