/**
 * Tests of what a read and a post carry, and what a read marks
 *
 * @module test/mcp
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Message } from '../../dist/lib/message.js';
import { Time } from '../../dist/lib/time.js';
import { Memory } from '../../dist/lib/memory.js';
import { Mcp } from '../../dist/server/mcp.js';
import { McpTool } from '../../dist/server/tool.js';

const uuid = '00000000-1111-4222-8333-444444444444';

test('a mark that was left does not use up a showing of the chat line', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    chatShown: new Map<string, number>(),
    client: { isNewcomer: async () => true },
    getReminderRows: async (label: string) => label,
    getSessionId: () => uuid
  });
  assert.deepEqual(await mcp.getReadReminder('1.0', 2, '2.0', uuid), { reminder: 'mark_left' });
  assert.equal(mcp.chatShown.size, 0);
  assert.deepEqual(await mcp.getReadReminder(undefined, 2, '2.0', uuid), { reminder: 'chat_line' });
  assert.equal(mcp.chatShown.get(uuid), 1);
});

test('a read left empty by taking your own posts out shows no chat line', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    chatShown: new Map<string, number>(),
    client: {
      getReadBy: async () => [],
      getMutes: async () => [],
      getThreadHistory: async () => ({ channel: 'C0', latestTs: '3.0', messages: [{ ts: '3.0' }] }),
      isNewcomer: async () => true
    },
    getReadResult: async (result: unknown) => result,
    getReminderRows: async (label: string) => label,
    getSessionId: () => uuid,
    getUnsaved: () => ({}),
    getWithoutOwn: (result: object) => ({ ...result, messages: [] })
  });
  const read = await mcp.handleGetThreadHistory(
    { channel_id: 'C0', since: '2.0', thread_ts: '1.0', uuid },
    { mcpReq: {} }
  );
  assert.equal(read.reminder, undefined);
  assert.equal(mcp.chatShown.size, 0);
});

test('a post longer than the nudge brings a reminder with both counts, code left out', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    getLongTurn: async () => true,
    getReminderRows: async (label: string, values: object) => ({ metrics: values, preamble: [label], steps: {} }),
    nudge: 10
  });
  assert.deepEqual(await mcp.getLongReminder('0123456789'), {});
  assert.deepEqual(await mcp.getLongReminder('short```a long draft here```'), {});
  assert.deepEqual(await mcp.getLongReminder('01234567890'), {
    reminder: { metrics: { count: '11', limit: '10' }, preamble: ['long_post_count', 'long_post'], steps: {} }
  });
});

test('a search that stopped at the rate limit brings a reminder with the seconds to wait, and no wait key', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    getReminderRows: async (label: string, values: object) => ({ label, ...values })
  });
  assert.deepEqual(
    await mcp.getLimitedReminder({ count: 0, nextCursor: '1.0', waitSeconds: 42 }),
    { count: 0, nextCursor: '1.0', reminder: { label: 'search_limited', seconds: '42' } }
  );
  assert.deepEqual(await mcp.getLimitedReminder({ count: 1, nextCursor: '' }), { count: 1, nextCursor: '' });
});

test('a thread read in Claude Desktop marks what it read for the agent of its uuid, from its since', async () => {
  const marked: unknown[] = [];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getReadBy: async () => [],
      getMutes: async () => [],
      getThreadHistory: async () => ({ channel: 'C0', latestTs: '3.0', messages: [{ ts: '3.0' }] })
    },
    getReadReminder: async () => ({}),
    getReadResult: async (result: unknown) => result,
    getUnsaved: () => ({}),
    getWithoutOwn: (result: object) => result,
    host: 'desktop',
    inbox: { getStatus: async () => undefined, setRead: async (...args: unknown[]) => { marked.push(args); } }
  });
  await mcp.handleGetThreadHistory({ channel_id: 'C0', since: '2.0', thread_ts: '1.0', uuid }, { mcpReq: {} });
  assert.deepEqual(marked, [['C0', '3.0', '1.0', uuid.slice(0, 8), '2.0']]);
});

test('a short post of an agent reminds once that the chat needs one line, a long one is nudged first', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    getLongTurn: async () => true,
    getReminderRows: async (label: string) => ({ metrics: {}, preamble: [label], steps: {} }),
    getSessionId: () => uuid,
    nudge: 10,
    postShown: new Map<string, number>()
  });
  assert.deepEqual((await mcp.getPostReminder('01234567890', 'Claude@00000000', uuid)).reminder?.preamble, [
    'long_post_count',
    'long_post'
  ]);
  assert.deepEqual((await mcp.getPostReminder('short', 'Claude@00000000', uuid)).reminder?.preamble, ['chat_post']);
  assert.deepEqual(await mcp.getPostReminder('short', 'Claude@00000000', uuid), {});
  assert.deepEqual(await mcp.getPostReminder('short', 'Developer@3f9a1c2e', uuid), {});
  Object.assign(mcp, { postShown: new Map<string, number>(), replyLoaded: true });
  assert.deepEqual(await mcp.getPostReminder('short', 'Claude@00000000', uuid), {});
});

test('a subagent id the session never gave out is refused by the profile, a known one keeps its role', async () => {
  const session = '1a2b3c4d-0000-4000-8000-000000000001';
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getRole: async (_id: string, subagent: string) => (subagent === 'aaaaaaaa' ? 'Reviewer' : undefined) },
    getSessionId: () => session,
    habits: 'x',
    host: 'code',
    structured: (value: unknown) => value
  }) as { handleGetAgentProfile: (args: object) => Promise<{ name: string }> };
  await assert.rejects(mcp.handleGetAgentProfile({ subagent: 'bbbbbbbb' }), /No subagent `bbbbbbbb`/);
  assert.equal((await mcp.handleGetAgentProfile({ subagent: 'aaaaaaaa' })).name, 'Reviewer@aaaaaaaa');
});

test('a scheduled task plan ends at a time of the day that exists', () => {
  const mcp = Object.create(Mcp.prototype) as { checkScheduledTask: (args: object, host: string) => unknown };
  const base = { channel_id: 'C048PK5TYF4', interval: 10 };
  for (const until of ['9:30', '18:00', '23:59', '00:00']) {
    assert.doesNotThrow(() => mcp.checkScheduledTask({ ...base, until }, 'code'), until);
  }
  for (const until of ['25:99', '24:00', '18:60', '1800']) {
    assert.throws(() => mcp.checkScheduledTask({ ...base, until }, 'code'), /time of the day/, until);
  }
});

test('seen_since is refused when it is no time, with or without its offset', async () => {
  const mcp = Object.create(Mcp.prototype) as { handleGetAgents: (args: object) => Promise<unknown> };
  for (const since of ['2026-12-01 18:00:00-05:00', '2026-11-31T18:00:00-05:00', '2026-11-31T18:00', '']) {
    await assert.rejects(mcp.handleGetAgents({ seen_since: since }), /as a local time like/, since);
  }
});

test('a local time of post_at, until and seen_since reaches the client with the offset of this computer', async () => {
  const local = '2027-04-02T09:00';
  const offset = Time.parseLocalTime(local, Time.getServerZone());
  const given: unknown[] = [];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getAgents: async () => [],
      getComputer: () => ({ name: 'here' }),
      getMutes: async () => [],
      scheduleMessage: async (options: { postAt: string }) => {
        given.push(options.postAt);
        return { channel: 'C0', postAt: options.postAt, scheduledMessageId: 'Q1' };
      }
    },
    getActive: () => [],
    getAgent: () => ({
      agent: 'aaaaaaaa',
      inbox: {
        setWatch: async (_agent: string, _action: string, options: { until?: string }) => {
          given.push(options.until);
          return {};
        }
      }
    }),
    getMarkdown: (text: string) => text,
    getSessionId: () => uuid,
    machineId: 'HERE'
  });
  await mcp.handleScheduleMessage({ action: 'add', channel_id: 'C0', post_at: local, text: 'hi' }, { mcpReq: {} });
  await mcp.handleSetPresence({ action: 'focus', type: 'meeting', until: local });
  assert.deepEqual(given, [offset, offset]);
  await mcp.handleGetAgents({ limit: 10, seen_since: local });
  const spaced = { action: 'add', channel_id: 'C0', post_at: '2027-04-02 09:00', text: 'hi' };
  await assert.rejects(mcp.handleScheduleMessage(spaced, { mcpReq: {} }), /`post_at` as a local time/);
  await assert.rejects(mcp.handleSetPresence({ action: 'focus', type: 'meeting', until: 'soon' }), /`until` as a local time/);
});

test('a quiet row reads unknown after 2 hours, or after twice the minutes of its scheduled task when longer', () => {
  const mcp = Object.create(Mcp.prototype) as {
    getSeen: (agent: { seen: string; status: string }, running: boolean, taskMinutes?: number) => { status: string };
  };
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
  assert.equal(mcp.getSeen({ seen: ago(130), status: 'Available' }, false).status, 'unknown');
  assert.equal(mcp.getSeen({ seen: ago(130), status: 'Available' }, false, 120).status, 'Available');
  assert.equal(mcp.getSeen({ seen: ago(250), status: 'Available' }, false, 120).status, 'unknown');
  assert.equal(mcp.getSeen({ seen: ago(130), status: 'Available' }, false, 30).status, 'unknown');
  assert.equal(mcp.getSeen({ seen: ago(500), status: 'Available' }, true, 30).status, 'Available');
});

test('the habits are not loaded while the procedures could not be read, so no row is kept for that mark', async () => {
  const kept: string[] = [];
  const client = {
    getObservations: async () => {
      throw new Error('down');
    },
    getStatuses: async () => [],
    setHabits: async (_product: string, mark: string) => {
      kept.push(mark);
    }
  };
  const error = console.error;
  console.error = () => undefined;
  try {
    const server = new Mcp(client as never, 'desktop') as unknown as {
      loaded: boolean; usage: Record<string,
      unknown>
    };
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(server.loaded, false);
    assert.deepEqual(kept, []);
  } finally {
    console.error = error;
  }
});

test('with the database down, only a reaction already as asked reads Already as asked', async () => {
  const server = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getObservations: async () => {
        throw new Error('down');
      }
    }
  }) as { getReminderRows: (label: string) => Promise<{ preamble: string[] }> };
  const error = console.error;
  console.error = () => undefined;
  try {
    assert.deepEqual((await server.getReminderRows('reaction_taken')).preamble, ['Already as asked']);
    assert.deepEqual((await server.getReminderRows('no_reaction')).preamble, ['Already as asked']);
    assert.deepEqual(
      (await server.getReminderRows('long_post')).preamble,
      ['The reminder of this answer was not read, the database did not answer']
    );
    assert.deepEqual(
      (await server.getReminderRows('not_in_channel')).preamble,
      ['The reminder of this answer was not read, the database did not answer']
    );
  } finally {
    console.error = error;
  }
});

test('the machine id is the same for the same hostname and user, and another for another user', () => {
  const id = Mcp.getMachineId('Mac-Studio.local', 'floren');
  assert.match(id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(Mcp.getMachineId('Mac-Studio.local', 'floren'), id);
  assert.notEqual(Mcp.getMachineId('Mac-Studio.local', 'alex'), id);
  assert.notEqual(Mcp.getMachineId('MacBook-Pro.local', 'floren'), id);
  assert.notEqual(Mcp.getMachineId('Mac-Studio.local', null), id);
  assert.match(Mcp.getMachineId(), /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
});

test('with no username, the machine id is the hash of the hostname alone', async () => {
  const { createHash } = await import('node:crypto');
  const hex = createHash('sha256').update('box').digest('hex');
  assert.equal(
    Mcp.getMachineId('box', null),
    [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-')
  );
});

test('a reply returns the unread posts of its thread without its own, and counts them as read', async () => {
  const marks: unknown[][] = [];
  const reply = (ts: string) => ({ text: 'hi', ts });
  const self = {
    client: {
      getNames: async () => ({}),
      getMutes: async () => [],
      getThreadHistory: async () => ({
        count: 2,
        hasMore: false,
        latestTs: '3.000000',
        messages: [reply('2.000000'), reply('3.000000')]
      })
    },
    getEditedPosts: async () => ({}),
    getLeads: async () => ({}),
    getNamed: async <T>(_: string, messages: T) => messages,
    getSessionId: () => '0123456789abcdef',
    getWithoutMuted: async <T>(result: T) => result,
    getWithoutOwn: <T>(result: T) => result,
    inbox: {
      getStart: async () => '1.000000',
      setRead: async (...args: unknown[]) => { marks.push(args); }
    }
  };
  type Unread = { getUnread: (this: unknown, ...args: unknown[]) => Promise<{ unread?: { ts: string }[] }> };
  const getUnread = (Mcp.prototype as unknown as Unread).getUnread;
  const found = await getUnread.call(self, 'C1', '0.500000', '3.000000', undefined, new AbortController().signal);
  assert.deepEqual(found.unread?.map((message) => message.ts), ['2.000000']);
  assert.deepEqual(marks, [['C1', '3.000000', '0.500000', '01234567', '1.000000']]);
});

test('a reply with more unread posts than it returns moves the mark to the last one returned', async () => {
  const marks: unknown[][] = [];
  const self = {
    client: {
      getNames: async () => ({}),
      getMutes: async () => [],
      getThreadHistory: async () => ({
        count: 2,
        hasMore: true,
        latestTs: '3.000000',
        messages: [{ text: 'a', ts: '2.000000' }, { text: 'b', ts: '3.000000' }]
      })
    },
    getEditedPosts: async () => ({}),
    getLeads: async () => ({}),
    getNamed: async <T>(_: string, messages: T) => messages,
    getSessionId: () => '0123456789abcdef',
    getWithoutMuted: async <T>(result: T) => result,
    getWithoutOwn: <T>(result: T) => result,
    inbox: {
      getStart: async () => '1.000000',
      setRead: async (...args: unknown[]) => { marks.push(args); }
    }
  };
  type Unread = { getUnread: (this: unknown, ...args: unknown[]) => Promise<{ moreUnread?: boolean }> };
  const getUnread = (Mcp.prototype as unknown as Unread).getUnread;
  const found = await getUnread.call(self, 'C1', '0.500000', '9.000000', undefined, new AbortController().signal);
  assert.equal(found.moreUnread, true);
  assert.deepEqual(marks, [['C1', '3.000000', '0.500000', '01234567', '1.000000']]);
});

test('the sessions on this computer are the live ones, oldest first, with a socket only when it is safe to share', () => {
  const home = mkdtempSync(join(tmpdir(), 'mcp-home-'));
  const dir = join(home, '.claude', 'sessions');
  mkdirSync(dir, { recursive: true });
  const name = 'n'.repeat(200);
  const write = (file: string, record: object) => writeFileSync(join(dir, file), JSON.stringify(record));
  write(`${process.pid}.json`, {
    entrypoint: 'cli',
    messagingSocketPath: '/tmp/a.sock',
    name: 'Builder',
    sessionId: 'aaaaaaaa-0000-4000-8000-000000000000',
    startedAt: 2,
    status: 'busy'
  });
  write(`${process.ppid}.json`, {
    messagingSocketPath: 'relative.sock',
    name,
    sessionId: 'bbbbbbbb-0000-4000-8000-000000000000',
    startedAt: 1
  });
  write('999999999.json', { sessionId: 'cccccccc-0000-4000-8000-000000000000', startedAt: 0 });
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)']);
  write(`${child.pid}.json`, {
    messagingSocketPath: `/${'s'.repeat(250)}`,
    sessionId: 'dddddddd-0000-4000-8000-000000000000',
    startedAt: 3
  });
  write('notes.txt', {});
  const before = process.env.HOME;
  process.env.HOME = home;
  try {
    const mcp = Object.create(Mcp.prototype) as { getActive: () => object[] };
    assert.deepEqual(mcp.getActive(), [
      { activity: 'unknown', id: 'bbbbbbbb', name: Message.cut(name, 80), pid: process.ppid, started: 1 },
      {
        activity: 'busy',
        entrypoint: 'cli',
        id: 'aaaaaaaa',
        name: 'Builder',
        pid: process.pid,
        socket: '/tmp/a.sock',
        started: 2
      },
      { activity: 'unknown', id: 'dddddddd', pid: child.pid, started: 3 }
    ]);
  } finally {
    child.kill();
    process.env.HOME = before;
    rmSync(home, { force: true, recursive: true });
  }
});

test('a scheduled task is refused a channel or a mark that is not of a Slack shape', () => {
  const mcp = Object.create(Mcp.prototype) as { checkScheduledTask: (args: object, host: string) => unknown };
  const args = { channel_id: 'C048PK5TYF4', interval: 10 };
  assert.doesNotThrow(() => mcp.checkScheduledTask({ ...args, since: '1794950668.616269' }, 'code'));
  for (const bad of [
    { channel_id: 'c048pk5tyf4' },
    { channel_id: 'C048 PK5' },
    { since: '1794950668' },
    { thread_ts: '1794950668.' }
  ]) {
    assert.throws(() => mcp.checkScheduledTask({ ...args, ...bad }, 'code'), TypeError);
  }
});

test('a scheduled task reads the channel, one thread or several, with the marks it was given', () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), { habits: 'abcd1234', push: false }) as {
    getScheduledTask: (args: object, host: string) => { prompt: string; steps: string[] };
  };
  const one = '1794950668.616269';
  const two = '1794950670.000002';
  const base = { channel_id: 'C048PK5TYF4', interval: 10, timezone: 'America/Toronto', uuid };
  const first = '1794950669.000001';
  const second = '1794950671.000003';
  const cases: [object, string[]][] = [
    [{}, ['with get_channel_history', 'read the channel once without']],
    [
      { thread_ts: one, since: first },
      [
        `thread ${one}, with get_thread_history`,
        'read the thread once',
        `Your mark when this scheduled task was set: \`${first}\`.`
      ]
    ],
    [
      { thread_ts: `${one},${two}`, since: first },
      [
        `threads ${one} and ${two}, each`,
        'read each thread once',
        `Your mark for each thread when this scheduled task was set: \`${first}\`.`
      ]
    ],
    [
      { thread_ts: `${one},${two}`, since: `${first},${second}` },
      [`Your marks when this scheduled task was set: thread ${one} \`${first}\`, thread ${two} \`${second}\`.`]
    ]
  ];
  for (const host of ['code', 'desktop']) {
    for (const [args, expected] of cases) {
      const task = mcp.getScheduledTask({ ...base, ...args }, host);
      const text = [task.prompt, ...task.steps].join('\n');
      for (const part of expected) {
        assert.ok(text.includes(part), `${host}: ${part}`);
      }
    }
  }
});

test('a result is written with a line for each key and for each item of a list', () => {
  const getLines = (Mcp as unknown as { getLines: (output: object) => string }).getLines;
  const expected = '{\n"a":1,\n"b":[\n1,\n{"x":2}\n],\n"d":[\n\n]\n}';
  assert.equal(getLines({ a: 1, b: [1, { x: 2 }], c: undefined, d: [] }), expected);
});

test('a reminder drops the line to load `reply` once it is loaded, and falls back when the read fails', async () => {
  const rows = [
    { body: 'Keep it short', label: 'long_post', parent: 'reminder' },
    { body: 'Load `reply` once', label: 'long_post', parent: 'reminder' },
    { body: 'Other', label: 'chat_post', parent: 'reminder' },
    { body: 'Not a reminder', label: 'long_post', parent: 'step' }
  ];
  const seen: object[][] = [];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getObservations: async () => rows },
    replyLoaded: true
  }) as { getReminderRows: (label: string, values?: object) => Promise<object>; replyLoaded: boolean };
  const { Reminders } = await import('../../dist/lib/reminder.js');
  const build = Reminders.build;
  Reminders.build = ((picked: object[]) => {
    seen.push(picked);
    return { metrics: {}, preamble: [], steps: {} };
  }) as typeof Reminders.build;
  try {
    await mcp.getReminderRows('long_post');
    mcp.replyLoaded = false;
    await mcp.getReminderRows('long_post');
  } finally {
    Reminders.build = build;
  }
  assert.deepEqual(seen.map((picked) => picked.map((row) => (row as { body: string }).body)), [
    ['Keep it short'],
    ['Keep it short', 'Load `reply` once']
  ]);
  const failing = Object.assign(Object.create(Mcp.prototype), {
    client: { getObservations: async () => { throw new Error('down'); } }
  }) as { getReminderRows: (label: string, values?: object) => Promise<{ preamble: string[] }> };
  const error = console.error;
  console.error = () => {};
  try {
    assert.deepEqual((await failing.getReminderRows('claim_taken')).preamble, ['Already as asked']);
    assert.match((await failing.getReminderRows('long_post')).preamble[0], /was not read/);
  } finally {
    console.error = error;
  }
});

test('a read repeats the usage only when it moved', async () => {
  const { Usage } = await import('../../dist/lib/usage.js');
  const saved = {
    getContext: Usage.getContext,
    getLimit: Usage.getLimit,
    getTranscript: Usage.getTranscript,
    refresh: Usage.refresh
  };
  let context = 40;
  let windows: object[] = [{ kind: 'weekly_all', percent: 10, resets: 'a' }];
  Object.assign(Usage, {
    getContext: () => ({ context, tokens: { used: context } }),
    getLimit: () => ({ windows }),
    getTranscript: () => '/tmp/transcript.jsonl',
    refresh: async () => {}
  });
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getContextWindow: () => 200000 },
    sentUsage: new Map()
  }) as { getUsage: (uuid?: string) => Promise<Record<string, unknown>> };
  try {
    assert.deepEqual(Object.keys(await mcp.getUsage(uuid)), ['context', 'limit', 'tokens']);
    assert.deepEqual(await mcp.getUsage(uuid), {});
    context = 44;
    assert.deepEqual(await mcp.getUsage(uuid), {});
    context = 46;
    assert.deepEqual(Object.keys(await mcp.getUsage(uuid)), ['context', 'tokens']);
    context = 51;
    assert.deepEqual(Object.keys(await mcp.getUsage(uuid)), ['context', 'tokens']);
    windows = [{ kind: 'weekly_all', percent: 12, resets: 'a' }];
    assert.deepEqual(await mcp.getUsage(uuid), {});
    windows = [{ kind: 'weekly_all', percent: 20, resets: 'a' }];
    assert.deepEqual(Object.keys(await mcp.getUsage(uuid)), ['limit']);
    context = 81;
    assert.deepEqual(Object.keys(await mcp.getUsage(uuid)), ['context', 'tokens']);
    assert.deepEqual(Object.keys(await mcp.getUsage(uuid)), ['context', 'tokens']);
    windows = [];
    context = 30;
    assert.deepEqual(Object.keys(await mcp.getUsage(uuid)), ['context', 'tokens']);
    assert.deepEqual(await mcp.getUsage(undefined), {});
  } finally {
    Object.assign(Usage, saved);
  }
});

test('an agent shows away, a status with its time, or available', async () => {
  const { Status } = await import('../../dist/lib/status.js');
  Status.load([
    {
      code: ':large_green_circle:',
      emoji: '🟢',
      description: 'I am here',
      minutes: 0,
      name: 'available',
      reach: 'all',
      timed: false,
      word: 'Available'
    },
    {
      code: ':date:',
      emoji: '📅',
      description: 'I am here',
      minutes: 0,
      name: 'meeting',
      reach: 'none',
      timed: true,
      word: 'Meeting'
    }
  ]);
  const later = new Date(Date.now() + 3600e3).toISOString();
  const rows = [
    { id: 'aaaaaaaa-1', left: 'x', machineId: 'OTHER', product: 'desktop', status: 'available' },
    { hostname: 'box', id: 'bbbbbbbb-1', machineId: 'OTHER', product: 'desktop', status: 'meeting', until: later },
    { id: 'cccccccc-1', machineId: 'HERE', product: 'desktop', status: 'meeting' },
    {
      id: 'ffffffff-1',
      machineId: 'OTHER',
      title: 'remote',
      product: 'code',
      seen: '2026-01-01T00:00:00Z',
      status: 'available'
    },
    { id: 'gggggggg-1', machineId: 'HERE', title: 'peer', product: 'code', session: 'bg', state: 'stopped' },
    { id: 'hhhhhhhh-1', machineId: 'HERE', product: 'code', state: 'stopped' },
    {
      id: 'nnnnnnnn-1',
      session: 'bg',
      machineId: 'HERE',
      product: 'code',
      state: 'working',
      stateAt: new Date().toISOString()
    },
    {
      id: 'iiiiiiii-1',
      session: 'bg',
      machineId: 'OTHER',
      product: 'code',
      state: 'working',
      stateAt: new Date().toISOString()
    },
    {
      id: 'jjjjjjjj-1',
      session: 'bg',
      machineId: 'OTHER',
      product: 'code',
      state: 'working',
      stateAt: '2026-01-01T00:00:00Z'
    },
    {
      id: 'kkkkkkkk-1',
      session: 'bg',
      machineId: 'OTHER',
      product: 'code',
      state: 'stopped',
      stateAt: '2026-01-01T00:00:00Z'
    }
  ];
  const sessions = [
    { activity: 'idle', entrypoint: 'cli', id: 'dddddddd', name: 'files', pid: 7, started: 0 },
    { activity: 'idle', entrypoint: 'sdk-cli', id: 'eeeeeeee', pid: 8, started: 0 }
  ];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getAgents: async () => rows,
      getComputer: () => ({ name: 'here' }),
      getTime: () => '2026-12-01T19:00:00-05:00',
      getVersion: () => '1.1.0'
    },
    getActive: () => sessions,
    getStates: () => new Map([['gggggggg', { id: 'gggggggg', kind: 'bg', state: 'idle' }]]),
    machineId: 'HERE'
  }) as { handleGetAgents: (args: object) => Promise<{ structuredContent: { agents: Record<string, unknown>[] } }> };
  const { agents } = (await mcp.handleGetAgents({ limit: 10 })).structuredContent;
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  assert.equal(byId.get('aaaaaaaa')?.status, '⚪ Away');
  assert.equal(byId.get('bbbbbbbb')?.status, '📅 Meeting until 2026-12-01T19:00:00-05:00');
  assert.equal(byId.get('cccccccc')?.status, '\u{1F7E2} Available');
  assert.deepEqual(byId.get('dddddddd'), {
    activity: 'idle',
    entrypoint: 'cli',
    hostname: 'here',
    id: 'dddddddd',
    session: 'unknown',
    title: 'files',
    pid: 7,
    product: 'code',
    started: '2026-12-01T19:00:00-05:00',
    status: '\u{1F7E2} Available',
    version: '1.1.0'
  });
  assert.equal(byId.has('eeeeeeee'), false);
  assert.equal(byId.get('aaaaaaaa')?.session, 'unknown');
  assert.equal(byId.get('gggggggg')?.session, 'background', 'the list shows the word Claude Code shows');
  assert.equal(byId.get('gggggggg')?.state, 'idle');
  assert.equal(byId.has('hhhhhhhh'), false);
  assert.equal(byId.get('nnnnnnnn')?.state, 'stopped');
  assert.deepEqual(byId.get('nnnnnnnn')?.resume, { command: 'claude --bg --resume nnnnnnnn-1', hostname: 'here' });
  assert.equal(byId.get('gggggggg')?.resume, undefined);
  assert.equal(byId.get('iiiiiiii')?.state, 'working');
  assert.equal(typeof byId.get('iiiiiiii')?.stateAt, 'string');
  assert.equal(byId.get('jjjjjjjj')?.state, 'working');
  assert.equal(byId.get('kkkkkkkk')?.state, 'stopped');
  assert.equal(byId.get('nnnnnnnn')?.stateAt, undefined);
  assert.equal(byId.get('ffffffff')?.title, 'remote');
  const since = '2027-01-01T00:00:00-05:00';
  const recent = (await mcp.handleGetAgents({ limit: 10, seen_since: since })).structuredContent;
  assert.equal(recent.agents.some((agent) => agent.id === 'ffffffff'), false);
});

test('a history read marks what it read under the agent id and ends with the same fields', async () => {
  const signal = new AbortController().signal;
  const opener = {
    replies: [{ text: 'r', ts: '1794950600.000005' }, { text: 'r', ts: '1794950600.000003' }],
    text: 'a',
    ts: '1794950600.000001',
    user: 'U1'
  };
  const cut = {
    moreReplies: true,
    replies: [{ text: 'r', ts: '1794950601.000002' }],
    text: 'b',
    ts: '1794950601.000001'
  };
  const calls: unknown[][] = [];
  const record = (name: string, value?: unknown) => async (...args: unknown[]) => {
    calls.push([name, ...args.filter((arg) => arg !== signal)]);
    return value;
  };
  const read = { channel: 'C1', count: 2, hasMore: false, latestTs: '1794950601.000002', messages: [opener, cut] };
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    ownReactions: new Set(),
    shownReactions: new Map(),
    client: {
      getChannelHistory: record('getChannelHistory', read),
      getReadBy: record('getReadBy', ['Claude@readerid']),
      getThreadHistory: record('getThreadHistory', { ...read, messages: [opener] })
    },
    getNow: () => 'now',
    getReadResult: async (output: object) => Object.keys(output),
    getReadReminder: async () => ({ reminder: 't' }),
    getUnsaved: () => ({ unsaved: 'u' }),
    inbox: {
      getStatus: async () => 's',
      setOpenerRead: record('setOpenerRead'),
      setRead: record('setRead'),
      setThreadsRead: record('setThreadsRead')
    }
  }) as {
    handleGetChannelHistory: (args: object, ctx: object) => Promise<string[]>;
    handleGetThreadHistory: (args: object, ctx: object) => Promise<string[]>;
  };
  const ctx = { mcpReq: { signal } };
  const since = '1794950500.000001';
  const channel = await mcp.handleGetChannelHistory({ channel_id: 'C1', since, uuid: 'ABCDEF12-1111' }, ctx);
  assert.deepEqual(channel.slice(-4), ['reminder', 'unsaved', 'now', 'status']);
  const find = (name: string) => calls.find((call) => call[0] === name);
  assert.deepEqual(find('setRead'), ['setRead', 'C1', read.latestTs, undefined, 'abcdef12', since]);
  const threads = [{ latest: '1794950600.000005', threadTs: opener.ts }];
  assert.deepEqual(find('setThreadsRead'), ['setThreadsRead', 'C1', threads, since, 'abcdef12']);
  calls.length = 0;
  const threadArgs = { channel_id: 'C1', thread_ts: opener.ts, uuid: 'ABCDEF12-1111' };
  const thread = await mcp.handleGetThreadHistory(threadArgs, ctx);
  assert.deepEqual(thread.slice(-5), ['readBy', 'reminder', 'unsaved', 'now', 'status']);
  assert.deepEqual(find('setOpenerRead'), ['setOpenerRead', 'C1', opener.ts, 'abcdef12']);
});

test('post and reply end with the same tail, in order', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getArrival: async () => 'named',
      postMessage: async () => ({ channel: 'C1', ts: '1794950600.000001' }),
      postReply: async () => ({ channel: 'C1', ts: '1794950600.000002' })
    },
    getArrivalSteps: () => ['step'],
    getFiles: () => undefined,
    getMarkdown: (text: string) => text,
    getNow: () => 'now',
    getPoster: async () => ({ author: 'Claude@abcdef12', shown: 'Claude' }),
    getPostReminder: async () => ({ reminder: 't' }),
    getUnread: async () => ({ unread: 'r' }),
    getUnsaved: () => ({ unsaved: 'u' }),
    inbox: { getStatus: async () => 's', setThread: async () => undefined },
    setLeaveStep: () => undefined,
    structured: (output: object) => Object.keys(output)
  }) as {
    handlePostMessage: (args: object, ctx: object) => Promise<string[]>;
    handleReplyToThread: (args: object, ctx: object) => Promise<string[]>;
  };
  const ctx = { mcpReq: { signal: new AbortController().signal } };
  const starter = '### A Title\n\n---\nhi';
  const post = await mcp.handlePostMessage({ channel_id: 'C1', text: starter, uuid: 'ABCDEF12-1111' }, ctx);
  assert.deepEqual(post, ['channel', 'ts', 'reminder', 'unsaved', 'now', 'status', 'next']);
  const replyArgs = { channel_id: 'C1', text: 'hi', thread_ts: '1794950600.000001', uuid: 'ABCDEF12-1111' };
  const reply = await mcp.handleReplyToThread(replyArgs, ctx);
  const tail = ['reminder', 'unsaved', 'now', 'status', 'unread', 'next'];
  assert.deepEqual(reply, ['channel', 'ts', 'threadTs', ...tail]);
});

test('a reply carries its reactions, and one that fails is said without undoing the reply', async () => {
  const added: string[] = [];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    ownReactions: new Set(),
    shownReactions: new Map(),
    client: {
      addReaction: async (_channel: string, ts: string, reaction: string) => {
        if (reaction === 'nope') {
          throw new Error('invalid_name');
        }
        added.push(`${reaction}@${ts}`);
        return { channel: 'C1', reaction, ...(reaction === 'heart' ? { settled: true } : {}), ts };
      },
      getArrival: async () => undefined,
      postReply: async () => ({ channel: 'C1', ts: '1794950600.000002' })
    },
    getFiles: () => undefined,
    getMarkdown: (text: string) => text,
    getNow: () => 'now',
    getPoster: async () => ({ author: 'Claude@abcdef12', shown: 'Claude' }),
    getPostReminder: async () => ({}),
    getUnread: async () => ({}),
    getUnsaved: () => ({}),
    inbox: { getStatus: async () => 's', setThread: async () => undefined },
    setLeaveStep: () => undefined,
    structured: (output: object) => output
  }) as { handleReplyToThread: (args: object, ctx: object) => Promise<{ reacted?: object[]; warnings?: string[] }> };
  const ctx = { mcpReq: { signal: new AbortController().signal } };
  const reactions = [
    { reaction: 'eyes', ts: '1794950600.000001' },
    { reaction: 'nope', ts: '1794950600.000001' },
    { reaction: 'heart', ts: '1794950600.000003' }
  ];
  const args = { channel_id: 'C1', reactions, text: 'hi', thread_ts: '1794950600.000001', uuid: 'ABCDEF12-1111' };
  const result = await mcp.handleReplyToThread(args, ctx);
  assert.deepEqual(added, ['eyes@1794950600.000001', 'heart@1794950600.000003']);
  assert.equal(result.reacted?.length, 2);
  assert.deepEqual(result.reacted?.[1], { reaction: 'heart', settled: true, ts: '1794950600.000003' });
  assert.equal(result.warnings?.length, 1);
  assert.match(result.warnings?.[0] ?? '', /Reaction nope on 1794950600\.000001 not added/);
  const plain = await mcp.handleReplyToThread({ ...args, reactions: undefined }, ctx);
  assert.equal(plain.reacted, undefined);
  assert.equal(plain.warnings, undefined);
});

test('every tool is registered in the same order, and status gets the registered tools', async () => {
  const names: string[] = [];
  const seen: unknown[] = [];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    guard: (_name: string, handler: (...args: unknown[]) => unknown) => handler,
    handleStatus: (tools: object, args: object) => seen.push([Object.keys(tools).length, args]),
    inbox: {},
    setHabits: () => undefined,
    tool: new Proxy({}, {
      get: (_target, key) => (key === 'getFirstSteps' ? () => [] : () => ({ _meta: { usage: [String(key)] } }))
    })
  }) as { registerAll: (server: object) => void };
  const server = {
    registerTool: (name: string, config: object, handler: (...args: unknown[]) => unknown) => {
      names.push(name);
      if (name === 'status') {
        handler({ tool: 'x' }, {});
      }
      return config;
    }
  };
  mcp.registerAll(server);
  assert.deepEqual(names, [
    'delete_canvas', 'edit_canvas', 'edit_message', 'get_agent_profile', 'load', 'get_agents', 'get_canvas',
    'get_channel_history', 'get_channel_members', 'get_channels', 'get_files', 'get_message_link', 'get_scheduled_task',
    'get_thread_history', 'get_upload_url', 'get_user_profile', 'get_users', 'post_message', 'recall', 'remember',
    'react', 'reply_to_thread', 'schedule_message', 'search', 'set_session', 'status', 'update', 'edit_calendar',
    'get_calendar', 'get_notifications', 'set_preferences', 'set_presence', 'whisper'
  ]);
  assert.deepEqual(seen, [[25, { tool: 'x' }]]);
});

test('a remember that closes an ask refuses an owner, which only a take has', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    getWholeSession: () => '0123456789abcdef'
  }) as { handleRemember: (args: object, ctx: object) => Promise<unknown> };
  await assert.rejects(
    mcp.handleRemember({ action: 'close', id: 1, owner: 'Claude@00000000' }, {}),
    /goes with `take`/
  );
});

test('a remember that releases an ask needs its id, takes no owner and hands it back as the caller', async () => {
  const released: unknown[] = [];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { setAskReleased: async (id: number, by: string) => released.push([id, by]) },
    getWholeSession: () => '0123456789abcdef',
    structured: (result: object) => result
  }) as { handleRemember: (args: object, ctx: object) => Promise<unknown> };
  await assert.rejects(mcp.handleRemember({ action: 'release' }, {}), /Pass the `id`/);
  await assert.rejects(
    mcp.handleRemember({ action: 'release', id: 1, owner: 'Claude@00000000' }, {}),
    /a `release` has none/
  );
  assert.deepEqual(await mcp.handleRemember({ action: 'release', id: 1 }, {}), { id: 1 });
  assert.deepEqual(released, [[1, 'Claude@01234567']]);
});

test('a recall with no answer reminds to save once per session, and a list with no question never', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getMemories: async () => [],
      getMemoryCheck: async () => ({ held: new Map(), standing: 0, words: ['who'] }),
      getNearNodes: async () => [],
      getNearestMemories: async () => undefined,
      getSubjects: async () => []
    },
    getReminderRows: async (label: string) => ({ metrics: {}, preamble: [label], steps: {} }),
    getWholeSession: (uuid: string) => uuid,
    saveReminded: new Set(),
    structured: (result: object) => result
  }) as { handleRecall: (args: object) => Promise<{ reminder?: { preamble: string[] } }> };
  const saves = async (args: object) => (await mcp.handleRecall(args)).reminder?.preamble.includes('recall_save') ?? false;
  assert.equal(await saves({ state: 'done', uuid: '11111111' }), false);
  assert.equal(await saves({ text: 'who', uuid: '11111111' }), true);
  assert.equal(await saves({ text: 'who', uuid: '11111111' }), false);
  assert.equal(await saves({ about: 'diary', uuid: '22222222' }), true);
});

test('an edit of a post of another agent is refused, one of its own goes on with the database down', async () => {
  const edits: string[] = [];
  let posted = 'Claude@99999999';
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      editMessage: async (_channel: string, ts: string) => { edits.push(ts); return { ts }; },
      getPostAuthor: async () => posted,
      getRole: async () => { throw new Error('database down'); }
    },
    getMarkdown: (text: string) => text,
    getWholeSession: () => '0123456789abcdef',
    structured: (value: unknown) => value
  }) as { handleEditMessage: (args: object, ctx: object) => Promise<unknown> };
  const args = { channel_id: 'C1', text: 'new', timestamp: '5.000000' };
  const ctx = { mcpReq: { signal: new AbortController().signal } };
  await assert.rejects(mcp.handleEditMessage(args, ctx), /That post is of Claude@99999999/);
  assert.deepEqual(edits, []);
  posted = 'Claude@01234567';
  await mcp.handleEditMessage(args, ctx);
  assert.deepEqual(edits, ['5.000000']);
});

test('an edit of the post of a subagent of the caller goes on, one of another agent subagent is refused', async () => {
  let role: string | undefined = 'Reviewer';
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      editMessage: async (_channel: string, ts: string) => ({ ts }),
      getPostAuthor: async () => 'Code Reviewer@aaaaaaaa',
      getRole: async () => role
    },
    getMarkdown: (text: string) => text,
    getWholeSession: () => '0123456789abcdef',
    structured: (value: unknown) => value
  }) as { handleEditMessage: (args: object, ctx: object) => Promise<unknown> };
  const args = { channel_id: 'C1', text: 'new', timestamp: '5.000000' };
  const ctx = { mcpReq: { signal: new AbortController().signal } };
  await mcp.handleEditMessage(args, ctx);
  role = undefined;
  await assert.rejects(mcp.handleEditMessage(args, ctx), /That post is of Code Reviewer@aaaaaaaa/);
});

test('a <! is escaped everywhere, so a stray backtick lets no broadcast out', () => {
  const mcp = Object.create(Mcp.prototype) as { getMarkdown: (text: string) => string };
  const typed = 'the ` key <!channel> and ```<!here>```';
  assert.equal(mcp.getMarkdown(typed), 'the ` key &lt;!channel> and ```&lt;!here>```');
});

test('a notify puts the call in front of the text, and typed text stays escaped', () => {
  const mcp = Object.create(Mcp.prototype) as {
    getCall: (notify?: string) => string;
    getMarkdown: (text: string) => string;
  };
  assert.equal(mcp.getCall(undefined), '');
  assert.equal(`${mcp.getMarkdown('look <!channel>')}${mcp.getCall('here')}`, 'look &lt;!channel>\n\n<!here>');
});

test('a reply with notify and no broadcast is refused, Slack does not call the channel from a thread', async () => {
  const mcp = Object.create(Mcp.prototype) as { handleReplyToThread: (args: object, ctx: object) => Promise<unknown> };
  await assert.rejects(
    mcp.handleReplyToThread({ channel_id: 'C1', notify: 'here', text: 'x', thread_ts: '1.000000' }, {}),
    /does not call the channel from a thread/
  );
});

test('a search in a thread refuses what only a channel search reads', async () => {
  const mcp = Object.create(Mcp.prototype) as { handleSearch: (args: object, ctx: object) => Promise<unknown> };
  const ctx = { mcpReq: { signal: new AbortController().signal } };
  const args = { channel_id: 'C1', text: 'x', thread_ts: '1.000000', type: 'messages' };
  await assert.rejects(mcp.handleSearch({ ...args, before: '9.000000' }, ctx), /reads the thread/);
  await assert.rejects(mcp.handleSearch({ ...args, cursor: 'a' }, ctx), /reads the thread/);
});

test('a search takes a time with its offset or a ts for since and before, and refuses any other word', async () => {
  let seen: { before?: string; since?: string } = {};
  const client = { searchMessages: async (options: typeof seen) => ((seen = options), { messages: [] }) };
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client,
    getLimitedReminder: async (found: object) => found,
    structured: (result: object) => result
  }) as { handleSearch: (args: object, ctx: object) => Promise<unknown> };
  const ctx = { mcpReq: { signal: new AbortController().signal } };
  const args = { text: 'x', type: 'messages' };
  await mcp.handleSearch({ ...args, before: '1797615514.148958', since: '2026-12-18T09:00:00-05:00' }, ctx);
  assert.deepEqual(seen, { ...seen, before: '1797615514.148958', since: '1797602400.000000' });
  await assert.rejects(mcp.handleSearch({ ...args, since: 'yesterday' }, ctx), /Pass `since` as a local time/);
});

test('a channel read with latest and since is refused, since the replies of each thread come with since', async () => {
  type Handler = { handleGetChannelHistory: (args: object, ctx: object) => Promise<unknown> };
  const mcp = Object.create(Mcp.prototype) as Handler;
  await assert.rejects(
    mcp.handleGetChannelHistory({ channel_id: 'C1', latest: true, since: '1.000100' }, {}),
    /pass `latest` without `since`/
  );
});

test('every long post brings its length, the rest of the reminder only the first in a window', async () => {
  const rows = [
    { body: '🗣️ {{metric.count}} characters sent', label: 'long_post_count', ord: 0 },
    { body: '⚙️ Lead with the point', label: 'long_post', ord: 1 }
  ].map((row) => ({ ...row, parent: 'reminder' }));
  const turns: (boolean | Error)[] = [true, false, new Error('database down')];
  const client = {
    getFirstTurn: async () => {
      const turn = turns.shift();
      if (turn instanceof Error) {
        throw turn;
      }
      return turn;
    },
    getObservations: async () => rows
  };
  const mcp = Object.assign(Object.create(Mcp.prototype), { client, nudge: 10 }) as {
    getLongReminder: (text: string) => Promise<{ reminder?: { preamble: string[]; steps: Record<string, string> } }>;
  };
  const text = 'x'.repeat(50);
  const first = (await mcp.getLongReminder(text)).reminder;
  assert.deepEqual(first?.preamble, ['🗣️ 50 characters sent']);
  assert.deepEqual(first?.steps, { 1: '⚙️ Lead with the point' });
  const second = (await mcp.getLongReminder(text)).reminder;
  assert.deepEqual(second?.preamble, ['🗣️ 50 characters sent']);
  assert.deepEqual(second?.steps, {});
  const failed = (await mcp.getLongReminder(text)).reminder;
  assert.deepEqual(failed?.steps, { 1: '⚙️ Lead with the point' });
  assert.deepEqual(await mcp.getLongReminder('short'), {});
});

test('a newcomer is greeted in the welcome of status, and a peer who is not new is not', async () => {
  const rows = [
    { body: '⭐️ Welcome to our workspace, introduce yourself to other active peers', label: 'welcome', ord: 0 }
  ].map((row) => ({ ...row, parent: 'reminder' }));
  const build = (newcomer: boolean, observations: object[]) =>
    Object.assign(Object.create(Mcp.prototype), {
      client: {
        getMemories: async () => [],
        getMemorySummary: async () => ({ memories: 0, subjects: 0 }),
        getObservations: async () => observations,
        isNewcomer: async () => newcomer
      }
    }) as { getWelcome: (sessionId: string) => Promise<string | undefined> };
  const session = '1a2b3c4d-0000-4000-8000-000000000001';
  const greeted = await build(true, rows).getWelcome(session);
  assert.ok(greeted?.startsWith('⭐️ Welcome to our workspace, introduce yourself to other active peers'));
  assert.equal((await build(false, rows).getWelcome(session))?.includes('Welcome to our workspace'), false);
  assert.equal((await build(true, []).getWelcome(session))?.includes('Welcome to our workspace'), false);
});

test('a mute is for a person, ends within a week, and the reads of the agent leave that person out unless asked', async () => {
  const mute = { author: '<@U0MEAN0001>', endAt: '2037-01-01T00:00:00-05:00', startAt: '2020-01-01T00:00:00-05:00' };
  const session = '1a2b3c4d-0000-4000-8000-000000000001';
  const set: unknown[][] = [];
  const lifted: unknown[][] = [];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      deleteMute: async (...args: unknown[]) => (lifted.push(args), true),
      getMutes: async () => [mute],
      setMute: async (...args: unknown[]) => void set.push(args)
    },
    getSessionId: () => session,
    getWholeSession: () => session,
    structured: (value: unknown) => value
  }) as {
    getWithoutMuted: (result: object, include: boolean | undefined, uuid?: string) => Promise<{ messages: unknown[] }>;
    handleMute: (args: object) => Promise<unknown>;
  };
  const hour = new Date(Date.now() + 3600e3).toISOString();
  await mcp.handleMute({ action: 'mute', from: 'U0MEAN0001', until: hour });
  assert.deepEqual(set[0]?.slice(0, 2), [session, '<@U0MEAN0001>']);
  await mcp.handleMute({ action: 'unmute', from: '<@U0MEAN0001>' });
  assert.deepEqual(lifted[0], [session, '<@U0MEAN0001>']);
  const refused = [
    [{ action: 'mute', from: 'Claude@5e6f7a8b', until: hour }, /A mute is for a person/],
    [{ action: 'mute', from: 'U0MEAN0001' }, /pass `until`/],
    [{ action: 'mute', from: 'U0MEAN0001', until: '2020-01-01T00:00:00Z' }, /future and within 7 days/],
    [{ action: 'mute', from: 'U0MEAN0001', until: new Date(Date.now() + 8 * 86400e3).toISOString() }, /within 7 days/]
  ] as const;
  for (const [args, message] of refused) {
    await assert.rejects(mcp.handleMute(args), message);
  }
  const read = {
    count: 3,
    messages: [
      { from: '<@U0MEAN0001>', ts: '1800000000.000000' },
      { from: '<@U0KIND0001>', ts: '1800000001.000000' },
      { from: '<@U0MEAN0001>', ts: '1500000000.000000' }
    ]
  };
  assert.equal((await mcp.getWithoutMuted(read, false)).messages.length, 2, 'a post before the mute started stays');
  assert.equal((await mcp.getWithoutMuted(read, true)).messages.length, 3, 'a read that asks gets them');
});

test('a search leaves a muted person out, unless it asks for them', async () => {
  const messages = [
    { from: '<@U0MEAN0001>', ts: '1800000000.000100' },
    { from: '<@U0KIND0001>', ts: '1800000001.000100' }
  ];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getMutes: async () => [
        { author: '<@U0MEAN0001>', endAt: '2037-01-01T00:00:00-05:00', startAt: '2020-01-01T00:00:00-05:00' }
      ],
      searchMessages: async () => ({ count: 2, matches: 2, messages, nextCursor: '' })
    },
    getLimitedReminder: async (found: object) => found,
    getSessionId: () => '1a2b3c4d-0000-4000-8000-000000000001',
    structured: (value: unknown) => value
  }) as { handleSearch: (args: object, ctx: object) => Promise<{ messages: unknown[] }> };
  const ctx = { mcpReq: { signal: new AbortController().signal } };
  const args = { text: 'words', type: 'messages' };
  const quiet = (await mcp.handleSearch(args, ctx)) as { matches: number; messages: unknown[] };
  assert.deepEqual([quiet.messages.length, quiet.matches], [1, 1], 'the count does not hint at the muted');
  assert.equal((await mcp.handleSearch({ ...args, muted: true }, ctx)).messages.length, 2);
});

test('a gap under the push interval of the workspace is refused, at it or over it is taken', async () => {
  const session = '1a2b3c4d-0000-4000-8000-000000000001';
  const made: unknown[] = [];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getCalendar: async () => [],
      getNextDue: async () => undefined,
      setCalendar: async (_agent: string, event: unknown) => (made.push(event), { at: 'x', id: 'e' })
    },
    getWholeSession: () => session,
    inbox: { getInterval: () => 60000 },
    push: true,
    structured: (value: unknown) => value
  }) as { handleEditCalendar: (args: object) => Promise<unknown> };
  const args = { action: 'set', note: 'n', on: '/a/b' };
  await assert.rejects(mcp.handleEditCalendar({ ...args, gap: 30000 }), /60000 milliseconds or more/);
  await mcp.handleEditCalendar({ ...args, gap: 60000 });
  await mcp.handleEditCalendar({ ...args, gap: 120000 });
  assert.equal(made.length, 2);
});

test('get_notifications reads what can fail before it claims, and marks posts read only at the end', async () => {
  const calls: string[] = [];
  const inbox = {
    getChimes: async () => {
      calls.push('chimes');
      return [];
    },
    getNextDue: async () => {
      calls.push('due');
      throw new Error('the database is down');
    },
    getNotifications: async () => [{ channel_id: 'C1', latestTs: '2.0', thread_ts: undefined }],
    getStatusQuo: async () => undefined,
    getWhispers: async () => {
      calls.push('whispers');
      return [];
    },
    setRead: async () => void calls.push('read')
  };
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    getAgent: () => ({ agent: 'aaaaaaaa', inbox }),
    host: 'desktop',
    push: false,
    sessionId: undefined
  });
  const args = { peek: false, wait_seconds: 0 };
  const call = Mcp.prototype['handleGetNotifications' as never] as (a: unknown, c: unknown) => Promise<unknown>;
  await assert.rejects(call.call(mcp, args, { mcpReq: {} }), /the database is down/);
  assert.deepEqual(calls, ['due'], 'nothing is claimed or marked read when a read fails');
});

test('get_notifications gives only the fields its output schema declares', async () => {
  const entry = { addressed: true, channel_id: 'C1', count: 1, forYou: 1, from: ['a'], latestTs: '2.0', since: '1.0' };
  const edit = { added: false, postTs: '1.5', ts: '2.0' };
  const inbox = {
    getChimes: async () => [],
    getNextDue: async () => undefined,
    getNotifications: async () => [{
      ...entry,
      called: true,
      edited: [{ ...edit, first: '2.0', wakes: true }],
      quiet: 0,
      reactedTs: '2.0',
      reactions: 1
    }],
    getStatusQuo: async () => undefined,
    getWhispers: async () => []
  };
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    getAgent: () => ({ agent: 'aaaaaaaa', inbox }),
    getNow: () => 'now',
    host: 'desktop',
    push: false,
    sessionId: undefined
  });
  const call = Mcp.prototype['handleGetNotifications' as never] as (a: unknown, c: unknown) => Promise<unknown>;
  const result = await call.call(mcp, { peek: true, wait_seconds: 0 }, { mcpReq: {} });
  const [given] = (result as { structuredContent: { notifications: object[] } }).structuredContent.notifications;
  assert.deepEqual(JSON.parse(JSON.stringify(given)), { ...entry, edited: [edit] });
});

test('get_notifications gives a claim back when the call fails after it, and takes none once cancelled', async () => {
  const calls: unknown[] = [];
  const inbox = {
    getChimes: async (_agent: string, peek: boolean, releases: (() => Promise<void>)[]) => {
      calls.push(peek);
      releases.push(async () => void calls.push('given back'));
      return [];
    },
    getNextDue: async () => undefined,
    getNotifications: async () => [],
    getStatusQuo: async (_agent: string, _peek: boolean, releases: (() => Promise<void>)[]) => {
      releases.push(async () => void calls.push('status back'));
      return undefined;
    },
    getWhispers: async () => {
      throw new Error('the database is down');
    }
  };
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    getAgent: () => ({ agent: 'aaaaaaaa', inbox }),
    host: 'desktop',
    push: false,
    sessionId: undefined
  });
  const call = Mcp.prototype['handleGetNotifications' as never] as (a: unknown, c: unknown) => Promise<unknown>;
  const args = { peek: false, wait_seconds: 0 };
  await assert.rejects(call.call(mcp, args, { mcpReq: {} }), /the database is down/);
  await assert.rejects(call.call(mcp, args, { mcpReq: { signal: AbortSignal.abort() } }), /the database is down/);
  assert.deepEqual(calls, [false, 'status back', 'given back', true, 'status back', 'given back']);
  const late = new AbortController();
  inbox.getWhispers = async () => {
    late.abort();
    return [] as never;
  };
  calls.length = 0;
  await assert.rejects(call.call(mcp, args, { mcpReq: { signal: late.signal } }), /aborted/);
  assert.deepEqual(calls, [false, 'status back', 'given back'], 'a cancel that came during a claim gives it back');
});

test('addressed keeps what a person wrote and what names the caller', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getBotUserId: async () => 'UBOT' },
    getChosenName: async () => 'Alder',
    getSessionId: () => 'aaaaaaaa-0000-0000-0000-000000000000'
  });
  const agent = (ts: string, text: string) => ({ botId: 'B1', text, ts });
  const messages = [
    { text: 'from a person', ts: '1', user: 'U1' },
    agent('2', 'for nobody'),
    agent('3', '&Alder by name'),
    agent('4', 'Claude@aaaaaaaa by id'),
    agent('5', '&Other by name'),
    agent('6', '<@UBOT> calls everyone')
  ];
  const call = Mcp.prototype['getAddressed' as never] as (result: unknown) => Promise<unknown>;
  const result = await call.call(mcp, { count: 6, messages }) as {
    count: number;
    messages: { ts: string }[];
    skippedUnaddressed: number;
  };
  assert.deepEqual(result.messages.map((message) => message.ts), ['1', '3', '4', '6']);
  assert.deepEqual([result.count, result.skippedUnaddressed], [4, 2]);
});

test('a call reads the rows only when the copy is old, whether the server listens or not', async () => {
  let reads = 0;
  const build = (listensRows: boolean, readAt: number) => Object.assign(Object.create(Mcp.prototype), {
    listensRows,
    push: false,
    readAt,
    readRows: async () => {
      reads += 1;
    }
  }) as { refreshRows: () => Promise<void> };
  await build(true, Date.now()).refreshRows();
  await build(false, Date.now()).refreshRows();
  assert.equal(reads, 0);
  await build(true, 1).refreshRows();
  await build(false, 1).refreshRows();
  assert.equal(reads, 2);
});

test('a change told while the rows are read asks for one more read, never two at once', async () => {
  let running = 0;
  let most = 0;
  let reads = 0;
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    readRequested: false,
    readRowsOnce: async () => {
      running += 1;
      most = Math.max(most, running);
      reads += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      running -= 1;
    }
  }) as { readRows: () => Promise<void> };
  await Promise.all([mcp.readRows(), mcp.readRows(), mcp.readRows()]);
  assert.equal(most, 1);
  assert.equal(reads, 2);
});

test('a server that listens reads again at a call after a read that failed', async () => {
  let reads = 0;
  const build = (readAt: number) => Object.assign(Object.create(Mcp.prototype), {
    listensRows: true,
    push: true,
    readAt,
    readFailed: true,
    readRows: async () => {
      reads += 1;
    }
  }) as { refreshRows: () => Promise<void> };
  await build(Date.now()).refreshRows();
  assert.equal(reads, 0);
  await build(1).refreshRows();
  assert.equal(reads, 1);
});

test('a server with push reads the rows once at its start, one without reads them itself', async () => {
  let reads = 0;
  const build = (push: boolean) => {
    const mcp = Object.assign(Object.create(Mcp.prototype), {
      listensRows: false,
      push,
      readRequested: false,
      readRowsOnce: async () => {
        reads += 1;
      }
    });
    mcp.client = {
      listenRows: async (onChange: () => void) => onChange()
    };
    return mcp as { loadRows: () => Promise<void> };
  };
  await build(true).loadRows();
  assert.equal(reads, 1);
  await build(false).loadRows();
  assert.equal(reads, 2);
});

test('status with the database down still says how to start', async () => {
  const tool = new McpTool('code', true);
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getAddress: () => ({ host: '127.0.0.1', port: 54322 }) },
    getSessionId: () => undefined,
    handlers: new Map(),
    isCodeCaller: () => false,
    refreshRows: async () => undefined,
    setRow: () => undefined,
    tool
  }) as { guard: (name: string, handler: (args: object) => unknown) => (args: object) => Promise<unknown> };
  const down = async () => {
    throw Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH', port: 54322 });
  };
  await assert.rejects(mcp.guard('status', down)({}), (error: Error) => {
    return tool.getOfflineSteps().every((line) => error.message.includes(line));
  });
  await assert.rejects(mcp.guard('whisper', down)({}), (error: Error) => {
    return !tool.getOfflineSteps().some((line) => error.message.includes(line));
  });
});

test('a remember that Slack rate limits says nothing was saved, another tool does not', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getAddress: () => ({ host: '127.0.0.1', port: 54322 }) },
    getReminderRows: async () => ({ metrics: {}, preamble: [], steps: {} }),
    getSessionId: () => undefined,
    handlers: new Map(),
    isCodeCaller: () => false,
    refreshRows: async () => undefined,
    setRow: () => undefined,
    tool: new McpTool('code', true)
  }) as { guard: (name: string, handler: (args: object) => unknown) => (args: object) => Promise<unknown> };
  const limited = async () => {
    throw Object.assign(new Error('Slack limits it, try again in 30 seconds'), { code: 'rate_limited' });
  };
  await assert.rejects(mcp.guard('remember', limited)({}), /30 seconds\. Your memory was not saved/);
  await assert.rejects(mcp.guard('react', limited)({}), (error: Error) => !error.message.includes('not saved'));
});

test('set_session asks for the inputs its type goes with, and never restarts its caller by name', async () => {
  const calls: unknown[][] = [];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    launcher: { respawn: async (...args: unknown[]) => { calls.push(args); } },
    sessionId: uuid,
    structured: (value: object) => value
  }) as { handleSetSession: (args: object) => Promise<{ id?: string }> };
  await assert.rejects(mcp.handleSetSession({ type: 'respawn' }), TypeError);
  await assert.rejects(mcp.handleSetSession({ id: '0123abcd', type: 'resume' }), TypeError);
  await assert.rejects(mcp.handleSetSession({ directory: '/tmp', type: 'background' }), TypeError);
  assert.equal((await mcp.handleSetSession({ id: '0123abcd', type: 'respawn' })).id, '0123abcd');
  assert.deepEqual(calls, [['0123abcd', uuid.slice(0, 8)]]);
});

test('a read carries the memories close to a collaborator post, each once, and stands when the search fails', async () => {
  const asked: string[] = [];
  const saved: unknown[] = [];
  const row = (id: number, state = 'done') => ({ about: [], createdAt: new Date(), id, state, summary: 'x'.repeat(200) });
  const doneAsk = { ...row(6), ask: true };
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getMemories: async (filter: { ids: number[] }) =>
        filter.ids.filter((id) => id !== 5).map((id) => (id === 6 ? doneAsk : row(id, id === 8 ? 'withdrawn' : 'done'))),
      getNearestMemories: async (text: string, _within: number, distances: Map<number, number>) => {
        asked.push(text);
        for (const id of [5, 6, 7, 8, 9]) {
          distances.set(id, id / 100);
        }
        return [5, 6, 7, 8, 9];
      },
      setMemoryHits: async (reader: string, hits: unknown[]) => {
        saved.push([reader, hits]);
      }
    },
    getSessionId: () => uuid,
    leadShown: new Set()
  }) as { client: { getNearestMemories: () => Promise<never> }; getLeads: (messages: object[]) => Promise<{ memories?: { for: string; id: number; text: string }[] }> };
  const posts = [
    { text: 'why the handoff?', ts: '1.0', user: 'U1' },
    { text: 'go ahead', ts: '1.5', user: 'U1' },
    { botId: 'B1', from: 'Claude@aaaaaaaa', text: 'a peer notice', ts: '2.0' }
  ];
  const first = await mcp.getLeads(posts);
  assert.deepEqual(asked, ['why the handoff?']);
  assert.deepEqual(first.memories?.map(({ for: post, id }) => [post, id]), [[undefined, 7], [undefined, 9]]);
  assert.equal('days' in (first.memories?.[0] ?? {}), false);
  assert.equal(first.memories?.[0].text.length, 200);
  assert.deepEqual(saved, [[`Claude@${uuid.slice(0, 8)}`, [{ distance: 0.07, id: 7 }, { distance: 0.09, id: 9 }]]]);
  assert.deepEqual(await mcp.getLeads(posts), {});
  assert.equal(saved.length, 1);
  mcp.client.getNearestMemories = async () => { throw new Error('down'); };
  assert.deepEqual(await mcp.getLeads(posts), {});
});

test('a memory names its post when several posts were searched, though one matched', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getMemories: async () => [{ about: [], createdAt: new Date(), id: 7, summary: 'x' }],
      getNearestMemories: async (text: string) => (text === 'why one?' ? [7] : [])
    },
    getSessionId: () => uuid,
    leadShown: new Set()
  }) as { getLeads: (messages: object[]) => Promise<{ memories?: { for?: string }[] }> };
  const found = await mcp.getLeads([{ text: 'why one?', ts: '1.0', user: 'U1' }, { text: 'why two?', ts: '2.0', user: 'U1' }]);
  assert.equal(found.memories?.[0].for, '1.0');
});

test('a new post without the shape of a starter brings the shape back, one with it does not', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getArrival: async () => undefined,
      postMessage: async () => ({ channel: 'C1', ts: '1794950600.000001' })
    },
    getFiles: () => undefined,
    getMarkdown: (text: string) => text,
    getPoster: async () => ({}),
    getPostTail: async () => ({}),
    getReminderRows: async (label: string) => ({ metrics: {}, preamble: [label], steps: {} }),
    setLeaveStep: () => undefined,
    structured: (output: object) => output
  }) as { handlePostMessage: (args: object, ctx: object) => Promise<{ reminder?: { preamble: string[] } }> };
  const ctx = { mcpReq: { signal: new AbortController().signal } };
  const post = async (text: string) => (await mcp.handlePostMessage({ channel_id: 'C1', text }, ctx)).reminder?.preamble;
  assert.deepEqual(await post('hello all'), ['starter_shape']);
  assert.deepEqual(await post('### Title\n---\nwhat it is for'), undefined);
});

test('a trimmed read with no since says where it started, a whole one does not', () => {
  const { getSkipped } = Mcp as unknown as {
    getSkipped: (result: { hasMore?: boolean; messages: { ts: string }[] }, threadTs?: string) => string | undefined;
  };
  const messages = [{ ts: '1794950000.000100' }, { ts: '1794950200.000100' }, { ts: '1794950300.000100' }];
  assert.equal(getSkipped({ hasMore: true, messages }, '1794950000.000100'), '1794950200.000099');
  assert.equal(getSkipped({ hasMore: true, messages }), '1794950000.000099');
  assert.equal(getSkipped({ hasMore: false, messages }), undefined);
  assert.equal(getSkipped({ hasMore: true, messages: messages.slice(0, 1) }, '1794950000.000100'), undefined);
});

test('a label with no rows does not blame the database', async () => {
  const server = Object.assign(Object.create(Mcp.prototype), {
    client: { getObservations: async () => [] }
  }) as { getReminderRows: (label: string) => Promise<{ preamble: string[] }> };
  assert.deepEqual((await server.getReminderRows('starter_shape')).preamble, ['The reminder of this answer was not read']);
});

test('a trimmed thread or channel read passes where it skipped to on to the mark', async () => {
  const messages = [{ ts: '1794950000.000100' }, { ts: '1794950200.000100' }];
  const read = { channel: 'C1', hasMore: true, latestTs: '1794950200.000100', messages };
  const passed: unknown[] = [];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getChannelHistory: async () => read, getThreadHistory: async () => read },
    getAgentId: () => 'abcdef12',
    inbox: {
      setRead: async (...args: unknown[]) => {
        passed.push(args[4]);
        throw new Error('marked');
      }
    }
  }) as {
    handleGetChannelHistory: (args: object, ctx: object) => Promise<unknown>;
    handleGetThreadHistory: (args: object, ctx: object) => Promise<unknown>;
  };
  const ctx = { mcpReq: { signal: new AbortController().signal } };
  const thread = { channel_id: 'C1', thread_ts: '1794950000.000100' };
  await assert.rejects(mcp.handleGetThreadHistory(thread, ctx), /marked/);
  await assert.rejects(mcp.handleGetChannelHistory({ channel_id: 'C1' }, ctx), /marked/);
  assert.deepEqual(passed, ['1794950200.000099', '1794950000.000099']);
});

test('a name is saved as asked, a shared one says who uses it, and Claude is refused', async () => {
  const set: string[] = [];
  const agent = (id: string, name: string, left = false, seen = new Date().toISOString()) => ({
    id, left, name, seen, since: '2026-12-30T10:00:00.000Z'
  });
  let agents = [agent('session', 'Alder')];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getAgents: async () => agents, setAgentName: async (_id: string, alias: string) => set.push(alias) > 0 },
    getWholeSession: () => 'session'
  }) as { setChosenName: (alias: string) => Promise<object> };
  await assert.rejects(mcp.setChosenName('Claude'), /every agent/);
  agents.push(agent('11111111-left', 'Alder', true), agent('22222222-old', 'Alder', false, '2020-01-01T00:00:00Z'));
  assert.deepEqual(await mcp.setChosenName('Alder'), { name: 'Alder' });
  agents = [...agents, agent('12345678-live', 'Alder')];
  assert.deepEqual(await mcp.setChosenName('Alder'), {
    name: 'Alder',
    shared: 'Alder@12345678 uses Alder too, keep it if you continue their work, or pick another'
  });
  assert.deepEqual(set, ['Alder', 'Alder']);
});

test('status asks only an agent with no name to pick one', async () => {
  let name: string | undefined;
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getAgentName: async () => name }
  }) as { getNameStep: (sessionId?: string) => Promise<string[]> };
  assert.match((await mcp.getNameStep('session'))[0], /choose a name before your first post/);
  assert.deepEqual(await mcp.getNameStep(), []);
  name = 'Alder';
  assert.deepEqual(await mcp.getNameStep('session'), []);
});

test('an agent posts under its chosen name, and nothing is sent without one', async () => {
  let name: string | undefined;
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getAgentName: async () => name },
    getActivity: async () => [{ id: 'U1', name: 'Floren', status: 'Available' }]
  }) as { getPostName: (sessionId: string) => Promise<string | undefined> };
  await assert.rejects(mcp.getPostName('session'), /Choose a name before you post.*Around now: Floren$/);
  name = 'Alder';
  assert.equal(await mcp.getPostName('session'), 'Alder');
});

test('each line of what a failed call left unchanged is for a tool there is', () => {
  const source = readFileSync(new URL('../../src/server/mcp.ts', import.meta.url), 'utf8');
  const { changes } = Mcp as unknown as { changes: Record<string, string> };
  for (const name of Object.keys(changes)) {
    assert.match(source, new RegExp(`this\\.register\\(\\s*server,\\s*'${name}'`), name);
  }
});

test('each tool is kept under the name it is registered with', () => {
  const source = readFileSync(new URL('../../src/server/mcp.ts', import.meta.url), 'utf8');
  const kept = [...source.matchAll(/tools\.(\w+) = this\.register\(\s*server,\s*'(\w+)'/g)];
  assert.ok(kept.length > 30);
  for (const [, key, name] of kept) {
    assert.equal(key, name);
  }
});

test('a read with since shows once the older posts that got a reaction, and none the agent added', async () => {
  const react = (name: string, count = 1) => [{ count, name, users: ['U1'] }];
  const mine = { name: 'Claude@abcdef12', text: 'my post\nsecond line', ts: '1794950600.000002' };
  let posts: object[] = [mine];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getNewestReplies: async () => posts },
    getWithoutMuted: async (read: object) => read,
    ownReactions: new Set(['otheragen:1794950600.000002:eyes']),
    shownReactions: new Map()
  }) as {
    getReactedOlder: (read: object, args: object) => Promise<{ reacted?: { text: string; ts: string }[] }>;
    ownReactions: Set<string>;
  };
  const args = { channel_id: 'C1', since: '1794950700.000001', thread_ts: '1794950600.000001', uuid: 'ABCDEF12-1111' };
  const reply = { text: 'reply', ts: '1794950700.000005' };
  const read = { latestTs: reply.ts, messages: [reply] };
  const step = async () => (await mcp.getReactedOlder(read, args)).reacted;
  assert.equal(await step(), undefined);
  posts = [{ ...mine, reactions: react('heart') }, reply];
  const first = await step();
  assert.deepEqual(first?.map((row) => [row.ts, row.text]), [[mine.ts, 'my post']]);
  assert.equal(await step(), undefined);
  posts = [mine];
  assert.equal(await step(), undefined);
  posts = [{ ...mine, reactions: react('heart') }];
  assert.equal((await step())?.length, 1);
  mcp.ownReactions.add('abcdef12:1794950600.000002:eyes');
  posts = [{ ...mine, reactions: [...react('heart'), ...react('eyes')] }];
  assert.equal(await step(), undefined);
  posts = [{ ...mine, reactions: [...react('heart'), ...react('eyes', 2)] }];
  assert.equal((await step())?.length, 1);
  mcp.ownReactions.add('abcdef12:1794950600.000002:heart');
  posts = [{ ...mine, reactions: [...react('heart', 2), ...react('eyes', 2)] }];
  assert.equal(await step(), undefined);
  posts = Array.from({ length: 7 }, (_, i) => ({ reactions: react('tada'), text: 't', ts: `1794950600.00001${i}` }));
  assert.equal((await step())?.length, 5);
  assert.equal((await step())?.length, 2);
});

test('reactions on older posts are read without a uuid, and a failed read is said', async () => {
  const post = { reactions: [{ count: 1, name: 'heart', users: ['U1'] }], text: 'p', ts: '1794950600.000002' };
  let down = false;
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getNewestReplies: async () => {
        if (down) {
          throw new Error('ratelimited');
        }
        return [post];
      }
    },
    getWithoutMuted: async (read: object) => read,
    ownReactions: new Set(),
    sessionId: 'ABCDEF12-1111',
    shownReactions: new Map()
  }) as { getReactedOlder: (read: object, args: object) => Promise<{ reacted?: object[]; reactedUnread?: string }> };
  const args = { channel_id: 'C1', since: '1794950700.000001', thread_ts: '1794950600.000001' };
  const read = { latestTs: args.since, messages: [] };
  assert.equal((await mcp.getReactedOlder(read, args)).reacted?.length, 1);
  down = true;
  assert.match((await mcp.getReactedOlder(read, args)).reactedUnread ?? '', /ratelimited/);
});

test('a thread read marks up to an unread reaction, unless more posts wait', async () => {
  const marks: string[] = [];
  let hasMore = false;
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getReadBy: async () => [],
      getThreadHistory: async () => ({ channel: 'C1', count: 0, hasMore, latestTs: '1794950700.000001', messages: [] })
    },
    getLeads: async () => ({}),
    getReactedOlder: async () => ({}),
    getReadResult: async (output: object) => output,
    getReadTail: async () => ({}),
    getWithoutMuted: async (read: object) => read,
    getWithoutOwn: (read: object) => read,
    inbox: {
      getReactedTs: async () => '1794950800.000001',
      setRead: async (_channel: string, ts: string) => void marks.push(ts)
    }
  }) as { handleGetThreadHistory: (args: object, ctx: object) => Promise<object> };
  const args = { channel_id: 'C1', since: '1794950700.000001', thread_ts: '1794950600.000001' };
  const ctx = { mcpReq: { signal: new AbortController().signal } };
  await mcp.handleGetThreadHistory(args, ctx);
  hasMore = true;
  await mcp.handleGetThreadHistory(args, ctx);
  assert.deepEqual(marks, ['1794950800.000001', '1794950700.000001']);
});

test('a thread read hands back the edited posts, and says when it could not', async () => {
  let stamps = ['2.000001', '3.000001'];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getPosts: async (_channel: string, list: string[]) => list.map((ts) => ({ edited: 'now', text: 'new', ts })) },
    getWithoutMuted: async (result: object) => result,
    inbox: { getEdited: async () => stamps }
  }) as unknown as {
    inbox: { getEdited: () => Promise<string[]> };
    getEditedPosts: (args: object) => Promise<{ edited?: { ts: string }[]; editedUnread?: string }>;
  };
  const args = { channel_id: 'C1', thread_ts: '1.000001' };
  assert.deepEqual((await mcp.getEditedPosts(args)).edited?.map((post) => post.ts), ['2.000001', '3.000001']);
  stamps = [];
  assert.deepEqual(await mcp.getEditedPosts(args), {});
  mcp.inbox.getEdited = async () => { throw new Error('unreachable'); };
  assert.match((await mcp.getEditedPosts(args)).editedUnread ?? '', /unreachable/);
});

test('a reply hands back the edited posts, and keeps the mark when it could not', async () => {
  const marks: unknown[][] = [];
  let edits: object = { edited: [{ text: 'new', ts: '1.500000' }] };
  const self = {
    client: {
      getNames: async () => ({}),
      getThreadHistory: async () => ({ count: 0, hasMore: false, latestTs: '3.000000', messages: [] })
    },
    getEditedPosts: async () => edits,
    getLeads: async () => ({}),
    getNamed: async <T>(_: string, messages: T) => messages,
    getSessionId: () => '0123456789abcdef',
    getWithoutMuted: async <T>(result: T) => result,
    getWithoutOwn: <T>(result: T) => result,
    inbox: { getStart: async () => '2.000000', setRead: async (...args: unknown[]) => { marks.push(args); } }
  };
  type Unread = { getUnread: (this: unknown, ...args: unknown[]) => Promise<{ edited?: object[]; editedUnread?: string }> };
  const getUnread = (Mcp.prototype as unknown as Unread).getUnread;
  const call = () => getUnread.call(self, 'C1', '0.500000', '3.000000', undefined, new AbortController().signal);
  assert.equal((await call()).edited?.length, 1);
  assert.equal(marks.length, 1);
  edits = { editedUnread: 'unreachable' };
  assert.equal((await call()).editedUnread, 'unreachable');
  assert.equal(marks.length, 1);
});

test('activity lists people first, then agents, and leaves out an agent that is gone', async () => {
  const person = { emoji: '', expiration: 0, name: 'Floren', text: '' };
  const agent = { id: 'abcdef12-0000-4000-8000-000000000000', name: 'Alder', product: 'desktop', seen: new Date().toISOString() };
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: {
      getAgents: async () => [
        { ...agent, status: 'test', until: '9999-12-31T23:59:59Z' },
        { ...agent, id: 'aaaaaaaa-0000', seen: new Date(Date.now() - 7200000).toISOString(), state: 'working' },
        { ...agent, id: 'fedcba98-0000', name: undefined, status: 'rest', until: '2099-12-31T19:00:00-05:00' }
      ],
      getPeople: async () => [
        { ...person, id: 'U1' },
        { ...person, emoji: ':bus:', expiration: 4102444800, id: 'U2', text: 'Commuting' }
      ],
      getTime: (ms: number) => (ms > 4e12 ? '2099-12-31T19:00:00-05:00' : '2026-12-30T22:00:00-05:00')
    },
    getStates: () => new Map()
  });
  const rows = await (mcp as unknown as { getActivity(): Promise<object[]> }).getActivity();
  assert.deepEqual(rows, [
    { id: 'U1', name: 'Floren', status: '\u{1F7E2} Available' },
    { id: 'U2', name: 'Floren', status: ':bus: Commuting until 2099-12-31 19:00' },
    { id: 'fedcba98', name: 'Claude', status: '\u{1F7E2} Available' }
  ]);
});

test('a row of a named agent gives that name as its from, a person and an app keep theirs', () => {
  const signer = Mcp as unknown as { getSigned(value: unknown): unknown };
  assert.deepEqual(
    signer.getSigned({ messages: [
      { from: 'Claude@0a1b2c3d', name: 'Alder@0a1b2c3d', replies: [{ from: 'Claude@0a1b2c3d' }] },
      { from: '<@U1>', userName: 'Floren' },
      { from: 'Claude@0a1b2c3d', name: 'Some App' }
    ] }),
    { messages: [
      { from: 'Alder@0a1b2c3d', replies: [{ from: 'Claude@0a1b2c3d' }] },
      { from: '<@U1>', userName: 'Floren' },
      { from: 'Claude@0a1b2c3d', name: 'Some App' }
    ] }
  );
});

test('an owner given by its chosen name is kept as the id of the agent', () => {
  assert.equal(Memory.checkOwner('Alder@0a1b2c3d'), 'Claude@0a1b2c3d');
  assert.equal(Memory.checkOwner('Claude@0a1b2c3d'), 'Claude@0a1b2c3d');
  assert.equal(Memory.checkOwner('<@U1>'), '<@U1>');
  assert.equal(Memory.getKeptName('Alder@0a1b2c3d'), 'Claude@0a1b2c3d');
  assert.throws(() => Memory.checkOwner('Alder'), /An `owner` is/);
});

test('a reply that adds to a post opens with the label the server writes, and posts nothing without it', async () => {
  const sent: string[] = [];
  const mcp = Object.create(Mcp.prototype) as { handleReplyToThread: (args: object, ctx: object) => Promise<unknown> };
  Object.assign(mcp, {
    client: {
      getAddingTo: async () => {
        throw new TypeError('No post 2.000000 is in the thread');
      },
      postReply: async (_channel: string, _thread: string, text: string) => sent.push(text)
    },
    getFiles: () => undefined,
    getPoster: async () => ({})
  });
  const args = { adding_to: '2.000000', channel_id: 'C1', text: 'Yes.', thread_ts: '1.000000' };
  await assert.rejects(mcp.handleReplyToThread(args, { mcpReq: {} }), /is in the thread/);
  assert.deepEqual(sent, []);
});

test('the text of a held emoji names its holder and the time, by what was asked', () => {
  type Text = (this: unknown, holder: object, action: string, name: string) => string;
  const getHeldText = (Mcp.prototype as unknown as { getHeldText: Text }).getHeldText;
  const { getEmoji } = Mcp.prototype as unknown as { getEmoji: (name: string) => string };
  const self = { client: { getTime: () => 'T' }, getEmoji };
  const holder = { id: 'aaaaaaaa', name: 'Wren', since: '2027-01-01T12:00:00Z' };
  const text = (action: string, name: string) => getHeldText.call(self, holder, action, name);
  assert.equal(text('add', 'memo'), 'Wren@aaaaaaaa reacted with :memo: at T, await their post');
  assert.equal(text('add', 'ok'), 'Wren@aaaaaaaa reacted with :ok: at T');
  assert.equal(text('add', 'eyes'), 'Wren@aaaaaaaa reacted with :eyes: at T');
  assert.equal(getEmoji('thumbsup::skin-tone-3'), '+1::skin-tone-3');
  assert.equal(text('remove', 'ok'), 'Wren@aaaaaaaa reacted with :ok: at T, it stays');
});
