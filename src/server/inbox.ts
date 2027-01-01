/**
 * Notifications of one agent, read from the `event` table
 *
 * Reads what each agent follows and has read from the tables, and tells
 * which events are unread posts for them. In Claude Code it can also
 * post a pointer to the session's own inbox socket.
 *
 * @module server/inbox
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { Calendar } from '../lib/calendar.js';
import { Failure } from '../lib/failure.js';
import { Message, type MessageEnvelope, type MessageWindow } from '../lib/message.js';
import { Reminders } from '../lib/reminder.js';
import { Status } from '../lib/status.js';
import { Time } from '../lib/time.js';
import type { Client } from './client.js';

/**
 * What an agent follows and has read, keys are `channel` or `channel:thread_ts`
 */
type AgentState = {
  focusType?: string;
  focusUntil?: number;
  interval?: number;
  left?: 'pending' | 'said';
  muted?: boolean;
  quietFrom?: number;
  read: Record<string, string>;
  statusQuo?: string;
  threads: string[];
  titles: Record<string, string>;
  watched: string[];
};

/**
 * A chime held for an agent that takes no push, an event of the calendar that
 * chimed
 *
 * A read gives the `text`, the note with a line on how late it is when it
 * waited a minute or more. A look, `peek`, gives how late it is and never
 * the note.
 */
type HeldChime = {
  late?: string;
  text?: string;
};

/**
 * A whisper held for an agent that takes no push
 *
 * A read gives the `text`, with a line on how long it waited when it waited
 * a minute or more. A look, `peek`, gives how long it has waited and never
 * the text.
 */
type HeldWhisper = {
  from: string;
  text?: string;
  waited?: string;
};

/**
 * Unread posts of one thread or channel
 */
type Notification = {
  addressed: boolean;
  called?: boolean;
  channel_id: string;
  count: number;
  edited?: { added: boolean; first: string; postTs: string; ts: string; wakes: boolean }[];
  quiet?: number;
  forYou: number;
  from: string[];
  latestTs: string;
  reactedTs?: string;
  reactions?: number;
  since: string;
  thread_ts?: string;
};

/**
 * What a push points at: the threads, their lines and their latest marks
 */
type PushLines = {
  keys: string[];
  lines: string[];
  marks: Map<string, string>;
};

/**
 * Gives a claim back, so the next read finds it
 */
export type Release = () => Promise<void>;

/** What changed on the status board, and the board to keep once it is told */
type StatusChanges = {
  line: string;
  seen: Map<string, string> | undefined;
  wakes: boolean;
};

/**
 * What keeps the state of the agents, the database in practice
 */
type Store = Pick<
  Client,
  | 'claimChimes'
  | 'claimWhispers'
  | 'deleteStatusRings'
  | 'getAgentId'
  | 'getAgentName'
  | 'getAgentState'
  | 'getMutes'
  | 'getNextDue'
  | 'getStatusBoard'
  | 'getObservations'
  | 'getStatuses'
  | 'getTime'
  | 'getUnread'
  | 'listen'
  | 'peekChimes'
  | 'peekWhispers'
  | 'releaseChimes'
  | 'releaseWhispers'
  | 'setAgentLeave'
  | 'setAgentState'
  | 'setCalendar'
  | 'setFollows'
>;

/**
 * A thread a channel read returned whole, with its newest reply
 */
type ThreadRead = {
  latest: string;
  threadTs: string;
};

/**
 * What a `set_preferences` call asks for
 */
type WatchAction = 'add' | 'focus' | 'interval' | 'leave' | 'list' | 'next' | 'prune' | 'remove' | 'resume';

/**
 * What a `set_preferences` call passes with its action
 */
type WatchOptions = {
  channelId?: string;
  days?: number;
  interval?: number;
  note?: string;
  threadTs?: string;
  title?: string;
  type?: string;
  until?: string;
  whisper?: boolean;
};

/**
 * What a `set_preferences` or `set_presence` call gives back
 */
type WatchResult = {
  holds?: string;
  interval: number;
  minimumInterval: number;
  removed?: number;
  status: string;
  threads?: WatchThread[];
  type?: string;
  until?: string;
  watched?: WatchThread[];
};

/**
 * One thread of a `list`, with the title its subscriber gave it and the last
 * post it read
 */
type WatchThread = {
  key: string;
  read?: string;
  title?: string;
};

/**
 * Notifications of the agents a server process serves
 *
 * The state of an agent, what it follows, what it read and the status it
 * set, is kept in the tables and read at the call that needs it. Nothing of
 * it is kept in a file, so two servers that serve one agent on a computer
 * write the same rows and neither overwrites the other. With the database
 * down a lamp reads `Available`, a read mark is not moved and a `set_preferences` call
 * fails with one clear line.
 *
 * @class Inbox
 */
export class Inbox {
  private failures: Map<string, number> = new Map();
  private ids: Map<string, string> = new Map();
  private intervalMs: number;
  private lastPush: number = 0;
  private listenFailed: boolean = false;
  private listening: boolean = false;
  private notifyFrom: string[];
  private pushAt: number = 0;
  private pushTimer: NodeJS.Timeout | undefined;
  private pushed: Map<string, string> = new Map();
  private pushedEdits: Map<string, { ts: string; wakes: boolean }> = new Map();
  private pushing: boolean = false;
  private sessionId: string | undefined;
  private socketPath: string | undefined;
  private statusSeen: Map<string, string> | undefined;
  private store: Store;
  private timer: NodeJS.Timeout | undefined;
  private unsaved: Map<string, unknown> = new Map();
  private whisperFailed: boolean = false;
  private static readonly authorPattern = /^[A-Z][A-Za-z ]*@[0-9a-f]{8}$/;
  private static readonly chosenPattern = /^[A-Z][a-z]{1,19}$/;
  private static readonly agentPattern = /@[0-9a-f]{8}$/;
  private static readonly claudePattern = /^Claude@([0-9a-f]{8})$/;
  private static readonly idPattern = /^[A-Z0-9]+$/;
  private static readonly markAheadSeconds = 300;
  private static readonly maxChimes = 10;
  private static readonly maxNameChars = 40;
  private static readonly maxPushTries = 3;
  private static readonly maxWhispers = 10;
  private static readonly namePattern = /[^\p{L}\p{N} ._-]/gu;
  private static readonly pushMs = 500;
  private static readonly scanMs = 60000;
  private static readonly stampPattern = /^\d+\.\d+$/;
  private static readonly uuidPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  private static readonly waitStepMs = 2000;

  /**
   * Creates a new Inbox instance
   *
   * @param {Store} store - What keeps the state of the agents and the events
   * @param {string} [notifyFrom] - Comma separated user or bot ids, only their messages are unread posts
   * @param {string} [sessionId] - Session UUID of the agent, known in Claude Code
   * @param {string} [socketPath] - Inbox socket of the session, set only when push is on
   * @param {number} [intervalMs] - Shortest time between two pushes, in milliseconds
   */
  constructor(store: Store, notifyFrom?: string, sessionId?: string, socketPath?: string, intervalMs = 60000) {
    this.intervalMs = intervalMs;
    this.notifyFrom = Message.getEntries(notifyFrom);
    this.sessionId = sessionId;
    this.socketPath = socketPath;
    this.store = store;
    if (sessionId) {
      this.setAgent(sessionId);
    }
  }

  /**
   * Forgets the status a timed status replaced, once it was named to the agent
   *
   * @private
   * @param {string} agent - First 8 characters of the session UUID
   * @returns {Promise<void>}
   */
  private async clearStatusQuo(agent: string): Promise<void> {
    try {
      const id = await this.getId(agent);
      if (id) {
        await this.store.setAgentState(id, { statusQuo: null });
      }
    } catch (error) {
      console.error('Status not cleared:', Failure.getReason(error));
    }
  }

