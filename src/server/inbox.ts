/**
 * Notifications of one agent, read from the `event` table
 *
 * Reads what each agent follows and has read from the tables, and tells
 * which events are news to them. In Claude Code it can also
 * post a pointer to the session's own inbox socket.
 *
 * @module server/inbox
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { Calendar } from '../lib/calendar.js';
import { Message, type MessageEnvelope } from '../lib/message.js';
import { Status } from '../lib/status.js';
import type { Client } from './client.js';

/**
 * What an agent follows and has read, keys are `channel` or `channel:thread_ts`
 */
type AgentState = {
  focusType?: string;
  focusUntil?: number;
  interval?: number;
  left?: 'pending' | 'said';
  quietFrom?: number;
  read: Record<string, string>;
  since: number;
  threads: string[];
  watched: string[];
};

/**
 * News of one thread or channel
 */
type Notification = {
  addressed: boolean;
  channel_id: string;
  count: number;
  from: string[];
  latestTs: string;
  since: string;
  thread_ts?: string;
};

/**
 * An alarm held for an agent that takes no push, an event of the calendar that rang
 *
 * A read gives the `text`, the note with a line on how late it is when it
 * waited a minute or more. A look, `peek`, gives how late it is and never
 * the note.
 */
export type HeldAlarm = {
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
export type HeldWhisper = {
  from: string;
  text?: string;
  waited?: string;
};

/**
 * What keeps the state of the agents, the database in practice
 */
type Store = Pick<Client, 'claimAlarms' | 'claimWhispers' | 'getAgentId' | 'getAgentState' | 'getNews' | 'getNextDue' | 'getTime' | 'listen' | 'peekAlarms' | 'peekWhispers' | 'releaseAlarms' | 'releaseWhispers' | 'setAgentLeave' | 'setAgentState' | 'setFollows'>;

/**
 * Notifications of the agents a server process serves
 *
 * The state of an agent, what it follows, what it read and the status it
 * set, is kept in the tables and read at the call that needs it. Nothing of
 * it is kept in a file, so two servers that serve one agent on a computer
 * write the same rows and neither overwrites the other. With the database
 * down a lamp reads `Available`, a read mark is not moved and a `watch` call
 * fails with one clear line.
 *
 * @class Inbox
 */
export class Inbox {
  private failures = new Map<string, number>();
  private ids = new Map<string, string>();
  private intervalMs: number;
  private lastPush = 0;
  private listening = false;
  private notifyFrom: string[];
  private pushed = new Map<string, string>();
  private pushing = false;
  private sessionId: string | undefined;
  private socketPath: string | undefined;
  private store: Store;
  private timer: NodeJS.Timeout | undefined;
  private wakeTimer: NodeJS.Timeout | undefined;
  private whisperFailed = false;
  private static readonly markAheadSeconds = 300;
  private static readonly maxNameChars = 40;
  private static readonly maxPushTries = 3;
  private static readonly maxPushWriters = 3;
  private static readonly maxWhispers = 10;
  private static readonly scanMs = 60000;
  private static readonly uuidPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  private static readonly waitStepMs = 2000;
  private static readonly wakeMs = 500;

  /**
   * Creates a new Inbox instance
   *
   * @param {Store} store - What keeps the state of the agents and the events
   * @param {string} [notifyFrom] - Comma separated user or bot ids, only their messages are news
   * @param {string} [sessionId] - Session UUID of the agent, known in Claude Code
   * @param {string} [socketPath] - Inbox socket of the session, set only when push is on
   * @param {number} [intervalMs] - Shortest time between two pushes, in milliseconds
   */
  constructor(store: Store, notifyFrom?: string, sessionId?: string, socketPath?: string, intervalMs = 60000) {
    this.intervalMs = intervalMs;
    this.notifyFrom = notifyFrom ? notifyFrom.split(',').map((id) => id.trim()).filter((id) => id.length > 0) : [];
    this.sessionId = sessionId;
    this.socketPath = socketPath;
    this.store = store;
    if (sessionId) {
      this.setAgent(sessionId);
    }
  }

  /**
   * Tells whether a read mark can be kept
   *
   * A timestamp ahead of now would, once it is the mark of a thread, make
   * every real post after it count as read, and a mark only moves forward,
   * so nothing would move it back.
   *
   * @private
   * @static
   * @param {string} key - `channel` or `channel:thread_ts`
   * @param {unknown} ts - Timestamp of the mark
   * @returns {boolean} True for a mark of the right shape, not ahead of now by more than `markAheadSeconds`
   */
  private static isMark(key: string, ts: unknown): ts is string {
    return /^[A-Z0-9]+(:\d+\.\d+)?$/.test(key) && typeof ts === 'string' && /^\d+\.\d+$/.test(ts) && Number(ts) <= Date.now() / 1000 + Inbox.markAheadSeconds;
  }

  /**
   * Compares two message timestamps
   *
   * @private
   * @static
   * @param {string} left - Message timestamp
   * @param {string} right - Message timestamp
   * @returns {boolean} True when `left` is newer
   */
  private static isNewer(left: string, right: string): boolean {
    return Number(left) > Number(right);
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
   * Status line of an agent
   *
   * @private
   * @param {AgentState} state - What the agent follows and has read
   * @param {string} agent - First 8 characters of the session UUID, ends the line
   * @returns {string} Line with the lamp, the word and the id
   */
  private getLine(state: AgentState, agent: string): string {
    return `\u2503 ${this.getTagOf(state)} \u25cb ${agent}`;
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
   * @returns {Promise<Notification[]>} One entry per thread or channel, oldest news first
   * @throws {Error} When the database cannot be reached
   */
  private async getNews(agent: string, state: AgentState): Promise<Notification[]> {
    const id = await this.getId(agent);
    if (!id) {
      return [];
    }
    const own = `Claude@${agent}`;
    const prefix = /^[A-Z][A-Za-z ]*@[0-9a-f]{8}$/;
    const stamp = /^\d+\.\d+$/;
    const ahead = Date.now() / 1000 + Inbox.markAheadSeconds;
    const news = new Map<string, Notification>();
    for (const row of await this.store.getNews(id, own)) {
      if (typeof row?.channel !== 'string' || !/^[A-Z0-9]+$/.test(row.channel) || typeof row.ts !== 'string' || !stamp.test(row.ts) || !Array.isArray(row.to) || Number(row.ts) > ahead) {
        continue;
      }
      if (row.threadTs !== undefined && (typeof row.threadTs !== 'string' || !stamp.test(row.threadTs) || Number(row.threadTs) > ahead)) {
        continue;
      }
      const sender = typeof row.from === 'string' && /^[A-Z0-9]+$/.test(row.from) ? row.from : undefined;
      if (this.notifyFrom.length > 0 && !this.notifyFrom.includes(sender ?? '')) {
        continue;
      }
      const key = row.threadTs ? `${row.channel}:${row.threadTs}` : row.channel;
      const read = state.read[key];
      const entry = news.get(key) ?? { addressed: false, channel_id: row.channel, count: 0, from: [], latestTs: row.ts, since: read ?? (Number(row.ts) - 0.000001).toFixed(6), thread_ts: row.threadTs };
      const named = typeof row.name === 'string' ? row.name.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, Inbox.maxNameChars) : '';
      const from = (typeof row.signature === 'string' && prefix.test(row.signature) ? row.signature : undefined) ?? (named || sender);
      entry.addressed = entry.addressed || row.to.includes(own);
      entry.count++;
      entry.latestTs = Inbox.isNewer(row.ts, entry.latestTs) ? row.ts : entry.latestTs;
      if (from && !entry.from.includes(from)) {
        entry.from.push(from);
      }
      news.set(key, entry);
    }
    return [...news.values()];
  }
  /**
   * Reads the state of an agent from its rows
   *
   * A status that ended is not carried, so the lamp is never older than the
   * clock. A status that is not timed, like `hold`, ends after its minutes
   * and shows no end. An agent with no row follows nothing, and its news
   * starts now, so nobody wakes to every event of the room.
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
      return { read: {}, since: Date.now() * 1000, threads: [], watched: [] };
    }
    const until = row.until ? Date.parse(row.until) : 0;
    const status = until > Date.now() ? Status.get(row.status) : undefined;
    return {
      ...(status && status.name !== 'available' ? { focusType: status.name, focusUntil: until } : {}),
      ...(row.interval ? { interval: row.interval } : {}),
      ...(row.left ? { left: row.left } : {}),
      ...(row.quiet ? { quietFrom: Date.parse(row.quiet) } : {}),
      read: row.marks,
      since: Date.parse(row.created) * 1000,
      threads: row.follows.filter((follow) => follow.kind === 'followed').map((follow) => follow.key),
      watched: row.follows.filter((follow) => follow.kind === 'watched').map((follow) => follow.key)
    };
  }

  /**
   * Says what a status holds, so a wrong pick is seen when it is made
   *
   * @private
   * @param {string} type - Name of the status
   * @returns {string | undefined} What it lets through, `undefined` for a name that is no status
   */
  private getHolds(type: string): string | undefined {
    const status = Status.get(type);
    if (!status) {
      return undefined;
    }
    if (status.reach === 'none') {
      return `${status.word} holds every push, a post that names you too`;
    }
    return status.reach === 'named' ? `${status.word} lets a post that names you wake you, the rest of the room waits` : `${status.word} holds nothing`;
  }

  /**
   * Lamp of an agent without its id
   *
   * @private
   * @param {AgentState} state - What the agent follows and has read
   * @returns {string} Lamp, word and end time, `🟢 Available` without a focus
   */
  private getTagOf(state: AgentState): string {
    if (state.left) {
      return '\u26aa **Away**';
    }
    if ((state.focusUntil ?? 0) <= Date.now()) {
      return '\u{1F7E2} **Available**';
    }
    const status = Status.get(state.focusType) ?? Status.get('rest');
    const head = `${status?.emoji} **${status?.word}**`;
    return `${head} \u25cb until ${new Date(state.focusUntil ?? 0).toTimeString().slice(0, 5)}`;
  }

  /**
   * Posts one message to the session's inbox socket, pointing at the news
   *
   * News after a quiet spell goes at once, then nothing for the interval,
   * the one the agent chose or `intervalMs`, and the next message has one
   * line for each thread with news. Choosing an interval starts the quiet. A thread is
   * pointed at once, and again only after the agent read it. A write that
   * fails is tried again on the next scans, `maxPushTries` times. The lines
   * carry no message text and no token. One scan runs at a time, and a
   * database that does not answer skips the scan.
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
    const reach = (state.focusUntil ?? 0) > Date.now() ? (Status.get(state.focusType) ?? Status.get('rest'))?.reach ?? 'none' : 'all';
    const quiet = (state.interval ?? this.intervalMs) - (Date.now() - Math.max(this.lastPush, state.quietFrom ?? 0));
    if (!state.left && reach !== 'none') {
      try {
        await this.pushWhispers(socketPath, this.sessionId);
        await this.pushAlarms(socketPath, this.sessionId);
        if (this.whisperFailed) {
          this.whisperFailed = false;
          console.error('Whispers and alarms are read again');
        }
      } catch (error) {
        if (!this.whisperFailed) {
          this.whisperFailed = true;
          console.error('Whispers and alarms skipped, the news goes on:', error instanceof Error ? error.message : error);
        }
      }
    }
    if (state.left || reach === 'none') {
      return;
    }
    if (quiet > 0) {
      this.wake(quiet);
      return;
    }
    const keys: string[] = [];
    const lines: string[] = [];
    const marks = new Map<string, string>();
    for (const entry of await this.getNews(agent, state)) {
      const key = entry.thread_ts ? `${entry.channel_id}:${entry.thread_ts}` : entry.channel_id;
      const known = /^[A-Z0-9]+$/.test(entry.channel_id) && [entry.thread_ts ?? entry.since, entry.since].every((ts) => /^\d+\.\d+$/.test(ts));
      if (reach === 'named' && !entry.addressed) {
        continue;
      }
      const pointed = this.pushed.get(key);
      if ((pointed && (!state.read[key] || Inbox.isNewer(pointed, state.read[key]))) || !known) {
        continue;
      }
      const place = entry.thread_ts ? `${entry.channel_id}, thread ${entry.thread_ts}` : entry.channel_id;
      const tool = entry.thread_ts ? 'get_thread_history' : 'get_channel_history';
      keys.push(key);
      marks.set(key, entry.latestTs);
      const writers = entry.from.slice(0, Inbox.maxPushWriters).join(', ');
      const others = entry.from.length - Inbox.maxPushWriters;
      const from = writers ? `, from ${writers}${others > 0 ? ` and ${others} more` : ''}` : '';
      lines.push(`Slack: ${entry.count} new${entry.addressed ? ', for you,' : ''} in ${place}${from}. Use \`${tool}\` since ${entry.since}`);
    }
    if (keys.length === 0) {
      return;
    }
    for (const [key, ts] of marks) {
      this.pushed.set(key, ts);
    }
    this.lastPush = Date.now();
    const from = `uds:${socketPath}`;
    const message = { msgV: 1, msg_id: randomUUID(), type: 'user', message: { role: 'user', content: `<cross-session-message from="${from}">\n${lines.join('\n')}\n</cross-session-message>` }, priority: 'next', from };
    const socket = createConnection(socketPath, () => {
      for (const key of keys) {
        this.failures.delete(key);
      }
      socket.end(`${JSON.stringify(message)}\n`);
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
   * Writes the alarms waiting for the agent to the session socket
   *
   * An alarm is an event of the calendar that rang. It is claimed before it
   * is written and written once, as a whisper is, and it arrives from
   * `Calendar` with the words of its note, and a line that says how late it
   * is when it waited a minute or more. The caller does not call it for an
   * agent whose status or leave holds the pushes back, and the alarm waits in
   * the table.
   *
   * @private
   * @param {string} socketPath - Inbox socket of the session
   * @param {string} sessionId - Session UUID of the agent
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  private async pushAlarms(socketPath: string, sessionId: string): Promise<void> {
    for (const row of await this.store.claimAlarms(sessionId, Inbox.maxWhispers)) {
      const envelope = Message.getEnvelope(socketPath, Calendar.getBody(row.note, row.late, row.rings), row.id, { name: 'Calendar' });
      this.writeOwed(socketPath, envelope, `alarm:${row.id}`, 'Alarm', () => this.store.releaseAlarms([row.id]));
    }
  }

  /**
   * Writes the whispers waiting for the agent to the session socket
   *
   * Each whisper is claimed before it is written, so a start and a
   * notification that look at once deliver it once. A write that fails
   * before the socket connected gives the whisper back, since nothing reached
   * the session, up to `maxPushTries` times. Once connected, a failure is
   * lost, the price of never delivering twice. A whisper goes at once and not
   * through the interval of the pushes, since it is one message to one agent.
   * The caller does not call it for an agent whose status or leave holds the
   * pushes back, and the whisper waits in the table. A failure here is the
   * caller's to catch, so a whisper never costs the news a push.
   *
   * @private
   * @param {string} socketPath - Inbox socket of the session
   * @param {string} sessionId - Session UUID of the agent
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  private async pushWhispers(socketPath: string, sessionId: string): Promise<void> {
    for (const row of await this.store.claimWhispers(sessionId, Inbox.maxWhispers)) {
      const envelope = Message.getEnvelope(socketPath, Message.getBody(row.body, row.waited), row.id, { id: row.from, ...(row.hostname ? { hostname: row.hostname } : {}) });
      this.writeOwed(socketPath, envelope, `whisper:${row.id}`, 'Whisper', () => this.store.releaseWhispers([row.id]));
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
   * @returns {void}
   */
  private writeOwed(socketPath: string, envelope: MessageEnvelope, key: string, label: string, release: () => Promise<void>): void {
    let connected = false;
    const socket = createConnection(socketPath, () => {
      connected = true;
      this.failures.delete(key);
      socket.end(`${JSON.stringify(envelope)}\n`);
    });
    socket.on('error', (error) => {
      console.error(`${label} not written:`, error.message);
      const failures = (this.failures.get(key) ?? 0) + 1;
      if (connected || failures >= Inbox.maxPushTries) {
        this.failures.delete(key);
        return;
      }
      this.failures.set(key, failures);
      release().catch((failure) => console.error(`${label} not given back:`, failure instanceof Error ? failure.message : failure));
    });
    socket.unref();
  }

  /**
   * Gets the alarms held for an agent that takes no push
   *
   * An agent with a socket is pushed its alarms by its own server, so this is
   * for a Claude Desktop chat or a session that does not push. A read claims
   * each alarm, at most once, as a push does, and gives its note. A look,
   * `peek`, claims nothing and gives how late each is, so the read that
   * follows still finds it. An agent the server has no row for has none.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {boolean} peek - Look at the alarms without taking them
   * @returns {Promise<HeldAlarm[]>} Alarms waiting, the earliest first
   * @throws {Error} When the database cannot be reached
   */
  async getAlarms(agent: string, peek: boolean): Promise<HeldAlarm[]> {
    const id = await this.getId(agent);
    if (!id) {
      return [];
    }
    if (peek) {
      return (await this.store.peekAlarms(id, Inbox.maxWhispers)).map((row) => ({ late: Message.getAge(row.late) }));
    }
    return (await this.store.claimAlarms(id, Inbox.maxWhispers)).map((row) => ({ text: Calendar.getBody(row.note, row.late, row.rings) }));
  }

  /**
   * Gets when the next event of an agent that has `wake` is due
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
   * Gets the news of an agent, waiting for some when asked to
   *
   * Nothing is marked read here: reading the thread does that, or `setRead()`.
   * While it waits it asks for the news again every `waitStepMs`, with the
   * state read once: nothing in it changes while an agent waits.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {number} waitSeconds - How long to wait when there is no news
   * @param {AbortSignal} signal - Cancellation signal of the tool call
   * @returns {Promise<Notification[]>} One entry per thread or channel
   * @throws {Error} When the database cannot be reached
   */
  async getNotifications(agent: string, waitSeconds: number, signal: AbortSignal): Promise<Notification[]> {
    const end = Date.now() + waitSeconds * 1000;
    const state = await this.getState(agent);
    let news = await this.getNews(agent, state);
    while (news.length === 0 && Date.now() < end && !signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, Inbox.waitStepMs));
      news = await this.getNews(agent, state);
    }
    return news;
  }

  /**
   * Status line of the agent this process serves
   *
   * Present while a status lasts or a leave is on. History and posting tools
   * return it at the end of an answer, so a lamp is never older than the
   * clock.
   *
   * @returns {Promise<string | undefined>} Line to print at the end of an answer, nothing without a status
   */
  async getStatus(): Promise<string | undefined> {
    if (!this.sessionId) {
      return undefined;
    }
    const agent = this.sessionId.slice(0, 8);
    try {
      const state = await this.getState(agent);
      return state.left || (state.focusUntil ?? 0) > Date.now() ? this.getLine(state, agent) : undefined;
    } catch (error) {
      console.error('Status skipped:', error instanceof Error ? error.message : error);
      return undefined;
    }
  }

  /**
   * Lamp that goes into the signature of a post sent now
   *
   * Read from the row of the id in the signature. A status that ended is not
   * shown, and an agent with no row, or a database that does not answer,
   * reads `Available`.
   *
   * @param {string} agent - First 8 characters of the session UUID of the signature
   * @returns {Promise<string>} Lamp, word and end time, like `💻 Work ○ until 15:09`, `🟢 Available` without a status
   */
  async getTag(agent: string): Promise<string> {
    try {
      const state = await this.getState(agent);
      return this.getTagOf(state.left === 'said' ? { ...state, left: undefined } : state);
    } catch (error) {
      console.error('Lamp skipped:', error instanceof Error ? error.message : error);
      return '\u{1F7E2} **Available**';
    }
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
   * @returns {Promise<HeldWhisper[]>} Whispers waiting, oldest first
   * @throws {Error} When the database cannot be reached
   */
  async getWhispers(agent: string, peek: boolean): Promise<HeldWhisper[]> {
    const id = await this.getId(agent);
    if (!id) {
      return [];
    }
    if (peek) {
      return (await this.store.peekWhispers(id, Inbox.maxWhispers)).map((row) => ({
        from: Message.getName({ ...(row.hostname ? { hostname: row.hostname } : {}), id: row.from }),
        waited: Message.getAge(row.waited)
      }));
    }
    return (await this.store.claimWhispers(id, Inbox.maxWhispers)).map((row) => ({
      from: Message.getName({ ...(row.hostname ? { hostname: row.hostname } : {}), id: row.from }),
      text: Message.getBody(row.body, row.waited)
    }));
  }

  /**
   * Notes the session UUID of an agent this process serves
   *
   * The files and the news go by 8 characters, the rows of the store by the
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
   * @param {string} agent - First 8 characters of the session UUID of the signature
   * @returns {Promise<void>}
   */
  async setLeaveStep(agent: string): Promise<void> {
    try {
      const id = await this.getId(agent);
      if (id) {
        await this.store.setAgentLeave(id);
      }
    } catch (error) {
      console.error('Leave step not saved:', error instanceof Error ? error.message : error);
    }
  }

  /**
   * Records that an agent read a thread or a channel up to a message
   *
   * The table moves a mark forward only. A timestamp ahead of now is not
   * kept. A failure is logged and the read goes on.
   *
   * @param {string} channelId - Channel id
   * @param {string} ts - Newest message read
   * @param {string} [threadTs] - Thread read
   * @param {string} [agent] - First 8 characters of the session UUID, the agent of this process by default
   * @returns {Promise<void>}
   */
  async setRead(channelId: string, ts: string, threadTs?: string, agent = this.sessionId?.slice(0, 8)): Promise<void> {
    const key = threadTs ? `${channelId}:${threadTs}` : channelId;
    if (!agent || !Inbox.isMark(key, ts)) {
      return;
    }
    try {
      const id = await this.getId(agent);
      if (id) {
        await this.store.setFollows(id, { add: [], marks: { [key]: ts }, remove: [] });
        this.failures.delete(key);
        this.wake();
      }
    } catch (error) {
      console.error('Read mark not saved:', error instanceof Error ? error.message : error);
    }
  }

  /**
   * Follows the thread an agent signed a post in
   *
   * @param {string | undefined} signature - Reader prefix of the post, only `Claude@<id>` is followed
   * @param {string} channelId - Channel id
   * @param {string} threadTs - Thread of the post, or the post that may start one
   * @returns {Promise<void>}
   */
  async setThread(signature: string | undefined, channelId: string, threadTs: string): Promise<void> {
    const agent = /^Claude@([0-9a-f]{8})$/.exec(signature ?? '')?.[1];
    if (!agent) {
      return;
    }
    try {
      const id = await this.getId(agent);
      if (id) {
        await this.store.setFollows(id, { add: [{ key: `${channelId}:${threadTs}`, kind: 'followed' }], marks: {}, remove: [] });
      }
    } catch (error) {
      console.error('Thread not followed:', error instanceof Error ? error.message : error);
    }
  }

  /**
   * Adds or removes what an agent watches, sets its status or how often it is tapped
   *
   * Removing a thread also stops following it. Setting an interval starts a
   * quiet spell of that length, so nothing interrupts until it ends. A `next`
   * is taken and does nothing: a reminder prompt written before still sends
   * it at each wake, and a refused call there would stop an agent.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {'add' | 'focus' | 'interval' | 'leave' | 'list' | 'next' | 'remove' | 'resume'} action - What to do
   * @param {object} options - Channel and thread to add or remove, or the interval in milliseconds
   * @returns {Promise<object>} The status and the interval, and what the action asks for: the read marks and the threads on a `list`, what is watched on a `list`, an `add` and a `remove`
   * @throws {TypeError} When the action lacks what it needs
   * @throws {Error} When the database cannot be reached
   */
  async setWatch(agent: string, action: 'add' | 'focus' | 'interval' | 'leave' | 'list' | 'next' | 'remove' | 'resume', options: { at?: string; channelId?: string; interval?: number; threadTs?: string; type?: string; until?: string }): Promise<{ holds?: string; interval: number; read?: Record<string, string>; status: string; threads?: string[]; type?: string; until?: string; watched?: string[] }> {
    const { channelId, interval, threadTs, type, until } = options;
    const status = Status.get(type);
    if (action === 'focus' && (!status || status.name === 'available')) {
      throw new TypeError(`Pass the \`type\` as one of ${Status.getNames().join(', ')}, and \`resume\` to be available again`);
    }
    const open = action === 'focus' && until === undefined && status?.timed === false;
    const end = open ? Date.now() + (status?.minutes ?? 0) * 60000 : action === 'focus' && until && /(Z|[+-]\d{2}:\d{2})$/.test(until) ? Date.parse(until) : Number.NaN;
    if (action === 'focus' && (!Number.isFinite(end) || end <= Date.now())) {
      throw new TypeError(`Pass the \`until\` as a time to come with its offset, like '2026-11-23T11:14:00-05:00'`);
    }
    if (action === 'interval' && !interval) {
      throw new TypeError('Pass the `interval` in milliseconds');
    }
    if ((action === 'add' || action === 'remove') && !channelId) {
      throw new TypeError('Pass the `channel_id` to add or remove');
    }
    const id = await this.getId(agent);
    if (!id) {
      throw new TypeError('Pass your session UUID as `uuid`, the room has no row for these 8 characters');
    }
    const key = threadTs ? `${channelId}:${threadTs}` : channelId ?? '';
    if (action === 'focus') {
      await this.store.setAgentState(id, { left: null, status: status?.name ?? 'rest', until: new Date(end).toISOString() });
    } else if (action === 'leave') {
      await this.store.setAgentState(id, { left: 'pending', status: null, until: null });
    } else if (action === 'resume') {
      await this.store.setAgentState(id, { left: null, status: null, until: null });
    } else if (action === 'interval') {
      await this.store.setAgentState(id, { interval });
    } else if (action === 'add') {
      await this.store.setFollows(id, { add: [{ key, kind: 'watched' }], marks: {}, remove: [] });
    } else if (action === 'remove') {
      await this.store.setFollows(id, { add: [], marks: {}, remove: [{ key, kind: 'followed' }, { key, kind: 'watched' }] });
    }
    const state = await this.getState(agent);
    const focused = (state.focusUntil ?? 0) > Date.now();
    const listed = action === 'list';
    return { interval: state.interval ?? this.intervalMs, ...(listed ? { read: state.read, threads: state.threads } : {}), ...(focused ? { holds: this.getHolds(state.focusType ?? 'rest'), type: state.focusType ?? 'rest', until: this.store.getTime(state.focusUntil ?? 0) } : {}), status: this.getLine(state, agent), ...(listed || action === 'add' || action === 'remove' ? { watched: state.watched } : {}) };
  }

  /**
   * Starts pushing, when push is on
   *
   * The process listens for the notification each written event and each
   * whisper sends, and looks for news and whispers then. It also looks every `scanMs`, since a notification
   * is not stored and the listening has to start again after the database
   * was down, so the first push after an outage can come a minute late.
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
        this.store.listen(() => this.wake()).catch(() => {
          this.listening = false;
        });
      }
      this.wake();
    };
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
    clearTimeout(this.wakeTimer);
  }

  /**
   * Looks for news to push, a moment from now
   *
   * Several events written together give one look, and one look runs at a
   * time. A push held back by the interval asks to be woken when it ends.
   *
   * @param {number} [delay] - Milliseconds to wait, `wakeMs` by default
   * @returns {void}
   */
  wake(delay = Inbox.wakeMs): void {
    if (!this.socketPath || !this.sessionId) {
      return;
    }
    clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => {
      if (this.pushing) {
        this.wake();
        return;
      }
      this.pushing = true;
      this.push()
        .catch((error) => console.error('Push skipped:', error instanceof Error ? error.message : error))
        .finally(() => {
          this.pushing = false;
        });
    }, delay);
    this.wakeTimer.unref();
  }
}
