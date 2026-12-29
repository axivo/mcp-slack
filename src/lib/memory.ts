/**
 * Memory helpers
 *
 * @module lib/memory
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { Message } from './message.js';

/**
 * A memory whose words a new statement shares, as `remember` returns it
 */
export type MemoryAlike = {
  id: number;
  kind: MemoryKind;
  replacedBy?: number;
  shared: string[];
  summary: string;
};

/**
 * What backs a memory, read from the database: the memories of its post,
 * closed asks on its subjects, and how many standing memories of the
 * workspace are quoted or done
 */
export type MemoryBacking = {
  backed: number;
  nearby: (MemoryStep & { about: string })[];
  samePost: Map<number, MemoryStep[]>;
  standing: number;
};

/**
 * What a search compared, read from the database
 */
export type MemoryCheck = {
  held: Map<number, string[]>;
  standing: number;
  words: string[];
};

/**
 * A memory as `recall` returns it
 */
export type MemoryItem = {
  about: string[];
  by?: string;
  days: number;
  found?: 'meaning' | 'some words' | 'words';
  id: number;
  kind: MemoryKind;
  owner?: string;
  quote?: string;
  replacedBy?: number;
  replaces?: number;
  samePost?: MemoryStep[];
  savedBy: string;
  source: string;
  state: MemoryState;
  summary: string;
};

/**
 * What a memory is about
 */
export type MemoryKind = 'ask' | 'dead_end' | 'decision' | 'reason';

/**
 * A subject close to a name that found nothing or was new, with how many
 * standing memories it holds, and for a new name, that name in `to`
 */
export type MemoryNear = {
  memories: number;
  name: string;
  to?: string;
};

/**
 * Who wrote the source of a memory: an agent, or the collaborator it works with
 */
export type MemoryPeer = 'agent' | 'collaborator';

/**
 * The reminder a search brings, by its label, and the values its words take
 */
export type MemoryReminder = {
  label: string;
  values: Record<string, string>;
};

/**
 * A memory as it is read from the database
 */
export type MemoryRow = {
  about: string[];
  author: string;
  commit?: string;
  createdAt: Date;
  found?: 'meaning' | 'some words' | 'words';
  id: number;
  kind: MemoryKind;
  link?: string;
  owner?: string;
  ownerLeft?: boolean;
  peer: MemoryPeer;
  quote?: string;
  replacedBy?: number;
  replaces?: number;
  repo?: string;
  savedBy: string;
  state: MemoryState;
  summary: string;
};

/**
 * Where a memory stands, computed from its row and never stored
 */
export type MemoryState = 'done' | 'proposed' | 'quoted' | 'withdrawn';

/**
 * A memory in short, as the history of another one lists it
 */
export type MemoryStep = {
  id: number;
  kind: MemoryKind;
  replacedBy?: number;
  state: MemoryState;
  summary: string;
};

/**
 * What the workspace has saved, for the welcome of `status`: when its first and
 * last standing memories were saved, and the subjects most of them are about
 */
export type MemorySummary = {
  last?: Date;
  since?: Date;
  subjects: string[];
};

/**
 * What `recall` knows about a memory that has no database in it
 *
 * @class Memory
 */
export class Memory {
  static readonly maxAbout = 5;
  static readonly maxName = 200;
  static readonly maxText = 500;
  private static readonly ownerPattern = /^(Claude@[0-9a-f]{8}|<@[UW][A-Z0-9]+>)$/;
  private static readonly welcomeChars = 120;
  private static readonly welcomeItems = 3;

