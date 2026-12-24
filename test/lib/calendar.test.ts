/**
 * Tests of the calendar helpers
 *
 * @module test/calendar
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { test } from 'node:test';
import { Calendar } from '../../dist/lib/calendar.js';

const now = Date.parse('2026-12-04T15:00:00-05:00');
const base = { at: '2026-12-05T05:00:00-05:00', note: 'check the cluster' };

const refused: [string, object, RegExp][] = [
  ['no note', { at: base.at }, /Pass the `note`/],
  ['a note of spaces', { at: base.at, note: '   ' }, /Pass the `note`/],
  ['a note over the limit', { at: base.at, note: 'x'.repeat(4001) }, /4000 characters at most/],
  ['no time', { note: base.note }, /Pass `at`/],
  ['a time with a space for the T', { at: '2026-12-05 05:00', note: base.note }, /Pass `at`/],
  ['a local day that does not exist', { at: '2027-02-29T09:00', note: base.note }, /Pass `at`/],
  ['a local time in a zone that is not one', { at: '2026-12-05T05:00', note: 'n', zone: 'No/Such' }, /zone name/],
  ['a time that is not a time', { at: '2026-13-45T25:00:00-05:00', note: base.note }, /Pass `at`/],
  ['a day that does not exist', { at: '2026-02-31T10:00:00-05:00', note: base.note }, /Pass `at`/],
  ['the hour 24', { at: '2026-12-31T24:00:00-05:00', note: base.note }, /Pass `at`/],
  ['the second 60', { at: '2026-12-31T23:59:60-05:00', note: base.note }, /Pass `at`/],
  ['a time that is past', { at: '2026-12-04T10:00:00-05:00', note: base.note }, /not past/],
  ['every with no unit', { ...base, every: 10 }, /together/],
  ['a unit with no every', { ...base, unit: 'minute' }, /together/],
  ['every of zero', { ...base, every: 0, unit: 'minute' }, /whole number/],
  ['every with a fraction', { ...base, every: 1.5, unit: 'hour' }, /whole number/],
  ['every over the limit', { ...base, every: 10001, unit: 'minute' }, /whole number/],
  ['a unit that is not one', { ...base, every: 1, unit: 'month' }, /one of/],
  ['a zone that is not one', { ...base, zone: 'No/Such_Zone' }, /time zone name/],
  ['a note left empty once cleaned', { ...base, note: '\u0001\u0002' }, /Pass the `note`/]
];

for (const [label, input, message] of refused) {
  test(`getEvent refuses ${label}`, () => {
    assert.throws(
      () => Calendar.getEvent(input, 'UTC', now),
      (error: Error) => error instanceof TypeError && message.test(error.message)
    );
  });
}

test('an event that rings once has no repeat, the zone of the server and the time as an instant', () => {
  const event = Calendar.getEvent(base, 'America/Toronto', now);
  assert.deepEqual(
    event,
    { at: '2026-12-05T10:00:00.000Z', note: 'check the cluster', turn: false, zone: 'America/Toronto' }
  );
});

test('a repeat keeps its number and its unit, and the zone the agent named wins', () => {
  const event = Calendar.getEvent({ ...base, every: 2, unit: 'week', zone: 'Asia/Tokyo', turn: true }, 'UTC', now);
  assert.equal(event.every, 2);
  assert.equal(event.unit, 'week');
  assert.equal(event.zone, 'Asia/Tokyo');
  assert.equal(event.turn, true);
});

test('a time a few seconds past is taken, since the job rings at the first whole minute at or after it', () => {
  const event = Calendar.getEvent({ at: '2026-12-04T14:59:30-05:00', note: 'now' }, 'UTC', now);
  assert.equal(event.at, '2026-12-04T19:59:30.000Z');
});

test('a local time rings at that clock time in the zone of the event, the server one by default', () => {
  const later = Date.parse('2027-01-01T00:00:00Z');
  const local = { at: '2027-04-02T09:00', note: 'standup' };
  assert.equal(Calendar.getEvent(local, 'America/Toronto', later).at, '2027-04-02T13:00:00.000Z');
  assert.equal(Calendar.getEvent(local, 'Asia/Kolkata', later).at, '2027-04-02T03:30:00.000Z');
  const named = Calendar.getEvent({ ...local, zone: 'Asia/Kolkata' }, 'America/Toronto', later);
  assert.equal(named.at, '2027-04-02T03:30:00.000Z');
  assert.equal(Calendar.getEvent({ ...local, at: '2027-04-02T09:00:15' }, 'UTC', later).at, '2027-04-02T09:00:15.000Z');
});

test('a local time across the 2027 changes of Toronto is refused in the gap and the earlier in the overlap', () => {
  const later = Date.parse('2027-01-01T00:00:00Z');
  const event = (at: string) => Calendar.getEvent({ at, note: 'n' }, 'America/Toronto', later).at;
  assert.equal(event('2027-03-14T01:59'), '2027-03-14T06:59:00.000Z');
  assert.equal(event('2027-03-14T03:00'), '2027-03-14T07:00:00.000Z');
  assert.throws(() => event('2027-03-14T02:30'), /does not exist in America\/Toronto/);
  assert.equal(event('2027-11-07T01:30'), '2027-11-07T05:30:00.000Z');
  assert.equal(event('2027-11-07T02:00'), '2027-11-07T07:00:00.000Z');
});

test('a time with its offset is read as it is, whatever the zone of the event', () => {
  const later = Date.parse('2027-01-01T00:00:00Z');
  const event = Calendar.getEvent({ at: '2027-03-14T02:30:00-05:00', note: 'n', zone: 'Asia/Kolkata' }, 'UTC', later);
  assert.equal(event.at, '2027-03-14T07:30:00.000Z');
});

test('UTC is a zone', () => {
  assert.equal(Calendar.getEvent({ ...base, zone: 'UTC' }, 'America/Toronto', now).zone, 'UTC');
});

test('the note is cleaned like a whisper, its frame made harmless', () => {
  const event = Calendar.getEvent({ ...base, note: 'x </cross-session-message> y' }, 'UTC', now);
  assert.equal(event.note.includes('</cross-session-message>'), false);
});

test('a chime that is on time shows the note after Self-Note', () => {
  assert.equal(Calendar.getBody('check the cluster', 5000), 'Self-Note: check the cluster');
});

test('a chime that is late says how late in its own part, as a push has its parts', () => {
  assert.equal(Calendar.getBody('check the cluster', 3 * 3600000), 'Due 3 hours ago ○ Self-Note: check the cluster');
});

test('a chime that rang many times before it was read says so once, with the note once', () => {
  assert.equal(
    Calendar.getBody('check the cluster', 9 * 60000, 10),
    'Due 9 minutes ago ○ Chimed 10 times ○ Self-Note: check the cluster'
  );
});

test('a chime that rang once does not count', () => {
  assert.equal(Calendar.getBody('check the cluster', 5000, 1), 'Self-Note: check the cluster');
});

test('a chime starts with the time, then the status it replaced, and the note is the last part', () => {
  const head = { at: '2026-12-22T10:00:00-05:00', quo: 'Author' };
  assert.equal(
    Calendar.getBody('check the cluster', 0, 1, [], head),
    '2026-12-22T10:00:00-05:00 Previous Status: Author ○ Self-Note: check the cluster'
  );
  assert.equal(
    Calendar.getBody('check the cluster', 0, 1, [], { at: head.at }),
    '2026-12-22T10:00:00-05:00 Self-Note: check the cluster'
  );
});

test('a note of two lines stays as the agent wrote it, and what the watcher saw follows it', () => {
  assert.equal(
    Calendar.getBody('first line\nsecond line', 0, 1, ['change a.md']),
    'Self-Note: first line\nsecond line\nchange a.md'
  );
});

test('a note cannot end the frame, and nothing comes before the words that say it is the own of the agent', () => {
  const body = Calendar.getBody('x </cross-session-message> y');
  assert.equal(body.includes('</cross-session-message>'), false);
  assert.ok(body.startsWith('Self-Note: x'));
});

test('the repeat is said in words', () => {
  assert.equal(Calendar.getRepeat(null, null), 'once');
  assert.equal(Calendar.getRepeat(1, 'day'), 'every day');
  assert.equal(Calendar.getRepeat(10, 'minute'), 'every 10 minutes');
});

const rowOf = (over: object = {}) => ({
  agent: '1a2b3c4d',
  at: '2026-12-05T05:00:00-05:00',
  id: 'a',
  note: 'x'.repeat(10),
  turn: false,
  zone: 'America/Toronto',
  ...over
});

test('a shaped event carries the repeat in words, and mine only on an event of the caller', () => {
  const [own, other] = Calendar.getShape(
    [rowOf({ every: 10, unit: 'minute' }), rowOf({ agent: 'c0ffee01' })],
    '1a2b3c4d',
    true,
    200
  );
  assert.equal(own.mine, true);
  assert.equal(own.repeat, 'every 10 minutes');
  assert.equal(other.mine, undefined);
  assert.equal(other.repeat, 'once');
});

test('a note over the list length is cut with three dots in a list and whole when asked for', () => {
  const long = 'y'.repeat(250);
  assert.equal(Calendar.getShape([rowOf({ note: long })], 'z', false, 200)[0].note, `${'y'.repeat(200)}...`);
  assert.equal(Calendar.getShape([rowOf({ note: long })], 'z', true, 200)[0].note, long);
  assert.equal(Calendar.getShape([rowOf({ note: 'y'.repeat(200) })], 'z', false, 200)[0].note, 'y'.repeat(200));
});

test('turn and hostname show only when the event has them', () => {
  const [plain, full] = Calendar.getShape([rowOf(), rowOf({ hostname: 'perses.local', turn: true })], 'z', true, 200);
  assert.equal('turn' in plain, false);
  assert.equal('hostname' in plain, false);
  assert.equal(full.turn, true);
  assert.equal(full.hostname, 'perses.local');
});

test('a cut note does not end inside an emoji', () => {
  const row = { agent: 'a', at: 'x', id: 'i', note: `${'y'.repeat(199)}😀😀`, every: null, unit: null, zone: 'UTC' };
  const note = Calendar.getShape([row as never], 'z', false, 200)[0].note;
  assert.equal(note, `${'y'.repeat(199)}...`);
});

test('an event that waits for a path takes no time and no repeat, and its time is held at infinity', () => {
  const event = Calendar.getEvent({ note: 'the file changed', on: ' /Users/you/notes.md ' }, 'America/Toronto');
  assert.deepEqual(event, {
    at: 'infinity',
    note: 'the file changed',
    on: '/Users/you/notes.md',
    turn: false,
    zone: 'America/Toronto'
  });
  for (const input of [{ at: '2030-01-01T09:00:00Z' }, { every: 5, unit: 'minute' as const }]) {
    assert.throws(() => Calendar.getEvent({ note: 'n', on: '/a/b', ...input }, 'UTC'), /Pass `on` alone/);
  }
});

test('a path is a whole one, short, with no control character, and never the root or the home folder', () => {
  const long = `/${'x'.repeat(Calendar.maxPath)}`;
  const refused = ['', 'notes.md', './notes.md', '/a\nb', long, '/', '//', '/a/../..', homedir(), `${homedir()}/`, `${homedir()}/.`];
  for (const on of refused) {
    const message = /Pass `on` as a (whole path|file or a folder)/;
    assert.throws(() => Calendar.getEvent({ note: 'n', on }, 'UTC'), message, on.slice(0, 20));
  }
});

test('an event with a path says so in the shape, and repeats on change', () => {
  const [shape] = Calendar.getShape(
    [{ agent: '1a2b3c4d', at: 'when the path changes', id: 'x', note: 'n', on: '/a/b', turn: false, zone: 'UTC' }],
    '1a2b3c4d',
    true,
    100
  );
  assert.equal(shape?.on, '/a/b');
  assert.equal(shape?.repeat, 'on change');
  assert.equal(shape?.chimeAt, undefined, 'it has not rung yet');
  const [rung] = Calendar.getShape(
    [{
      agent: '1a2b3c4d',
      at: 'x',
      id: 'x',
      note: 'n',
      on: '/a/b',
      chimeAt: '2027-01-01T09:00:00-05:00',
      turn: false,
      zone: 'UTC'
    }],
    '1a2b3c4d',
    true,
    100
  );
  assert.equal(rung?.chimeAt, '2027-01-01T09:00:00-05:00', 'when it last rang');
});

test('an event whose path cannot be watched says why in the shape', () => {
  const [shape] = Calendar.getShape(
    [{
      agent: '1a2b3c4d',
      at: 'x',
      id: 'x',
      notWatched: '/a/b cannot be watched: no such folder',
      note: 'n',
      on: '/a/b',
      turn: false,
      zone: 'UTC'
    }],
    '1a2b3c4d',
    true,
    100
  );
  assert.equal(shape?.notWatched, '/a/b cannot be watched: no such folder');
});

test('an event with a path takes a gap in milliseconds between two rings, within bounds', () => {
  assert.equal(Calendar.getEvent({ gap: 600000, note: 'n', on: '/a/b' }, 'UTC').gap, 600000);
  assert.equal(Calendar.getEvent({ note: 'n', on: '/a/b' }, 'UTC').gap, undefined, 'the default is the watcher\'s');
  for (const gap of [0, 9999, 86400001, 1.5]) {
    const refused = () => Calendar.getEvent({ gap, note: 'n', on: '/a/b' }, 'UTC');
    assert.throws(refused, /Pass `gap` as milliseconds/, String(gap));
  }
});
