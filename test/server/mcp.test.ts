/**
 * Tests of what a read and a post carry, and what a read marks
 *
 * @module test/mcp
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Mcp } from '../../dist/server/mcp.js';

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
    client: { getReadBy: async () => [], getThreadHistory: async () => ({ channel: 'C0', latestTs: '3.0', messages: [{ ts: '3.0' }] }), isNewcomer: async () => true },
    getChanged: async () => ({}),
    getReadResult: async (result: unknown) => result,
    getReminderRows: async (label: string) => label,
    getSessionId: () => uuid,
    getUnsaved: () => ({}),
    getWithoutOwn: (result: object) => ({ ...result, messages: [] })
  });
  const read = await mcp.handleGetThreadHistory({ channel_id: 'C0', since: '2.0', thread_ts: '1.0', uuid }, { mcpReq: {} });
  assert.equal(read.reminder, undefined);
  assert.equal(mcp.chatShown.size, 0);
});

test('a post longer than the nudge brings a reminder with both counts, code left out', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    getReminderRows: async (label: string, values: object) => ({ label, ...values }),
    nudge: 10
  });
  assert.deepEqual(await mcp.getLongReminder('0123456789'), {});
  assert.deepEqual(await mcp.getLongReminder('short```a long draft here```'), {});
  assert.deepEqual(await mcp.getLongReminder('01234567890'), { reminder: { label: 'long_post', count: '11', limit: '10' } });
});

test('a thread read in Claude Desktop marks what it read for the agent of its uuid, from its since', async () => {
  const marked: unknown[] = [];
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    client: { getReadBy: async () => [], getThreadHistory: async () => ({ channel: 'C0', latestTs: '3.0', messages: [{ ts: '3.0' }] }) },
    getChanged: async () => ({}),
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

test('a short post of an agent reminds a few times that the chat needs one line, a long one is nudged first', async () => {
  const mcp = Object.assign(Object.create(Mcp.prototype), {
    getReminderRows: async (label: string) => label,
    getSessionId: () => uuid,
    nudge: 10,
    postShown: new Map<string, number>()
  });
  assert.deepEqual(await mcp.getPostReminder('01234567890', 'Claude@00000000', uuid), { reminder: 'long_post' });
  for (let post = 0; post < 3; post++) {
    assert.deepEqual(await mcp.getPostReminder('short', 'Claude@00000000', uuid), { reminder: 'chat_post' });
  }
  assert.deepEqual(await mcp.getPostReminder('short', 'Claude@00000000', uuid), {});
  assert.deepEqual(await mcp.getPostReminder('short', 'Developer@3f9a1c2e', uuid), {});
});

test('a subagent id the session never gave out is refused by the profile, a known one keeps its role', async () => {
  const session = '7ff5759c-0000-4000-8000-000000000001';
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