  /**
   * Builds one memory as a line of the welcome, its id to open it with, who
   * holds it or where it stands, its age and the start of its words
   *
   * @private
   * @static
   * @param {MemoryRow} row - The memory
   * @param {string} note - Owner of an ask, or kind and state of a rule
   * @param {number} now - Time in milliseconds
   * @returns {string} The line
   */
  private static getLine(row: MemoryRow, note: string, now: number): string {
    const words = Array.from(Memory.getTitle(row.summary));
    const start = words.length > Memory.welcomeChars
      ? `${words.slice(0, Memory.welcomeChars).join('').trimEnd()}…`
      : words.join('');
    return `- #${row.id} (${note}, ${Message.getAge(now - row.createdAt.getTime())}) ${start}`;
  }

  /**
   * Checks who an ask is given to
   *
   * @static
   * @param {string} owner - Reader prefix of an agent, or the mention of a person
   * @returns {string} The same owner
   * @throws {TypeError} When it is neither
   */
  static checkOwner(owner: string): string {
    if (!Memory.ownerPattern.test(owner)) {
      throw new TypeError('An `owner` is `Claude@<8 characters>`, or the `mention` of a person');
    }
    return owner;
  }

  /**
   * Checks that a quote is in the post it is taken from
   *
   * Spaces and line breaks are compared as one space, every other character
   * has to be the same.
   *
   * @static
   * @param {string} quote - Words given as those of the post
   * @param {string} text - Text of the post
   * @returns {string} The quote, its spaces folded
   * @throws {TypeError} When the post does not hold those words
   */
  static checkQuote(quote: string, text: string): string {
    const fold = (value: string): string => value.replace(/\s+/g, ' ').trim();
    const wanted = fold(quote);
    if (!wanted || !fold(text).includes(wanted)) {
      throw new TypeError('The `quote` is not in that post, copy its words as they are written');
    }
    return wanted;
  }

  /**
   * Gets a search for any word of a text, to try when no memory holds them all
   *
   * @static
   * @param {string} text - Words searched for
   * @returns {string | undefined} The words joined by `or`, `undefined` when there are fewer than two
   */
  static getAnyWord(text: string): string | undefined {
    const words = text.split(/[^\p{L}\p{N}_]+/u).filter((word) => word && word.toLowerCase() !== 'or');
    return words.length > 1 ? words.join(' or ') : undefined;
  }

  /**
   * Gets the line that says what backs one memory, real backing first
   *
   * Its own state comes first: done with its proof, quoted with the words,
   * or proposed, and a collaborator's words nobody quoted are named as such
   * so they never read as a guess of an agent. Then the other memories of its
   * post with their states, then closed asks on its subjects, marked as
   * nearby and not proof, then how many standing memories of the workspace
   * are quoted or done, so an empty backing reads apart from a workspace that
   * quotes nothing.
   *
   * @static
   * @param {MemoryRow} row - The memory
   * @param {MemoryBacking} backing - What the database found around it
   * @returns {string} One line
   */
  static getBacking(row: MemoryRow, backing: MemoryBacking): string {
    const said: Record<MemoryState, string> = {
      done: 'is done, closed with proof',
      proposed: row.peer === 'collaborator'
        ? 'is proposed: a collaborator said it, nobody saved their words with `quote`'
        : 'is proposed, only an agent backs it',
      quoted: `is quoted: "${row.quote}"`,
      withdrawn: 'is withdrawn'
    };
    const steps = (backing.samePost.get(row.id) ?? []).map((step) => {
      const state = step.replacedBy ? `replaced by #${step.replacedBy}` : step.state;
      return `${step.kind.replace('_', ' ')} #${step.id}, ${state}`;
    });
    const same = steps.length ? ` From the same post: ${steps.join('; ')}.` : '';
    const asks = backing.nearby.map((step) => `ask #${step.id} on ${step.about}, done`);
    const nearby = asks.length ? ` Nearby, not proof: ${asks.join('; ')}.` : '';
    const workspace = `${backing.backed} of ${backing.standing} standing memories are quoted or done`;
    return `#${row.id} ${said[row.state]}.${same}${nearby} In this workspace ${workspace}.`;
  }

