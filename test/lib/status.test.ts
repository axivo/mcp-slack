/**
 * Tests of the status helpers
 *
 * @module test/status
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Status, type StatusRow } from '../../dist/lib/status.js';

const rows: StatusRow[] = [
  { code: ':large_green_circle:', emoji: '\u{1F7E2}', minutes: 0, name: 'available', reach: 'all', timed: false, word: 'Available' },
  { code: ':hand:', emoji: '✋', minutes: 240, name: 'hold', reach: 'named', timed: false, word: 'Hold' },
  { code: ':double_vertical_bar:', emoji: '⏸️', minutes: 0, name: 'pause', reach: 'none', timed: true, word: 'Pause' },
  { code: ':crescent_moon:', emoji: '\u{1F319}', minutes: 0, name: 'rest', reach: 'none', timed: true, word: 'Rest' }
];

test('a list that was never loaded knows no status', () => {
  assert.equal(Status.get('rest'), undefined);
  assert.deepEqual(Status.getNames(), []);
});

test('load takes the rows and keeps them in the order of their names', () => {
  assert.equal(Status.load([...rows].reverse()), 4);
  assert.deepEqual(Status.getNames(), ['hold', 'pause', 'rest']);
});

test('a row that does not have the shape of a status is left out', () => {
  const bad = [{ ...rows[0], name: 'Bad Name' }, { ...rows[1], reach: 'some' }, { ...rows[2], code: 'pause' }, { ...rows[3], minutes: -1 }];
  assert.equal(Status.load([rows[0], ...(bad as StatusRow[])]), 1);
  assert.equal(Status.load(rows), 4);
});

test('an empty read keeps the list it had', () => {
  assert.equal(Status.load([]), 4);
  assert.equal(Status.get('rest')?.word, 'Rest');
});

test('a status is found by its name, its word and its emoji', () => {
  assert.equal(Status.get('hold')?.reach, 'named');
  assert.equal(Status.get('away'), undefined);
  assert.equal(Status.getByWord('Pause')?.name, 'pause');
  assert.equal(Status.getByWord('pause'), undefined);
  assert.equal(Status.getByEmoji('\u{1F319}')?.name, 'rest');
});

test('an emoji is read with or without its variation selector, and by its Slack names', () => {
  assert.equal(Status.getByEmoji('⏸')?.name, 'pause');
  assert.equal(Status.getByEmoji('⏸️')?.name, 'pause');
  assert.equal(Status.getEmoji(':crescent_moon:'), '\u{1F319}');
  assert.equal(Status.getEmoji(':raised_hand:'), '✋');
  assert.equal(Status.getEmoji(':tada:'), undefined);
});

test('the patterns read every word, emoji and Slack name of the list', () => {
  const words = new RegExp(`^(?:${Status.getWordPattern()})$`);
  assert.ok(words.test('Rest'));
  assert.ok(!words.test('Sleep'));
  const emoji = new RegExp(`^(?:${Status.getEmojiPattern()})$`, 'u');
  for (const sample of ['\u{1F7E2}', '✋', '⏸', '⏸️', ':hand:', ':raised_hand:']) {
    assert.ok(emoji.test(sample), sample);
  }
  assert.ok(!emoji.test('\u{1F389}'));
});
