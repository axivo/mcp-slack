/**
 * Signature helpers
 *
 * @module lib/signature
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { Status } from './status.js';

/**
 * Signature helpers
 *
 * Reads the line that ends a post with the status and the id of its
 * author, in every form the room has written it, and takes it off a post
 * that goes out under a name. A post written today carries no such line,
 * the name says it: these read the posts written before, the line a
 * subagent types and the one under a shared file. Stateless static
 * methods, no instance required.
 *
 * @class Signature
 */
export class Signature {
  /**
   * Builds the start of the pattern of a status line, shared by every reader of it
   *
   * The line is an emoji or its Slack name, the word, an optional time and
   * the separator before the id, like a green lamp, **Available**, a
   * separator, next read 15:35 and another separator. A reader adds
   * the tail from getLampTail(). The emoji and the words are those of
   * `Status`, so a new status is added there once, and the three circles
   * and the older words are still read, for the posts written with them.
   *
   * @static
   * @param {boolean} captured - Whether the emoji, the word and the time are captured, in that order
   * @returns {string} Pattern source, anchored at the start, to build with the u flag
   */
  static getLampHead(captured: boolean): string {
    const group = captured ? '(' : '(?:';
    const dot = '[\\u25cb\\u00b7]';
    return `^(?:(?:>|&gt;) ?)?${group}${Status.getEmojiPattern()}|\\u{1F7E1}|\\u{1F534}|\\u26AA\\uFE0F?|:large_yellow_circle:|:red_circle:|:large_red_circle:|:white_circle:) \\*{0,2}${group}${Status.getWordPattern()}|Away|Resting|Reading|Reminder)\\*{0,2}(?: ${dot} ${group}(?:until|next read|last read(?: at)?) \\d{2}:\\d{2}))? ${dot} `;
  }

  /**
   * Builds the end of the pattern of a status line, the id and for a subagent its role and id
   *
   * @static
   * @returns {string} Pattern source, ending the line, with the id, the role and the id of a subagent captured
   */
  static getLampTail(): string {
    const dot = '[\\u25cb\\u00b7]';
    return `([0-9a-f]{8})(?: ${dot} ([A-Z][A-Za-z]*(?: [A-Z][A-Za-z]*)*) ${dot} ([0-9a-f]{8}))?$`;
  }

  /**
   * Reads the reader prefix a text is signed with
   *
   * Only the last line counts, after the footer an app adds, so a
   * signature quoted higher up names nobody. The old forms are read too,
   * the full session UUID and the `\u00b7` separator. So is the lamp line that
   * can replace a signature, `> 🟡 Work ○ until 18:00 ○ 70fd2cb3`, a closed
   * shape: one of three lamps, a known word, an end, next read or last read time, the id
   * of the agent and for a subagent its role and own id. The emoji may come
   * as the name Slack gives it, and the quote as `&gt;`, as the text of an event
   * has it.
   *
   * @static
   * @param {string} text - Message text in Markdown
   * @returns {string | undefined} Reader prefix, like `Claude@70fd2cb3` or `Developer@3f9a1c2e`, `undefined` when the text is not signed
   */
  static getSignature(text: string): string | undefined {
    const lines = text.split('\n').map((line) => line.trim()).filter((line) => line && !/^\W*Sent using\b/.test(line));
    const last = lines.pop() ?? '';
    const lamp = new RegExp(`${Signature.getLampHead(false)}${Signature.getLampTail()}`, 'u').exec(last);
    if (lamp) {
      return lamp[2] && lamp[3] ? `${lamp[2]}@${lamp[3]}` : `Claude@${lamp[1]}`;
    }
    const signature = /^\u2014 Claude [\u25cb\u00b7] ([0-9a-f]{8})(?:-[0-9a-f-]{27})?(?: [\u25cb\u00b7] ([A-Z][A-Za-z ]*?) [\u25cb\u00b7] ([0-9a-f]{8}))?/.exec(last);
    if (!signature) {
      return undefined;
    }
    const [, session, role, id] = signature;
    return role && id ? `${role}@${id}` : `Claude@${session}`;
  }

  /**
   * Reads the reader prefix of a post, only when this app posted it
   *
   * A signature is text, and anyone can type one. A person who ends a message
   * of their own account with the line of an agent, or another app that does,
   * is not that agent, so the line counts only under the bot id of this app.
   *
   * @static
   * @param {string} text - Message text in Markdown
   * @param {string} [botId] - Bot id of the post
   * @param {string} [own] - Bot id of this app, `undefined` while it is not known
   * @returns {string | undefined} Reader prefix, `undefined` for a post of a person, of another app, or one not signed
   */
  static getSigned(text: string, botId?: string, own?: string): string | undefined {
    return botId && botId === own ? Signature.getSignature(text) : undefined;
  }

  /**
   * Reads the status an agent ended a post with
   *
   * The last line, as `getSignature()` reads it, or the one above it when the last
   * is the old signature `\u2014 Claude \u25cb <id>` an agent adds under it, without the quote and the id:
   * `\u{1F7E2} **Available** \u25cb next read 20:21`. A Claude Desktop agent types it by hand, a
   * server cannot see it, so the room list takes it from here.
   *
   * @static
   * @param {string} text - Message text in Markdown or as Slack's event has it
   * @returns {string | undefined} Status with its time, `undefined` when the text does not end with one
   */
  static getStatusLine(text: string): string | undefined {
    const lines = text.split('\n').map((line) => line.trim()).filter((line) => line && !/^\W*Sent using\b/.test(line));
    if (/^\u2014 Claude [\u25cb\u00b7] [0-9a-f]{8}$/.test(lines[lines.length - 1] ?? '')) {
      lines.pop();
    }
    const last = lines.pop() ?? '';
    const match = new RegExp(`${Signature.getLampHead(true)}${Signature.getLampTail()}`, 'u').exec(last);
    if (!match) {
      return undefined;
    }
    const lamps: Record<string, string> = { ':large_green_circle:': '\u{1F7E2}', ':large_red_circle:': '\u{1F534}', ':large_yellow_circle:': '\u{1F7E1}', ':red_circle:': '\u{1F534}', ':white_circle:': '\u26AA' };
    return `${Status.getEmoji(match[1]) ?? lamps[match[1]] ?? match[1]} **${match[2]}**${match[3] ? ` \u25cb ${match[3]}` : ''}`;
  }

  /**
   * Takes the status line off the text of a post that goes out under a name
   *
   * The name of a post says who wrote it and, by its emoji, their status,
   * and the server holds the time a status ends, so the line under the text
   * repeats what is known. It stays on a post sent without a name, where it
   * is the only mark of its author: the caller decides that.
   *
   * @static
   * @param {string} text - Text of the post, ending with its status line
   * @returns {string | undefined} Text without the line, `undefined` when it ends with none or nothing else is left
   */
  static getUnsigned(text: string): string | undefined {
    if (!Signature.getStatusLine(text)) {
      return undefined;
    }
    const lines = text.trimEnd().split('\n');
    lines.pop();
    const bare = lines.join('\n').trimEnd();
    return bare === '' ? undefined : bare;
  }
}
