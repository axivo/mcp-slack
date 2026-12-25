/**
 * Search helpers
 *
 * @module lib/search
 * @author AXIVO
 * @license BSD-3-Clause
 */

/**
 * Search helpers
 *
 * What a search needs beside the requests to Slack: the test for a text,
 * the cursor of a search over several channels, and the cut of a message
 * found to the text around the match. Stateless static methods, no
 * instance required.
 *
 * @class Search
 */
export class Search {
  private static readonly maxSnippetChars = 120;

  /**
   * Folds a text for matching
   *
   * Accents are taken off and the case is lowered. The final sigma `ς` is
   * the form a whole word gets when it is lowered, and one letter alone gets
   * `σ`, so both become `σ`.
   *
   * @private
   * @static
   * @param {string} value - Text to fold
   * @returns {string} Folded text
   */
  private static getFolded(value: string): string {
    return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ');
  }

  /**
   * Builds the test for messages that contain a text
   *
   * The text is matched as whole words, so `back` does not find `background`,
   * with case and accents folded, so `resume` finds `Résumé`. The two small
   * forms of the Greek sigma are one letter. A text of several words is matched
   * as that phrase.
   *
   * @static
   * @param {string} text - Text to look for
   * @returns {Function} Test that gives where a text contains it, counted in the text as it is written, or -1
   */
  static getMatch(text: string): (candidate: string) => number {
    const escaped = Search.getFolded(text).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const needle = escaped.replace(/\s+/g, '\\s+');
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${needle}(?![\\p{L}\\p{N}])`, 'u');
    return (candidate) => {
      let folded = '';
      let place = 0;
      const places: number[] = [];
      for (const character of candidate) {
        for (const unit of Search.getFolded(character).split('')) {
          folded += unit;
          places.push(place);
        }
        place += character.length;
      }
      const found = folded.search(pattern);
      return found < 0 ? -1 : places[found] ?? candidate.length;
    };
  }

  /**
   * Reads the cursor of a search over several channels
   *
   * The cursor names each channel left to search and the timestamp its
   * search carries on before, as `C048PK5TYF4:1794950668.616269`, joined
   * with commas. A channel searched to its end is not in it.
   *
   * @static
   * @param {string} [cursor] - Cursor from `nextCursor`
   * @returns {Map<string, string>} Timestamp to search before, by channel id
   * @throws {TypeError} When a part of the cursor is not a channel id and a timestamp
   */
  static getSearchPoints(cursor?: string): Map<string, string> {
    const points = new Map<string, string>();
    for (const part of cursor ? cursor.split(',') : []) {
      const [channel, ts] = part.split(':');
      if (!/^[A-Z0-9]+$/.test(channel) || !/^\d+\.\d+$/.test(ts ?? '')) {
        throw new TypeError('A `cursor` without a `channel_id` is the `nextCursor` of a search without one');
      }
      points.set(channel, ts);
    }
    return points;
  }

  /**
   * Cuts a message found by a search to the text around the match
   *
   * A hit is there to be located, and a thread that quotes the searched words
   * returns long posts. The row keeps `maxSnippetChars` on each side of
   * where the match starts, with `...` where text was left out.
   *
   * @static
   * @template T
   * @param {T} message - Message found
   * @param {number} index - Where its text contains the searched words
   * @returns {T} The message with its text cut around the match
   */
  static getSnippet<T extends { text: string }>(message: T, index: number): T {
    if (index < 0) {
      return message;
    }
    const low = /[\udc00-\udfff]/;
    const high = /[\ud800-\udbff]/;
    const from = Math.max(0, index - Search.maxSnippetChars);
    const to = Math.min(message.text.length, index + Search.maxSnippetChars);
    const start = from > 0 && low.test(message.text[from]) ? from + 1 : from;
    const end = to < message.text.length && high.test(message.text[to - 1]) ? to - 1 : to;
    if (start === 0 && end === message.text.length) {
      return message;
    }
    const before = start > 0 ? '...' : '';
    const after = end < message.text.length ? '...' : '';
    return { ...message, text: `${before}${message.text.slice(start, end)}${after}` };
  }
}
