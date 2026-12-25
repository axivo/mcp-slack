/**
 * Time conversion helpers
 *
 * @module lib/time
 * @author AXIVO
 * @license BSD-3-Clause
 */

/**
 * Time conversion helpers
 *
 * Converts UTC timestamps stored in the database to local-with-offset
 * strings in a given timezone, and checks and compares the timestamps of
 * Slack. Stateless static methods, no instance required.
 *
 * @class Time
 */
export class Time {
  private static readonly dayMs = 86400000;
  /**
   * One formatter for each time zone, since building one costs far more than
   * using it
   */
  private static readonly formatters = new Map<string, Intl.DateTimeFormat>();
  private static readonly hourMs = 3600000;
  private static readonly localTimePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
  private static readonly markPattern = /^[A-Z0-9]+(:\d+\.\d+)?$/;
  private static readonly minuteMs = 60000;
  private static readonly offsetTimePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
  private static readonly partsPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/;
  private static readonly tsPattern = /^\d+\.\d+$/;
  private static readonly zoneOffsetPattern = /([+-])(\d{2}):(\d{2})$/;
  private static readonly zonePattern = /^[A-Za-z][A-Za-z0-9_+\-/]*$/;

  /**
   * Gets the offset of a zone at one moment
   *
   * @private
   * @static
   * @param {number} instant - Milliseconds since the epoch
   * @param {string} timezone - IANA timezone (e.g., 'America/Toronto')
   * @returns {number} Milliseconds the clock of the zone is ahead of UTC, negative west of it
   */
  private static getOffset(instant: number, timezone: string): number {
    const match = Time.zoneOffsetPattern.exec(Time.toLocal(new Date(instant), timezone) ?? '');
    if (!match) {
      return Number.NaN;
    }
    const sign = match[1] === '-' ? -1 : 1;
    return sign * (Number(match[2]) * Time.hourMs + Number(match[3]) * Time.minuteMs);
  }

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
   * @param {string} text - Time in the shape of `offsetTimePattern` or `localTimePattern`
   * @returns {boolean} True when every part is a real one
   */
  private static isRealTime(text: string): boolean {
    const match = Time.partsPattern.exec(text);
    if (!match) {
      return false;
    }
    const parts = [...match.slice(1, 6), match[6] ?? '0'].map(Number);
    const [year, month, day, hour, minute, second] = parts;
    const made = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    const back = [
      made.getUTCFullYear(),
      made.getUTCMonth() + 1,
      made.getUTCDate(),
      made.getUTCHours(),
      made.getUTCMinutes(),
      made.getUTCSeconds()
    ];
    return parts.every((part, index) => part === back[index]);
  }

  /**
   * Gets the first day on which a zone has another offset than now
   *
   * Days are stepped to find the change, then the hours of that day, so the
   * answer does not depend on the hour of `now`.
   *
   * @static
   * @param {string} timezone - IANA timezone (e.g., 'America/Toronto')
   * @param {Date} now - Day to count from
   * @returns {string | undefined} That day as `YYYY-MM-DD`, `undefined` for a zone whose clocks do not change within a year
   */
  static getClockChange(timezone: string, now: Date): string | undefined {
    const offset = (date: Date): string | undefined => Time.toLocal(date, timezone)?.slice(-6);
    const current = offset(now);
    for (let day = 1; day <= 366; day++) {
      if (offset(new Date(now.getTime() + day * Time.dayMs)) === current) {
        continue;
      }
      for (let hour = (day - 1) * 24 + 1; hour <= day * 24; hour++) {
        const later = new Date(now.getTime() + hour * Time.hourMs);
        if (offset(later) !== current) {
          return Time.toLocal(later, timezone)?.slice(0, 10);
        }
      }
    }
    return undefined;
  }

