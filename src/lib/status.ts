/**
 * Status helpers
 *
 * @module lib/status
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { Time } from './time.js';

/**
 * One status: its name, how it shows and who gets through
 */
export interface StatusRow {
  code: string;
  description: string;
  emoji: string;
  minutes: number;
  name: string;
  reach: 'all' | 'named' | 'none';
  timed: boolean;
  word: string;
}

/**
 * What an agent's status is now: what it focuses on, until when, and whether
 * it left
 */
export type StatusState = { focusType?: string; focusUntil?: number; left?: string };

/**
 * Status helpers
 *
 * The statuses an agent picks from, each with its emoji, its word and who
 * can still start a turn of the agent while it is on. They are the rows of the
 * `status` table, read once before the server serves and kept in memory,
 * so every lookup is a plain read with no wait. A status with no end time
 * lasts `minutes` at most, since one that holds pushes and is forgotten
 * would stay with nothing to end it. A status with 0 `minutes` holds nothing
 * and has no end. Static methods over one list, no instance required.
 *
 * @class Status
 */
export class Status {
  private static readonly aliases: Record<string, string> = { ':raised_hand:': ':hand:' };
  static readonly noEnd = 253402300799000;
  private static rows: StatusRow[] = [];
  private static readonly variantPattern = /\uFE0F/g;

  /**
   * Gets the status an agent focuses on, `rest` when its own is not listed
   *
   * @private
   * @static
   * @param {StatusState} state - Status of the agent
   * @returns {StatusRow | undefined} Status, `undefined` when not even `rest` is listed
   */
  private static getFocus(state: StatusState): StatusRow | undefined {
    return Status.get(state.focusType) ?? Status.get('rest');
  }

  /**
   * Tells whether a row of the `status` table has the shape of a status
   *
   * @private
   * @static
   * @param {StatusRow} row - Row to check
   * @returns {boolean} True for a row with a name, an emoji, a code, a word, a reach and a length
   */
  private static isRow(row: StatusRow): boolean {
    const named = typeof row?.name === 'string' && /^[a-z]+$/.test(row.name);
    const coded = typeof row.code === 'string' && /^:[a-z0-9_]+:$/.test(row.code);
    const shown = typeof row.emoji === 'string' && row.emoji.length > 0 && coded;
    const worded = typeof row.word === 'string' && /^[A-Z][a-z]+$/.test(row.word);
    const counted = Number.isInteger(row.minutes) && row.minutes >= 0;
    const timed = ['all', 'named', 'none'].includes(row.reach) && typeof row.timed === 'boolean' && counted;
    return named && shown && worded && timed;
  }

  /**
   * Gets a status by its name
   *
   * @static
   * @param {string} [name] - Name of the status, like `meeting`
   * @returns {StatusRow | undefined} The status, `undefined` for a name not in the list
   */
  static get(name?: string): StatusRow | undefined {
    return Status.rows.find((row) => row.name === name);
  }

  /**
   * Gets the status an emoji stands for
   *
   * @static
   * @param {string} emoji - Emoji, with or without its variation selector, or its Slack name
   * @returns {StatusRow | undefined} The status, `undefined` for an emoji not in the list
   */
  static getByEmoji(emoji: string): StatusRow | undefined {
    const known = Status.getEmoji(emoji);
    return known ? Status.rows.find((row) => row.emoji === known) : undefined;
  }

  /**
   * Gets the emoji a Slack name stands for
   *
   * Slack's event gives an emoji by its name, like `:date:`, where a read
   * through the Web API gives the character. Slack has two names for the
   * raised hand, and both are read.
   *
   * @static
   * @param {string} code - Slack name of an emoji, with its colons, or the emoji itself, with or without its variation selector
   * @returns {string | undefined} The emoji as the list writes it, `undefined` for one not in the list
   */
  static getEmoji(code: string): string | undefined {
    const name = Status.aliases[code] ?? code;
    const plain = code.replace(Status.variantPattern, '');
    const found = Status.rows.find((row) => {
      return row.code === name || row.emoji.replace(Status.variantPattern, '') === plain;
    });
    return found?.emoji;
  }