  /**
   * Gets what an agent is called, its chosen name before its id
   *
   * @private
   * @param {string} short - First 8 characters of the session UUID
   * @returns {Promise<string>} `Name@id`, or `Claude@id` when it chose none or the name is not read
   */
  private async getCalled(short: string): Promise<string> {
    try {
      const id = await this.store.getAgentId(short);
      const name = id ? await this.store.getAgentName(id) : undefined;
      return name ? `${name}@${short}` : Message.getLabel(short);
    } catch (error) {
      console.error('Name not read:', Failure.getReason(error));
      return Message.getLabel(short);
    }
  }

  /**
   * Finds the followed threads an agent has not read for some days
   *
   * A thread with unread posts is never dormant. The last read is the mark of
   * the thread, and the time of the thread itself when it has none.
   *
   * @private
   * @param {string} agent - First 8 characters of the session UUID
   * @param {number} days - Days without a read after which a thread is dormant
   * @returns {Promise<string[]>} Keys of the dormant threads, `channel:thread_ts`
   * @throws {Error} When the database cannot be reached
   */
  private async getDormant(agent: string, days: number): Promise<string[]> {
    const state = await this.getState(agent);
    const posts = await this.getUnread(agent, state);
    const unread = new Set(posts.map((item) => Inbox.getKey(item.channel_id, item.thread_ts)));
    const limit = String(Date.now() / 1000 - days * 86400);
    return state.threads.filter((key) => {
      const seen = state.read[key] ?? key.split(':')[1] ?? '';
      return !unread.has(key) && Time.isNewer(limit, seen);
    });
  }

  /**
   * Builds what ends a push, the rows of `status_quo` and then of `notice`
   *
   * `status_quo` names the status a timed status replaced, once after it
   * ended. `notice` is a line the workspace sets for everyone. With the rows
   * not read, the push goes without a footer.
   *
   * @private
   * @param {string} [quo] - Status a timed status replaced, named once after it ended
   * @returns {Promise<{ named: boolean; text: string }>} Lines, or nothing, and whether they name the `quo`
   */
  private async getFooter(quo?: string): Promise<{ named: boolean; text: string }> {
    try {
      const all = (await this.store.getObservations('payload')).filter((row) => row.parent === 'reminder');
      const notice = Reminders.build(all.filter((row) => row.label === 'notice'));
      const word = Status.get(quo)?.word;
      const back = word
        ? Reminders.build(all.filter((row) => row.label === 'status_quo'), { status: word })
        : undefined;
      const built = [back, notice].flatMap((found) => (found ? [found] : []));
      const reminder = Reminders.merge(built);
      return { named: back !== undefined, text: reminder ? Reminders.getText(reminder) : '' };
    } catch (error) {
      console.error('Reminder not read:', Failure.getReason(error));
      return { named: false, text: '' };
    }
  }

  /**
   * Finds the session UUID of an agent known by its first 8 characters
   *
   * A caller the server knows by its `uuid`, or by its own session, was
   * noted with `setAgent()` and is found without a query. The table is asked
   * only for the author of a post known by the 8 characters of its name, and
   * an agent the server was never given a `uuid` for has no row: nothing is
   * read or written for it.
   *
   * @private
   * @param {string} agent - First 8 characters of the session UUID
   * @returns {Promise<string | undefined>} Session UUID, `undefined` when no row matches
   * @throws {Error} When the database cannot be reached
   */
  private async getId(agent: string): Promise<string | undefined> {
    const known = this.ids.get(agent);
    if (known) {
      return known;
    }
    const found = await this.store.getAgentId(agent);
    if (found) {
      this.ids.set(agent, found);
    }
    return found;
  }

  /**
   * Key of a thread, or of a channel when no thread is given
   *
   * @private
   * @static
   * @param {string} channelId - Channel id
   * @param {string} [threadTs] - Thread
   * @returns {string} `channel:thread`, or the channel alone
   */
  private static getKey(channelId: string, threadTs?: string): string {
    return threadTs ? `${channelId}:${threadTs}` : channelId;
  }

  /**
   * Status of an agent as a result gives it
   *
   * @private
   * @param {AgentState} state - What the agent follows and has read
   * @returns {string} Emoji, word and end time, like `🌙 Rest until 2026-12-04T17:12:00-05:00`
   */
  private getLine(state: AgentState): string {
    return Status.getTag(state, Date.now(), Time.getServerZone());
  }

  /**
   * Reads the times the agent muted its authors, as the reads name them
   *
   * A database that does not answer, or has no `muted` column yet, holds no
   * author, and the log says so, since a push that fails would hide every post.
   *
   * @private
   * @param {string} id - Session UUID of the agent
   * @returns {Promise<Map<string, MessageWindow[]>>} Mentions of the muted authors, with the windows of each
   */
  private async getMuted(id: string): Promise<Map<string, MessageWindow[]>> {
    const muted = new Map<string, MessageWindow[]>();
    try {
      for (const mute of await this.store.getMutes(id)) {
        muted.set(mute.author, [
          ...(muted.get(mute.author) ?? []),
          { from: Date.parse(mute.startAt), until: Date.parse(mute.endAt) }
        ]);
      }
    } catch (error) {
      console.error('Mutes not read, no author is held:', Failure.getReason(error));
    }
    return muted;
  }

  /**
   * Gives the pace of an agent, its own choice on the configured one as base
   *
   * @private
   * @param {AgentState} state - State of the agent
   * @returns {number} Shortest time between two pushes, in milliseconds
   */
  private getPace(state: AgentState): number {
    return Math.max(state.interval ?? this.intervalMs, this.intervalMs);
  }

  /**
   * Builds the line of a push for one thread or channel
   *
   * Every line has the same parts in the same order, so several compare at
   * a glance: how many posts are new or edited, how many mention the agent,
   * then the call that reads them, ready to copy. No writer is named, the
   * read gives each one. A part with nothing to say is left out. The text of
   * a post is never in it.
   *
   * @private
   * @static
   * @param {Notification} entry - Unread posts of one thread or channel
   * @returns {string} Line, led by the time of the newest post
   */
  private static getPushLine(entry: Notification): string {
    const at = Time.toServerLocal(new Date(Number(entry.latestTs) * 1000));
    const edited = entry.edited?.length ?? 0;
    const added = entry.count - edited;
    let what = [
      ...(added > 0 ? [`${added} new`] : []),
      ...(edited ? [`${edited} edited`] : [])
    ].join(' ○ ');
    if (entry.reactions === entry.count) {
      what = `${entry.count} ${entry.count === 1 ? 'reaction on your post' : 'reactions on your posts'}`;
    }
    const channel = `channel_id: "${entry.channel_id}"`;
    const mentions = entry.forYou === 1 ? 'mention' : 'mentions';
    const parts = [
      `${at ? `${at} ` : ''}Slack: ${what}`,
      ...(entry.forYou ? [`${entry.forYou} ${mentions}`] : []),
      entry.thread_ts
        ? `Use \`get_thread_history(${channel}, thread_ts: "${entry.thread_ts}", since: "${entry.since}")\``
        : `Use \`get_channel_history(${channel}, since: "${entry.since}")\`, read on while \`hasMore\``
    ];
    return parts.join(' ○ ');
  }