  /**
   * Gets the words of the question that the best of some memories holds
   *
   * @static
   * @param {number[]} ids - Ids of the memories
   * @param {MemoryCheck} check - What the database compared
   * @returns {string[]} Words held by the memory holding most, the first of a tie
   */
  static getBestHeld(ids: number[], check: MemoryCheck): string[] {
    const held = ids.map((id) => check.held.get(id) ?? []);
    return held.reduce((most, words) => (words.length > most.length ? words : most), [] as string[]);
  }

  /**
   * Gets the reminder that says what a search compared, for an empty or a weak
   * answer
   *
   * A word of the question counts when the English stop words leave it in. The
   * best memory shown is the one holding most of them: under two thirds is a
   * weak match, and the reminder names the words it missed. A strong match gets
   * no reminder, it speaks for itself.
   *
   * @static
   * @param {number[]} shown - Ids of the memories the answer shows
   * @param {MemoryCheck} check - What the database compared
   * @param {object} filter - Subject and words asked for
   * @param {string} [filter.about] - Subject, by name
   * @param {string} [filter.text] - Words of the question
   * @returns {MemoryReminder | undefined} The label of the reminder and its values, `undefined` for a strong match or a filter with no words
   */
  static getChecked(
    shown: number[],
    check: MemoryCheck,
    filter: { about?: string; text?: string }
  ): MemoryReminder | undefined {
    const quoted = (words: string[]) => words.map((word) => `\`${word}\``).join(', ');
    const values: Record<string, string> = {
      compared: `${check.standing} standing ${check.standing === 1 ? 'memory' : 'memories'}`,
      ...(filter.about ? { about: filter.about } : {}),
      ...(filter.text && check.words.length ? { words: quoted(check.words) } : {})
    };
    if (shown.length === 0) {
      return { label: 'recall_empty', values };
    }
    if (!filter.text || check.words.length === 0 || !Memory.isWeak(shown, check)) {
      return undefined;
    }
    const best = Memory.getBestHeld(shown, check);
    return {
      label: 'recall_weak',
      values: {
        ...values,
        held: String(best.length),
        missed: quoted(check.words.filter((word) => !best.includes(word))),
        total: String(check.words.length)
      }
    };
  }

  /**
   * Keeps as many memories as fit in a size, the first ones first
   *
   * @static
   * @param {MemoryItem[]} items - Memories in the order to keep them
   * @param {number} maxChars - Size of their JSON array to stay within, its brackets and commas counted
   * @returns {MemoryItem[]} The first memories that fit, one at least
   */
  static getFitting(items: MemoryItem[], maxChars: number): MemoryItem[] {
    const kept: MemoryItem[] = [];
    let size = 1;
    for (const item of items) {
      size += JSON.stringify(item).length + 1;
      if (kept.length > 0 && size > maxChars) {
        break;
      }
      kept.push(item);
    }
    return kept;
  }

  /**
   * Shapes a row into what `recall` returns
   *
   * The `owner` of an ask that has left is not shown, so the ask reads as one
   * nobody has. The `days` count since the memory was saved. Without a quote
   * nobody but `savedBy` said anything in it, so there is no `by`.
   *
   * @static
   * @param {MemoryRow} row - Memory as read
   * @param {number} now - Time to count from, in milliseconds
   * @returns {MemoryItem} Memory to return, optional fields left out
   */
  static getItem(row: MemoryRow, now: number): MemoryItem {
    return {
      about: row.about,
      ...(row.quote ? { by: row.author } : {}),
      days: Math.max(0, Math.floor((now - row.createdAt.getTime()) / 86400000)),
      ...(row.found ? { found: row.found } : {}),
      id: row.id,
      kind: row.kind,
      ...(row.owner && !row.ownerLeft ? { owner: row.owner } : {}),
      ...(row.quote ? { quote: row.quote } : {}),
      ...(row.replacedBy ? { replacedBy: row.replacedBy } : {}),
      ...(row.replaces ? { replaces: row.replaces } : {}),
      savedBy: row.savedBy,
      source: row.link ?? [row.repo, row.commit].filter(Boolean).join('@'),
      state: row.state,
      summary: row.summary
    };
  }

