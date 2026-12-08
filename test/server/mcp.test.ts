/**
 * Tests of what a read carries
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
    getReminderOf: async (label: string) => label,
    getSessionId: () => uuid
  });
  assert.deepEqual(await mcp.getReadReminder('1.0', 2, '2.0', uuid), { reminder: 'mark_left' });
  assert.equal(mcp.chatShown.size, 0);
  assert.deepEqual(await mcp.getReadReminder(undefined, 2, '2.0', uuid), { reminder: 'chat_line' });
  assert.equal(mcp.chatShown.get(uuid), 1);
});
