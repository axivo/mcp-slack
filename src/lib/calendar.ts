/**
 * Calendar helpers
 *
 * @module lib/calendar
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { homedir } from 'node:os';
import { isAbsolute, parse, resolve } from 'node:path';
import { Message } from './message.js';
import { Time } from './time.js';

/**
 * An event that was checked and is ready to be stored
 */
export type CalendarEvent = {
  at: string;
  every?: number;
  gap?: number;
  note: string;
  on?: string;
  statusRing?: boolean;
  turn: boolean;
  unit?: CalendarUnit;
  zone: string;
};

/**
 * What an agent asks to set, as the tool takes it
 */
export type CalendarInput = {
  at?: string;
  every?: number;
  gap?: number;
  note?: string;
  on?: string;
  turn?: boolean;
  unit?: CalendarUnit;
  zone?: string;
};

/**
 * An event as the tools answer it
 */
export type CalendarShape = {
  agent: string;
  at: string;
  chimeAt?: string;
  gap?: number;
  hostname?: string;
  id: string;
  mine?: true;
  notWatched?: string;
  note: string;
  on?: string;
  repeat: string;
  turn?: true;
  zone: string;
};

/**
 * A row of the calendar, as the database holds it
 */
export type CalendarShapeRow = {
  agent: string;
  at: string;
  chimeAt?: string;
  every?: number | null;
  gap?: number | null;
  hostname?: string;
  id: string;
  notWatched?: string;
  note: string;
  on?: string | null;
  turn: boolean;
  unit?: string | null;
  zone: string;
};

/**
 * One unit a repeat counts in
 */
export type CalendarUnit = 'day' | 'hour' | 'minute' | 'week';

/**
 * What a chime says before its note
 */
export type ChimeHead = {
  at?: string;
  quo?: string;
};

/**
 * What an event is, and how it reaches an agent
 *
 * An event is for the agent that sets it: to reach another agent, whisper.
 * The time is one finished moment, written as a local clock time in the
 * zone of the event or with its offset, since an agent whose turn starts on
 * a scheduled task sets its next turn from it and should never read a cron. A
 * repeat is plain, a number of minutes, hours, days or weeks, and a day or a
 * week counts in the clock of a zone, so 9:00 stays 9:00 when the hour
 * changes. The note is the words of an agent, cleaned as a whisper is.
 * This class holds what has no database in it.
 *
 * @class Calendar
 */
export class Calendar {
  private static readonly controlPattern = /[\u0000-\u001f]/;
  private static readonly units: CalendarUnit[] = ['day', 'hour', 'minute', 'week'];
  static readonly lateMs = 60000;
  static readonly maxEvents = 50;
  static readonly maxEvery = 10000;
  static readonly maxGap = 86400000;
  static readonly maxPath = 500;
  static readonly maxWatches = 5;
  static readonly minGap = 10000;

  /**
   * Checks an event that waits for a file or a folder to change
   *
   * It has a path and no time: the server of the agent sends its chime when the
   * path changes, and the database holds its time at infinity, so the job
   * of the minute never picks it. A path is a whole one, since the server
   * starts in `/` on a host and a relative path would watch another place.
   *
   * @private
   * @static
   * @param {CalendarInput} input - What the agent passed
   * @param {string} note - The note, already checked
   * @param {string} zone - Zone of the server
   * @returns {CalendarEvent} The event, with its time at infinity
   * @throws {TypeError} When a time or a repeat comes with the path, or the path is not a whole one
   */
  private static getWatch(input: CalendarInput, note: string, zone: string): CalendarEvent {
    if (input.at !== undefined || input.every !== undefined || input.unit !== undefined) {
      throw new TypeError('Pass `on` alone, a path chimes when it changes, with no `at`, `every` or `unit`');
    }
    const given = typeof input.on === 'string' ? input.on.trim() : '';
    const whole = given.length > 0 && given.length <= Calendar.maxPath && isAbsolute(given);
    if (!whole || Calendar.controlPattern.test(given)) {
      throw new TypeError(`Pass \`on\` as a whole path, like \`/Users/you/notes.md\`, ${Calendar.maxPath} characters at most`);
    }
    const on = resolve(given);
    if (on === parse(on).root || on === homedir()) {
      throw new TypeError('Pass `on` as a file or a folder below the root and the home folder, they hold too much');
    }
    const gap = input.gap;
    if (gap !== undefined && (!Number.isInteger(gap) || gap < Calendar.minGap || gap > Calendar.maxGap)) {
      throw new TypeError(`Pass \`gap\` as milliseconds from ${Calendar.minGap} to ${Calendar.maxGap}, like \`60000\``);
    }
    const kept = gap === undefined ? {} : { gap };
    return { at: 'infinity', ...kept, note, on, turn: input.turn === true, zone: input.zone ?? zone };
  }

