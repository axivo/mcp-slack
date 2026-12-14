/**
 * Calendar helpers
 *
 * @module lib/calendar
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { Message } from './message.js';
import { Time } from './time.js';

/**
 * An event that was checked and is ready to be stored
 */
export type CalendarEvent = {
  at: string;
  every?: number;
  note: string;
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
  note?: string;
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
  hostname?: string;
  id: string;
  mine?: true;
  note: string;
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
  every?: number | null;
  hostname?: string;
  id: string;
  note: string;
  turn: boolean;
  unit?: string | null;
  zone: string;
};

/**
 * One unit a repeat counts in
 */
export type CalendarUnit = 'day' | 'hour' | 'minute' | 'week';

/**
 * What an event is, and how it reaches an agent
 *
 * An event is for the agent that sets it: to reach another agent, whisper.
 * The time is one finished moment with its offset, since an agent whose turn
 * starts on a reminder sets its next turn from it and should never read a
 * cron. A repeat is plain, a number of minutes, hours, days or weeks, and a
 * day or a week counts in the clock of a zone, so 9:00 stays 9:00 when the
 * hour changes. The note is the words of an agent, cleaned as a whisper is.
 * This class holds what has no database in it.
 *
 * @class Calendar
 */
export class Calendar {
  private static readonly atPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
  private static readonly units: CalendarUnit[] = ['day', 'hour', 'minute', 'week'];
  static readonly lateMs = 60000;
  static readonly maxEvents = 50;
  static readonly maxEvery = 10000;

  /**
   * Says whether the day and the time of a text exist
   *
   * The pattern fixes the shape and `Date.parse` is lenient, so `2026-02-31`
   * reads as March 3 and `T24:00:00` as the next day. A text is real when
   * its year, month, day, hour, minute and second come back the same from a
   * date made of them.
   *
   * @private
   * @static
   * @param {string} text - Time with its offset, in the shape of `atPattern`
   * @returns {boolean} True when every part is a real one
   */
  private static isRealTime(text: string): boolean {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(text);
    if (!match) {
      return false;
    }
    const parts = [...match.slice(1, 6), match[6] ?? '0'].map(Number);
    const [year, month, day, hour, minute, second] = parts;
    const made = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    const back = [made.getUTCFullYear(), made.getUTCMonth() + 1, made.getUTCDate(), made.getUTCHours(), made.getUTCMinutes(), made.getUTCSeconds()];
    return parts.every((part, index) => part === back[index]);
  }

  /**
   * Builds the body of a chime, the words the agent wrote
   *
   * A chime arrives in the frame of a message from another session, and the
   * host tells a reader that such a message is not from its collaborator. The
   * note is the agent's own, so the body starts with one line that says so,
   * and how late it is when it rang a minute or more before the agent could
   * read it, so it is not read as now.
   *
   * @static
   * @param {string} note - The note of the event
   * @param {number} [lateMs] - How long ago it was due, in milliseconds
   * @param {number} [rings] - Times the event rang before the agent could read it
   * @returns {string} Text to show the agent
   */
  static getBody(note: string, lateMs = 0, rings = 1): string {
    const late = lateMs >= Calendar.lateMs ? `, due ${Message.getAge(lateMs)}` : '';
    const times = rings > 1 ? `, rang ${rings} times` : '';
    return `Your own note${late}${times}.\n\n${Message.clean(note).trim()}`;
  }

  /**
   * Checks what an agent asks to set
   *
   * @static
   * @param {CalendarInput} input - What the agent passed
   * @param {string} zone - Zone to use when a day or a week has none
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
    const text = typeof input.at === 'string' ? input.at : '';
    const at = Calendar.atPattern.test(text) && Calendar.isRealTime(text) ? Date.parse(text) : NaN;
    if (Number.isNaN(at)) {
      throw new TypeError('Pass `at` as a time with its offset, like `2026-12-05T05:00:00-05:00`, from `TZ=<zone> date`');
    }
    if (at < now - Calendar.lateMs) {
      throw new TypeError('Pass an `at` that is not past, an event rings at the first whole minute at or after its time');
    }
    if ((input.every === undefined) !== (input.unit === undefined)) {
      throw new TypeError('Pass `every` and `unit` together, like 10 and `minute`, or neither for an event that rings once');
    }
    if (input.every !== undefined && (!Number.isInteger(input.every) || input.every < 1 || input.every > Calendar.maxEvery)) {
      throw new TypeError(`Pass \`every\` as a whole number from 1 to ${Calendar.maxEvery}`);
    }
    if (input.unit !== undefined && !Calendar.units.includes(input.unit)) {
      throw new TypeError(`Pass \`unit\` as one of ${Calendar.units.map((unit) => `\`${unit}\``).join(', ')}`);
    }
    const named = input.zone ?? zone;
    if (!Time.isZone(named)) {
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
   * @param {number | null | undefined} every - Number of units, none for an event that rings once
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
      ...(row.hostname ? { hostname: row.hostname } : {}),
      id: row.id,
      ...(row.agent === mine ? { mine: true as const } : {}),
      note: whole || row.note.length <= listChars ? row.note : `${row.note.slice(0, listChars)}...`,
      repeat: Calendar.getRepeat(row.every, row.unit),
      ...(row.turn ? { turn: true as const } : {}),
      zone: row.zone
    }));
  }
}