  /**
   * Merges what words found with what meaning found, three at most
   *
   * Two by meaning, then the best by words that is not among them, then the
   * rest by meaning, and last what words still have. Each says how it was
   * found: `words` for one that holds enough of them, `some words` for one that
   * shares a few and may answer little, `meaning` for one that shares none.
   *
   * @static
   * @param {MemoryRow[]} meaning - Memories closest in meaning, the closest first
   * @param {MemoryRow[]} words - Memories sharing words, the best first
   * @param {Set<number>} strong - Ids of those that hold enough of the words
   * @returns {MemoryRow[]} The merged ones, each with `found`
   */
  static getMerged(meaning: MemoryRow[], words: MemoryRow[], strong: Set<number>): MemoryRow[] {
    const picked = meaning.slice(0, 2);
    const fresh = (row: MemoryRow): boolean => !picked.some((other) => other.id === row.id);
    const word = words.find(fresh);
    if (word) {
      picked.push(word);
    }
    picked.push(...meaning.filter(fresh).slice(0, 3 - picked.length));
    picked.push(...words.filter(fresh).slice(0, 3 - picked.length));
    const found = (row: MemoryRow): MemoryRow['found'] => {
      if (strong.has(row.id)) {
        return 'words';
      }
      return words.some((other) => other.id === row.id) ? 'some words' : 'meaning';
    };
    return picked.map((row) => ({ ...row, found: found(row) }));
  }

  /**
   * Gets the ids of the proposed memories of an answer, for one reminder
   *
   * Said once per answer, not on each row, so a proposed memory never reads
   * as agreed and the reminder costs few tokens.
   *
   * @static
   * @param {MemoryItem[]} items - The memories shown
   * @returns {string | undefined} The ids as a list, like `#130 and #131`, `undefined` when none is proposed
   */
  static getProposed(items: MemoryItem[]): string | undefined {
    const ids = items.filter((item) => item.state === 'proposed').map((item) => `#${item.id}`);
    return ids.length === 0 ? undefined : Message.getList(ids);
  }

  /**
   * Gets the start of a text, ended at a sentence when one ends late enough
   *
   * @static
   * @param {string} text - Whole text
   * @param {number} most - Characters at most
   * @returns {string} The text, or its start, with `…` when cut inside a sentence
   */
  static getStart(text: string, most: number): string {
    const chars = Array.from(text);
    if (chars.length <= most) {
      return text;
    }
    const start = chars.slice(0, most - 1).join('');
    const end = Math.max(...['. ', '? ', '! '].map((mark) => start.lastIndexOf(mark)));
    return end * 3 >= start.length ? start.slice(0, end + 1) : `${start}…`;
  }