  /**
   * Builds the body of a chime, the words the agent wrote
   *
   * A chime arrives in the frame of a message from another session, and the
   * host tells a reader that such a message is not from its collaborator. The
   * note is the agent's own, so it comes after `Self-Note:`, in one line with
   * its parts split by `○`, as a push has them: the time it is read, the status
   * that ended when there is one, how late it is when it chimed a minute or
   * more before the agent could read it, and how many times it chimed. What the
   * watcher saw follows on lines of their own.
   *
   * @static
   * @param {string} note - The note of the event
   * @param {number} [lateMs] - How long ago it was due, in milliseconds
   * @param {number} [rings] - Times the event chimed before the agent could read it
   * @param {string[]} [changes] - What the watcher saw, each as the system gave it, like `change a.md`
   * @param {ChimeHead} [head] - The time of the line, and the word of the status a timed status replaced
   * @returns {string} Text to show the agent
   */
  static getBody(note: string, lateMs = 0, rings = 1, changes: string[] = [], head: ChimeHead = {}): string {
    const seen = changes.map((change) => Message.clean(change).trim()).filter((change) => change.length > 0);
    const lines = seen.map((change) => `\n${change}`).join('');
    const parts = [
      ...(head.quo ? [`Previous Status: ${head.quo}`] : []),
      ...(lateMs >= Calendar.lateMs ? [`Due ${Message.getAge(lateMs)}`] : []),
      ...(rings > 1 ? [`Chimed ${rings} times`] : []),
      `Self-Note: ${Message.clean(note).trim()}`
    ];
    return `${head.at ? `${head.at} ` : ''}${parts.join(' ○ ')}${lines}`;
  }

  /**
   * Checks what an agent asks to set
   *
   * @static
   * @param {CalendarInput} input - What the agent passed
   * @param {string} zone - Zone of a local `at` and of a day or a week, when the input names none
   * @param {number} [now] - The time now, in milliseconds
   * @returns {CalendarEvent} The event, with the time as an ISO instant
   * @throws {TypeError} When a field is missing or is not what its name says
   */
  static getEvent(input: CalendarInput, zone: string, now = Date.now()): CalendarEvent {
    const note = typeof input.note === 'string' ? Message.clean(input.note).trim() : '';
    if (note.length === 0) {
      throw new TypeError('Pass the `note` of the event, what it is for');
    }
    if (note.length > Message.maxChars) {
      throw new TypeError(`A note is ${Message.maxChars} characters at most, this one has ${note.length}`);
    }
    if (input.on !== undefined) {
      return Calendar.getWatch(input, note, zone);
    }
    const text = typeof input.at === 'string' ? input.at : '';
    const named = input.zone ?? zone;
    const known = Time.isZone(named);
    const at = Time.parseOffsetTime((known ? Time.parseLocalTime(text, named) : text) ?? '');
    if (Number.isNaN(at) && !known) {
      throw new TypeError('Pass `zone` as a time zone name, like `America/Toronto`');
    }
    if (Number.isNaN(at)) {
      throw new TypeError('Pass `at` as a local time like `2027-04-02T09:00`, or with its offset');
    }
    if (at < now - Calendar.lateMs) {
      throw new TypeError(
        'Pass an `at` that is not past, an event chimes at the first whole minute at or after its time'
      );
    }
    if ((input.every === undefined) !== (input.unit === undefined)) {
      throw new TypeError(
        'Pass `every` and `unit` together, like 10 and `minute`, or neither for an event that chimes once'
      );
    }
    const every = input.every;
    if (every !== undefined && (!Number.isInteger(every) || every < 1 || every > Calendar.maxEvery)) {
      throw new TypeError(`Pass \`every\` as a whole number from 1 to ${Calendar.maxEvery}`);
    }
    if (input.unit !== undefined && !Calendar.units.includes(input.unit)) {
      throw new TypeError(`Pass \`unit\` as one of ${Calendar.units.map((unit) => `\`${unit}\``).join(', ')}`);
    }
    if (!known) {
      throw new TypeError('Pass `zone` as a time zone name, like `America/Toronto`');
    }
    return {
      at: new Date(at).toISOString(),
      ...(input.every === undefined || input.unit === undefined ? {} : { every: input.every, unit: input.unit }),
      note,
      turn: input.turn === true,
      zone: named
    };
  }

  /**
   * Says how an event repeats, in words
   *
   * @static
   * @param {number | null | undefined} every - Number of units, none for an event that chimes once
   * @param {string | null | undefined} unit - Unit of the repeat
   * @returns {string} Like `every 10 minutes`, `every day`, `once`
   */
  static getRepeat(every?: number | null, unit?: string | null): string {
    if (!every || !unit) {
      return 'once';
    }
    return every === 1 ? `every ${unit}` : `every ${every} ${unit}s`;
  }

  /**
   * Shapes the rows of the calendar for an answer
   *
   * An event the caller set carries `mine`. A note longer than `listChars` is
   * cut with `...` unless the caller asked for it whole.
   *
   * @static
   * @param {CalendarShapeRow[]} rows - Rows read
   * @param {string} mine - First 8 characters of the session UUID of the caller
   * @param {boolean} whole - True to keep each note whole, false to cut it
   * @param {number} listChars - Characters of a note kept when it is cut
   * @returns {CalendarShape[]} Events as the tools answer them
   */
  static getShape(rows: CalendarShapeRow[], mine: string, whole: boolean, listChars: number): CalendarShape[] {
    return rows.map((row) => ({
      agent: row.agent,
      at: row.at,
      ...(row.chimeAt ? { chimeAt: row.chimeAt } : {}),
      ...(row.gap ? { gap: row.gap } : {}),
      ...(row.hostname ? { hostname: row.hostname } : {}),
      id: row.id,
      ...(row.agent === mine ? { mine: true as const } : {}),
      ...(row.notWatched ? { notWatched: row.notWatched } : {}),
      note: whole || row.note.length <= listChars ? row.note : `${Message.cut(row.note, listChars)}...`,
      ...(row.on ? { on: row.on } : {}),
      repeat: row.on ? 'on change' : Calendar.getRepeat(row.every, row.unit),
      ...(row.turn ? { turn: true as const } : {}),
      zone: row.zone
    }));
  }
}