  /**
   * Gives the time zone of the computer where the server runs
   *
   * The one place it is read, so a question about a container, where it is
   * UTC, has one answer. Callers read it once at their edge and pass it to the
   * helpers that write a time, which never look for it themselves.
   *
   * @static
   * @returns {string} Zone name, like `America/Toronto`
   */
  static getServerZone(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  /**
   * Tells whether a read mark can be kept
   *
   * A timestamp ahead of now would, once it is the mark of a thread, make
   * every real post after it count as read, and a mark only moves forward,
   * so nothing would move it back. The clock and the limit are inputs, so a
   * test can set both.
   *
   * @static
   * @param {string} key - `channel` or `channel:thread_ts`
   * @param {unknown} ts - Timestamp of the mark
   * @param {number} now - The time now, in milliseconds
   * @param {number} aheadSeconds - How far ahead of now a mark may be, in seconds
   * @returns {boolean} True for a mark of the right shape, not ahead of now by more than `aheadSeconds`
   */
  static isMark(key: string, ts: unknown, now: number, aheadSeconds: number): ts is string {
    const shaped = Time.markPattern.test(key) && typeof ts === 'string' && Time.tsPattern.test(ts);
    return shaped && Number(ts) <= now / 1000 + aheadSeconds;
  }

  /**
   * Compares two message timestamps
   *
   * @static
   * @param {string} left - Message timestamp
   * @param {string} right - Message timestamp
   * @returns {boolean} True when `left` is newer
   */
  static isNewer(left: string, right: string): boolean {
    return Number(left) > Number(right);
  }

  /**
   * Tells whether a value is a time zone name the runtime can format
   *
   * The list of `Intl.supportedValuesOf('timeZone')` holds only the canonical
   * names of ICU, which lag behind IANA, so it refuses `Asia/Kolkata`,
   * `Europe/Kyiv` and `UTC` while the runtime and Postgres take them. A
   * name is asked of the runtime itself. An offset like `+05:00` is no name,
   * and Postgres reads one with its sign reversed, so it is refused.
   *
   * @static
   * @param {string} name - Time zone name, like `America/Toronto`
   * @returns {boolean} True when the runtime formats a time in it
   */
  static isZone(name: string): boolean {
    if (!Time.zonePattern.test(name)) {
      return false;
    }
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: name });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Gives a local clock time with the offset of a zone
   *
   * An agent writes the time it means, like `2027-04-02T09:00`, and never
   * works out an offset. The clock time is tried with the offset of the zone
   * a day before and a day after, which holds both sides of a change, and an
   * instant counts when the zone shows that same clock time. A time the
   * clocks skip when they move forward has none and is refused. A time they
   * show twice when they move back takes the earlier instant, as the
   * `compatible` rule of Temporal does. A text that already carries its
   * offset passes through the strict check of `parseOffsetTime()` unchanged.
   *
   * @static
   * @param {string} text - `YYYY-MM-DDTHH:MM`, with `:SS` or not, or a time with its offset
   * @param {string} timezone - IANA timezone (e.g., 'America/Toronto')
   * @returns {string | undefined} ISO 8601 string with the offset of the zone, `undefined` for a text that is not a time
   * @throws {TypeError} When the clock time does not exist in the zone that day
   */
  static parseLocalTime(text: string, timezone: string): string | undefined {
    if (Time.offsetTimePattern.test(text)) {
      return Number.isNaN(Time.parseOffsetTime(text)) ? undefined : text;
    }
    if (!Time.localTimePattern.test(text) || !Time.isRealTime(text)) {
      return undefined;
    }
    const clock = text.length === 16 ? `${text}:00` : text;
    const wall = Date.parse(`${clock}Z`);
    const offsets = [wall - Time.dayMs, wall + Time.dayMs].map((around) => Time.getOffset(around, timezone));
    const instants = offsets
      .map((offset) => wall - offset)
      .filter((instant) => Time.toLocal(new Date(instant), timezone)?.slice(0, 19) === clock)
      .sort((left, right) => left - right);
    if (instants.length === 0) {
      throw new TypeError(`'${text}' does not exist in ${timezone}, the clocks skip it that day`);
    }
    return Time.toLocal(new Date(instants[0]), timezone) ?? undefined;
  }

  /**
   * Reads a time that carries its offset, like `-05:00` or `Z`
   *
   * A time with no offset is refused, so the caller says which clock it means
   * and the server never guesses a zone. The whole text has the shape of
   * `2026-12-05T05:00:00-05:00` and every part of it is real, since
   * `Date.parse` is lenient and reads loose words before an offset as a date.
   * The `T` is required, the form the server prints, so a space in its place
   * is refused, though RFC 3339 allows it.
   *
   * @static
   * @param {string} value - ISO 8601 time with its offset
   * @returns {number} Milliseconds since the epoch, `NaN` for any other text
   */
  static parseOffsetTime(value: string): number {
    const shaped = Time.offsetTimePattern.test(value);
    return shaped && Time.isRealTime(value) ? Date.parse(value) : Number.NaN;
  }

  /**
   * Converts a UTC timestamp to ISO 8601 with the active agent's zone offset
   *
   * Database columns are stored as UTC (`timestamptz`). Wire format is always
   * local-with-offset for the active agent's timezone, so consumers see
   * times anchored to where the active conversation happens. UTC remains
   * implicit through the offset suffix (`-04:00`, `+09:00`, `+05:30`).
   *
   * @static
   * @param {Date | string | null | undefined} utc - UTC timestamp (Date object, ISO string, or null)
   * @param {string} timezone - IANA timezone (e.g., 'America/Toronto')
   * @returns {string | null} ISO 8601 string with timezone offset, or null when input is null or not a valid date
   */
  static toLocal(utc: Date | string | null | undefined, timezone: string): string | null {
    if (utc === null || utc === undefined) {
      return null;
    }
    const date = typeof utc === 'string' ? new Date(utc) : utc;
    if (Number.isNaN(date.getTime())) {
      return null;
    }
    let formatter = Time.formatters.get(timezone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
        timeZoneName: 'longOffset'
      });
      Time.formatters.set(timezone, formatter);
    }
    const parts = formatter.formatToParts(date);
    const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
    const offset = get('timeZoneName').replace('GMT', '') || '+00:00';
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}${offset}`;
  }

  /**
   * Converts a UTC timestamp to ISO 8601 on the clock of this computer
   *
   * The same as `toLocal()` in the zone of the server, for the times the
   * server writes about itself: a push line, a due chime, its own now.
   *
   * @static
   * @param {Date | string} utc - UTC timestamp (Date object or ISO string)
   * @returns {string | undefined} ISO 8601 string with the offset of the server, `undefined` when the time is invalid
   */
  static toServerLocal(utc: Date | string): string | undefined {
    return Time.toLocal(utc, Time.getServerZone()) ?? undefined;
  }
}
