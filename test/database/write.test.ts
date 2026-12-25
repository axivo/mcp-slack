/**
 * @fileoverview Runs the writes of memory on a real database, over SQL and over
 * the Data API. It is skipped unless the environment names a database, see
 * `harness.ts`.
 *
 * @module test/database/write
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openWorkspace, skip } from './harness.ts';

test('memory_save, memory_source and memory_subject write the same over either way', { skip }, async (context) => {
  const { direct, member, outsider } = await openWorkspace(context);
  const by = 'Claude@00000000';
  for (const [index, client] of [direct, member].entries()) {
    const entry = {
      about: [`subject ${index}`, `Subject ${index}s`],
      author: by,
      kind: 'decision' as const,
      peer: 'agent' as const,
      savedBy: by,
      source: { channelId: 'CTEST', ts: `${index + 1}.000001` },
      statement: `decision number ${index}`
    };
    const first = await client.setMemory(entry);
    assert.deepEqual([first.about, first.fresh], [[`subject ${index}`], [`subject ${index}`]]);
    const next = await client.setMemory({ ...entry, replaces: first.id, statement: `corrected ${index}` });
    assert.deepEqual(next.fresh, []);
    await assert.rejects(client.setMemory({ ...entry, replaces: first.id }), new RegExp(`replaced by ${next.id} already`));
    await assert.rejects(client.setMemory({ ...entry, replaces: 999999 }), /No standing memory/);
    const ask = await client.setMemory({ ...entry, kind: 'ask', source: { commit: 'abcdef1', repo: `repo${index}` } });
    await assert.rejects(client.setMemory({ ...entry, replaces: ask.id }), /is an ask/);
  }
  await assert.rejects(outsider.setMemory({
    about: ['x'],
    author: by,
    kind: 'reason',
    peer: 'agent',
    savedBy: by,
    source: { channelId: 'CTEST', ts: '9.000001' },
    statement: 'refused'
  }), /permission denied/);
});

test('memory_ask and memory_withdraw keep their rules over either way', { skip }, async (context) => {
  const { direct, member } = await openWorkspace(context);
  const by = 'Claude@00000000';
  const other = 'Claude@11111111';
  for (const [index, client] of [direct, member].entries()) {
    const entry = {
      about: ['asks'],
      author: by,
      kind: 'ask' as const,
      peer: 'agent' as const,
      savedBy: by,
      source: { channelId: 'CTEST', ts: `${index + 1}.000001` },
      statement: `who takes number ${index}`
    };
    const ask = await client.setMemory(entry);
    await client.setAsk(ask.id, { savedBy: other });
    await client.setAsk(ask.id, { savedBy: by, source: { channelId: 'CTEST', ts: `${index + 1}.000002` } });
    await assert.rejects(client.setAsk(ask.id, { savedBy: by }), /No open ask/);
    await assert.rejects(client.setAsk(999999, { savedBy: by, source: entry.source }), /No open ask/);
    await client.setWithdrawn(ask.id, by);
    await assert.rejects(client.setWithdrawn(ask.id, by), /withdrawn already/);
    await assert.rejects(client.setWithdrawn(999999, by), /No memory has the id/);
  }
});