  /**
   * Lists what a push points at, one line for each thread with unread posts
   *
   * A thread that names the agent comes first. A thread already pointed at is
   * left out until a newer post arrives, and so is every thread that does not
   * name the agent when only a post that names it gets through.
   *
   * @private
   * @param {Notification[]} posts - Threads with unread posts
   * @param {string} reach - Whose posts get through, `all` or `named`
   * @param {boolean} [forPeople] - Whether only a person who names the agent gets through
   * @returns {PushLines} Threads, lines and their latest marks
   */
  private getPushLines(posts: Notification[], reach: string, forPeople = false): PushLines {
    const keys: string[] = [];
    const lines: string[] = [];
    const marks = new Map<string, string>();
    const quiet: { entry: Notification; key: string }[] = [];
    for (const entry of [...posts.filter((item) => item.addressed), ...posts.filter((item) => !item.addressed)]) {
      const key = Inbox.getKey(entry.channel_id, entry.thread_ts);
      const stamps = [entry.thread_ts ?? entry.since, entry.since];
      const known = Inbox.idPattern.test(entry.channel_id) && stamps.every((ts) => Inbox.stampPattern.test(ts));
      if (reach === 'named' && !(forPeople ? entry.called : entry.addressed)) {
        continue;
      }
      if (entry.quiet === entry.count) {
        quiet.push({ entry, key });
        continue;
      }
      const pointed = this.pushed.get(key);
      if ((pointed && !Time.isNewer(entry.latestTs, pointed)) || !known || this.isPointed(entry)) {
        continue;
      }
      keys.push(key);
      marks.set(key, entry.latestTs);
      lines.push(Inbox.getPushLine(entry));
    }
    for (const { entry, key } of keys.length > 0 ? quiet : []) {
      const pointed = this.pushed.get(key);
      if ((pointed && !Time.isNewer(entry.latestTs, pointed)) || this.isPointed(entry)) {
        continue;
      }
      keys.push(key);
      marks.set(key, entry.latestTs);
      lines.push(Inbox.getPushLine(entry));
    }
    return { keys, lines, marks };
  }

  /**
   * Reads the unread events that count for an agent
   *
   * A row is input like any other, one of the wrong shape or ahead of now is
   * left out. With `SLACK_NOTIFY_FROM` set, so is a post of another sender:
   * the push says nothing of it, so no read waits for it either.
   *
   * @private
   * @param {string} agent - First 8 characters of the session UUID
   * @param {string} id - Session UUID of the agent
   * @returns {Promise<Awaited<ReturnType<Store['getUnread']>>>} Events, oldest first
   * @throws {Error} When the database cannot be reached
   */
  private async getRows(agent: string, id: string): Promise<Awaited<ReturnType<Store['getUnread']>>> {
    const ahead = Date.now() / 1000 + Inbox.markAheadSeconds;
    const isStamp = (ts: unknown) => typeof ts === 'string' && Inbox.stampPattern.test(ts) && Number(ts) <= ahead;
    return (await this.store.getUnread(id, `Claude@${agent}`)).filter((row) => {
      const shaped = typeof row?.channel === 'string' && Inbox.idPattern.test(row.channel) && Array.isArray(row.to);
      if (!shaped || !isStamp(row.ts)) {
        return false;
      }
      if (row.threadTs !== undefined && !isStamp(row.threadTs)) {
        return false;
      }
      return this.notifyFrom.length === 0 || this.notifyFrom.includes(Inbox.getSender(row.from) ?? '');
    });
  }

  /**
   * Gets the sender of an event, when it has the shape of an id of Slack
   *
   * @private
   * @static
   * @param {unknown} from - Sender as the row holds it
   * @returns {string | undefined} Id of a user or of a bot
   */
  private static getSender(from: unknown): string | undefined {
    return typeof from === 'string' && Inbox.idPattern.test(from) ? from : undefined;
  }

  /**
   * Reads the state of an agent from its rows
   *
   * A status that ended is not carried, so the lamp is never older than the
   * clock. A status that is not timed, like `hold`, ends after its minutes when
   * it was given no end of its own, and one with no minutes never ends. An
   * agent with no row follows nothing, and its unread posts start now, so no
   * turn starts for every event of the table.
   *
   * @private
   * @param {string} agent - First 8 characters of the session UUID
   * @returns {Promise<AgentState>} What the agent follows and has read
   * @throws {Error} When the database cannot be reached
   */
  private async getState(agent: string): Promise<AgentState> {
    const id = await this.getId(agent);
    const row = id ? await this.store.getAgentState(id) : undefined;
    if (!row) {
      return { read: {}, threads: [], titles: {}, watched: [] };
    }
    const until = row.until ? Date.parse(row.until) : 0;
    const status = until > Date.now() ? Status.get(row.status) : undefined;
    const focus = status && status.name !== 'available'
      ? { focusType: status.name, focusUntil: until, ...(row.whisper === false ? { muted: true } : {}) }
      : {};
    return {
      ...focus,
      ...(row.interval ? { interval: row.interval } : {}),
      ...(row.left ? { left: row.left } : {}),
      ...(row.statusQuo ? { statusQuo: row.statusQuo } : {}),
      ...(row.quiet ? { quietFrom: Date.parse(row.quiet) } : {}),
      read: row.marks,
      threads: row.follows.filter((follow) => follow.kind === 'followed').map((follow) => follow.key),
      titles: Object.fromEntries(row.follows.flatMap((follow) => follow.title ? [[follow.key, follow.title]] : [])),
      watched: row.follows.filter((follow) => follow.kind === 'watched').map((follow) => follow.key)
    };
  }

  /**
   * Words which people and agents changed their status since the last push
   *
   * The first look only notes what everyone has. The line names who, never
   * the status itself. A change of a person wakes, one of an agent waits for
   * a push, since agents change theirs often. It is kept in memory, so a
   * restart starts over, `status` always reads it new.
   *
   * @private
   * @param {string} agent - 8 characters of the agent, whose own change is left out
   * @param {number} [maxAgeMs] - How old the board may be, the push interval of the agent
   * @returns {Promise<StatusChanges>} Line, empty when nothing changed or nothing is read
   */
  private async getStatusChanges(agent: string, maxAgeMs = this.intervalMs): Promise<StatusChanges> {
    try {
      const board = await this.store.getStatusBoard(maxAgeMs);
      const seen = this.statusSeen;
      const next = new Map(board.map((row) => [row.id, row.status]));
      const changed = board.filter((row) => row.id !== agent && seen?.has(row.id) && seen.get(row.id) !== row.status);
      if (!seen || changed.length === 0) {
        this.statusSeen = next;
        return { line: '', seen: next, wakes: false };
      }
      const names = changed.map((row) => `${row.name.replace(Inbox.namePattern, '').slice(0, Inbox.maxNameChars)}@${row.id}`);
      const what = changed.length === 1 ? 'status update' : 'status updates';
      return {
        line: `\u25cb ${changed.length} ${what} from ${names.join(', ')}`,
        seen: next,
        wakes: changed.some((row) => /^[UW]/.test(row.id))
      };
    } catch (error) {
      console.error('Statuses not read:', Failure.getReason(error));
      return { line: '', seen: this.statusSeen, wakes: false };
    }
  }

