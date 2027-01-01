/**
 * What each mark of the habits told an agent, and what changed between two
 *
 * @module lib/habits
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { createHash } from 'node:crypto';

/**
 * What changed between two marks
 *
 * `tools` has the lines added and removed of each tool, `first` for the first
 * steps, and `other` names the parts of the habits that are not a list of
 * lines, like the scheduled task or the identity texts, whose text is not kept
 * line by line.
 */
export type HabitsChanges = {
  other: string[];
  tools: Record<string, { added: string[]; removed: string[] }>;
};

/**
 * What a mark told an agent, kept to compare it with a later one
 */
export type HabitsSnapshot = {
  hashes: Record<string, string>;
  usage: Record<string, string[]>;
};

/**
 * What the habits of a workspace told an agent, mark by mark
 *
 * The mark is a hash of everything an agent is told. This keeps what it was
 * made of, the `usage` lines of each tool in full and a short hash of every
 * other part, so an agent who renews with an old mark can be told what
 * changed, a few lines, and not the whole text again.
 *
 * @class Habits
 */
export class Habits {
  /**
   * Gives the names of two records together, once each and sorted
   *
   * @private
   * @static
   * @param {Record<string, unknown>} before - First record
   * @param {Record<string, unknown>} after - Second record
   * @returns {string[]} Every name either has
   */
  private static getKeys(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  }

  /**
   * Says what changed between the snapshot of an old mark and the current one
   *
   * @static
   * @param {HabitsSnapshot} before - What the old mark told
   * @param {HabitsSnapshot} after - What the current mark tells
   * @returns {HabitsChanges} Lines added and removed by tool, and the other parts that changed
   */
  static getChanges(before: HabitsSnapshot, after: HabitsSnapshot): HabitsChanges {
    const tools: HabitsChanges['tools'] = {};
    for (const name of Habits.getKeys(before.usage, after.usage)) {
      const was = before.usage[name] ?? [];
      const is = after.usage[name] ?? [];
      const added = is.filter((line) => !was.includes(line));
      const removed = was.filter((line) => !is.includes(line));
      if (added.length > 0 || removed.length > 0) {
        tools[name] = { added, removed };
      }
    }
    const keys = Habits.getKeys(before.hashes, after.hashes);
    const other = keys.filter((name) => name !== 'usage' && before.hashes[name] !== after.hashes[name]);
    return { other, tools };
  }

  /**
   * Hashes each part of what an agent is told, into 8 characters
   *
   * @static
   * @param {Record<string, unknown>} parts - The parts by name
   * @returns {Record<string, string>} A short hash for each part
   */
  static getHashes(parts: Record<string, unknown>): Record<string, string> {
    const hash = (part: unknown): string => createHash('sha256').update(JSON.stringify(part)).digest('hex').slice(0, 8);
    return Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, hash(part)]));
  }
}
