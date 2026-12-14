/**
 * Memory helpers
 *
 * @module lib/memory
 * @author AXIVO
 * @license BSD-3-Clause
 */

/**
 * What a memory is about
 */
export type MemoryKind = 'ask' | 'dead_end' | 'decision' | 'reason';

/**
 * Who wrote the source of a memory: an agent, or the collaborator it works with
 */
export type MemoryPeer = 'agent' | 'collaborator';

/**
 * Where a memory stands, computed from its row and never stored
 */
export type MemoryState = 'done' | 'proposed' | 'quoted' | 'withdrawn';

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
 * What a search compared, read from the database
 */
export type MemoryCheck = {
  held: Map<number, string[]>;
  standing: number;
  words: string[];
};

/**
 * What backs a memory, read from the database: the memories of its post,
 * closed asks on its subjects, and how many standing memories of the workspace are
 * quoted or done
 */
export type MemoryBacking = {
  backed: number;
  nearby: (MemoryStep & { about: string })[];
  samePost: Map<number, MemoryStep[]>;
  standing: number;
};

/**
 * A subject close to a name that found nothing or was new, with how many standing memories it holds, and for a new name, that name in `to`
 */
export type MemoryNear = {
  memories: number;
  name: string;
  to?: string;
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
 * What `recall` knows about a memory that has no database in it
 *
 * @class Memory
 */
export class Memory {
  static readonly maxAbout = 5;
  static readonly maxName = 200;
  static readonly maxText = 500;
  private static readonly ownerPattern = /^(Claude@[0-9a-f]{8}|<@[UW][A-Z0-9]+>)$/;

  /**
   * Checks who an ask is given to
   *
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
   * Gets how long ago something was, in the largest whole unit
   *
   * @param {number} ms - Time since, in milliseconds
   * @returns {string} Like `just now`, `5 minutes ago`, `1 hour ago` or `3 days ago`
   */
  static getAgo(ms: number): string {
    const minutes = Math.floor(Math.max(0, ms) / 60000);
    const [count, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day'];
    return count === 0 ? 'just now' : `${count} ${unit}${count === 1 ? '' : 's'} ago`;
  }

  /**
   * Gets a search for any word of a text, to try when no memory holds them all
   *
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
   * post with their states, then closed asks on its subjects, marked
   * as nearby and not proof, then how many standing memories of the workspace
   * are quoted or done, so an empty backing reads apart from a workspace that quotes
   * nothing.
   *
   * @param {MemoryRow} row - The memory
   * @param {MemoryBacking} backing - What the database found around it
   * @returns {string} One line
   */
  static getBacking(row: MemoryRow, backing: MemoryBacking): string {
    const own = row.state === 'done'
      ? `#${row.id} is done, closed with proof`
      : row.state === 'quoted'
        ? `#${row.id} is quoted: "${row.quote}"`
        : row.state === 'withdrawn'
          ? `#${row.id} is withdrawn`
          : row.peer === 'collaborator'
            ? `#${row.id} is proposed: a collaborator said it, nobody saved their words with \`quote\``
            : `#${row.id} is proposed, only an agent backs it`;
    const post = backing.samePost.get(row.id) ?? [];
    const same = post.length ? ` From the same post: ${post.map((step) => `${step.kind.replace('_', ' ')} #${step.id}, ${step.replacedBy ? `replaced by #${step.replacedBy}` : step.state}`).join('; ')}.` : '';
    const nearby = backing.nearby.length ? ` Nearby, not proof: ${backing.nearby.map((step) => `ask #${step.id} on ${step.about}, done`).join('; ')}.` : '';
    return `${own}.${same}${nearby} In this workspace ${backing.backed} of ${backing.standing} standing memories are quoted or done.`;
  }

  /**
   * Gets the words of the question that the best of some memories holds
   *
   * @param {number[]} ids - Ids of the memories
   * @param {MemoryCheck} check - What the database compared
   * @returns {string[]} Words held by the memory holding most, the first of a tie
   */
  static getBestHeld(ids: number[], check: MemoryCheck): string[] {
    return ids.map((id) => check.held.get(id) ?? []).reduce((most, held) => (held.length > most.length ? held : most), [] as string[]);
  }

  /**
   * Gets the line that says what a search compared, for an empty or a weak answer
   *
   * A word of the question counts when the english stop words leave it in. The
   * best memory shown is the one holding most of them: under two thirds is a
   * weak match, and the line names the words it missed. A strong match gets
   * no line, it speaks for itself.
   *
   * @param {number[]} shown - Ids of the memories the answer shows
   * @param {MemoryCheck} check - What the database compared
   * @param {object} filter - Subject and words asked for
   * @param {string} [filter.about] - Subject, by name
   * @param {string} [filter.text] - Words of the question
   * @returns {string | undefined} One line, `undefined` for a strong match or a filter with no words
   */
  static getChecked(shown: number[], check: MemoryCheck, filter: { about?: string; text?: string }): string | undefined {
    const compared = `${check.standing} standing ${check.standing === 1 ? 'memory' : 'memories'}`;
    const words = check.words.map((word) => `\`${word}\``).join(', ');
    const how = filter.text && check.words.length ? `, words not meaning, for ${words}` : '';
    const about = filter.about ? `, about \`${filter.about}\` by name, case, spaces, signs and a final s aside` : '';
    if (shown.length === 0) {
      return `Nothing found, compared ${compared}${about}${how}`;
    }
    if (!filter.text || check.words.length === 0 || !Memory.isWeak(shown, check)) {
      return undefined;
    }
    const best = Memory.getBestHeld(shown, check);
    const missed = check.words.filter((word) => !best.includes(word)).map((word) => `\`${word}\``).join(', ');
    return `Weak match, the best memory holds ${best.length} of ${check.words.length} words and misses ${missed}, compared ${compared}${about}${how}`;
  }

  /**
   * Keeps as many memories as fit in a size, the first ones first
   *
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
   * Gives the address of the embedding function that goes with a database
   *
   * A Supabase project names it in the host of its database, or in the user
   * of its pooler. A host of this computer or of a private network is taken
   * for a local stack, whose functions answer on port 54321. No address is
   * guessed for any other host, since a question would go there unasked.
   *
   * @static
   * @param {string} host - Database host
   * @param {string} user - Database user
   * @returns {string | undefined} Address of the `embed` function, `undefined` when the host names none
   */
  static getFunctionAddress(host: string, user: string): string | undefined {
    const project = /^db\.([a-z0-9]+)\.supabase\.co$/.exec(host)?.[1] ?? (host.endsWith('.pooler.supabase.com') ? user.split('.')[1] : undefined);
    if (project) {
      return `https://${project}.supabase.co/functions/v1/embed`;
    }
    const local = host === 'localhost' || host.endsWith('.local') || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d+(\.\d+){0,2}$/.test(host);
    return local ? `http://${host}:54321/functions/v1/embed` : undefined;
  }

  /**
   * Shapes a row into what `recall` returns
   *
   * The `owner` of an ask that has left is not shown, so the ask reads as one
   * nobody has. The `days` count since the memory was saved. Without a quote
   * nobody but `savedBy` said anything in it, so there is no `by`.
   *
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
      source: row.link ?? `${row.repo}@${row.commit}`,
      state: row.state,
      summary: row.summary
    };
  }

  /**
   * Merges what words found with what meaning found, three at most
   *
   * Two by meaning, then the best by words that is not among them, and the
   * rest by meaning. Each says how it was found: `words` for one that holds
   * enough of them, `some words` for one that shares a few and may answer
   * little, `meaning` for one that shares none.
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
    return picked.map((row) => ({ ...row, found: strong.has(row.id) ? 'words' : words.some((other) => other.id === row.id) ? 'some words' : 'meaning' }));
  }

  /**
   * Gets the one line that names the proposed memories of an answer
   *
   * Said once per answer, not on each row, so a proposed memory never reads
   * as agreed and the line costs few tokens.
   *
   * @param {MemoryItem[]} items - The memories shown
   * @returns {string | undefined} The line, `undefined` when none is proposed
   */
  static getProposed(items: MemoryItem[]): string | undefined {
    const ids = items.filter((item) => item.state === 'proposed').map((item) => `#${item.id}`);
    if (ids.length === 0) {
      return undefined;
    }
    const list = ids.length === 1 ? ids[0] : `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`;
    return `${list} ${ids.length === 1 ? 'is' : 'are'} proposed: nobody has agreed yet, pass an \`id\` to see what backs it`;
  }

  /**
   * Gets the subject a thread gives, from the first line of its first post
   *
   * @param {string} text - Text of the first post of the thread, in Markdown
   * @returns {string} Title with no Markdown marks, cut at `maxName`, empty when the post has no words
   */
  static getTitle(text: string): string {
    const line = text.split('\n').map((part) => part.replace(/^\s*(#{1,6}|>|[-•])\s+/, '').replace(/[*_`]/g, '').trim()).find((part) => /[\p{L}\p{N}]/u.test(part)) ?? '';
    return line.slice(0, Memory.maxName).trim();
  }

  /**
   * Gets the welcome of the workspace's memory, the first lines of `status`
   *
   * A greeting, not a receipt: since when the workspace saves what it decides,
   * the subjects most of its standing memories are about, which are the
   * words to ask with, how long ago the last one was saved, and the asks
   * that wait for the agent or for nobody. Counts are left out, since an
   * agent cannot act on them. A workspace with nothing saved yet says its memory
   * is young, so it reads as new and not as broken.
   *
   * @param {MemorySummary} summary - What the workspace has saved
   * @param {MemoryRow[]} rows - What `recall` with no filter reads, for the open asks
   * @param {string} viewer - Reader prefix of the agent
   * @param {boolean} newcomer - Whether the agent is in its first day
   * @param {number} now - Time in milliseconds
   * @returns {string} The welcome
   */
  static getWelcome(summary: MemorySummary, rows: MemoryRow[], viewer: string, newcomer: boolean, now: number): string {
    const open = rows.filter((row) => row.kind === 'ask' && row.state !== 'done' && row.state !== 'withdrawn');
    const mine = open.filter((row) => row.owner === viewer).length;
    const free = open.filter((row) => row.owner !== viewer && (!row.owner || row.ownerLeft)).length;
    const hello = newcomer ? 'Welcome, you\'re one of us here.' : 'Welcome back.';
    const waiting = mine === 0 ? 'Nothing is waiting on you' : mine === 1 ? 'One ask is waiting for you' : `${mine} asks are waiting for you`;
    const taken = free === 0 ? '' : `, and ${free === 1 ? 'one ask' : `${free} asks`} nobody has taken`;
    const asks = `${waiting}${taken}${mine || free ? ', `recall` shows them' : ''}.`;
    if (!summary.since || !summary.last) {
      return `${hello} The workspace memory is just starting: when something is decided, asked or learned, \`remember\` saves it for whoever comes next. ${asks}`;
    }
    const day = summary.since.toLocaleDateString('en-US', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const names = summary.subjects.map((name) => `\`${name}\``);
    const about = names.length ? `, mostly about ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]}` : '';
    const ask = newcomer ? 'Ask with a few words in `recall`, a miss shows the subjects, nobody expects you to know them yet.' : 'Ask with a few words in `recall`, a miss shows the subjects.';
    return `${hello} Peers have been saving what the workspace decides since ${day}${about}, the newest ${Memory.getAgo(now - summary.last.getTime())}. ${ask} ${asks}`;
  }

  /**
   * Tells whether the best of some memories is a weak match for a question
   *
   * Weak is holding fewer than two thirds of the words of the question that
   * the english stop words leave in. No memory, or no such word, is not weak.
   *
   * @param {number[]} ids - Ids of the memories
   * @param {MemoryCheck} check - What the database compared
   * @returns {boolean} `true` when the best of them holds under two thirds
   */
  static isWeak(ids: number[], check: MemoryCheck): boolean {
    return ids.length > 0 && check.words.length > 0 && Memory.getBestHeld(ids, check).length * 3 < check.words.length * 2;
  }
}