  /**
   * Groups the unread messages of an agent by thread
   *
   * The events come from the table, where any computer that can write can
   * write anything. So each row is checked like a Slack event: its shape,
   * a `ts` not ahead of now, since once read it would become the read mark
   * of its thread and every real post after it would count as read, the
   * senders of `SLACK_NOTIFY_FROM`, and each value that reaches a session in
   * a push line is kept only in the form a live record has.
   *
   * @private
   * @param {string} agent - First 8 characters of the session UUID
   * @param {AgentState} state - What the agent follows and has read
   * @returns {Promise<Notification[]>} One entry per thread or channel, oldest unread posts first
   * @throws {Error} When the database cannot be reached
   */
  private async getUnread(agent: string, state: AgentState): Promise<Notification[]> {
    const id = await this.getId(agent);
    if (!id) {
      return [];
    }
    const own = `Claude@${agent}`;
    const posts = new Map<string, Notification>();
    const mutes = await this.getMuted(id);
    for (const row of await this.getRows(agent, id)) {
      const sender = Inbox.getSender(row.from);
      const writer = typeof row.author === 'string' && Inbox.authorPattern.test(row.author) ? row.author : undefined;
      const label = writer ?? (sender && /^[UW]/.test(sender) ? `<@${sender}>` : undefined);
      const windows = label ? mutes.get(label) : undefined;
      if (windows && Message.isInWindows(row.ts, windows)) {
        continue;
      }
      const key = Inbox.getKey(row.channel, row.threadTs);
      const read = state.read[key];
      const first = typeof row.first === 'string' && Inbox.stampPattern.test(row.first) ? row.first : row.ts;
      const before = (Number(first) - 0.000001).toFixed(6);
      const since = read === undefined || Time.isNewer(before, read) ? before : read;
      const entry = posts.get(key) ?? {
        addressed: false,
        channel_id: row.channel,
        count: 0,
        forYou: 0,
        from: [],
        latestTs: row.ts,
        since,
        thread_ts: row.threadTs
      };
      const named = typeof row.name === 'string'
        ? row.name.replace(Inbox.namePattern, '').trim().slice(0, Inbox.maxNameChars)
        : '';
      const chosen = writer && typeof row.authorName === 'string' && Inbox.chosenPattern.test(row.authorName)
        ? `${row.authorName}@${writer.slice(-8)}`
        : writer;
      const person = !writer && sender && /^[UW]/.test(sender) ? (named ? `${named.split(' ')[0]}@${sender}` : `<@${sender}>`) : undefined;
      const from = chosen ?? person ?? (named || sender);
      const added = row.added?.some((name) => name === own || name === Message.workspace) ?? false;
      const mine = row.postTs ? added || !writer : row.to.includes(own) || row.to.includes(Message.workspace);
      const known = row.postTs ? entry.edited?.find((edit) => edit.postTs === row.postTs) : undefined;
      entry.addressed = entry.addressed || mine;
      const asked = row.postTs ? added : mine && !row.reaction;
      if (person && asked) {
        entry.called = true;
      }
      entry.forYou += mine && !known?.wakes ? 1 : 0;
      entry.count += known ? 0 : 1;
      entry.latestTs = Time.isNewer(row.ts, entry.latestTs) ? row.ts : entry.latestTs;
      if (known) {
        known.added = known.added || added;
        known.ts = Time.isNewer(row.ts, known.ts) ? row.ts : known.ts;
        known.wakes = known.wakes || mine;
      } else if (row.postTs) {
        entry.edited = [...(entry.edited ?? []), { added, first: row.ts, postTs: row.postTs, ts: row.ts, wakes: mine }];
      }
      if (row.postTs) {
        entry.quiet = entry.edited?.filter((edit) => !edit.wakes).length;
        entry.reactedTs = entry.reactedTs && Time.isNewer(entry.reactedTs, row.ts) ? entry.reactedTs : row.ts;
      }
      if (row.reaction) {
        entry.reactions = (entry.reactions ?? 0) + 1;
        entry.reactedTs = entry.reactedTs && Time.isNewer(entry.reactedTs, row.ts) ? entry.reactedTs : row.ts;
      }
      if (from && !entry.from.includes(from)) {
        entry.from.push(from);
      }
      posts.set(key, entry);
    }
    return [...posts.values()];
  }

  /**
   * Time a whisper was written, with its offset
   *
   * @private
   * @param {number} waitedMs - How long it waited, in milliseconds
   * @returns {string | undefined} Time in the zone of this computer
   */
  private getWritten(waitedMs: number): string | undefined {
    return Time.toServerLocal(new Date(Date.now() - waitedMs));
  }

  /**
   * Whether an entry holds only edits a push already pointed at
   *
   * A post is pointed at once until its edit is read, however often it is
   * edited, and once more when a later edit is the first to wake. After a read the first unread edit is newer than the one pointed
   * at, so the next edit is pointed at again.
   *
   * @private
   * @param {Notification} entry - Thread with unread posts
   * @returns {boolean} Whether there is nothing to point at
   */
  private isPointed(entry: Notification): boolean {
    const edits = entry.edited ?? [];
    return edits.length === entry.count && edits.every((edit) => {
      const pointed = this.pushedEdits.get(edit.postTs);
      return pointed !== undefined && (pointed.wakes || !edit.wakes) && !Time.isNewer(edit.first, pointed.ts);
    });
  }

  /**
   * Tells whether a status is a role, one that holds nothing and has no end
   *
   * `blocked` is left out, since what blocked may be solved by the time a
   * timed status ends.
   *
   * @private
   * @static
   * @param {string} [name] - Name of the status
   * @returns {boolean} True for a role to name again
   */
  private static isRole(name?: string): boolean {
    const status = Status.get(name);
    if (!status || status.name === 'available' || status.name === 'blocked') {
      return false;
    }
    return !status.timed && status.minutes === 0;
  }

  /**
   * Posts one message to the session's inbox socket, pointing at the unread
   * posts
   *
   * Unread posts after a quiet spell go at once, then nothing for the interval,
   * the one the agent chose, never under `intervalMs`, and the next message has one line
   * for each thread with unread posts. Choosing an interval starts the quiet. A
   * thread is pointed at once for what it holds, and again when a newer post
   * arrives, read or not, so one unread thread never silences what comes after.
   * A write that fails is tried again on the next scans, `maxPushTries` times.
   * The lines carry no message text and no token. One scan runs at a time, and
   * a database that does not answer skips the scan.
   *
   * @private
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  private async push(): Promise<void> {
    const socketPath = this.socketPath;
    if (!socketPath || !this.sessionId) {
      return;
    }
    const agent = this.sessionId.slice(0, 8);
    const state = await this.getState(agent);
    const focused = (state.focusUntil ?? 0) > Date.now();
    const reach = focused ? (Status.get(state.focusType) ?? Status.get('rest'))?.reach ?? 'none' : 'all';
    const forPeople = focused && Status.isForPeople(state.focusType);
    const quiet = this.getPace(state) - (Date.now() - Math.max(this.lastPush, state.quietFrom ?? 0));
    if (!state.left) {
      // A chime is no person, it waits like the posts of peers.
      await this.pushPrivate(socketPath, this.sessionId, state, forPeople ? 'none' : reach);
    }
    if (state.left || reach === 'none') {
      return;
    }
    if (quiet > 0) {
      this.schedulePush(quiet);
      return;
    }
    const posts = await this.getUnread(agent, state);
    const { keys, lines, marks } = this.getPushLines(posts, reach, forPeople);
    const changes = await this.getStatusChanges(agent, this.getPace(state));
    if (keys.length === 0 && !(changes.wakes && reach === 'all')) {
      return;
    }
    for (const [key, ts] of marks) {
      this.pushed.set(key, ts);
    }
    for (const entry of posts) {
      if (keys.includes(Inbox.getKey(entry.channel_id, entry.thread_ts))) {
        for (const edit of entry.edited ?? []) {
          this.pushedEdits.set(edit.postTs, { ts: edit.ts, wakes: edit.wakes });
        }
      }
    }
    this.lastPush = Date.now();
    const quo = focused ? undefined : state.statusQuo;
    const { named, text: footer } = await this.getFooter(quo);
    const alone = lines.length === 0;
    const notice = alone ? `${Time.toServerLocal(new Date())} Slack: ${changes.line.slice(2)}` : changes.line;
    const body = [...lines, ...(changes.line ? [notice] : []), ...(footer ? [footer] : [])].join('\n');
    const message = Message.getEnvelope(socketPath, body, randomUUID());
    const socket = createConnection(socketPath, () => {
      for (const key of keys) {
        this.failures.delete(key);
      }
      socket.end(`${JSON.stringify(message)}\n`);
      this.statusSeen = changes.seen;
      if (named) {
        void this.clearStatusQuo(agent);
      }
    });
    socket.on('error', (error) => {
      this.lastPush = 0;
      for (const key of keys) {
        const failures = (this.failures.get(key) ?? 0) + 1;
        this.failures.set(key, failures);
        if (failures < Inbox.maxPushTries) {
          this.pushed.delete(key);
        }
      }
      console.error('Push failed:', error.message);
    });
    socket.unref();
  }

  /**
   * Writes the chimes waiting for the agent to the session socket
   *
   * A chime is an event of the calendar that came due. It is claimed before it
   * is written and written once, as a whisper is, and it arrives from
   * `Calendar` with the words of its note, and a line that says how late it
   * is when it waited a minute or more. The caller does not call it for an
   * agent whose status or leave holds the pushes back, and the chime waits in
   * the table.
   *
   * @private
   * @param {string} socketPath - Inbox socket of the session
   * @param {string} sessionId - Session UUID of the agent
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  private async pushChimes(socketPath: string, sessionId: string): Promise<void> {
    const rows = await this.store.claimChimes(sessionId, Inbox.maxChimes);
    const agent = sessionId.slice(0, 8);
    let quo: string | undefined;
    try {
      quo = rows.length > 0 ? await this.getStatusQuo(agent, true) : undefined;
    } catch (error) {
      await this.store.releaseChimes(rows.map((row) => row.id));
      throw error;
    }
    for (const [index, row] of rows.entries()) {
      const named = index === 0 && quo !== undefined;
      const head = { at: Time.toServerLocal(new Date()), ...(named ? { quo } : {}) };
      const body = Calendar.getBody(row.note, row.late, row.rings, row.names, head);
      const envelope = Message.getEnvelope(socketPath, body, row.id, { name: 'Calendar' });
      const release = () => this.store.releaseChimes([row.id]);
      const sent = named ? () => void this.clearStatusQuo(agent) : undefined;
      this.writeMessage(socketPath, envelope, `chime:${row.id}`, 'Chime', release, sent);
    }
  }

  /**
   * Writes the whispers and chimes waiting for the agent to the session socket
   *
   * A whisper is held back from a muted agent and a chime from one whose status
   * lets nothing through. A failure is logged once, and the unread posts go on,
   * and the log says when the reads work again.
   *
   * @private
   * @param {string} socketPath - Inbox socket of the session
   * @param {string} sessionId - Session UUID of the agent
   * @param {AgentState} state - State of the agent
   * @param {string} reach - Whose posts get through
   * @returns {Promise<void>}
   */
  private async pushPrivate(socketPath: string, sessionId: string, state: AgentState, reach: string): Promise<void> {
    try {
      if (!state.muted) {
        await this.pushWhispers(socketPath, sessionId);
      }
      if (reach !== 'none') {
        await this.pushChimes(socketPath, sessionId);
      }
      if (this.whisperFailed) {
        this.whisperFailed = false;
        console.error('Whispers and chimes are read again');
      }
    } catch (error) {
      if (!this.whisperFailed) {
        this.whisperFailed = true;
        console.error('Whispers and chimes skipped, the unread posts go on:', Failure.getReason(error));
      }
    }
  }

