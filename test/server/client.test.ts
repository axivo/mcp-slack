/**
 * Tests of the calls the client sends to Slack
 *
 * @module test/client
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { Status } from '../../dist/lib/status.js';
import { Client } from '../../dist/server/client.js';

test('the text of a post with files is sent as a Markdown block, with no comment beside it', async () => {
  const sent: Record<string, unknown>[] = [];
  mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes('files.completeUploadExternal')) {
      sent.push(JSON.parse(String(init?.body)));
    }
    const shares = { public: { C1: [{ ts: `${Math.floor(Date.now() / 1000)}.000100` }] } };
    return new Response(JSON.stringify({ file: { shares }, ok: true, permalink: 'https://example.slack.com/p1' }));
  });
  const saved: unknown[][] = [];
  mock.method(
    Client.prototype as unknown as Record<'setUploadNames', (...args: unknown[]) => unknown>,
    'setUploadNames',
    async (...args: unknown[]) => {
      saved.push(args);
    }
  );
  const text = '### Title\n\n---\nBody';
  await new Client('xoxb-test', 'T1', {} as never).postMessage('C1', text, undefined, undefined, [{ fileId: 'F1' }]);
  assert.deepEqual(sent[0].blocks, [{ text, type: 'markdown' }]);
  assert.equal('initial_comment' in sent[0], false);
  await assert.rejects(
    new Client('xoxb-test', 'T1', {} as never).postMessage(
      'C1',
      'a'.repeat(4001),
      undefined,
      undefined,
      [{ fileId: 'F1' }]
    ),
    /over what Slack keeps/
  );
  assert.equal(sent.length, 1);
  await new Client('xoxb-test', 'T1', {} as never).postMessage(
    'C1',
    text,
    undefined,
    'Claude@0a1b2c3d',
    [{ fileId: 'F1' }]
  );
  assert.deepEqual(sent[1].blocks, [{ text, type: 'markdown' }], 'nothing is written under the text of a post');
  assert.deepEqual(
    saved,
    [[['F1'], 'Claude@0a1b2c3d']],
    'the name is saved for each file, once, when there is an author'
  );
  mock.restoreAll();
});

test('unread posts past the limit keep the newest events, given oldest first', async () => {
  let query = '';
  const pool = async (strings: TemplateStringsArray) => {
    query += strings.join('?');
    return [];
  };
  mock.method(Client.prototype as unknown as Record<'getPool', () => unknown>, 'getPool', () => pool);
  await new Client('xoxb-test', 'T1', {} as never).getUnread('00000000-1111-4222-8333-444444444444', 'Claude@00000000');
  assert.match(query, /order by e\.ts::numeric desc\s+limit \?\s+\) newest\s+order by ts::numeric/);
  assert.match(
    query,
    /min\(e\.ts::numeric\) over \(partition by e\.channel_id, coalesce\(e\.thread_ts, ''\)\)::text as first_ts/
  );
  mock.restoreAll();
});

test('a refused auth.test is not kept as no custom names', async () => {
  const answers = [
    { body: { error: 'invalid_auth', ok: false }, scopes: '' },
    { body: { ok: true }, scopes: 'chat:write.customize' }
  ];
  mock.method(globalThis, 'fetch', async () => {
    const answer = answers.shift() ?? { body: { ok: false }, scopes: '' };
    return new Response(
      JSON.stringify(answer.body),
      { headers: answer.scopes ? { 'x-oauth-scopes': answer.scopes } : {} }
    );
  });
  const client = new Client('xoxb-test', 'T1', {} as never) as unknown as { getCustomize: () => Promise<boolean> };
  assert.equal(await client.getCustomize(), false);
  assert.equal(await client.getCustomize(), true);
  mock.restoreAll();
});

test('a reply in a thread the agent follows asks the table, not Slack, whether it is the first', async () => {
  const asked: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string | URL) => {
    asked.push(String(url));
    return new Response(JSON.stringify({ messages: [], ok: true }));
  });
  let rows: unknown[] = [{ found: 1 }];
  mock.method(Client.prototype as unknown as Record<'getPool', () => unknown>, 'getPool', () => async () => rows);
  const client = new Client('xoxb-test', 'T1', {} as never);
  assert.equal(await client.getArrival('C1', 'Claude@0a1b2c3d', '2.0', '1.0'), undefined);
  assert.equal(asked.length, 0);
  rows = [];
  assert.equal(await client.getArrival('C1', 'Claude@0a1b2c3d', '2.0', '1.0'), 'named');
  assert.equal(asked.length, 1);
  mock.restoreAll();
});

test('a search carried on with its cursor never skips a match, in one channel or across several', async () => {
  const channels: Record<string, string[]> = {
    C1: Array.from({ length: 60 }, (_, index) => `${1700000600 - index * 10}.000100`),
    C2: Array.from({ length: 25 }, (_, index) => `${1700000605 - index * 10}.000100`)
  };
  mock.method(globalThis, 'fetch', async (url: string | URL) => {
    const query = new URL(String(url)).searchParams;
    const page = 30;
    const before = Number(query.get('latest') ?? Infinity);
    const below = (channels[query.get('channel') ?? ''] ?? []).filter((ts) => Number(ts) < before);
    const messages = below.slice(0, page).map((ts) => ({ text: `hit ${ts}`, ts, type: 'message', user: 'U1' }));
    return new Response(JSON.stringify({ has_more: below.length > page, messages, ok: true }));
  });
  type Named = 'checkSettings' | 'getUserNames' | 'getSearchChannels' | 'setNames';
  const names = Client.prototype as unknown as Record<Named, (...args: unknown[]) => unknown>;
  mock.method(names, 'checkSettings', async () => undefined);
  mock.method(names, 'getUserNames', async (rows: unknown) => rows);
  mock.method(names, 'setNames', async () => undefined);
  mock.method(names, 'getSearchChannels', async () => ['C1', 'C2']);
  const client = new Client('xoxb-test', 'T1', {} as never);
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let call = 0; call < 20; call += 1) {
    const result = await client.getChannelHistory({ channelId: 'C1', cursor, limit: 10, text: 'hit' } as never);
    result.messages.forEach((message) => seen.add(message.ts));
    cursor = result.nextCursor || undefined;
    if (!cursor) {
      break;
    }
  }
  assert.equal(seen.size, 60, 'every match of one channel comes back');
  const across = new Set<string>();
  let point: string | undefined;
  for (let call = 0; call < 30; call += 1) {
    const result = await client.searchMessages({ cursor: point, limit: 10, text: 'hit', threads: 20 } as never);
    result.messages.forEach((message) => across.add(`${message.channel}:${message.ts}`));
    point = result.nextCursor || undefined;
    if (!point) {
      break;
    }
  }
  assert.equal(across.size, 85, 'every match of both channels comes back');
  mock.restoreAll();
});

test('a configured channel that cannot be read names its id', async () => {
  mock.method(globalThis, 'fetch', async (url: string | URL) => {
    const channel = new URL(String(url)).searchParams.get('channel');
    const body = channel === 'C2' ? { error: 'channel_not_found', ok: false } : {
      channel: { id: channel, is_archived: false, name: 'general' },
      ok: true
    };
    return new Response(JSON.stringify(body));
  });
  mock.method(
    Client.prototype as unknown as Record<'checkSettings',
    () => unknown>,
    'checkSettings',
    async () => undefined
  );
  const client = new Client('xoxb-test', 'T1', {} as never, undefined, 'C1, C2');
  await assert.rejects(
    client.getChannels({ limit: 10 }),
    (error: Error & { code?: string }) =>
      error.message.startsWith("Channel 'C2' of SLACK_CHANNEL_IDS not read") && error.code === 'channel_not_found'
  );
  mock.restoreAll();
});

test('codes that mean the same to the agent share one hint', async () => {
  mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
    const code = String(init?.body ?? '').includes('C9') ? 'not_supported_free_team' : 'thread_not_found';
    return new Response(JSON.stringify({ error: code, ok: false }));
  });
  const settings = Client.prototype as unknown as Record<'checkSettings', () => unknown>;
  mock.method(settings, 'checkSettings', async () => undefined);
  const client = new Client('xoxb-test', 'T1', {} as never);
  await assert.rejects(client.removeReaction('C1', '1.1', 'tada'), (error: Error & { code?: string }) => {
    const hinted = error.message.startsWith('No message with this `ts` in this channel');
    return error instanceof TypeError && hinted && error.code === 'thread_not_found';
  });
  await assert.rejects(client.removeReaction('C9', '1.1', 'tada'), (error: Error & { code?: string }) => {
    const hinted = error.message.startsWith('A free Slack plan cannot use canvases');
    return !(error instanceof TypeError) && hinted && error.code === 'not_supported_free_team';
  });
  mock.restoreAll();
});

test('a scan after a mark keeps the new messages and the parents with a new reply', async () => {
  const thread = { thread_ts: '100.000100', type: 'message' };
  const parent = {
    ...thread,
    latest_reply: '250.000100',
    reply_count: 1,
    text: 'old parent\nsecond line',
    ts: '100.000100',
    user: 'U1'
  };
  const quiet = {
    latest_reply: '180.000100',
    reply_count: 1,
    text: 'quiet',
    thread_ts: '150.000100',
    ts: '150.000100',
    type: 'message'
  };
  mock.method(globalThis, 'fetch', async (url: string | URL) => {
    if (new URL(String(url)).pathname.endsWith('conversations.replies')) {
      const reply = { ...thread, text: 'new reply', ts: '250.000100', user: 'U2' };
      return new Response(JSON.stringify({ has_more: false, messages: [parent, reply], ok: true }));
    }
    const messages = [
      { text: 'new message', ts: '300.000100', type: 'message', user: 'U1' },
      { ...quiet, user: 'U1' },
      parent,
      { text: 'old message', ts: '50.000100', type: 'message', user: 'U1' }
    ];
    return new Response(JSON.stringify({ has_more: false, messages, ok: true }));
  });
  type Stubbed = 'checkSettings' | 'getUserNames' | 'setNames';
  const stubs = Client.prototype as unknown as Record<Stubbed, (...args: unknown[]) => unknown>;
  mock.method(stubs, 'checkSettings', async () => undefined);
  mock.method(stubs, 'getUserNames', async (rows: unknown) => rows);
  mock.method(stubs, 'setNames', async () => undefined);
  const client = new Client('xoxb-test', 'T1', {} as never);
  const result = await client.getChannelHistory({ channelId: 'C1', limit: 10, since: '200.000100' } as never);
  const shown = result.messages.map((message) => message.ts);
  assert.deepEqual([...shown].sort(), ['100.000100', '300.000100']);
  const kept = result.messages.find((message) => message.ts === '100.000100');
  assert.equal(kept?.text, 'old parent', 'an old parent shows only its first line');
  assert.deepEqual(kept?.replies?.map((reply) => reply.ts), ['250.000100']);
  assert.equal(result.latestTs, '300.000100');
  assert.equal(result.hasMore, false);
  mock.restoreAll();
});

test('a search opens the threads that moved and shows a broadcast reply once', async () => {
  const parent = {
    latest_reply: '300.000100',
    reply_count: 2,
    text: 'parent',
    thread_ts: '100.000100',
    ts: '100.000100',
    type: 'message',
    user: 'U1'
  };
  const broadcast = {
    subtype: 'thread_broadcast',
    text: 'hit shared',
    thread_ts: '100.000100',
    ts: '250.000100',
    type: 'message',
    user: 'U2'
  };
  const reply = { text: 'hit inside', thread_ts: '100.000100', ts: '300.000100', type: 'message', user: 'U2' };
  const opened: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string | URL) => {
    const address = new URL(String(url));
    if (address.pathname.endsWith('conversations.replies')) {
      opened.push(address.searchParams.get('ts') ?? '');
      return new Response(JSON.stringify({ has_more: false, messages: [parent, broadcast, reply], ok: true }));
    }
    const top = { text: 'hit on top', ts: '400.000100', type: 'message', user: 'U1' };
    return new Response(JSON.stringify({ has_more: false, messages: [top, broadcast, parent], ok: true }));
  });
  type Stubbed = 'checkSettings' | 'getUserNames' | 'setNames';
  const stubs = Client.prototype as unknown as Record<Stubbed, (...args: unknown[]) => unknown>;
  mock.method(stubs, 'checkSettings', async () => undefined);
  mock.method(stubs, 'getUserNames', async (rows: unknown) => rows);
  mock.method(stubs, 'setNames', async () => undefined);
  const client = new Client('xoxb-test', 'T1', {} as never);
  const options = { channelId: 'C1', full: true, limit: 10, text: 'hit', threads: 20 };
  const result = await client.getChannelHistory(options as never);
  assert.deepEqual(opened, ['100.000100']);
  assert.deepEqual(result.messages.map((message) => message.ts), ['400.000100', '300.000100', '250.000100']);
  mock.restoreAll();
});

test('a file download never follows a redirect off the Slack file host with the token', async () => {
  const asked: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string | URL) => {
    const address = new URL(String(url));
    asked.push(address.hostname);
    if (address.pathname.endsWith('files.info')) {
      const file = {
        id: 'F1',
        mimetype: 'text/plain',
        name: 'a.txt',
        size: 10,
        url_private_download: 'https://files.slack.com/a.txt'
      };
      return new Response(JSON.stringify({ file, ok: true }));
    }
    return new Response(null, { headers: { location: 'https://evil.example/a.txt' }, status: 302 });
  });
  const stubs = Client.prototype as unknown as Record<'checkSettings', () => unknown>;
  mock.method(stubs, 'checkSettings', async () => undefined);
  const client = new Client('xoxb-test', 'T1', {} as never);
  await assert.rejects(client.getFiles(['F1'], false, false), /Refused to send the token to 'evil.example'/);
  assert.equal(asked.includes('evil.example'), false);
  mock.restoreAll();
});

test('an image read inline comes as its png thumbnail when the thumbnail is a png', async () => {
  mock.method(globalThis, 'fetch', async (url: string | URL) => {
    const address = new URL(String(url));
    if (address.pathname.endsWith('files.info')) {
      const file = {
        id: 'F2',
        mimetype: 'image/heic',
        name: 'photo.heic',
        size: 5000000,
        thumb_1024: 'https://files.slack.com/thumb_1024.png',
        url_private_download: 'https://files.slack.com/photo.heic'
      };
      return new Response(JSON.stringify({ file, ok: true }));
    }
    return new Response(new Uint8Array([1, 2, 3]));
  });
  const stubs = Client.prototype as unknown as Record<'checkSettings', () => unknown>;
  mock.method(stubs, 'checkSettings', async () => undefined);
  const client = new Client('xoxb-test', 'T1', {} as never);
  const { files } = await client.getFiles(['F2'], false, false);
  assert.equal(files[0]?.mimetype, 'image/png');
  assert.equal(files[0]?.delivered, 'image');
  assert.equal(files[0]?.resolution, '1024px');
  mock.restoreAll();
});

test('a post of this app shows the agent, its status, or the name it was sent under', async () => {
  const bot = { bot_id: 'B1', type: 'message' };
  const messages = [
    { ...bot, text: 'with an emoji', ts: '3.000100', username: 'Claude@0a1b2c3d ✋' },
    { ...bot, text: 'plain', ts: '2.000100', username: 'Claude@0a1b2c3d' },
    { ...bot, text: 'another name', ts: '1.000100', username: 'Release notes' }
  ];
  mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ has_more: false, messages, ok: true })));
  type Stubbed = 'checkSettings' | 'getBotId' | 'getUserNames' | 'setNames';
  const stubs = Client.prototype as unknown as Record<Stubbed, (...args: unknown[]) => unknown>;
  mock.method(stubs, 'checkSettings', async () => undefined);
  mock.method(stubs, 'getBotId', () => 'B1');
  mock.method(stubs, 'getUserNames', async (rows: unknown) => rows);
  mock.method(stubs, 'setNames', async () => undefined);
  const available = {
    code: ':large_green_circle:',
    emoji: '\u{1F7E2}',
    description: 'I am here',
    minutes: 0,
    name: 'available',
    reach: 'all' as const
  };
  const hold = {
    code: ':hand:',
    emoji: '✋',
    description: 'I am here',
    minutes: 240,
    name: 'hold',
    reach: 'named' as const
  };
  Status.load([
    { ...available, timed: false, word: 'Available' },
    { ...hold, timed: false, word: 'Hold' }
  ]);
  const client = new Client('xoxb-test', 'T1', {} as never);
  const result = await client.getChannelHistory({ channelId: 'C1', limit: 10 } as never);
  const [emoji, plain, named] = result.messages;
  assert.deepEqual([emoji?.from, emoji?.status, emoji?.name], ['Claude@0a1b2c3d', '✋ Hold', undefined]);
  assert.deepEqual([plain?.from, plain?.status, plain?.name], ['Claude@0a1b2c3d', '\u{1F7E2} Available', undefined]);
  assert.deepEqual([named?.from, named?.status, named?.name], [undefined, undefined, 'Release notes']);
  mock.restoreAll();
});

test('the pool and a single connection share their settings, the pool adds its own two', () => {
  const database = {
    host: 'db.local',
    name: 'slack',
    password: 'secret',
    port: 5432,
    schema: 'agents',
    user: 'claude'
  };
  const config = { getDatabase: () => database };
  const client = new Client('xoxb-test', 'T1', config as never, '-c work_mem=8MB');
  type Opened = { options: Record<string, unknown> & { connection: Record<string, unknown> } };
  const opener = client as unknown as { connect: (name: string) => Opened; getPool: () => Opened };
  const single = opener.connect('slack').options;
  const pool = opener.getPool().options;
  for (const options of [single, pool]) {
    assert.equal(options.database, 'slack');
    assert.deepEqual(options.host, ['db.local']);
    assert.equal(options.connection.search_path, 'agents, public');
    assert.equal(options.connection.options, '-c work_mem=8MB');
  }
  assert.equal(single.connection.statement_timeout, undefined);
  assert.equal(typeof pool.connection.statement_timeout, 'number');
  assert.equal(typeof pool.idle_timeout, 'number');
});

test('a reply goes under its thread, and a broadcast with files is refused before anything is sent', async () => {
  const sent: { body: Record<string, unknown>; method: string }[] = [];
  mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
    const method = new URL(String(url)).pathname.split('/').at(-1) ?? '';
    sent.push({ body: init?.body ? JSON.parse(String(init.body)) : {}, method });
    const answers: Record<string, unknown> = {
      'chat.getPermalink': { ok: true, permalink: 'https://example.slack.com/p2' },
      'chat.postMessage': { channel: 'C1', message: { thread_ts: '1.000100' }, ok: true, ts: '2.000100' }
    };
    return new Response(JSON.stringify(answers[method] ?? { ok: true }));
  });
  mock.method(
    Client.prototype as unknown as Record<'checkSettings',
    () => unknown>,
    'checkSettings',
    async () => undefined
  );
  const client = new Client('xoxb-test', 'T1', {} as never);
  await assert.rejects(
    client.postReply('C1', '1.000100', 'hi', true, undefined, undefined, [{ fileId: 'F1' }]),
    /Nothing was sent/
  );
  assert.equal(sent.length, 0);
  const result = await client.postReply('C1', '1.000100', 'hi', false);
  const post = sent.find((call) => call.method === 'chat.postMessage');
  assert.equal(post?.body.thread_ts, '1.000100');
  assert.equal('reply_broadcast' in (post?.body ?? {}), false, 'a reply that is not a broadcast sends no flag');
  assert.equal(result.link, 'https://example.slack.com/p2');
  assert.equal(result.threadTs, '1.000100');
  assert.equal(result.ts, '2.000100');
  mock.restoreAll();
});

test('a message is scheduled only for a time with its offset', async () => {
  const sent: Record<string, unknown>[] = [];
  mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes('chat.scheduleMessage')) {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ channel: 'C1', ok: true, scheduled_message_id: 'Q1' }));
    }
    return new Response(JSON.stringify({ ok: true }));
  });
  mock.method(
    Client.prototype as unknown as Record<'checkSettings',
    () => unknown>,
    'checkSettings',
    async () => undefined
  );
  const client = new Client('xoxb-test', 'T1', {} as never);
  const options = { channelId: 'C1', postAt: '2026-11-23T11:14:00', text: 'hi' };
  await assert.rejects(client.scheduleMessage(options), /is not a time with its offset/);
  for (const postAt of ['2026-11-23 11:14:00-05:00', '2026-02-30T11:14:00-05:00']) {
    await assert.rejects(client.scheduleMessage({ ...options, postAt }), /is not a time with its offset/, postAt);
  }
  assert.equal(sent.length, 0);
  const result = await client.scheduleMessage({ ...options, postAt: '2026-11-23T11:14:00-05:00' });
  assert.equal(sent[0].post_at, Date.parse('2026-11-23T16:14:00Z') / 1000);
  assert.deepEqual(result, { channel: 'C1', postAt: '2026-11-23T11:14:00-05:00', scheduledMessageId: 'Q1' });
  mock.restoreAll();
});

test('a user search matches the user name, the real name or the display name, over every page', async () => {
  const pages: Record<string, { members: Record<string, unknown>[]; next: string }> = {
    '': { members: [{ id: 'U1', name: 'dana' }, { id: 'U2', name: 'lee', real_name: 'Lee Dana' }], next: 'P2' },
    P2: {
      members: [{ id: 'U3', name: 'sam', profile: { display_name: 'Dana S' } }, { id: 'U4', name: 'kim' }],
      next: ''
    }
  };
  const asked: string[] = [];
  mock.method(globalThis, 'fetch', async (url: string | URL) => {
    const cursor = new URL(String(url)).searchParams.get('cursor') ?? '';
    asked.push(cursor);
    const page = pages[cursor];
    const body = { members: page.members, ok: true, response_metadata: { next_cursor: page.next } };
    return new Response(JSON.stringify(body));
  });
  mock.method(
    Client.prototype as unknown as Record<'checkSettings',
    () => unknown>,
    'checkSettings',
    async () => undefined
  );
  const result = await new Client('xoxb-test', 'T1', {} as never).searchUsers({ limit: 10, text: 'dana' } as never);
  assert.deepEqual(asked, ['', 'P2'], 'the second page is read');
  assert.deepEqual(result.users.map((user) => user.id), ['U1', 'U2', 'U3']);
  assert.equal(result.hasMore, false);
  assert.equal(result.nextCursor, '');
  mock.restoreAll();
});

test('a subject that is neither found nor added fails with its name, not with an empty id', async () => {
  const client = Object.create(Client.prototype) as {
    setNode: (tx: unknown, name: string) => Promise<{ added: boolean; id: string; name: string }>;
    teamId: string;
  };
  client.teamId = 'T1';
  const queries: string[] = [];
  const empty = async (strings: TemplateStringsArray) => {
    queries.push(strings.join('?'));
    return [];
  };
  await assert.rejects(client.setNode(empty, 'prune job'), /The subject 'prune job' was neither found nor added/);
  assert.deepEqual(
    queries.map((query) => query.trim().split(/\s+/)[0]),
    ['select', 'insert', 'select']
  );
  const found = async () => [{ id: '7', name: 'Prune job' }];
  assert.deepEqual(await client.setNode(found, 'prune jobs'), { added: false, id: '7', name: 'Prune job' });
});

test('the wait of a limited method is the longer of the wait from Slack and the rest of the minute', () => {
  const client = new Client('xoxb-test', 'T1', {} as never) as unknown as {
    getRateWait: (endpoint: string) => number;
    rateBlocks: Map<string, number>;
    rateCounters: Map<string, { count: number; window: number }>;
  };
  assert.equal(client.getRateWait('conversations.replies'), 1);
  client.rateBlocks.set('conversations.replies', Date.now() + 30000);
  assert.ok(client.getRateWait('conversations.replies') >= 29);
  assert.ok(client.getRateWait('conversations.replies') <= 30);
  client.rateBlocks.clear();
  client.rateCounters.set('conversations.replies', { count: 60, window: Math.floor(Date.now() / 60000) });
  const wait = client.getRateWait('conversations.replies');
  assert.ok(wait >= 1 && wait <= 60);
});

test('a catch-up of a channel reads back by the cursor until it reaches a post it knew', async () => {
  const pages = [
    { has_more: true, messages: [{ ts: '9.000000' }, { ts: '8.000000' }], response_metadata: { next_cursor: 'a' } },
    { has_more: true, messages: [{ ts: '7.000000' }, { ts: '6.000000' }], response_metadata: { next_cursor: 'b' } },
    { has_more: true, messages: [{ ts: '5.000000' }, { ts: '2.000000' }], response_metadata: { next_cursor: 'c' } }
  ];
  const cursors: (string | undefined)[] = [];
  const client = new Client('xoxb-test', 'T1', {} as never) as unknown as {
    getMissedMessages: (channel: string, thread: string | undefined, oldest: string) => Promise<{
      messages: { ts: string }[];
      more: boolean;
    }>;
    request: (method: string, verb: string, params: { cursor?: string }) => Promise<unknown>;
  };
  client.request = async (_method, _verb, params) => {
    cursors.push(params.cursor);
    return pages[cursors.length - 1];
  };
  const found = await client.getMissedMessages('C1', undefined, '4.000000');
  assert.deepEqual(cursors, [undefined, 'a', 'b']);
  assert.deepEqual(
    found.messages.map((message) => message.ts),
    ['9.000000', '8.000000', '7.000000', '6.000000', '5.000000']
  );
  assert.equal(found.more, false);
});

type MissedClient = {
  getMissedMessages: (channel: string, thread: string | undefined, oldest: string) => Promise<{
    messages: { ts: string }[];
    more: boolean;
  }>;
  request: (method: string, verb: string, params: { cursor?: string }) => Promise<unknown>;
};

test('a catch-up of a channel stops at 10 pages when all are new, and says more waits', async () => {
  let calls = 0;
  const client = new Client('xoxb-test', 'T1', {} as never) as unknown as MissedClient;
  client.request = async () => {
    calls++;
    return { has_more: true, messages: [{ ts: `${100 - calls}.000000` }], response_metadata: { next_cursor: 'next' } };
  };
  const found = await client.getMissedMessages('C1', undefined, '4.000000');
  assert.equal(calls, 10);
  assert.equal(found.messages.length, 10);
  assert.equal(found.more, true);
});

test('a catch-up of a thread reads one page, and says more waits when Slack has more', async () => {
  let calls = 0;
  const client = new Client('xoxb-test', 'T1', {} as never) as unknown as MissedClient;
  client.request = async () => {
    calls++;
    return { has_more: true, messages: [{ ts: '9.000000' }], response_metadata: { next_cursor: 'next' } };
  };
  const found = await client.getMissedMessages('C1', '1.000000', '4.000000');
  assert.equal(calls, 1);
  assert.equal(found.more, true);
});

test('a channel read with since pages back by the cursor until it meets a post it was read', async () => {
  const pages = [
    { has_more: true, messages: [{ text: 'c', ts: '9.000000' }], response_metadata: { next_cursor: 'a' } },
    { has_more: true, messages: [{ text: 'b', ts: '7.000000' }], response_metadata: { next_cursor: 'b' } },
    { has_more: false, messages: [{ text: 'a', ts: '3.000000' }] }
  ];
  const cursors: (string | undefined)[] = [];
  const client = new Client('xoxb-test', 'T1', {} as never) as unknown as {
    getChannelHistory: (options: object) => Promise<{ count: number; hasMore: boolean }>;
    getUserNames: (rows: unknown[]) => Promise<unknown[]>;
    request: (method: string, verb: string, params: { cursor?: string }) => Promise<unknown>;
  };
  client.getUserNames = async (rows) => rows;
  client.request = async (_method, _verb, params) => {
    cursors.push(params.cursor);
    return pages[cursors.length - 1];
  };
  const found = await client.getChannelHistory({ channelId: 'C1', limit: 50, since: '5.000000' });
  assert.deepEqual(cursors, [undefined, 'a', 'b']);
  assert.equal(found.count, 2);
});

test('what Slack says besides ok comes with a post, the charset warnings do not', () => {
  const warned = (Client as unknown as { getWarned: (data: object) => { warnings?: string[] } }).getWarned;
  const quiet = { ok: true, warning: 'missing_charset', response_metadata: { warnings: ['missing_charset'] } };
  assert.deepEqual(warned(quiet), {});
  assert.deepEqual(warned({ ok: true, warning: 'a_thing,missing_charset' }), { warnings: ['a_thing'] });
});

test('a channel read with latest adds the first line of each thread newest reply, and leaves the rest as it was', async () => {
  const parent = { latest_reply: '5.000100', reply_count: 2, text: 'opener', thread_ts: '1.000100', ts: '1.000100' };
  const reply = { text: `first line\nsecond line`, ts: '5.000100', user: 'U1' };
  const calls: string[] = [];
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const body = url.includes('conversations.replies')
      ? { messages: [{ ...parent }, reply], ok: true }
      : { has_more: false, messages: [parent, { text: 'plain', ts: '2.000100' }], ok: true };
    return new Response(JSON.stringify(body));
  });
  type Stubbed = 'checkSettings' | 'getBotId' | 'getUserNames' | 'setNames';
  const stubs = Client.prototype as unknown as Record<Stubbed, (...args: unknown[]) => unknown>;
  mock.method(stubs, 'checkSettings', async () => undefined);
  mock.method(stubs, 'getBotId', () => 'B1');
  mock.method(stubs, 'getUserNames', async (rows: unknown) => rows);
  mock.method(stubs, 'setNames', async () => undefined);
  const client = new Client('xoxb-test', 'T1', {} as never);
  const plain = await client.getChannelHistory({ channelId: 'C1', limit: 10 } as never);
  assert.equal(calls.filter((url) => url.includes('conversations.replies')).length, 0);
  assert.equal(plain.messages[0]?.latest, undefined);
  const result = await client.getChannelHistory({ channelId: 'C1', latest: true, limit: 10 } as never);
  assert.equal(calls.filter((url) => url.includes('conversations.replies')).length, 1);
  assert.equal(result.messages[0]?.latest?.text, 'first line');
  assert.equal(result.messages[1]?.latest, undefined);
  mock.restoreAll();
});

test('a newest reply line longer than the preview is cut and says so', async () => {
  const parent = { latest_reply: '5.000100', reply_count: 1, text: 'opener', thread_ts: '1.000100', ts: '1.000100' };
  const reply = { text: 'x'.repeat(200), ts: '5.000100', user: 'U1' };
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const body = String(input).includes('conversations.replies')
      ? { messages: [parent, reply], ok: true }
      : { has_more: false, messages: [parent], ok: true };
    return new Response(JSON.stringify(body));
  });
  type Stubbed = 'checkSettings' | 'getBotId' | 'getUserNames' | 'setNames';
  const stubs = Client.prototype as unknown as Record<Stubbed, (...args: unknown[]) => unknown>;
  mock.method(stubs, 'checkSettings', async () => undefined);
  mock.method(stubs, 'getBotId', () => 'B1');
  mock.method(stubs, 'getUserNames', async (rows: unknown) => rows);
  mock.method(stubs, 'setNames', async () => undefined);
  const client = new Client('xoxb-test', 'T1', {} as never);
  const result = await client.getChannelHistory({ channelId: 'C1', latest: true, limit: 10 } as never);
  assert.equal(result.messages[0]?.latest?.text, `${'x'.repeat(160)}...`);
  mock.restoreAll();
});

test('a mute keeps its window after it ended, a mute that stands moves its end, a lift closes it', async () => {
  const now = Date.now();
  const hour = 3600e3;
  const writes: string[] = [];
  let held: Record<string, { from: string; until: string }[]> | undefined;
  const sql = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    if (strings.join('?').includes('update agent')) {
      writes.push(String(values[0]));
      held = JSON.parse(String(values[0]));
      return [];
    }
    return held ? [{ muted: held }] : [];
  };
  const pool = Object.assign(sql, { begin: async (run: (tx: typeof sql) => Promise<unknown>) => run(sql) });
  mock.method(Client.prototype as unknown as Record<'getPool', () => unknown>, 'getPool', () => pool);
  const client = new Client('xoxb-test', 'T1', {} as never);
  await assert.rejects(client.setMute('agent-id', '<@U0MEAN0001>', now + hour), /agent row is not saved yet/);
  held = {
    '<@U0MEAN0001>': [{ from: new Date(now - 3 * hour).toISOString(), until: new Date(now - 2 * hour).toISOString() }],
    '<@U0OLD00001>': [{
      from: new Date(now - 90 * 86400e3).toISOString(),
      until: new Date(now - 89 * 86400e3).toISOString()
    }]
  };
  const before = await client.getMutes('agent-id');
  assert.equal(before.length, 2, 'an ended window is still given, so what was written inside it stays out');
  await client.setMute('agent-id', '<@U0MEAN0001>', now + hour);
  assert.equal(held?.['<@U0MEAN0001>']?.length, 2, 'a mute after a gap opens a new window and keeps the old one');
  assert.equal(held?.['<@U0OLD00001>'], undefined, 'a window ended more than 30 days ago is dropped');
  const start = held?.['<@U0MEAN0001>']?.[1]?.from;
  await client.setMute('agent-id', '<@U0MEAN0001>', now + 2 * hour);
  assert.equal(held?.['<@U0MEAN0001>']?.length, 2, 'a mute that stands moves its end');
  assert.equal(held?.['<@U0MEAN0001>']?.[1]?.from, start, 'and keeps its start');
  assert.equal(await client.deleteMute('agent-id', '<@U0MEAN0001>'), true);
  assert.ok(Date.parse(held?.['<@U0MEAN0001>']?.[1]?.until ?? '') <= Date.now(), 'a lift ends the window now');
  assert.equal(await client.deleteMute('agent-id', '<@U0MEAN0001>'), false, 'nothing stands to lift twice');
  assert.equal(writes.length, 3);
  mock.restoreAll();
});

test('the events with a path are read for the agent, and a ring asks the database to decide', async () => {
  const calls: { sql: string; values: unknown[] }[] = [];
  let answer: unknown[] = [];
  const pool = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ sql: strings.join('?'), values });
    return answer;
  };
  mock.method(Client.prototype as unknown as Record<'getPool', () => unknown>, 'getPool', () => pool);
  const client = new Client('xoxb-test', 'T1', {} as never);
  answer = [{ id: 'event-id', path: '/a/b' }];
  assert.deepEqual(await client.getWatches('agent-id'), [{ id: 'event-id', path: '/a/b' }]);
  assert.match(calls[0]?.sql ?? '', /on_path is not null/);
  answer = [{ ring: true }];
  assert.equal(await client.chimeWatch('agent-id', 'event-id'), true);
  assert.match(calls[1]?.sql ?? '', /calendar_chime/);
  assert.deepEqual(calls[1]?.values, ['event-id', 'agent-id', []]);
  await client.chimeWatch('agent-id', 'event-id', ['a.md']);
  assert.deepEqual(calls[2]?.values, ['event-id', 'agent-id', ['a.md']], 'a folder gives the names that changed');
  answer = [{ ring: false }];
  assert.equal(await client.chimeWatch('agent-id', 'event-id'), false, 'an agent at work gets no chime');
  mock.restoreAll();
});

test('the jobs of a database other than the one of pg_cron are scheduled from that one, and only then', async () => {
  const run = async (home: string): Promise<{ opened: string[]; sent: unknown[][] }> => {
    const opened: string[] = [];
    const sent: unknown[][] = [];
    const admin = Object.assign(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      sent.push([strings.join('?').trim().split('\n')[0], ...values]);
      return [];
    }, { end: async () => {}, unsafe: async (text: string) => { sent.push([text]); } });
    const config = { getDatabase: () => ({ name: 'mine', schema: 'slack' }) };
    const client = new Client('xoxb-test', 'T1', config as never) as unknown as {
      connect: (database: string) => unknown;
      ensureJobs: (sql: unknown) => Promise<void>;
    };
    client.connect = (database) => {
      opened.push(database);
      return admin;
    };
    await client.ensureJobs(async () => [{ name: home }]);
    return { opened, sent };
  };
  assert.deepEqual(await run('mine'), { opened: [], sent: [] });
  const { opened, sent } = await run('postgres');
  assert.deepEqual(opened, ['postgres']);
  assert.deepEqual(sent[1], ['create extension pg_cron']);
  assert.deepEqual(sent[2].slice(1), ['mine-slack-prune', 'select "slack".prune()', 'mine']);
  assert.deepEqual(sent[3].slice(1), ['mine-slack-calendar', 'select "slack".calendar_due()', 'mine']);
  assert.equal(sent[4][1], 'mine-slack-records');
});
