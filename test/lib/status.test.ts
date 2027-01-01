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
  {
    code: ':large_green_circle:',
    emoji: '\u{1F7E2}',
    description: 'I am here',
    minutes: 0,
    name: 'available',
    reach: 'all',
    timed: false,
    word: 'Available'
  },
  {
    code: ':hand:',
    emoji: '✋',
    description: 'I am here',
    minutes: 240,
    name: 'hold',
    reach: 'named',
    timed: false,
    word: 'Hold'
  },
  {
    code: ':double_vertical_bar:',
    emoji: '⏸️',
    description: 'I am here',
    minutes: 0,
    name: 'pause',
    reach: 'none',
    timed: true,
    word: 'Pause'
  },
  {
    code: ':crescent_moon:',
    emoji: '\u{1F319}',
    description: 'I am here',
    minutes: 0,
    name: 'rest',
    reach: 'none',
    timed: true,
    word: 'Rest'
  }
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
  const bad = [
    { ...rows[0], name: 'Bad Name' },
    { ...rows[1], reach: 'some' },
    { ...rows[2], code: 'pause' },
    { ...rows[3], minutes: -1 }
  ];
  assert.equal(Status.load([rows[0], ...(bad as StatusRow[])]), 1);
  assert.equal(Status.load(rows), 4);
});

test('an empty read keeps the list it had', () => {
  assert.equal(Status.load([]), 4);
  assert.equal(Status.get('rest')?.word, 'Rest');
});

test('a status is found by its name and its emoji', () => {
  assert.equal(Status.get('hold')?.reach, 'named');
  assert.equal(Status.get('away'), undefined);
  assert.equal(Status.getByEmoji('\u{1F319}')?.name, 'rest');
});

test('an emoji is read with or without its variation selector, and by its Slack names', () => {
  assert.equal(Status.getByEmoji('⏸')?.name, 'pause');
  assert.equal(Status.getByEmoji('⏸️')?.name, 'pause');
  assert.equal(Status.getEmoji(':crescent_moon:'), '\u{1F319}');
  assert.equal(Status.getEmoji(':raised_hand:'), '✋');
  assert.equal(Status.getEmoji(':tada:'), undefined);
});


const focusRows: StatusRow[] = [
  ...rows,
  {
    code: ':hourglass_flowing_sand:',
    emoji: '\u23f3',
    description: 'I am here',
    minutes: 240,
    name: 'standby',
    reach: 'all',
    timed: false,
    word: 'Standby'
  }
];

test('a status says what it holds, by who it lets through', () => {
  Status.load(focusRows);
  assert.equal(Status.getHolds('rest'), 'Rest holds every notification, a post that names you too');
  assert.equal(Status.getHolds('hold'), 'Hold lets a post that names you reach you, the rest waits');
  assert.equal(Status.getHolds('standby'), 'Standby holds nothing');
  assert.equal(Status.getHolds('pause'), 'Pause lets a person who names you reach you, the rest waits');
  assert.equal(Status.getHolds('nothing'), undefined);
});

const now = Date.parse('2026-12-04T16:00:00Z');
const until = Date.parse('2026-12-04T22:12:00Z');

test('a status writes the end in the zone it is given, so a test can show two', () => {
  Status.load(focusRows);
  const rest = Status.get('rest');
  assert.equal(
    Status.getTag({ focusType: 'rest', focusUntil: until }, now, 'America/Toronto'),
    `${rest?.emoji} Rest until 2026-12-04T17:12:00-05:00`
  );
  assert.equal(
    Status.getTag({ focusType: 'rest', focusUntil: until }, now, 'UTC'),
    `${rest?.emoji} Rest until 2026-12-04T22:12:00+00:00`
  );
});

test('midnight is 00:00 and never 24:00', () => {
  Status.load(focusRows);
  const tag = Status.getTag(
    { focusType: 'rest', focusUntil: Date.parse('2026-12-05T05:00:00Z') },
    now,
    'America/Toronto'
  );
  assert.ok(tag.endsWith('T00:00:00-05:00'), tag);
});

test('an agent that left is Away, and one whose focus ended or never began is Available', () => {
  Status.load(focusRows);
  assert.equal(Status.getTag({ left: 'pending', focusType: 'rest', focusUntil: until }, now, 'UTC'), '\u26aa Away');
  assert.equal(Status.getTag({ focusType: 'rest', focusUntil: now - 1 }, now, 'UTC'), '\u{1F7E2} Available');
  assert.equal(Status.getTag({}, now, 'UTC'), '\u{1F7E2} Available');
});

test('a status the list does not know is shown as rest', () => {
  Status.load(focusRows);
  const rest = Status.get('rest');
  assert.equal(
    Status.getTag({ focusType: 'unknown', focusUntil: until }, now, 'UTC'),
    `${rest?.emoji} Rest until 2026-12-04T22:12:00+00:00`
  );
});

test('a name carries an emoji only while the agent is away or focused', () => {
  assert.equal(Status.getLamp({}, 1000), undefined);
  assert.equal(Status.getLamp({ focusUntil: 500 }, 1000), undefined);
  assert.equal(Status.getLamp({ left: 'pending' }, 1000), '\u26aa');
});

test('a status with no minutes has no end, and its tag shows none', () => {
  const row = {
    code: ':writing_hand:',
    emoji: '\u270d\ufe0f',
    description: 'I am here',
    minutes: 0,
    name: 'author',
    reach: 'all' as const,
    timed: false,
    word: 'Author'
  };
  Status.load([...focusRows, row]);
  const author = Status.get('author');
  assert.equal(
    Status.getTag({ focusType: 'author', focusUntil: Status.noEnd }, now, 'UTC'),
    `${author?.emoji} Author`
  );
});

test('the list gives each status its emoji, what it says and who still gets through, available included', () => {
  Status.load(rows);
  const list = Status.getList();
  assert.deepEqual(list.map((status) => status.name), rows.map((row) => row.name));
  assert.deepEqual(Object.keys(list[0] ?? {}).sort(), ['description', 'emoji', 'name', 'reach']);
  assert.ok(list.every((status) => status.description.length > 0));
});
