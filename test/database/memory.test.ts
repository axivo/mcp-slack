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
    const rows: [number, string, string, boolean][] = [
      [first.id, 'decision', 'tabs were chosen for the logins page', false],
      [first.id, 'reason', 'tabs keep each login apart', false],
      [first.id, 'decision', 'tabs stay on the logins page', false],
      [other.id, 'ask', 'who checks the logins', true]
    ];
    for (const [source, kind, body, closed] of rows) {
      const [memory] = await tx`
        insert into memory (source_id, team_id, kind, body, author, peer, saved_by, proof, closed_by, closed_at)
        values (${source}, ${team}, ${kind}, ${body}, ${viewer}, 'agent', ${viewer},
          ${closed ? source : null}, ${closed ? viewer : null},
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
    ['memory_backing', (client) => client.getMemoryBacking(ids[2])],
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

test('memory_hit_save counts a memory shown once for each reader, memory_hit_open once, a correction clears it', { skip }, async (context) => {
  const { direct, member, outsider, seed, team } = await openWorkspace(context);
  const reader = 'Claude@00000000';
  let id = 0;
  await seed(async (tx) => {
    const [source] = await tx`insert into source (team_id, channel_id, ts) values (${team}, 'CTEST', '1.000001') returning id`;
    const [memory] = await tx`
      insert into memory (source_id, team_id, kind, body, author, peer, saved_by)
      values (${source.id}, ${team}, 'reason', 'tabs keep each login apart', ${reader}, 'agent', ${reader})
      returning id
    `;
    id = Number(memory.id);
  });
  const read = async () => {
    const rows: { distance: number; opened: boolean; reader: string }[] = [];
    await seed(async (tx) => {
      rows.push(...(await tx<typeof rows>`
        select reader, round(distance::numeric, 2)::float8 as distance, opened_at is not null as opened
        from memory_hit
        order by reader
      `));
    });
    return rows;
  };
  await direct.setMemoryOpened(reader, id);
  await direct.setMemoryHits(reader, [{ distance: 0.11, id }]);
  await member.setMemoryHits(reader, [{ distance: 0.05, id }]);
  await member.setMemoryHits('Claude@11111111', [{ distance: 0.13, id }]);
  await member.setMemoryOpened(reader, id);
  const opened = async () => {
    let at = '';
    await seed(async (tx) => {
      const [row] = await tx`select opened_at::text as at from memory_hit where reader = ${reader}`;
      at = row.at;
    });
    return at;
  };
  const first = await opened();
  await member.setMemoryOpened(reader, id);
  assert.equal(await opened(), first);
  assert.deepEqual(await read(), [
    { distance: 0.11, opened: true, reader },
    { distance: 0.13, opened: false, reader: 'Claude@11111111' }
  ]);
  await member.setMemory({
    about: ['logins'],
    author: reader,
    kind: 'reason',
    peer: 'agent',
    replaces: id,
    savedBy: reader,
    source: { channelId: 'CTEST', ts: '2.000001' },
    statement: 'tabs keep every login apart'
  });
  assert.deepEqual(await read(), []);
  await member.setMemoryHits(reader, [{ distance: 0.1, id }]);
  await seed(async (tx) => {
    await tx`delete from memory_node where memory_id = ${id}`;
    await tx`delete from memory where id = ${id}`;
  });
  assert.deepEqual(await read(), []);
  await assert.rejects(outsider.setMemoryOpened(reader, id), /permission denied/);
  await assert.rejects(outsider.setMemoryHits(reader, [{ distance: 0.11, id }]), /permission denied/);
});

test('a read with no filter gives the newest ten decisions and every dead end', { skip }, async (context) => {
  const { direct, member, seed, team } = await openWorkspace(context);
  await seed(async (tx) => {
    const [source] = await tx`
      insert into source (team_id, channel_id, ts)
      values (${team}, 'CTEST', '1.000001')
      returning id
    `;
    for (const [kind, count] of [['decision', 12], ['dead_end', 2], ['reason', 1]] as const) {
      for (let index = 0; index < count; index++) {
        await tx`
          insert into memory (source_id, team_id, kind, body, author, peer, saved_by)
          values (${source.id}, ${team}, ${kind}, ${`${kind} ${index}`}, 'Claude@00000000', 'agent', 'Claude@00000000')
        `;
      }
    }
  });
  for (const client of [direct, member]) {
    const rows = await client.getMemories({ viewer: 'Claude@00000000' });
    const kinds = rows.map((row) => row.kind).sort();
    assert.deepEqual(kinds, ['dead_end', 'dead_end', ...Array(10).fill('decision')]);
    assert.ok(!rows.some((row) => row.summary === 'decision 0' || row.summary === 'decision 1'));
  }
});

test('a new workspace starts with the heritage once, and any agent may withdraw one', { skip }, async (context) => {
  const { direct, member } = await openWorkspace(context);
  const by = 'Claude@00000000';
  const first = await direct.getMemories({ viewer: by });
  assert.equal(first.length, 5);
  assert.deepEqual([...new Set(first.map((row) => `${row.kind} ${row.savedBy}`))], ['decision heritage']);
  await member.setWithdrawn(Number(first[0]?.id), by);
  await direct.update();
  assert.equal((await direct.getMemories({ viewer: by })).length, 4);
});
