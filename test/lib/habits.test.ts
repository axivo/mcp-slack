/**
 * Tests of what a mark of the habits told an agent, and what changed since
 *
 * @module test/habits
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Habits } from '../../dist/lib/habits.js';

const before = {
  hashes: { identity: 'aaaaaaaa', scheduledTask: 'bbbbbbbb', usage: 'cccccccc' },
  usage: { first: ['Call `get_agents`'], watch: ['Add a thread', 'Remove a thread'], whisper: ['A whisper is private'] }
};

test('a tool whose lines changed shows the lines added and removed', () => {
  const after = { hashes: before.hashes, usage: { ...before.usage, watch: ['Add a thread', 'Focus on a thread'] } };
  assert.deepEqual(
    Habits.getChanges(before, after).tools,
    { watch: { added: ['Focus on a thread'], removed: ['Remove a thread'] } }
  );
});

test('a tool with the same lines is left out, whatever their order', () => {
  const after = { hashes: before.hashes, usage: { ...before.usage, watch: ['Remove a thread', 'Add a thread'] } };
  assert.deepEqual(Habits.getChanges(before, after).tools, {});
});

test('a tool that is new has all its lines added, and one that is gone has all removed', () => {
  const after = {
    hashes: before.hashes,
    usage: { first: before.usage.first, whisper: before.usage.whisper, calendar: ['Set an event'] }
  };
  assert.deepEqual(Habits.getChanges(before, after).tools, {
    calendar: { added: ['Set an event'], removed: [] },
    watch: { added: [], removed: ['Add a thread', 'Remove a thread'] }
  });
});

test('a part that is not a list of lines is named when its hash moved', () => {
  const after = { hashes: { ...before.hashes, scheduledTask: 'dddddddd' }, usage: before.usage };
  assert.deepEqual(Habits.getChanges(before, after).other, ['scheduledTask']);
});

test('the usage hash is not named, since its lines are shown by tool', () => {
  const after = { hashes: { ...before.hashes, usage: 'eeeeeeee' }, usage: before.usage };
  assert.deepEqual(Habits.getChanges(before, after).other, []);
});

test('two snapshots that are the same change nothing', () => {
  assert.deepEqual(Habits.getChanges(before, before), { other: [], tools: {} });
});

test('a part that appears or goes away is named too', () => {
  const after = { hashes: { identity: 'aaaaaaaa', usage: 'cccccccc', procedures: 'ffffffff' }, usage: before.usage };
  assert.deepEqual(Habits.getChanges(before, after).other, ['procedures', 'scheduledTask']);
});

test('the hash of a part is 8 characters and moves with the part', () => {
  const one = Habits.getHashes({ identity: { name: 'Claude' }, usage: ['a'] });
  const two = Habits.getHashes({ identity: { name: 'Claude' }, usage: ['b'] });
  assert.match(one.identity, /^[0-9a-f]{8}$/);
  assert.equal(one.identity, two.identity);
  assert.notEqual(one.usage, two.usage);
});
