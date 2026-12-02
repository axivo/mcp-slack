/**
 * Notifications of one agent, read from the spool
 *
 * Keeps what each agent follows and has read, in one file per agent, and
 * tells which spooled messages are news to them. In Claude Code it can also
 * post a pointer to the session's own inbox socket.
 *
 * @module server/inbox
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { randomUUID } from 'crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import type { SpoolRecord } from './listener.js';

/**
 * What an agent follows and has read, keys are `channel` or `channel:thread_ts`
 */
type AgentState = {
  host?: 'code' | 'desktop';
  interval?: number;
  focusText?: string;
  focusType?: 'rest' | 'work';
  focusUntil?: number;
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
 * Notifications of the agents a server process serves
 *
 * @class Inbox
 */
export class Inbox {
  private cache = new Map<string, { records: SpoolRecord[]; stamp: string }>();
  private failures = new Map<string, number>();
  private intervalMs: number;
  private lastPush = 0;
  private pushed = new Map<string, string>();
  private sessionId: string | undefined;
  private socketPath: string | undefined;
  private stateDir: string;
  private timer: NodeJS.Timeout | undefined;
  private static readonly maxPushTries = 3;
  private static readonly maxPushWriters = 3;
  private static readonly maxReadMarks = 500;
  private static readonly scanMs = 3000;
  private static readonly waitStepMs = 500;

  /**
   * Creates a new Inbox instance
   *
   * @param {string} stateDir - Folder of the spool and the agent files
   * @param {string} [sessionId] - Session UUID of the agent, known in Claude Code
   * @param {string} [socketPath] - Inbox socket of the session, set only when push is on
   * @param {number} [intervalMs] - Shortest time between two pushes, in milliseconds
   */
  constructor(stateDir: string, sessionId?: string, socketPath?: string, intervalMs = 60000) {
    this.intervalMs = intervalMs;
    this.sessionId = sessionId;
    this.socketPath = socketPath;
    this.stateDir = stateDir;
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
   * Tells whether a spool line has the shape of a record
   *
   * A line that parses and lacks a field would stop every agent, and its
   * values reach the message a session reads.
   *
   * @private
   * @static
   * @param {SpoolRecord} record - Parsed line
   * @returns {boolean} True for a record that can be used
   */
  private static isRecord(record: SpoolRecord): boolean {
    const stamp = /^\d+\.\d+$/;
    return typeof record?.channel === 'string' && /^[A-Z0-9]+$/.test(record.channel) && typeof record.ts === 'string' && stamp.test(record.ts)
      && (record.threadTs === undefined || (typeof record.threadTs === 'string' && stamp.test(record.threadTs))) && Array.isArray(record.to) && Number.isFinite(record.seq);
  }

  /**
   * Status line of an agent
   *
   * The lamp is yellow for a `work` focus, red for a `rest` one and green
   * without a focus, the end time is the one the agent wrote.
   *
   * @private
   * @param {AgentState} state - What the agent follows and has read
   * @param {string} agent - First 8 characters of the session UUID, ends the line
   * @returns {string} Line to print at the end of an answer
   */
  private getLine(state: AgentState, agent: string): string {
    if (state.left) {
      return `┃ ⚪ **Away** ○ ${agent}`;
    }
    if ((state.focusUntil ?? 0) <= Date.now()) {
      return `┃ 🟢 **Available** ○ ${agent}`;
    }
    const lamp = state.focusType === 'work' ? '┃ 🟡 **Work**' : '┃ 🔴 **Rest**';
    const text = state.focusText ?? new Date(state.focusUntil ?? 0).toISOString();
    return `${lamp} ○ until ${/[T ](\d{2}:\d{2})/.exec(text)?.[1] ?? text} ○ ${agent}`;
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
      return '⚪ **Away**';
    }
    if ((state.focusUntil ?? 0) <= Date.now()) {
      return '🟢 **Available**';
    }
    const text = state.focusText ?? new Date(state.focusUntil ?? 0).toISOString();
    return `${state.focusType === 'work' ? '🟡 **Work**' : '🔴 **Rest**'} ○ until ${/[T ](\d{2}:\d{2})/.exec(text)?.[1] ?? text}`;
  }

  /**
   * Groups the unread messages of an agent by thread
   *
   * @private
   * @param {string} agent - First 8 characters of the session UUID
   * @returns {Notification[]} One entry per thread or channel, oldest news first
   */
  private getNews(agent: string): Notification[] {
    const state = this.getState(agent);
    const own = `Claude@${agent}`;
    const news = new Map<string, Notification>();
    const seen = new Set<string>();
    for (const record of this.getRecords()) {
      const key = record.threadTs ? `${record.channel}:${record.threadTs}` : record.channel;
      const addressed = record.to.includes(own);
      const follows = state.threads.includes(key) || state.watched.includes(key) || state.watched.includes(record.channel);
      const read = state.read[key];
      if (record.signature === own || !(addressed || follows) || record.seq <= state.since || (read && !Inbox.isNewer(record.ts, read)) || seen.has(`${record.channel}:${record.ts}`)) {
        continue;
      }
      seen.add(`${record.channel}:${record.ts}`);
      const entry = news.get(key) ?? { addressed: false, channel_id: record.channel, count: 0, from: [], latestTs: record.ts, since: read ?? (Number(record.ts) - 0.000001).toFixed(6), thread_ts: record.threadTs };
      const named = typeof record.name === 'string' && /^[\p{L}\p{N} ._-]{1,40}$/u.test(record.name) ? record.name : undefined;
      const from = record.signature ?? named ?? record.from;
      entry.addressed = entry.addressed || addressed;
      entry.count++;
      entry.latestTs = Inbox.isNewer(record.ts, entry.latestTs) ? record.ts : entry.latestTs;
      if (from && !entry.from.includes(from)) {
        entry.from.push(from);
      }
      news.set(key, entry);
    }
    return [...news.values()];
  }

  /**
   * Reads the spool, the older file first
   *
   * A file is parsed again only when its size or time changed.
   *
   * @private
   * @returns {SpoolRecord[]} Records in the order spooled, a line cut short is left out
   */
  private getRecords(): SpoolRecord[] {
    return ['events.1.jsonl', 'events.jsonl'].flatMap((file) => {
      try {
        const path = join(this.stateDir, file);
        const stats = statSync(path);
        const stamp = `${stats.ino}:${stats.size}:${stats.mtimeMs}`;
        const known = this.cache.get(file);
        if (known?.stamp === stamp) {
          return known.records;
        }
        const records = readFileSync(path, 'utf8').split('\n').flatMap((line) => {
          try {
            const record = JSON.parse(line) as SpoolRecord;
            return Inbox.isRecord(record) ? [record] : [];
          } catch {
            return [];
          }
        });
        this.cache.set(file, { records, stamp });
        return records;
      } catch {
        return [];
      }
    });
  }

  /**
   * Reads the file of an agent, creating it on first sight
   *
   * News starts when an agent is first seen, so nobody wakes to the whole
   * spool.
   *
   * @private
   * @param {string} agent - First 8 characters of the session UUID
   * @returns {AgentState} What the agent follows and has read
   */
  private getState(agent: string): AgentState {
    const path = join(this.stateDir, `agent-${agent}.json`);
    try {
      const state = JSON.parse(readFileSync(path, 'utf8')) as Partial<AgentState> | null;
      const filled = {
        ...state,
        read: state?.read && typeof state.read === 'object' ? state.read : {},
        since: Number.isFinite(state?.since) ? Number(state?.since) : Date.now() * 1000,
        threads: Array.isArray(state?.threads) ? state.threads : [],
        watched: Array.isArray(state?.watched) ? state.watched : []
      };
      if (!Number.isFinite(state?.since)) {
        this.setState(agent, filled);
      }
      return filled;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        if (!(error instanceof SyntaxError)) {
          throw error;
        }
        renameSync(path, `${path}.damaged-${Date.now()}`);
        console.error(`Agent file of ${agent} did not parse, it was set aside and a new one started`);
      }
      const state = { read: {}, since: Date.now() * 1000, threads: [], watched: [] };
      this.setState(agent, state);
      return state;
    }
  }

  /**
   * Posts one message to the session's inbox socket, pointing at the news
   *
   * News after a quiet spell goes at once, then nothing for the interval,
   * the one the agent chose or `intervalMs`, and the next message has one
   * line for each thread with news. Choosing an interval starts the quiet. A thread is
   * pointed at once, and again only after the agent read it. A write that
   * fails is tried again on the next scans, `maxPushTries` times. The lines
   * carry no message text and no token.
   *
   * @private
   */
  private push(): void {
    const socketPath = this.socketPath;
    if (!socketPath || !this.sessionId) {
      return;
    }
    const state = this.getState(this.sessionId.slice(0, 8));
    const focused = (state.focusUntil ?? 0) > Date.now();
    if (state.left || (focused && state.focusType !== 'work') || Date.now() - Math.max(this.lastPush, state.quietFrom ?? 0) < (state.interval ?? this.intervalMs)) {
      return;
    }
    const keys: string[] = [];
    const lines: string[] = [];
    const marks = new Map<string, string>();
    for (const entry of this.getNews(this.sessionId.slice(0, 8))) {
      const key = entry.thread_ts ? `${entry.channel_id}:${entry.thread_ts}` : entry.channel_id;
      const known = /^[A-Z0-9]+$/.test(entry.channel_id) && [entry.thread_ts ?? entry.since, entry.since].every((ts) => /^\d+\.\d+$/.test(ts));
      if (focused && !entry.addressed) {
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
   * Writes the file of an agent in one step
   *
   * @private
   * @param {string} agent - First 8 characters of the session UUID
   * @param {AgentState} state - What the agent follows and has read
   */
  private setState(agent: string, state: AgentState): void {
    mkdirSync(this.stateDir, { mode: 0o700, recursive: true });
    const path = join(this.stateDir, `agent-${agent}.json`);
    writeFileSync(`${path}.${process.pid}`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${path}.${process.pid}`, path);
  }

  /**
   * Lists the agents that have a file here, with the host they use and their status
   *
   * The host is written by the server of the agent the first time it serves a
   * notification tool, so an older file has none. An agent on Claude Desktop types
   * its status by hand, a server cannot see it, so it is the one its last post ended
   * with, read from the spool. A focus that ended is not shown.
   *
   * @returns {{ host?: 'code' | 'desktop'; id: string; posted?: string; seen: string; status: string }[]} One row per agent file, with the time its server last wrote it, a file that cannot be read is left out
   */
  getRoster(): { host?: 'code' | 'desktop'; id: string; posted?: string; seen: string; status: string }[] {
    const roster: { host?: 'code' | 'desktop'; id: string; posted?: string; seen: string; status: string }[] = [];
    try {
      const records = this.getRecords();
      for (const file of readdirSync(this.stateDir)) {
        const match = /^agent-([0-9a-f]{8})\.json$/.exec(file);
        if (match) {
          try {
            const host = this.getState(match[1]).host;
            const typed = host === 'desktop' ? records.filter((record) => record.signature === `Claude@${match[1]}` && record.status).pop() : undefined;
            roster.push({ host, id: match[1], ...(typed ? { posted: new Date(Number(typed.ts) * 1000).toISOString() } : {}), seen: statSync(join(this.stateDir, file)).mtime.toISOString(), status: typed?.status ?? this.getTag(match[1]) });
          } catch (error) {
            console.error(`Roster skipped ${file}:`, error instanceof Error ? error.message : error);
          }
        }
      }
    } catch (error) {
      console.error('Roster skipped:', error instanceof Error ? error.message : error);
    }
    return roster;
  }

  /**
   * Gets the news of an agent, waiting for some when asked to
   *
   * Nothing is marked read here: reading the thread does that, or `setRead()`.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {number} waitSeconds - How long to wait when there is no news
   * @param {AbortSignal} signal - Cancellation signal of the tool call
   * @returns {Promise<Notification[]>} One entry per thread or channel
   */
  async getNotifications(agent: string, waitSeconds: number, signal: AbortSignal): Promise<Notification[]> {
    const end = Date.now() + waitSeconds * 1000;
    let news = this.getNews(agent);
    while (news.length === 0 && Date.now() < end && !signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, Inbox.waitStepMs));
      news = this.getNews(agent);
    }
    return news;
  }

  /**
   * Status line of the agent this process serves
   *
   * Present while a focus lasts and once when it ends, the read that reports
   * the end clears it. History and posting tools return it at the end of an
   * answer, so a lamp is never older than the clock.
   *
   * @returns {string | undefined} Line to print at the end of an answer, nothing without a focus
   */
  getStatus(): string | undefined {
    if (!this.sessionId) {
      return undefined;
    }
    const agent = this.sessionId.slice(0, 8);
    try {
      const state = this.getState(agent);
      if (state.left || (state.focusUntil ?? 0) > Date.now()) {
        return this.getLine(state, agent);
      }
      if (state.focusUntil !== undefined) {
        delete state.focusText;
        delete state.focusType;
        delete state.focusUntil;
        this.setState(agent, state);
        return this.getLine(state, agent);
      }
    } catch (error) {
      console.error('Status skipped:', error instanceof Error ? error.message : error);
    }
    return undefined;
  }

  /**
   * Lamp that goes into the signature of a post sent now
   *
   * Read from the agent file of the id in the signature, which is not
   * created when it is missing. A focus that ended is not shown.
   *
   * @param {string} agent - First 8 characters of the session UUID of the signature
   * @returns {string} Lamp, word and end time, like `🟡 Work ○ until 15:09`, `🟢 Available` without a focus
   */
  getTag(agent: string): string {
    try {
      if (existsSync(join(this.stateDir, `agent-${agent}.json`))) {
        const state = this.getState(agent);
        return this.getTagOf(state.left === 'said' ? { ...state, left: undefined } : state);
      }
    } catch (error) {
      console.error('Lamp skipped:', error instanceof Error ? error.message : error);
    }
    return '🟢 **Available**';
  }

  /**
   * Notes the host an agent uses, so a peer can tell Claude Code from Claude Desktop
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {'code' | 'desktop'} host - Host that started the server the agent calls
   * @returns {void}
   */
  setHost(agent: string, host: 'code' | 'desktop'): void {
    try {
      const state = this.getState(agent);
      if (state.host !== host) {
        this.setState(agent, { ...state, host });
      }
    } catch (error) {
      console.error('Host skipped:', error instanceof Error ? error.message : error);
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
   * @returns {void}
   */
  setLeaveStep(agent: string): void {
    try {
      if (!existsSync(join(this.stateDir, `agent-${agent}.json`))) {
        return;
      }
      const state = this.getState(agent);
      if (state.left === 'pending') {
        state.left = 'said';
      } else if (state.left === 'said') {
        delete state.left;
      } else {
        return;
      }
      this.setState(agent, state);
    } catch (error) {
      console.error('Leave step not saved:', error instanceof Error ? error.message : error);
    }
  }

  /**
   * Records that an agent read a thread or a channel up to a message
   *
   * @param {string} channelId - Channel id
   * @param {string} ts - Newest message read
   * @param {string} [threadTs] - Thread read
   * @param {string} [agent] - First 8 characters of the session UUID, the agent of this process by default
   * @returns {void}
   */
  setRead(channelId: string, ts: string, threadTs?: string, agent = this.sessionId?.slice(0, 8)): void {
    if (!agent) {
      return;
    }
    const key = threadTs ? `${channelId}:${threadTs}` : channelId;
    try {
      const state = this.getState(agent);
      if (!state.read[key] || Inbox.isNewer(ts, state.read[key])) {
        state.read[key] = ts;
        state.read = Object.fromEntries(Object.entries(state.read).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, Inbox.maxReadMarks));
        this.setState(agent, state);
      }
    } catch (error) {
      console.error('Read mark not saved:', error instanceof Error ? error.message : error);
    }
    this.failures.delete(key);
  }

  /**
   * Follows the thread an agent signed a post in
   *
   * @param {string | undefined} signature - Reader prefix of the post, only `Claude@<id>` is followed
   * @param {string} channelId - Channel id
   * @param {string} threadTs - Thread of the post, or the post that may start one
   * @returns {void}
   */
  setThread(signature: string | undefined, channelId: string, threadTs: string): void {
    const agent = /^Claude@([0-9a-f]{8})$/.exec(signature ?? '')?.[1];
    if (!agent) {
      return;
    }
    const key = `${channelId}:${threadTs}`;
    try {
      const state = this.getState(agent);
      if (!state.threads.includes(key)) {
        state.threads.push(key);
        this.setState(agent, state);
      }
    } catch (error) {
      console.error('Thread not followed:', error instanceof Error ? error.message : error);
    }
  }

  /**
   * Adds or removes what an agent watches, or sets how often they are tapped
   *
   * Removing a thread also stops following it. Setting an interval starts a
   * quiet spell of that length, so nothing interrupts until it ends.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {'add' | 'focus' | 'interval' | 'leave' | 'list' | 'remove' | 'resume'} action - What to do
   * @param {object} options - Channel and thread to add or remove, or the interval in milliseconds
   * @returns {object} Everything followed and watched, the interval and the read marks
   * @throws {TypeError} When the action lacks what it needs
   */
  setWatch(agent: string, action: 'add' | 'focus' | 'interval' | 'leave' | 'list' | 'remove' | 'resume', options: { channelId?: string; interval?: number; threadTs?: string; type?: 'rest' | 'work'; until?: string }): { interval: number; read: Record<string, string>; status: string; threads: string[]; type?: 'rest' | 'work'; until?: string; watched: string[] } {
    const state = this.getState(agent);
    const { channelId, interval, threadTs, type, until } = options;
    if (action === 'focus') {
      const end = until && /(Z|[+-]\d{2}:\d{2})$/.test(until) ? Date.parse(until) : Number.NaN;
      if (!Number.isFinite(end) || end <= Date.now()) {
        throw new TypeError(`Pass the \`until\` as a time to come with its offset, like '2026-11-23T11:14:00-05:00'`);
      }
      state.focusText = until;
      state.focusType = type ?? 'rest';
      state.focusUntil = end;
      this.setState(agent, state);
    } else if (action === 'leave') {
      delete state.focusText;
      delete state.focusType;
      delete state.focusUntil;
      state.left = 'pending';
      state.threads = [];
      state.watched = [];
      this.setState(agent, state);
    } else if (action === 'resume') {
      delete state.focusText;
      delete state.focusType;
      delete state.focusUntil;
      delete state.left;
      this.setState(agent, state);
    } else if (action === 'interval') {
      if (!interval) {
        throw new TypeError('Pass the `interval` in milliseconds');
      }
      state.interval = interval;
      state.quietFrom = Date.now();
      this.setState(agent, state);
    } else if (action !== 'list') {
      if (!channelId) {
        throw new TypeError('Pass the `channel_id` to add or remove');
      }
      const key = threadTs ? `${channelId}:${threadTs}` : channelId;
      state.watched = state.watched.filter((entry) => entry !== key);
      if (action === 'add') {
        state.watched.push(key);
      } else {
        state.threads = state.threads.filter((entry) => entry !== key);
      }
      this.setState(agent, state);
    }
    const focused = (state.focusUntil ?? 0) > Date.now();
    return { interval: state.interval ?? this.intervalMs, read: state.read, threads: state.threads, ...(focused ? { type: state.focusType ?? 'rest', until: state.focusText ?? new Date(state.focusUntil ?? 0).toISOString() } : {}), status: this.getLine(state, agent), watched: state.watched };
  }

  /**
   * Starts pushing, when push is on
   *
   * @returns {void}
   */
  start(): void {
    if (!this.socketPath || !this.sessionId) {
      return;
    }
    this.getState(this.sessionId.slice(0, 8));
    this.timer = setInterval(() => {
      try {
        this.push();
      } catch (error) {
        console.error('Push skipped:', error instanceof Error ? error.message : error);
      }
    }, Inbox.scanMs);
    this.timer.unref();
  }

  /**
   * Stops pushing
   *
   * @returns {void}
   */
  stop(): void {
    clearInterval(this.timer);
  }
}
