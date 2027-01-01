/**
 * Tests of the time conversion helpers
 *
 * @module test/time
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Time } from '../../dist/lib/time.js';

describe('Time.toLocal', () => {
  test('renders a UTC time with the offset of the zone, in winter and in summer', () => {
    assert.equal(Time.toLocal('2026-12-03T18:00:00Z', 'America/Toronto'), '2026-12-03T13:00:00-05:00');
    assert.equal(Time.toLocal('2026-07-01T18:00:00Z', 'America/Toronto'), '2026-07-01T14:00:00-04:00');
  });
  test('takes a Date and a zone with a half hour', () => {
    assert.equal(Time.toLocal(new Date('2026-01-01T00:00:00Z'), 'Asia/Kolkata'), '2026-01-01T05:30:00+05:30');
  });
  test('writes UTC as +00:00', () => {
    assert.equal(Time.toLocal('2026-01-01T12:00:00Z', 'UTC'), '2026-01-01T12:00:00+00:00');
  });
  test('returns null for no time or a time that is not one', () => {
    assert.equal(Time.toLocal(null, 'UTC'), null);
    assert.equal(Time.toLocal(undefined, 'UTC'), null);
    assert.equal(Time.toLocal('not a time', 'UTC'), null);
  });
});

describe('Time.parseOffsetTime', () => {
  test('reads a time with its offset, or with Z, as milliseconds', () => {
    assert.equal(Time.parseOffsetTime('2026-11-23T11:14:00-05:00'), Date.parse('2026-11-23T16:14:00Z'));
    assert.equal(Time.parseOffsetTime('2026-11-23T16:14:00Z'), Date.parse('2026-11-23T16:14:00Z'));
  });
  test('refuses a time with no offset, and a value that is not a time', () => {
    assert.ok(Number.isNaN(Time.parseOffsetTime('2026-11-23T11:14:00')));
    assert.ok(Number.isNaN(Time.parseOffsetTime('not a time-05:00')));
  });
  test('refuses loose words before an offset, which Date.parse would read as a date', () => {
    assert.ok(Number.isNaN(Time.parseOffsetTime('hello 2026 9-05:00')));
    assert.ok(Number.isNaN(Time.parseOffsetTime('Dec 25 2026 9:00-05:00')));
    assert.ok(Number.isNaN(Time.parseOffsetTime('Mon Nov 23 2026 11:14:00 GMT-05:00')));
  });
  test('refuses a space in place of the T, so the input takes the form the server prints', () => {
    assert.ok(Number.isNaN(Time.parseOffsetTime('2026-11-23 11:14:00-05:00')));
    assert.ok(Number.isNaN(Time.parseOffsetTime('2026-11-23 16:14:00Z')));
  });
  test('refuses a day or an hour that does not exist, which Date.parse would roll over', () => {
    assert.ok(Number.isNaN(Time.parseOffsetTime('2026-02-30T09:00:00-05:00')));
    assert.ok(Number.isNaN(Time.parseOffsetTime('2026-11-23T24:00:00-05:00')));
    assert.ok(Number.isNaN(Time.parseOffsetTime('2026-02-29T09:00:00Z')));
    assert.ok(Number.isNaN(Time.parseOffsetTime('2026-04-31T09:00:00-05:00')));
  });
});

describe('Time.parseLocalTime', () => {
  const zone = 'America/Toronto';
  test('gives a local clock time the offset of the zone that day, with seconds or not', () => {
    assert.equal(Time.parseLocalTime('2027-04-02T09:00', zone), '2027-04-02T09:00:00-04:00');
    assert.equal(Time.parseLocalTime('2027-01-15T09:00:30', zone), '2027-01-15T09:00:30-05:00');
    assert.equal(Time.parseLocalTime('2027-01-15T09:00', 'Asia/Kolkata'), '2027-01-15T09:00:00+05:30');
  });
  test('takes the offset of each side of the change of March 14, 2027', () => {
    assert.equal(Time.parseLocalTime('2027-03-14T01:59', zone), '2027-03-14T01:59:00-05:00');
    assert.equal(Time.parseLocalTime('2027-03-14T03:00', zone), '2027-03-14T03:00:00-04:00');
  });
  test('refuses a time the clocks skip on March 14, 2027, saying it does not exist that day', () => {
    for (const text of ['2027-03-14T02:00', '2027-03-14T02:30', '2027-03-14T02:59:59']) {
      assert.throws(() => Time.parseLocalTime(text, zone), /does not exist in America\/Toronto.*that day/, text);
    }
  });
  test('takes the earlier of the two times the clocks show twice on November 7, 2027', () => {
    assert.equal(Time.parseLocalTime('2027-11-07T00:59', zone), '2027-11-07T00:59:00-04:00');
    assert.equal(Time.parseLocalTime('2027-11-07T01:00', zone), '2027-11-07T01:00:00-04:00');
    assert.equal(Time.parseLocalTime('2027-11-07T01:30', zone), '2027-11-07T01:30:00-04:00');
    assert.equal(Time.parseLocalTime('2027-11-07T02:00', zone), '2027-11-07T02:00:00-05:00');
  });
  test('passes a time with its offset, or with Z, through as it is', () => {
    for (const text of ['2027-03-14T02:30:00-05:00', '2026-11-23T16:14:00Z', '2026-11-23T11:14:00.5+09:00']) {
      assert.equal(Time.parseLocalTime(text, zone), text);
    }
  });
  test('refuses a space in place of the T, a day that does not exist and a loose form', () => {
    const texts = [
      '2027-04-02 09:00',
      '2027-04-02 09:00:00-04:00',
      '2027-02-29T09:00',
      '2027-04-31T09:00',
      '2027-04-02T24:00',
      '2027-02-30T09:00:00-05:00',
      '2027-04-02T9:00',
      '2027-04-02',
      '2027-04-02T09:00:00.5',
      'April 2 2027 9:00',
      ''
    ];
    for (const text of texts) {
      assert.equal(Time.parseLocalTime(text, zone), undefined, text);
    }
  });
  test('reads a time in the zone of this computer, as the clock of the system shows it', () => {
    const time = Time.parseLocalTime('2027-04-02T09:00', Time.getServerZone()) ?? '';
    const date = new Date(time);
    const minutes = -date.getTimezoneOffset();
    const sign = minutes < 0 ? '-' : '+';
    const hours = String(Math.floor(Math.abs(minutes) / 60)).padStart(2, '0');
    const offset = `${sign}${hours}:${String(Math.abs(minutes) % 60).padStart(2, '0')}`;
    assert.equal(time, `2027-04-02T09:00:00${offset}`);
    assert.equal(date.getHours(), 9);
  });
});

describe('Time.isMark', () => {
  const now = Date.parse('2026-12-04T16:00:00Z');
  const second = now / 1000;
  test('a mark of a channel, or of a thread, with a timestamp in the past is kept', () => {
    assert.equal(Time.isMark('C048PK5TYF4', `${second - 60}.000100`, now, 300), true);
    assert.equal(Time.isMark('C048PK5TYF4:1796403307.001159', `${second - 60}.000100`, now, 300), true);
  });
  test('a timestamp ahead of now by more than the limit is refused, and one inside the limit is kept', () => {
    assert.equal(Time.isMark('C048PK5TYF4', `${second + 301}.000100`, now, 300), false);
    assert.equal(Time.isMark('C048PK5TYF4', `${second + 299}.000100`, now, 300), true);
  });
  test('a key or a timestamp of the wrong shape is refused', () => {
    assert.equal(Time.isMark('c048pk5tyf4', `${second - 60}.000100`, now, 300), false);
    assert.equal(Time.isMark('C048PK5TYF4:thread', `${second - 60}.000100`, now, 300), false);
    assert.equal(Time.isMark('C048PK5TYF4', '1796403307', now, 300), false);
    assert.equal(Time.isMark('C048PK5TYF4', 1796403307.0001, now, 300), false);
    assert.equal(Time.isMark('C048PK5TYF4', undefined, now, 300), false);
  });
});

describe('Time.isNewer', () => {
  test('two Slack times a microsecond apart still compare right', () => {
    assert.equal(Time.isNewer('1796403307.001160', '1796403307.001159'), true);
    assert.equal(Time.isNewer('1796403307.001159', '1796403307.001160'), false);
    assert.equal(Time.isNewer('1796403307.001159', '1796403307.001159'), false);
  });
  test('a later second is newer whatever the fraction', () => {
    assert.equal(Time.isNewer('1796403308.000001', '1796403307.999999'), true);
  });
});

describe('Time.getServerZone', () => {
  test('it gives a zone name that the runtime accepts', () => {
    const zone = Time.getServerZone();
    assert.ok(zone.length > 0);
    assert.doesNotThrow(() => new Intl.DateTimeFormat('en-US', { timeZone: zone }));
  });
});

test('getClockChange gives the day a zone moves its clocks, none for a zone that never does', () => {
  const december = new Date('2026-12-07T20:00:00Z');
  assert.match(Time.getClockChange('America/Toronto', december) ?? '', /^2027-03-1[345]$/);
  assert.equal(Time.getClockChange('UTC', december), undefined);
  for (const hour of ['00:00', '09:00', '21:30', '23:59']) {
    assert.equal(Time.getClockChange('Europe/Bucharest', new Date(`2026-12-07T${hour}:00Z`)), '2027-03-28', hour);
  }
});

test('a zone name the runtime formats is taken, an offset or an unknown name is not', () => {
  for (const name of ['America/Toronto', 'Asia/Kolkata', 'Europe/Kyiv', 'US/Eastern', 'Etc/UTC', 'UTC', 'Etc/GMT+5']) {
    assert.equal(Time.isZone(name), true, name);
  }
  for (const name of ['+05:00', '-0500', 'Mars/Olympus', '', ' UTC']) {
    assert.equal(Time.isZone(name), false, name);
  }
});

test('a time on the clock of the server is the time in its zone, none when invalid', () => {
  const at = '2026-12-03T18:00:00Z';
  assert.equal(Time.toServerLocal(at), Time.toLocal(at, Time.getServerZone()));
  assert.equal(Time.toServerLocal(new Date(at)), Time.toLocal(at, Time.getServerZone()));
  assert.equal(Time.toServerLocal('not a time'), undefined);
});
