/**
 * Tests of the status helpers before the list is loaded
 *
 * A file of its own: the list is static, and a file that loads it first can no
 * longer show the table that never loaded.
 *
 * @module test/statusEmpty
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Status } from '../../dist/lib/status.js';

const now = Date.parse('2026-12-04T16:00:00Z');
const until = Date.parse('2026-12-04T22:12:00Z');

test('a list that never loaded shows the Available lamp and never undefined', () => {
  assert.deepEqual(Status.getNames(), []);
  assert.equal(Status.getTag({ focusType: 'rest', focusUntil: until }, now, 'UTC'), '\u{1F7E2} **Available**');
});

test('a list that never loaded knows what no status holds', () => {
  assert.equal(Status.getHolds('rest'), undefined);
});
