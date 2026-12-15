/**
 * Tests of the reminder helpers
 *
 * @module test/reminder
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Reminders } from '../../dist/lib/reminder.js';

const rows = [
  { body: 'Nothing went wrong', ord: 0 },
  { body: 'Read from `{{metric.since}}`', ord: 1 },
  { body: 'Keep going', ord: 2 }
];

test('a reminder has its preamble and numbered steps, with the values filled in', () => {
  assert.deepEqual(
    Reminders.build(rows, { since: '1.000001' }),
    {
      metrics: { since: '1.000001' },
      preamble: ['Nothing went wrong'],
      steps: { 1: 'Read from `1.000001`', 2: 'Keep going' }
    }
  );
});

test('a row that names a value not given is left out, with no gap in the numbers, and no rows give nothing', () => {
  assert.deepEqual(Reminders.build(rows)?.steps, { 1: 'Keep going' });
  assert.equal(Reminders.build([]), undefined);
});

test('a refusal that is a limit has a label, any other has none', () => {
  assert.equal(Reminders.getLabel('not_in_channel'), 'not_in_channel');
  assert.equal(Reminders.getLabel('team_tier_cannot_create_channel_canvases'), 'free_plan');
  assert.equal(Reminders.getLabel('invalid_auth'), undefined);
  assert.equal(Reminders.getLabel('constructor'), undefined);
});

test('the text of a reminder is its preamble, then its steps', () => {
  assert.equal(Reminders.getText({ metrics: {}, preamble: ['a'], steps: { 1: 'b' } }), 'a\n1. b');
});
