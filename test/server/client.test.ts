/**
 * Tests of the calls the client sends to Slack
 *
 * @module test/client
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { Client } from '../../dist/server/client.js';

test('the message of a shared file is sent as a Markdown block, with no comment beside it', async () => {
  const sent: Record<string, unknown>[] = [];
  mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes('files.completeUploadExternal')) {
      sent.push(JSON.parse(String(init?.body)));
    }
    const shares = { public: { C1: [{ ts: `${Math.floor(Date.now() / 1000)}.000100` }] } };
    return new Response(JSON.stringify({ file: { shares }, ok: true, permalink: 'https://example.slack.com/p1' }));
  });
  const text = '### Title\n\n---\nBody';
  await new Client('xoxb-test', 'T1', {} as never).shareFile({ channelId: 'C1', fileId: 'F1', text });
  assert.deepEqual(sent[0].blocks, [{ text, type: 'markdown' }]);
  assert.equal('initial_comment' in sent[0], false);
  await assert.rejects(new Client('xoxb-test', 'T1', {} as never).shareFile({ channelId: 'C1', fileId: 'F1', text: 'a'.repeat(4001) }), /over what Slack keeps/);
  assert.equal(sent.length, 1);
  mock.restoreAll();
});
