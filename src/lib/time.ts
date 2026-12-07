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
 * strings anchored to the active agent's timezone. Renders human-readable
 * display prose for dashboard surfaces. Reports DST status for the active
 * timezone. Stateless static methods, no instance required.
 *
 * @class Time
 */
export class Time {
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
      if (offset(new Date(now.getTime() + day * 86400000)) !== current) {
        for (let hour = (day - 1) * 24 + 1; hour <= day * 24; hour++) {
          const later = new Date(now.getTime() + hour * 3600000);
          if (offset(later) !== current) {
            return Time.toLocal(later, timezone)?.slice(0, 10);
          }
        }
      }
    }
    return undefined;
  }

  /**
   * Returns whether the given timezone is currently in daylight saving time
   *
   * Compares the offset of January 1 against July 1 of the current year.
   * When they differ, the timezone observes DST and the current offset
   * matches one of those two extremes; the larger offset (closer to summer)
   * is DST.
   *
   * @static
   * @param {string} timezone - IANA timezone (e.g., 'America/Toronto')
   * @returns {boolean} True when the timezone currently observes DST
   */
  static isDst(timezone: string): boolean {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'shortOffset' });
    const parseOffset = (date: Date): number => {
      const tz = formatter.formatToParts(date).find(p => p.type === 'timeZoneName')?.value ?? 'GMT';
      const match = tz.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
      if (!match) {
        return 0;
      }
      const sign = match[1] === '+' ? 1 : -1;
      const hours = parseInt(match[2], 10);
      const minutes = match[3] ? parseInt(match[3], 10) : 0;
      return sign * (hours * 60 + minutes);
    };
    const jan = parseOffset(new Date(now.getFullYear(), 0, 1));
    const jul = parseOffset(new Date(now.getFullYear(), 6, 1));
    if (jan === jul) {
      return false;
    }
    const current = parseOffset(now);
    return current === Math.max(jan, jul);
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
    return /^[A-Z0-9]+(:\d+\.\d+)?$/.test(key) && typeof ts === 'string' && /^\d+\.\d+$/.test(ts) && Number(ts) <= now / 1000 + aheadSeconds;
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
   * Renders a UTC timestamp as human-readable prose in the active agent's timezone
   *
   * Used for session metadata that appears in dashboard UIs and default
   * descriptions, e.g. "Saturday, May 9, 2026, 8:31 PM EDT".
   *
   * @static
   * @param {Date | string | null | undefined} utc - UTC timestamp
   * @param {string} timezone - IANA timezone (e.g., 'America/Toronto')
   * @returns {string | null} Human-readable display string, or null when input is null
   */
  static toDisplay(utc: Date | string | null | undefined, timezone: string): string | null {
    if (utc === null || utc === undefined) {
      return null;
    }
    const date = typeof utc === 'string' ? new Date(utc) : utc;
    if (Number.isNaN(date.getTime())) {
      return null;
    }
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      timeZoneName: 'short'
    });
    const parts = formatter.formatToParts(date);
    const get = (type: string): string => parts.find(p => p.type === type)?.value ?? '';
    return `${get('weekday')}, ${get('month')} ${get('day')}, ${get('year')}, ${get('hour')}:${get('minute')} ${get('dayPeriod')} ${get('timeZoneName')}`;
  }

  /**
   * Converts a UTC timestamp to ISO 8601 with the active agent's timezone offset
   *
   * Database columns are stored as UTC (`timestamptz`). Wire format is always
   * local-with-offset for the active agent's timezone, so consumers see
   * times anchored to where the active conversation happens. UTC remains
   * implicit through the offset suffix (`-04:00`, `+09:00`, `+05:30`).
   *
   * @static
   * @param {Date | string | null | undefined} utc - UTC timestamp (Date object, ISO string, or null)
   * @param {string} timezone - IANA timezone (e.g., 'America/Toronto')
   * @returns {string | null} ISO 8601 string with timezone offset, or null when input is null
   */
  static toLocal(utc: Date | string | null | undefined, timezone: string): string | null {
    if (utc === null || utc === undefined) {
      return null;
    }
    const date = typeof utc === 'string' ? new Date(utc) : utc;
    if (Number.isNaN(date.getTime())) {
      return null;
    }
    const formatter = new Intl.DateTimeFormat('en-CA', {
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
    const parts = formatter.formatToParts(date);
    const get = (type: string): string => parts.find(p => p.type === type)?.value ?? '';
    const offset = get('timeZoneName').replace('GMT', '') || '+00:00';
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}${offset}`;
  }
}
