/**
 * @fileoverview Runs `memory_list` on a real database, which the other tests
 * never do, over SQL and over the Data API. It is skipped unless the
 * environment names a database, see `harness.ts`.
 *
 * @module test/database/memory
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openWorkspace, skip } from './harness.ts';

test('memory_list reads the same over the Data API as over SQL, and only for a member', { skip }, async (context) => {
  const { direct, member, outsider, seed, team } = await openWorkspace(context);
  const viewer = 'Claude@00000000';
  await seed(async (tx) => {
    const [source] = await tx`
      insert into source (team_id, channel_id, ts)
      values (${team}, 'CTEST', '1.000001')
      returning id
    `;
    const [node] = await tx`insert into node (team_id, name) values (${team}, 'data api') returning id`;
    for (const [kind, body] of [['dead_end', 'tabs were tried'], ['ask', 'who checks the logins']]) {
      const [memory] = await tx`
        insert into memory (source_id, team_id, kind, body, author, peer, saved_by)
        values (${source.id}, ${team}, ${kind}, ${body}, ${viewer}, 'agent', ${viewer})
        returning id
      `;
      await tx`insert into memory_node (memory_id, node_id) values (${memory.id}, ${node.id})`;
    }
  });
  for (const filter of [{}, { about: 'Data API' }, { text: 'logins' }, { kind: 'dead_end' as const }]) {
    const expected = await direct.getMemories({ ...filter, viewer });
    assert.ok(expected.length, JSON.stringify(filter));
    assert.deepEqual(await member.getMemories({ ...filter, viewer }), expected, JSON.stringify(filter));
  }
  await assert.rejects(outsider.getMemories({ viewer }), /permission denied/);
});
