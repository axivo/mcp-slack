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

const focusRows: StatusRow[] = [
  ...rows,
  { code: ':hourglass_flowing_sand:', emoji: '\u23f3', minutes: 240, name: 'standby', reach: 'all', timed: false, word: 'Standby' }
];

test('a status says what it holds, by who it lets through', () => {
  Status.load(focusRows);
  assert.equal(Status.getHolds('rest'), 'Rest holds every push, a post that names you too');
  assert.equal(Status.getHolds('hold'), 'Hold lets a post that names you wake you, the rest of the room waits');
  assert.equal(Status.getHolds('standby'), 'Standby holds nothing');
  assert.equal(Status.getHolds('nothing'), undefined);
});

const now = Date.parse('2026-12-04T16:00:00Z');
const until = Date.parse('2026-12-04T22:12:00Z');

test('the lamp writes the end in the zone it is given, so a test can show two', () => {
  Status.load(focusRows);
  const rest = Status.get('rest');
  assert.equal(Status.getTag({ focusType: 'rest', focusUntil: until }, now, 'America/Toronto'), `${rest?.emoji} **Rest** \u25cb until 17:12`);
  assert.equal(Status.getTag({ focusType: 'rest', focusUntil: until }, now, 'UTC'), `${rest?.emoji} **Rest** \u25cb until 22:12`);
});

test('midnight is 00:00 and never 24:00', () => {
  Status.load(focusRows);
  const tag = Status.getTag({ focusType: 'rest', focusUntil: Date.parse('2026-12-05T05:00:00Z') }, now, 'America/Toronto');
  assert.ok(tag.endsWith('until 00:00'), tag);
});

test('an agent that left is Away, and one whose focus ended or never began is Available', () => {
  Status.load(focusRows);
  assert.equal(Status.getTag({ left: 'pending', focusType: 'rest', focusUntil: until }, now, 'UTC'), '\u26aa **Away**');
  assert.equal(Status.getTag({ focusType: 'rest', focusUntil: now - 1 }, now, 'UTC'), '\u{1F7E2} **Available**');
  assert.equal(Status.getTag({}, now, 'UTC'), '\u{1F7E2} **Available**');
});

test('a status the list does not know is shown as rest', () => {
  Status.load(focusRows);
  const rest = Status.get('rest');
  assert.equal(Status.getTag({ focusType: 'unknown', focusUntil: until }, now, 'UTC'), `${rest?.emoji} **Rest** \u25cb until 22:12`);
});