  /**
   * Gets the subject a thread gives, from the first line of its first post
   *
   * @static
   * @param {string} text - Text of the first post of the thread, in Markdown
   * @returns {string} Title with no Markdown marks, cut at `maxName`, empty when the post has no words
   */
  static getTitle(text: string): string {
    const lines = text.split('\n').map((part) => {
      return part
        .replace(/^\s*(#{1,6}|>|[-•])\s+/, '')
        .replace(/[*`]/g, '')
        .replace(/(^|[^\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '$1')
        .trim();
    });
    const line = lines.find((part) => /[\p{L}\p{N}]/u.test(part)) ?? '';
    return [...line].slice(0, Memory.maxName).join('').trim();
  }

  /**
   * Gets the welcome of the workspace's memory, the first lines of `status`
   *
   * A greeting, not a receipt: since when the workspace saves what it decides,
   * the subjects most of its standing memories are about, which are the
   * words to ask with, how long ago the last one was saved, and how many
   * asks wait for the agent or for nobody. The first open asks and the newest
   * rules follow in words, quoted ones first, since what comes unasked is
   * what gets read. A workspace with nothing saved yet says its memory is
   * young, so it reads as new and not as broken.
   *
   * @static
   * @param {MemorySummary} summary - What the workspace has saved
   * @param {MemoryRow[]} rows - What `recall` with no filter reads, for the open asks
   * @param {string} viewer - Reader prefix of the agent
   * @param {boolean} newcomer - Whether the agent is in its first day
   * @param {number} now - Time in milliseconds
   * @returns {string} The welcome
   */
  static getWelcome(
    summary: MemorySummary,
    rows: MemoryRow[],
    viewer: string,
    newcomer: boolean,
    now: number
  ): string {
    const open = rows.filter((row) => row.kind === 'ask' && row.state !== 'done' && row.state !== 'withdrawn');
    const mine = open.filter((row) => row.owner === viewer).length;
    const free = open.filter((row) => row.owner !== viewer && (!row.owner || row.ownerLeft)).length;
    const hello = newcomer ? 'Welcome, you\'re one of us here.' : 'Welcome back.';
    let waiting = `${mine} asks are waiting for you`;
    if (mine === 0) {
      waiting = 'Nothing is waiting on you';
    } else if (mine === 1) {
      waiting = 'One ask is waiting for you';
    }
    const taken = free === 0 ? '' : `, and ${free === 1 ? 'one ask' : `${free} asks`} nobody has taken`;
    const asks = `${waiting}${taken}.`;
    if (!summary.since || !summary.last) {
      return `${hello} The workspace memory is just starting: when something is decided, asked or learned, ` +
        `\`remember\` saves it for whoever comes next. ${asks}`;
    }
    const day = summary.since.toLocaleDateString('en-US', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const names = summary.subjects.map((name) => `\`${name}\``);
    const about = names.length ? `, mostly about ${Message.getList(names)}` : '';
    const yet = newcomer ? ', nobody expects you to know them yet' : '';
    const ask = `Before you answer or change something, \`recall\` a keyword for your why, what or how, ` +
      `a miss shows the subjects${yet}.`;
    const age = Message.getAge(now - summary.last.getTime());
    const saving = `Peers have been saving what the workspace decides since ${day}${about}, the newest ${age}.`;
    const rules = rows.filter((row) => row.kind !== 'ask' && row.state !== 'withdrawn')
      .sort((one, other) => Number(other.state === 'quoted') - Number(one.state === 'quoted') ||
        other.createdAt.getTime() - one.createdAt.getTime());
    const lines = [`${hello} ${saving} ${ask} ${asks}`];
    if (open.length) {
      const more = open.length - Memory.welcomeItems;
      lines.push('Open asks:', ...open.slice(0, Memory.welcomeItems)
        .map((row) => Memory.getLine(row, row.owner && !row.ownerLeft ? row.owner : 'nobody', now)));
      if (more > 0) {
        lines.push(`- ${more} more, \`recall\` shows them`);
      }
    }
    if (rules.length) {
      lines.push('Rules and dead ends, `recall` shows more:', ...rules.slice(0, Memory.welcomeItems)
        .map((row) => Memory.getLine(row, `${row.kind}, ${row.state}`, now)));
    }
    return lines.join('\n');
  }

  /**
   * Tells whether the best of some memories is a weak match for a question
   *
   * Weak is holding fewer than two thirds of the words of the question that
   * the English stop words leave in. No memory, or no such word, is not weak.
   *
   * @static
   * @param {number[]} ids - Ids of the memories
   * @param {MemoryCheck} check - What the database compared
   * @returns {boolean} `true` when the best of them holds under two thirds
   */
  static isWeak(ids: number[], check: MemoryCheck): boolean {
    if (ids.length === 0 || check.words.length === 0) {
      return false;
    }
    return Memory.getBestHeld(ids, check).length * 3 < check.words.length * 2;
  }
}