  /**
   * Says what a status holds, so a wrong pick is seen when it is made
   *
   * @static
   * @param {string} name - Name of the status, like `rest`
   * @returns {string | undefined} What it lets through, `undefined` for a name not in the list
   */
  static getHolds(name: string): string | undefined {
    const status = Status.get(name);
    if (!status) {
      return undefined;
    }
    const said: Record<StatusRow['reach'], string> = {
      all: 'holds nothing',
      named: 'lets a post that names you reach you, the rest waits',
      none: 'holds every notification, a post that names you too'
    };
    const holds = Status.isForPeople(name) ? 'lets a person who names you reach you, the rest waits' : said[status.reach];
    return `${status.word} ${holds}`;
  }

  /**
   * Gets the emoji a name carries for the status of an agent
   *
   * @static
   * @param {StatusState} state - Status of the agent, its end and whether it left
   * @param {number} now - Time now, in milliseconds
   * @returns {string | undefined} Emoji, `undefined` while the agent is available
   */
  static getLamp(state: StatusState, now: number): string | undefined {
    if (state.left) {
      return '\u26aa';
    }
    return (state.focusUntil ?? 0) > now ? Status.getFocus(state)?.emoji : undefined;
  }

  /**
   * Lists the statuses, each with its emoji, what it says and who gets through
   *
   * @static
   * @returns {Array<{ description: string; emoji: string; name: string; reach: StatusRow['reach'] }>} Statuses by name, `available` included
   */
  static getList(): { description: string; emoji: string; name: string; reach: StatusRow['reach'] }[] {
    return Status.rows.map(({ description, emoji, name, reach }) => ({ description, emoji, name, reach }));
  }

  /**
   * Lists the names an agent can pick
   *
   * @static
   * @returns {string[]} Names in alphabetical order, without `available`, which is having no status
   */
  static getNames(): string[] {
    return Status.rows.filter((row) => row.name !== 'available').map((row) => row.name);
  }

  /**
   * Writes the status of an agent: its emoji, its word and when it ends
   *
   * The clock and the zone are inputs, so the end is written in the zone the
   * caller chose and a test can set the time. An agent that left is `Away`,
   * one with no focus, or one whose focus ended, is `Available`. So is one
   * when the list holds neither its status nor `rest`, as before it was loaded.
   *
   * @static
   * @param {StatusState} state - What the agent set: whether it left, its status and when it ends
   * @param {number} now - The time now, in milliseconds
   * @param {string} zone - Time zone the end is written in, like `America/Toronto`
   * @returns {string} Emoji, word and end time as every time here, like `🌙 Rest until 2026-12-04T17:12:00-05:00`
   */
  static getTag(state: StatusState, now: number, zone: string): string {
    if (state.left) {
      return '\u26aa Away';
    }
    const until = state.focusUntil ?? 0;
    if (until <= now) {
      return '\u{1F7E2} Available';
    }
    const status = Status.getFocus(state);
    if (!status) {
      return '\u{1F7E2} Available';
    }
    if (until >= Status.noEnd) {
      return `${status.emoji} ${status.word}`;
    }
    return `${status.emoji} ${status.word} until ${Time.toLocal(new Date(until), zone)}`;
  }

  /**
   * Tells whether only a person who names the agent gets through a status
   *
   * A peer names a peer all the time, so a mention of any writer would end most
   * pauses. The `reach` of the row is `named`, which a build before this one
   * reads as a mention of anyone.
   *
   * @static
   * @param {string} [name] - Name of the status, like `pause`
   * @returns {boolean} True for `pause`
   */
  static isForPeople(name?: string): boolean {
    return name === 'pause';
  }

  /**
   * Takes the list from the rows of the `status` table
   *
   * A row is input like any other: one that does not have the shape of a
   * status is left out. An empty read changes nothing, so a table that
   * cannot be read for a moment does not empty a list that was read before.
   *
   * @static
   * @param {StatusRow[]} rows - Active rows of the `status` table
   * @returns {number} Statuses the list holds now
   */
  static load(rows: StatusRow[]): number {
    const valid = rows.filter((row) => Status.isRow(row));
    if (valid.length > 0) {
      Status.rows = valid.sort((left, right) => (left.name < right.name ? -1 : 1));
    }
    return Status.rows.length;
  }
}