  /**
   * Writes the whispers waiting for the agent to the session socket
   *
   * Each whisper is claimed before it is written, so a start and a notification
   * that look at once deliver it once. A write that fails before the socket
   * connected gives the whisper back, since nothing reached the session, up to
   * `maxPushTries` times. Once connected, a failure is lost, the price of never
   * delivering twice. A whisper goes at once and not through the interval of
   * the pushes, since it is one message to one agent. The caller does not call
   * it for an agent whose leave, or a focus with `whisper` false, holds it
   * back, and the whisper waits in the table. A failure here is the caller's to
   * catch, so a whisper never costs the unread posts a push.
   *
   * @private
   * @param {string} socketPath - Inbox socket of the session
   * @param {string} sessionId - Session UUID of the agent
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  private async pushWhispers(socketPath: string, sessionId: string): Promise<void> {
    for (const row of await this.store.claimWhispers(sessionId, Inbox.maxWhispers)) {
      const body = Message.getBody(row.body, row.waited, this.getWritten(row.waited));
      const envelope = Message.getEnvelope(socketPath, body, row.id, { name: await this.getCalled(row.from) });
      const release = () => this.store.releaseWhispers([row.id]);
      this.writeMessage(socketPath, envelope, `whisper:${row.id}`, 'Whisper', release);
    }
  }

  /**
   * Writes a message that is owed to the session socket, once
   *
   * A write that fails before the socket connected gives the message back,
   * since nothing reached the session, up to `maxPushTries` times. Once
   * connected, a failure is lost, the price of never delivering twice.
   *
   * @private
   * @param {string} socketPath - Inbox socket of the session
   * @param {MessageEnvelope} envelope - The message to write
   * @param {string} key - What the tries are counted by
   * @param {string} label - What the message is, for the log
   * @param {() => Promise<void>} release - Gives the message back to the table
   * @param {() => void} [sent] - Runs once the socket connected
   * @returns {void}
   */
  private writeMessage(
    socketPath: string,
    envelope: MessageEnvelope,
    key: string,
    label: string,
    release: () => Promise<void>,
    sent?: () => void
  ): void {
    let connected = false;
    const socket = createConnection(socketPath, () => {
      connected = true;
      this.failures.delete(key);
      socket.end(`${JSON.stringify(envelope)}\n`);
      sent?.();
    });
    socket.on('error', (error) => {
      console.error(`${label} not written:`, error.message);
      const failures = (this.failures.get(key) ?? 0) + 1;
      if (connected || failures >= Inbox.maxPushTries) {
        this.failures.delete(key);
        return;
      }
      this.failures.set(key, failures);
      release().catch((failure) => console.error(`${label} not given back:`, Failure.getReason(failure)));
    });
    socket.unref();
  }

  /**
   * Gets the chimes held for an agent that takes no push
   *
   * An agent with a socket is pushed its chimes by its own server, so this is
   * for a Claude Desktop chat or a session that does not push. A read claims
   * each chime, at most once, as a push does, and gives its note. A look,
   * `peek`, claims nothing and gives how late each is, so the read that
   * follows still finds it. An agent the server has no row for has none.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {boolean} peek - Look at the chimes without taking them
   * @param {Release[]} [releases] - Gets what gives back a claim, for a call that fails after it
   * @returns {Promise<HeldChime[]>} Chimes waiting, the earliest first
   * @throws {Error} When the database cannot be reached
   */
  async getChimes(agent: string, peek: boolean, releases: Release[] = []): Promise<HeldChime[]> {
    const id = await this.getId(agent);
    if (!id) {
      return [];
    }
    if (peek) {
      return (await this.store.peekChimes(id, Inbox.maxChimes)).map((row) => ({
        late: Message.getAge(row.late)
      }));
    }
    const claimed = await this.store.claimChimes(id, Inbox.maxChimes);
    releases.push(() => this.store.releaseChimes(claimed.map((row) => row.id)));
    return Promise.all(claimed.map(async (row) => ({
      text: Calendar.getBody(row.note, row.late, row.rings, row.names, { at: Time.toServerLocal(new Date()) })
    })));
  }

  /**
   * Gets the posts of a thread edited since the agent read them
   *
   * A thread read hands them back beside the new ones, since an edited post is
   * older than the mark and the read from the mark does not reach it.
   *
   * @param {string} channelId - Channel id
   * @param {string} threadTs - Parent message timestamp
   * @param {string} [agent] - Agent id
   * @returns {Promise<string[]>} Timestamps of the posts
   * @throws {Error} When the database cannot be reached, so a read never marks
   *   an edit it could not look up
   */
  async getEdited(channelId: string, threadTs: string, agent = this.sessionId?.slice(0, 8)): Promise<string[]> {
    if (!agent) {
      return [];
    }
    const posts = await this.getUnread(agent, await this.getState(agent));
    const entry = posts.find((item) => Inbox.getKey(item.channel_id, item.thread_ts) === Inbox.getKey(channelId, threadTs));
    return (entry?.edited ?? []).map((edit) => edit.postTs);
  }

  /**
   * Gives the shortest time between two pushes, the setting of the workspace
   *
   * @returns {number} Milliseconds
   */
  getInterval(): number {
    return this.intervalMs;
  }

