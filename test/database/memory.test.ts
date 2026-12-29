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

test('the reads of recall answer the same over the Data API as over SQL', { skip }, async (context) => {
  const { direct, member, outsider, seed, team } = await openWorkspace(context);
  const viewer = 'Claude@00000000';
  const ids: number[] = [];
  await seed(async (tx) => {
    const [first] = await tx`insert into source (team_id, channel_id, ts) values (${team}, 'CTEST', '1.000001') returning id`;
    const [other] = await tx`insert into source (team_id, channel_id, ts) values (${team}, 'CTEST', '2.000001') returning id`;
    const nodes: Record<string, number> = {};
    for (const name of ['data api', 'logins']) {
      const [node] = await tx`insert into node (team_id, name) values (${team}, ${name}) returning id`;
      nodes[name] = node.id;
    }
    const rows: [number, string, string, number | null, boolean][] = [
      [first.id, 'decision', 'tabs were chosen for the logins page', null, false],
      [first.id, 'reason', 'tabs keep each login apart', null, false],
      [first.id, 'decision', 'tabs stay on the logins page', 0, false],
      [other.id, 'ask', 'who checks the logins', null, true]
    ];
    for (const [source, kind, body, replaces, closed] of rows) {
      const [memory] = await tx`
        insert into memory (source_id, team_id, kind, body, author, peer, saved_by, replaces, proof, closed_by, closed_at)
        values (${source}, ${team}, ${kind}, ${body}, ${viewer}, 'agent', ${viewer},
          ${replaces === null ? null : ids[replaces]}, ${closed ? source : null}, ${closed ? viewer : null},
          ${closed ? new Date() : null})
        returning id
      `;
      ids.push(Number(memory.id));
      for (const node of Object.values(nodes)) {
        await tx`insert into memory_node (memory_id, node_id) values (${memory.id}, ${node})`;
      }
    }
  });
  const reads: [string, (client: typeof direct) => Promise<unknown>][] = [
    ['memory_alike', (client) => client.getAlike('tabs on the logins page', 0)],
    ['memory_backing', (client) => client.getMemoryBacking([ids[0], ids[2]], ids[2])],
    ['memory_check', (client) => client.getMemoryCheck('tabs logins', ids)],
    ['memory_span and memory_subjects', (client) => client.getMemorySummary()],
    ['memory_near_names', (client) => client.getNearNames(['login'], ['data api'])],
    ['memory_near_nodes', (client) => client.getNearNodes('login checks')],
    ['memory_page', (client) => client.getNodePage('logins')]
  ];
  for (const [name, read] of reads) {
    const expected = await read(direct);
    assert.deepEqual(await read(member), expected, name);
    assert.doesNotMatch(JSON.stringify(expected, (_, value) => value instanceof Map ? [...value] : value), /^(\[\]|\{\})$/, name);
    await assert.rejects(read(outsider), /permission denied/, name);
  }
});

test('memory_vectors and memory_closest find the same over the Data API as over SQL', { skip }, async (context) => {
  const { direct, member, seed, team } = await openWorkspace(context);
  const ids: number[] = [];
  await seed(async (tx) => {
    const [source] = await tx`insert into source (team_id, channel_id, ts) values (${team}, 'CTEST', '1.000001') returning id`;
    for (const body of ['tabs were tried', 'who checks the logins']) {
      const [memory] = await tx`
        insert into memory (source_id, team_id, kind, body, author, peer, saved_by)
        values (${source.id}, ${team}, 'dead_end', ${body}, 'Claude@00000000', 'agent', 'Claude@00000000')
        returning id
      `;
      ids.push(Number(memory.id));
    }
  });
  type Asking = { getAnswer: <T>(name: string, args: Record<string, unknown>) => Promise<T> };
  const ask = async <T>(client: typeof direct, name: string, args: Record<string, unknown>): Promise<T> =>
    (client as unknown as Asking).getAnswer<T>(name, { ...args, ...(name === 'set_embedding' ? {} : { in_team: team }) });
  const missing = { in_model: 'made-up' };
  assert.deepEqual(await ask(member, 'memory_vectors', missing), await ask(direct, 'memory_vectors', missing));
  await ask(direct, 'set_embedding', { m: ids[0], name: 'made-up', numbers: '[1,0]' });
  await ask(member, 'set_embedding', { m: ids[1], name: 'made-up', numbers: '[0,1]' });
  const closest = { in_model: 'made-up', in_most: 10, in_numbers: '[0.1,0.9]' };
  assert.deepEqual(await ask<number[]>(direct, 'memory_closest', closest), [ids[1], ids[0]]);
  assert.deepEqual(await ask<number[]>(member, 'memory_closest', closest), [ids[1], ids[0]]);
  type Scored = { distance: number; id: number }[];
  const scored = await ask<Scored>(direct, 'memory_scored', closest);
  assert.deepEqual(scored.map((memory) => memory.id), [ids[1], ids[0]]);
  assert.ok(scored[0].distance < 0.01 && scored[1].distance > 0.8);
  assert.deepEqual(await ask<Scored>(member, 'memory_scored', closest), scored);
  await seed(async (tx) => {
    const [granted] = await tx`
      select bool_or(has_function_privilege('public', p.oid, 'execute')) as anyone
      from pg_proc p
      where p.pronamespace = current_schema()::regnamespace and p.proname in ('memory_closest', 'memory_scored')
    `;
    assert.equal(granted.anyone, false);
  });
  assert.deepEqual(await ask(member, 'memory_vectors', {}), { ready: true, used: true });
});
