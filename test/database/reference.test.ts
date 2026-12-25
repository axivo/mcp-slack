/**
 * @fileoverview Runs the functions of the reference rows on a real database,
 * over SQL and over the Data API. It is skipped unless the environment names a
 * database, see `harness.ts`.
 *
 * @module test/database/reference
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openWorkspace, skip } from './harness.ts';

test('the reference rows read the same over the Data API as over SQL', { skip }, async (context) => {
  const { direct, member, outsider } = await openWorkspace(context);
  const reads: [string, (client: typeof direct) => Promise<unknown[] | object>][] = [
    ['observation_list', (client) => client.getObservations()],
    ['reaction_list', (client) => client.getReactions()],
    ['status_list', (client) => client.getStatuses()],
    ['template_list', (client) => client.getTemplates()],
    ['database_snapshot', (client) => client.getDatabase()]
  ];
  for (const [name, read] of reads) {
    const expected = await read(direct);
    assert.ok(Object.keys(expected).length, name);
    assert.deepEqual(await read(member), expected, name);
    await assert.rejects(read(outsider), /permission denied/, name);
  }
  assert.ok((await member.getDatabase()).statistics);
});

test('habit_write, habit_read, upload_write and upload_names work over the Data API as over SQL', { skip }, async (context) => {
  const { direct, member } = await openWorkspace(context);
  const snapshot = { hashes: { status: 'abc' }, usage: { status: ['a line'] } } as never;
  await member.setHabits('code', 'mark', snapshot);
  assert.deepEqual(await member.getHabits('code', 'mark'), snapshot);
  assert.deepEqual(await direct.getHabits('code', 'mark'), snapshot);
  assert.equal(await member.getHabits('code', 'other'), undefined);
  type Writing = { setUploadNames: (ids: string[], name: string) => Promise<void> };
  await (member as unknown as Writing).setUploadNames(['F1'], 'Claude');
  await (direct as unknown as Writing).setUploadNames(['F2'], 'Claude');
  const expected = new Map([['F1', 'Claude'], ['F2', 'Claude']]);
  assert.deepEqual(await member.getUploadNames(['F1', 'F2']), expected);
  assert.deepEqual(await direct.getUploadNames(['F1', 'F2']), expected);
});

test('a setting reads the same over the Data API as over SQL, and only for a member', { skip }, async (context) => {
  const { direct, member, outsider } = await openWorkspace(context);
  const expected = await direct.getSetting('SLACK_EMBED_KEY');
  assert.ok('value' in expected && expected.value);
  assert.deepEqual(await member.getSetting('SLACK_EMBED_KEY'), expected);
  assert.deepEqual(await outsider.getSetting('SLACK_EMBED_KEY'), { failed: '42501' });
});