  /**
   * Emoji of the status of an agent, for the name of a post sent now
   *
   * A status that ended is not shown, and an agent with no row, or a database
   * that does not answer, has none, which reads as available.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @returns {Promise<string | undefined>} Emoji, `undefined` while the agent is available
   */
  async getLamp(agent: string): Promise<string | undefined> {
    try {
      const state = await this.getState(agent);
      return Status.getLamp(state.left === 'said' ? { ...state, left: undefined } : state, Date.now());
    } catch (error) {
      console.error('Lamp skipped:', Failure.getReason(error));
      return undefined;
    }
  }

  /**
   * Gets when the next event of an agent that has `turn` is due
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @returns {Promise<string | undefined>} A whole minute with its offset, `undefined` when there is none
   * @throws {Error} When the database cannot be reached
   */
  async getNextDue(agent: string): Promise<string | undefined> {
    const id = await this.getId(agent);
    return id ? this.store.getNextDue(id) : undefined;
  }

  /**
   * Gets the unread posts of an agent, waiting for some when asked to
   *
   * Nothing is marked read here: reading the thread does that, or `setRead()`.
   * While it waits it asks for the unread posts again every `waitStepMs`, with
   * the state read once: nothing in it changes while an agent waits.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {number} waitSeconds - How long to wait when there is no unread post
   * @param {AbortSignal} signal - Cancellation signal of the tool call
   * @returns {Promise<Notification[]>} One entry per thread or channel
   * @throws {Error} When the database cannot be reached
   */
  async getNotifications(agent: string, waitSeconds: number, signal: AbortSignal): Promise<Notification[]> {
    const end = Date.now() + waitSeconds * 1000;
    const state = await this.getState(agent);
    let posts = await this.getUnread(agent, state);
    while (posts.every((entry) => entry.quiet === entry.count) && Date.now() < end && !signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, Inbox.waitStepMs));
      posts = await this.getUnread(agent, state);
    }
    return posts;
  }

  /**
   * Gets the time of the newest unread reaction of a thread
   *
   * A read marks up to the newest message, which is older than a reaction, so
   * without this the reaction would stay unread.
   *
   * @param {string} channelId - Channel id
   * @param {string} threadTs - Parent message timestamp
   * @param {string} [agent] - Agent id
   * @returns {Promise<string | undefined>} Time of the reaction, `undefined` without one or when not read
   */
  async getReactedTs(channelId: string, threadTs: string, agent = this.sessionId?.slice(0, 8)): Promise<string | undefined> {
    if (!agent) {
      return undefined;
    }
    try {
      const posts = await this.getUnread(agent, await this.getState(agent));
      return posts.find((item) => Inbox.getKey(item.channel_id, item.thread_ts) === Inbox.getKey(channelId, threadTs))?.reactedTs;
    } catch (error) {
      console.error('Unread reactions not read:', Failure.getReason(error));
      return undefined;
    }
  }

  /**
   * Where the unread posts of a thread start for an agent
   *
   * The same `since` a push gives. A database that does not answer is logged
   * and answers nothing, since the post that asks was already sent.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {string} channelId - Channel id
   * @param {string} threadTs - Parent message timestamp
   * @returns {Promise<string | undefined>} Timestamp to read after, nothing without unread posts
   */
  async getStart(agent: string, channelId: string, threadTs: string): Promise<string | undefined> {
    try {
      const posts = await this.getUnread(agent, await this.getState(agent));
      return posts.find((entry) => entry.channel_id === channelId && entry.thread_ts === threadTs)?.since;
    } catch (error) {
      console.error('Unread posts not looked for:', Failure.getReason(error));
      return undefined;
    }
  }

  /**
   * Status of the agent this process serves
   *
   * Present while a status lasts or a leave is on. History and posting tools
   * return it at the end of an answer, so it is never older than the
   * clock.
   *
   * @returns {Promise<string | undefined>} Status, nothing without one
   */
  async getStatus(): Promise<string | undefined> {
    if (!this.sessionId) {
      return undefined;
    }
    const agent = this.sessionId.slice(0, 8);
    try {
      const state = await this.getState(agent);
      return state.left || (state.focusUntil ?? 0) > Date.now() ? this.getLine(state) : undefined;
    } catch (error) {
      console.error('Status skipped:', Failure.getReason(error));
      return undefined;
    }
  }

  /**
   * Gives the word of the status a timed status replaced, for an agent that
   * takes no push
   *
   * A read gives it once, a look, `peek`, leaves it for the next read.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {boolean} peek - Whether to leave it in place
   * @param {Release[]} [releases] - Gets what puts it back, for a call that fails after it
   * @returns {Promise<string | undefined>} Word of the status, nothing while a status lasts or none was replaced
   * @throws {Error} When the database cannot be reached
   */
  async getStatusQuo(agent: string, peek: boolean, releases: Release[] = []): Promise<string | undefined> {
    const state = await this.getState(agent);
    const word = (state.focusUntil ?? 0) > Date.now() || state.left ? undefined : Status.get(state.statusQuo)?.word;
    if (word && !peek) {
      await this.clearStatusQuo(agent);
      releases.push(async () => {
        const id = await this.getId(agent);
        if (id) {
          await this.store.setAgentState(id, { statusQuo: state.statusQuo });
        }
      });
    }
    return word;
  }

  /**
   * Gets the whispers held for an agent that takes no push
   *
   * An agent with a socket is pushed its whispers by its own server, so this
   * is for a Claude Desktop chat or a session that does not push. A read
   * claims each whisper, at most once, as a push does, and gives its text. A
   * look, `peek`, claims nothing and gives who wrote each and how long it
   * waited, so the read that follows still finds it. An agent the server has
   * no row for has none.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {boolean} peek - Look at the whispers without taking them
   * @param {Release[]} [releases] - Gets what gives back a claim, for a call that fails after it
   * @returns {Promise<HeldWhisper[]>} Whispers waiting, oldest first
   * @throws {Error} When the database cannot be reached
   */
  async getWhispers(agent: string, peek: boolean, releases: Release[] = []): Promise<HeldWhisper[]> {
    const id = await this.getId(agent);
    if (!id) {
      return [];
    }
    if (peek) {
      const held = await this.store.peekWhispers(id, Inbox.maxWhispers);
      return Promise.all(held.map(async (row) => ({
        from: await this.getCalled(row.from),
        waited: Message.getAge(row.waited)
      })));
    }
    const claimed = await this.store.claimWhispers(id, Inbox.maxWhispers);
    releases.push(() => this.store.releaseWhispers(claimed.map((row) => row.id)));
    return Promise.all(claimed.map(async (row) => ({
      from: await this.getCalled(row.from),
      text: Message.getBody(row.body, row.waited, this.getWritten(row.waited))
    })));
  }

  /**
   * Schedules the push of the unread posts, a moment from now
   *
   * Several events written together give one push, and one push runs at a
   * time. A push held back by the interval asks to run again when it ends.
   * A push already set to come sooner is kept, so events that keep arriving
   * cannot put it off past `pushMs`.
   *
   * @param {number} [delay] - Milliseconds to wait, `pushMs` by default
   * @returns {void}
   */
  schedulePush(delay = Inbox.pushMs): void {
    if (!this.socketPath || !this.sessionId) {
      return;
    }
    const at = Date.now() + delay;
    if (this.pushTimer && this.pushAt <= at) {
      return;
    }
    clearTimeout(this.pushTimer);
    this.pushAt = at;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = undefined;
      if (this.pushing) {
        this.schedulePush();
        return;
      }
      this.pushing = true;
      this.push()
        .catch((error) => console.error('Push skipped:', Failure.getReason(error)))
        .finally(() => {
          this.pushing = false;
        });
    }, delay);
    this.pushTimer.unref();
  }

  /**
   * Notes the session UUID of an agent this process serves
   *
   * The unread posts go by 8 characters, the rows of the store by the
   * whole UUID, so an agent is stored only once a call gave it.
   *
   * @param {string} id - Session UUID
   * @returns {void}
   */
  setAgent(id: string): void {
    if (Inbox.uuidPattern.test(id)) {
      this.ids.set(id.slice(0, 8), id);
    }
  }

  /**
   * Moves a leave one step when its goodbye or its end was posted
   *
   * Called after a post went out, never before: the first post after a
   * `leave` is the goodbye and wears `Away`, the one after it ends the leave.
   * A post that failed counts for nothing, and only the agent's own post
   * moves it, a subagent shows the lamp of its agent and changes nothing.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @returns {Promise<void>}
   */
  async setLeaveStep(agent: string): Promise<void> {
    try {
      const id = await this.getId(agent);
      if (id) {
        await this.store.setAgentLeave(id);
      }
    } catch (error) {
      console.error('Leave step not saved:', Failure.getReason(error));
    }
  }

  /**
   * Moves the channel mark over the opener of a thread that was just read
   *
   * The opener of a thread is a post of its channel, so a read of the thread
   * that returned it leaves it unread there. A mark covers everything before
   * it, so it moves only when the opener is the oldest unread post of the
   * channel.
   *
   * @param {string} channelId - Channel id
   * @param {string} threadTs - Thread read, the time of its opener
   * @param {string} [agent] - First 8 characters of the session UUID, the agent of this process by default
   * @returns {Promise<void>}
   */
  async setOpenerRead(
    channelId: string,
    threadTs: string,
    agent = this.sessionId?.slice(0, 8)
  ): Promise<void> {
    if (!agent || !Time.isMark(channelId, threadTs, Date.now(), Inbox.markAheadSeconds)) {
      return;
    }
    try {
      const id = await this.getId(agent);
      if (!id) {
        return;
      }
      const oldest = (await this.getRows(agent, id)).find((row) => row.channel === channelId && !row.threadTs);
      if ((oldest?.first ?? oldest?.ts) !== threadTs) {
        return;
      }
      await this.store.setFollows(id, { add: [], marks: { [channelId]: threadTs }, remove: [] });
      this.failures.delete(channelId);
      this.schedulePush();
    } catch (error) {
      this.unsaved.set(agent, error);
      console.error('Read mark not saved:', Failure.getReason(error));
    }
  }

  /**
   * Records that an agent read a thread or a channel up to a message
   *
   * The table moves a mark forward only. A timestamp ahead of now is not
   * kept. A failure is logged and the read goes on.
   *
   * A read with a `since` that jumped over an unread post has a hole behind it,
   * and moving the mark over the hole would make unread posts of posts nobody
   * read stop being unread posts. So a read moves the mark only when it started
   * at or before the `since` the server would hand out itself: the `since` of
   * the unread posts entry of that thread or channel, the one a push gives, a
   * microsecond before its first new post, and the mark when nothing is new
   * there. The unread posts come from the same list the push reads, with its
   * filters, so the two never disagree.
   *
   * A read that leaves the mark also forgets what the push pointed at in that
   * thread or channel. The push points at the same posts only once, so without
   * this a read with a wrong `since` would keep its unread posts until a newer
   * post. The next push points at it again, with the `since` to read from.
   *
   * @param {string} channelId - Channel id
   * @param {string} ts - Newest message read
   * @param {string} [threadTs] - Thread read
   * @param {string} [agent] - First 8 characters of the session UUID, the agent of this process by default
   * @param {string} [since] - Where the read started, or what it skipped to, left out for a whole read
   * @returns {Promise<string | undefined>} Where to read from for the mark to move, present only when this read left it
   */
  async setRead(
    channelId: string,
    ts: string,
    threadTs?: string,
    agent = this.sessionId?.slice(0, 8),
    since?: string
  ): Promise<string | undefined> {
    const key = Inbox.getKey(channelId, threadTs);
    const stamped = since === undefined || Inbox.stampPattern.test(since);
    if (!agent || !Time.isMark(key, ts, Date.now(), Inbox.markAheadSeconds) || !stamped) {
      return undefined;
    }
    try {
      const id = await this.getId(agent);
      if (id && since !== undefined) {
        const state = await this.getState(agent);
        const posts = await this.getUnread(agent, state);
        const entry = posts.find((item) => Inbox.getKey(item.channel_id, item.thread_ts) === key);
        const start = entry?.since ?? state.read[key];
        if (start !== undefined && Time.isNewer(since, start)) {
          this.pushed.delete(key);
          this.schedulePush();
          return entry ? start : undefined;
        }
      }
      if (id) {
        await this.store.setFollows(id, { add: [], marks: { [key]: ts }, remove: [] });
        this.failures.delete(key);
        this.schedulePush();
      }
    } catch (error) {
      this.unsaved.set(agent, error);
      console.error('Read mark not saved:', Failure.getReason(error));
    }
    return undefined;
  }

  /**
   * Follows the thread an agent posted in
   *
   * @param {string | undefined} author - Reader prefix of the post, only `Claude@<id>` is followed
   * @param {string} channelId - Channel id
   * @param {string} threadTs - Thread of the post, or the post that may start one
   * @returns {Promise<void>}
   */
  async setThread(author: string | undefined, channelId: string, threadTs: string): Promise<void> {
    const agent = Inbox.claudePattern.exec(author ?? '')?.[1];
    if (!agent) {
      return;
    }
    try {
      const id = await this.getId(agent);
      if (id) {
        const add = [{ key: Inbox.getKey(channelId, threadTs), kind: 'followed' as const }];
        await this.store.setFollows(id, { add, marks: {}, remove: [] });
      }
    } catch (error) {
      this.unsaved.set(agent, error);
      console.error('Thread not followed:', Failure.getReason(error));
    }
  }

  /**
   * Moves the marks of the threads a channel read returned whole
   *
   * Only a thread with a mark or with unread posts moves, only forward, and
   * only when the read started at or before it, so a reply the read jumped over
   * stays unread. A thread left where it was is not pushed again for this.
   *
   * @param {string} channelId - Channel id
   * @param {ThreadRead[]} threads - Parent and newest reply of each thread returned whole
   * @param {string} since - Where the channel read started
   * @param {string} [agent] - First 8 characters of the session UUID, the agent of this process by default
   * @returns {Promise<void>}
   */
  async setThreadsRead(
    channelId: string,
    threads: ThreadRead[],
    since: string,
    agent = this.sessionId?.slice(0, 8)
  ): Promise<void> {
    if (!agent || threads.length === 0 || !Inbox.stampPattern.test(since)) {
      return;
    }
    try {
      const id = await this.getId(agent);
      if (!id) {
        return;
      }
      const state = await this.getState(agent);
      const posts = await this.getUnread(agent, state);
      const marks: Record<string, string> = {};
      for (const { latest, threadTs } of threads) {
        const key = Inbox.getKey(channelId, threadTs);
        const entry = posts.find((item) => Inbox.getKey(item.channel_id, item.thread_ts) === key);
        const start = entry?.since ?? state.read[key];
        // A channel read hands no edit back, so a thread with one keeps its mark.
        const covered = !entry?.edited && start !== undefined && !Time.isNewer(since, start) && Time.isNewer(latest, start);
        if (covered && Time.isMark(key, latest, Date.now(), Inbox.markAheadSeconds)) {
          marks[key] = latest;
        }
      }
      if (Object.keys(marks).length === 0) {
        return;
      }
      await this.store.setFollows(id, { add: [], marks, remove: [] });
      Object.keys(marks).forEach((key) => this.failures.delete(key));
      this.schedulePush();
    } catch (error) {
      this.unsaved.set(agent, error);
      console.error('Read marks not saved:', Failure.getReason(error));
    }
  }

  /**
   * Changes what an agent watches, its status or how often it is tapped
   *
   * Removing a thread also stops following it. Setting an interval starts a
   * quiet spell of that length, so nothing interrupts until it ends. A `next`
   * is taken and does nothing: a scheduled task prompt written before still
   * sends it at each turn, and a refused call there would stop an agent. A
   * focus reads the statuses when the server started without them, as it does
   * with the database down, so the names it asks for are never an empty list.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {WatchAction} action - What to do
   * @param {WatchOptions} options - Channel and thread to add or remove, or the interval in milliseconds
   * @returns {Promise<WatchResult>} The status and the interval, and what the action asks for: the threads on a `list`, what is watched on a `list`, an `add` and a `remove`, and the `removed` count of a `prune`
   * @throws {TypeError} When the action lacks what it needs
   * @throws {Error} When the database cannot be reached, or holds no status
   */
  async setWatch(agent: string, action: WatchAction, options: WatchOptions): Promise<WatchResult> {
    const { channelId, days, interval, threadTs, type, until } = options;
    if (action === 'focus' && !Status.get(type)) {
      Status.load(await this.store.getStatuses());
    }
    if (action === 'focus' && Status.getNames().length === 0) {
      throw new Error('The `status` table holds no status to focus on, run `update`');
    }
    const status = Status.get(type);
    if (action === 'focus' && (!status || status.name === 'available')) {
      throw new TypeError(`Pass the \`type\` as one of ${Status.getNames().join(', ')}, and \`resume\` to be available again`);
    }
    const open = action === 'focus' && until === undefined && status?.timed === false;
    const end = open
      ? status?.minutes ? Date.now() + status.minutes * 60000 : Status.noEnd
      : action === 'focus' && until
        ? Time.parseOffsetTime(until)
        : Number.NaN;
    if (action === 'focus' && (!Number.isFinite(end) || end <= Date.now())) {
      throw new TypeError(`Pass the \`until\` as a time to come, like '2027-04-02T09:00'`);
    }
    if (options.note !== undefined && (action !== 'focus' || end >= Status.noEnd)) {
      throw new TypeError('Pass a `note` only with a `focus` on a status that ends');
    }
    if (action === 'interval' && !interval) {
      throw new TypeError('Pass the `interval` in milliseconds');
    }
    if (action === 'prune' && !days) {
      throw new TypeError('Pass `days`, the days without a read after which a thread is dropped');
    }
    if (options.title !== undefined && (action !== 'add' || !threadTs)) {
      throw new TypeError('Pass a `title` only with an `add` of a thread, with its `thread_ts`');
    }
    if (options.title !== undefined && !Message.clean(options.title).trim()) {
      throw new TypeError('Pass a `title` with some text in it');
    }
    if ((action === 'add' || action === 'remove') && !channelId) {
      throw new TypeError('Pass the `channel_id` to add or remove');
    }
    const id = await this.getId(agent);
    if (!id) {
      throw new TypeError('Pass your session UUID as `uuid`, the database has no row for these 8 characters');
    }
    const key = Inbox.getKey(channelId ?? '', threadTs);
    const shows = action === 'focus' || action === 'resume';
    const prior = shows ? await this.getState(agent) : undefined;
    let pruned: string[] = [];
    if (action === 'focus') {
      const ends = end < Status.noEnd;
      const picked = !ends || Inbox.isRole(status?.name);
      const quo = picked ? null : Inbox.isRole(prior?.focusType) ? prior?.focusType : undefined;
      await this.store.deleteStatusRings(id);
      if (options.note !== undefined) {
        const zone = Time.getServerZone();
        const ring = Calendar.getEvent({ at: new Date(end).toISOString(), note: options.note, turn: true }, zone);
        await this.store.setCalendar(id, { ...ring, statusRing: true });
      }
      await this.store.setAgentState(id, {
        ...(quo === undefined ? {} : { statusQuo: quo }),
        left: null,
        status: status?.name ?? 'rest',
        until: new Date(end).toISOString(),
        whisper: options.whisper ?? status?.name !== 'rest'
      });
    } else if (action === 'leave') {
      await this.store.deleteStatusRings(id);
      const goodbye = { left: 'pending' as const, status: null, statusQuo: null, until: null, whisper: true };
      await this.store.setAgentState(id, goodbye);
    } else if (action === 'resume') {
      await this.store.deleteStatusRings(id);
      await this.store.setAgentState(id, { left: null, status: null, statusQuo: null, until: null, whisper: true });
    } else if (action === 'interval') {
      await this.store.setAgentState(id, { interval });
    } else if (action === 'add') {
      const title = Message.clean(options.title ?? '').trim();
      const state = await this.getState(agent);
      const followed = state.threads.includes(key) || state.watched.includes(key);
      const add = title && followed ? [] : [{ key, kind: 'watched' as const }];
      await this.store.setFollows(id, { add, marks: {}, remove: [], ...(title ? { titles: { [key]: title } } : {}) });
    } else if (action === 'prune') {
      pruned = await this.getDormant(agent, days ?? 0);
      const remove = pruned.map((key) => ({ key, kind: 'followed' as const }));
      await this.store.setFollows(id, { add: [], marks: {}, remove });
    } else if (action === 'remove') {
      const remove = [
        { key, kind: 'followed' as const },
        { key, kind: 'watched' as const }
      ];
      await this.store.setFollows(id, { add: [], marks: {}, remove });
    }
    const state = await this.getState(agent);
    const focused = (state.focusUntil ?? 0) > Date.now();
    const listed = action === 'list';
    const focusType = state.focusType ?? 'rest';
    const whispered = state.muted ? 'waits too' : 'still reaches you';
    const focus = {
      holds: `${Status.getHolds(focusType)}, a whisper ${whispered}`,
      type: focusType,
      ...((state.focusUntil ?? 0) >= Status.noEnd ? {} : { until: this.store.getTime(state.focusUntil ?? 0) })
    };
    const line = this.getLine(state);
    const getThread = (thread: string): WatchThread => ({
      key: thread,
      ...(state.read[thread] ? { read: this.store.getTime(Number(state.read[thread]) * 1000) } : {}),
      ...(state.titles[thread] ? { title: state.titles[thread] } : {})
    });
    return {
      interval: this.getPace(state),
      minimumInterval: this.intervalMs,
      ...(action === 'prune' ? { removed: pruned.length } : {}),
      ...(listed ? { threads: state.threads.map(getThread) } : {}),
      ...(focused ? focus : {}),
      status: line,
      ...(listed || action === 'add' || action === 'remove' ? { watched: state.watched.map(getThread) } : {})
    };
  }

  /**
   * Starts pushing, when push is on
   *
   * The process listens for the notification each written event and each
   * whisper sends, and looks for unread posts and whispers then. It also looks
   * every `scanMs`, since a notification is not stored and the listening has to
   * start again after the database was down, so the first push after an outage
   * can come a minute late.
   *
   * @returns {void}
   */
  start(): void {
    if (!this.socketPath || !this.sessionId) {
      return;
    }
    const look = () => {
      if (!this.listening) {
        this.listening = true;
        this.store.listen(() => this.schedulePush()).then(() => {
          if (this.listenFailed) {
            this.listenFailed = false;
            console.error('Push listens again');
          }
        }).catch((error) => {
          this.listening = false;
          if (!this.listenFailed) {
            this.listenFailed = true;
            console.error('Push not listening, unread posts wait for the scan of each minute:', Failure.getReason(error));
          }
        });
      }
      this.schedulePush();
    };
    void this.getStatusChanges(this.sessionId.slice(0, 8));
    look();
    this.timer = setInterval(look, Inbox.scanMs);
    this.timer.unref();
  }

  /**
   * Stops pushing
   *
   * @returns {void}
   */
  stop(): void {
    clearInterval(this.timer);
    clearTimeout(this.pushTimer);
  }

  /**
   * Gives, once, the last failed save of a read mark or followed thread
   *
   * A server of Claude Desktop serves every chat, so a failure is kept by the
   * agent it happened to, and only that agent is told.
   *
   * @param {string} [agent] - First 8 characters of the session UUID, the agent of this session when left out
   * @returns {unknown} What was thrown, `undefined` when nothing failed since it was last asked
   */
  takeUnsaved(agent = this.sessionId?.slice(0, 8)): unknown {
    if (!agent) {
      return undefined;
    }
    const failed = this.unsaved.get(agent);
    this.unsaved.delete(agent);
    return failed;
  }
}
