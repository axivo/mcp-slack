/**
 * @fileoverview Runs the functions of the calendar on a real database, over SQL
 * and over the Data API. It is skipped unless the environment names a database,
 * see `harness.ts`.
 *
 * @module test/database/calendar
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openWorkspace, skip } from './harness.ts';

test('calendar_add, calendar_list, calendar_next and calendar_remove work the same over either way', { skip }, async (context) => {
  const { direct, member, outsider } = await openWorkspace(context);
  const event = { at: '2031-01-05T09:00:30-05:00', note: 'a turn', turn: true, zone: 'America/Toronto' };
  for (const client of [direct, member]) {
    const agent = randomUUID();
    const made = await client.setCalendar(agent, event);
    assert.equal(made.at, '2031-01-05T09:00:30-05:00');
    const watch = await client.setCalendar(agent, { at: 'infinity', note: 'a path', on: '/a/b', turn: false, zone: 'UTC' });
    assert.equal(watch.at, 'infinity');
    const held = await client.getCalendar({ id: made.id, limit: 10 });
    assert.deepEqual(held, await direct.getCalendar({ id: made.id, limit: 10 }));
    assert.equal(held[0]?.at, made.at);
    assert.equal((await client.getCalendar({ id: watch.id, limit: 10 }))[0]?.at, 'when the path changes');
    assert.match((await client.getNextDue(agent)) ?? '', /^2031-01-05T/);
    assert.deepEqual(await client.getWatches(agent), [{ gap: null, id: watch.id, path: '/a/b' }]);
    await assert.rejects(client.setCalendar(agent, { ...event, zone: 'Mars/Base' }), /does not know the time zone/);
    assert.equal(await client.deleteCalendar(agent, made.id), true);
    assert.equal(await client.deleteCalendar(agent, made.id), false);
    assert.equal(await client.getNextDue(agent), undefined);
  }
  await assert.rejects(outsider.getCalendar({ limit: 1 }), /permission denied/);
});

test('chime_claim, chime_peek, chime_release, ring_remove and watch_list work over either way', { skip }, async (context) => {
  const { direct, member, seed } = await openWorkspace(context);
  for (const client of [direct, member]) {
    const agent = randomUUID();
    await seed(async (tx) => {
      await tx`insert into agent (id, seen_at) values (${agent}, now() - interval '1 hour')`;
    });
    const event = { at: '2031-01-05T09:00:00Z', note: 'a path', on: '/a/b', statusRing: true, turn: false, zone: 'UTC' };
    const watch = await client.setCalendar(agent, event);
    await client.setWatch(agent, watch.id, 'no such path');
    assert.equal((await client.getCalendar({ id: watch.id, limit: 1 }))[0]?.notWatched, 'no such path');
    assert.equal(await client.chimeWatch(agent, watch.id, ['a.md']), true);
    assert.equal((await client.peekChimes(agent, 10)).length, 1);
    const [chime] = await client.claimChimes(agent, 10);
    assert.deepEqual([chime?.note, chime?.names, chime?.rings], ['a path', ['a.md'], 1]);
    assert.deepEqual(await client.claimChimes(agent, 10), []);
    await client.releaseChimes([chime?.id ?? '']);
    assert.equal((await client.claimChimes(agent, 10)).length, 1);
    await client.deleteStatusRings(agent);
    assert.deepEqual(await client.getWatches(agent), []);
  }
});
