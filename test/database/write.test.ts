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
      peer: 'agent' as const,
      savedBy: by,
      source: { channelId: 'CTEST', ts: `${index + 1}.000001` },
      statement: `decision number ${index}`
    };
    const first = await client.setMemory(entry);
    assert.deepEqual([first.about, first.fresh], [[`subject ${index}`], [`subject ${index}`]]);
    const next = await client.setMemory({
      ...entry, about: [`other ${index}`], replaces: first.id, statement: `corrected ${index}`
    });
    assert.deepEqual([next.id, next.about], [first.id, [`other ${index}`]]);
    const [kept] = await client.getMemories({ ids: [first.id], viewer: by });
    assert.deepEqual([kept.summary, kept.about], [`corrected ${index}`, [`other ${index}`]]);
    await assert.rejects(client.setMemory({ ...entry, replaces: 999999 }), /No standing memory/);
    const ask = await client.setMemory({ ...entry, ask: true, source: { commit: 'abcdef1', repo: `repo${index}` } });
    await client.setAsk(ask.id, { savedBy: by, source: entry.source });
    await assert.rejects(client.setMemory({ ...entry, ask: true, replaces: ask.id }), /is a closed ask/);
  }
  await assert.rejects(outsider.setMemory({
    about: ['x'],
    author: by,
    peer: 'agent',
    savedBy: by,
    source: { channelId: 'CTEST', ts: '9.000001' },
    statement: 'refused'
  }), /permission denied/);
});

test('memory_ask, memory_release and memory_withdraw keep their rules over either way', { skip }, async (context) => {
  const { direct, member } = await openWorkspace(context);
  const by = 'Claude@00000000';
  const other = 'Claude@11111111';
  for (const [index, client] of [direct, member].entries()) {
    const entry = {
      about: ['asks'],
      author: by,
      ask: true,
      peer: 'agent' as const,
      savedBy: by,
      source: { channelId: 'CTEST', ts: `${index + 1}.000001` },
      statement: `who takes number ${index}`
    };
    const ask = await client.setMemory(entry);
    await client.setAsk(ask.id, { savedBy: other });
    await client.setAskReleased(ask.id, other);
    await assert.rejects(client.setAskReleased(ask.id, other), /No ask of yours/);
    await client.setAsk(ask.id, { savedBy: other });
    await client.setAsk(ask.id, { savedBy: by, source: { channelId: 'CTEST', ts: `${index + 1}.000002` } });
    await assert.rejects(client.setAsk(ask.id, { savedBy: by }), /No open ask/);
    await assert.rejects(client.setAsk(999999, { savedBy: by, source: entry.source }), /No open ask/);
    await client.setWithdrawn(ask.id, by);
    await assert.rejects(client.setWithdrawn(ask.id, by), /withdrawn already/);
    await assert.rejects(client.setWithdrawn(999999, by), /No memory has the id/);
  }
});

test('memory_release refuses a peer while the owner is here, and lets them once it left', { skip }, async (context) => {
  const { direct, member, seed } = await openWorkspace(context);
  const owner = 'Claude@11111111';
  const peer = 'Claude@00000000';
  await seed(async (tx) => {
    await tx`insert into agent (id, seen_at) values ('11111111-0000-4000-8000-000000000000', now())`;
  });
  for (const [index, client] of [direct, member].entries()) {
    const ask = await client.setMemory({
      about: ['asks'],
      author: owner,
      ask: true,
      peer: 'agent',
      savedBy: owner,
      source: { channelId: 'CTEST', ts: `${index + 1}.000001` },
      statement: `live owner ${index}`
    });
    await client.setAsk(ask.id, { savedBy: owner });
    await assert.rejects(client.setAskReleased(ask.id, peer), /No ask of yours/);
    await seed(async (tx) => {
      await tx`update agent set seen_at = now() - interval '400 days'`;
    });
    await client.setAskReleased(ask.id, peer);
    await assert.rejects(client.setAskReleased(ask.id, peer), /No ask of yours/);
    await seed(async (tx) => {
      await tx`update agent set seen_at = now()`;
    });
  }
});

test('a memory reworded with no quote drops the quote, and loses its vector, over either way', { skip }, async (context) => {
  const { direct, member, seed } = await openWorkspace(context);
  const by = 'Claude@00000000';
  for (const [index, client] of [direct, member].entries()) {
    const entry = {
      about: [`trust ${index}`],
      author: '<@U0TEST>',
      peer: 'collaborator' as const,
      quote: 'keep one id',
      savedBy: by,
      source: { channelId: 'CTEST', ts: `${index + 20}.000001` },
      statement: `the collaborator decided number ${index}`
    };
    const first = await client.setMemory(entry);
    await (client as unknown as { getAnswer: (name: string, args: object) => Promise<unknown> })
      .getAnswer('set_embedding', { m: first.id, name: 'made-up', numbers: '[1,0]' });
    const [before] = await client.getMemories({ ids: [first.id], viewer: by });
    assert.deepEqual([before.state, before.quote], [undefined, 'keep one id']);
    await client.setMemory({
      ...entry, author: by, peer: 'agent', quote: undefined, replaces: first.id, statement: `reworded number ${index}`
    });
    const [after] = await client.getMemories({ ids: [first.id], viewer: by });
    assert.deepEqual([after.state, after.quote, after.author], [undefined, undefined, by]);
    await seed(async (tx) => {
      const [left] = await tx`select count(*)::int as rows from memory_embedding where memory_id = ${first.id}`;
      assert.equal(left.rows, 0);
    });
  }
});

test('a correction returns the words it replaced, and is refused on words changed since', { skip }, async (context) => {
  const { direct, member } = await openWorkspace(context);
  const by = 'Claude@00000000';
  for (const [index, client] of [direct, member].entries()) {
    const entry = {
      about: [`race ${index}`],
      author: by,
      peer: 'agent' as const,
      savedBy: by,
      source: { channelId: 'CTEST', ts: `${index + 40}.000001` },
      statement: `first ${index}`
    };
    const { id } = await client.setMemory(entry);
    const won = await client.setMemory({ ...entry, about: [], replaces: id, seen: `first ${index}`, statement: `second ${index}` });
    assert.deepEqual(won.about, [`race ${index}`]);
    assert.equal(won.was, `first ${index}`);
    await assert.rejects(
      client.setMemory({ ...entry, replaces: id, seen: `first ${index}`, statement: `lost ${index}` }),
      /changed since you read it/
    );
    const [kept] = await client.getMemories({ ids: [id], viewer: by });
    assert.equal(kept?.summary, `second ${index}`);
  }
});

test('reaction_save, reaction_held and reaction_remove keep the agent that holds an emoji', { skip }, async (context) => {
  const { direct, member, seed } = await openWorkspace(context);
  const id = '00000000-0000-4000-8000-000000000001';
  await seed(async (tx) => {
    await tx`insert into agent (id, name, product) values (${id}, 'Alder', 'code')`;
  });
  for (const [index, client] of [direct, member].entries()) {
    const ts = `${index + 1}.000001`;
    await client.saveReaction('CTEST', ts, 'memo', '00000000');
    const [held] = await client.getReactionHolders('CTEST', [ts]);
    assert.deepEqual([held?.id, held?.name, held?.emoji], ['00000000', 'Alder', 'memo']);
    await client.releaseReaction('CTEST', ts, 'memo');
    assert.deepEqual(await client.getReactionHolders('CTEST', [ts]), []);
  }
});
