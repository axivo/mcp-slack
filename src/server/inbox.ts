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
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import type { SpoolRecord } from './listener.js';

/**
 * What an agent follows and has read, keys are `channel` or `channel:thread_ts`
 */
type AgentState = {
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
  private pushed = new Set<string>();
  private sessionId: string | undefined;
  private socketPath: string | undefined;
  private stateDir: string;
  private timer: NodeJS.Timeout | undefined;
  private static readonly scanMs = 3000;
  private static readonly waitStepMs = 500;

  /**
   * Creates a new Inbox instance
   *
   * @param {string} stateDir - Folder of the spool and the agent files
   * @param {string} [sessionId] - Session UUID of the agent, known in Claude Code
   * @param {string} [socketPath] - Inbox socket of the session, set only when push is on
   */
  constructor(stateDir: string, sessionId?: string, socketPath?: string) {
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
      const from = record.signature ?? record.from;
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
   * @private
   * @returns {SpoolRecord[]} Records in the order spooled, a line cut short is left out
   */
  private getRecords(): SpoolRecord[] {
    const records: SpoolRecord[] = [];
    for (const file of ['events.1.jsonl', 'events.jsonl']) {
      try {
        for (const line of readFileSync(join(this.stateDir, file), 'utf8').split('\n')) {
          try {
            records.push(JSON.parse(line) as SpoolRecord);
          } catch {
            continue;
          }
        }
      } catch {
        continue;
      }
    }
    return records;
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
    try {
      return JSON.parse(readFileSync(join(this.stateDir, `agent-${agent}.json`), 'utf8')) as AgentState;
    } catch {
      const state = { read: {}, since: Date.now() * 1000, threads: [], watched: [] };
      this.setState(agent, state);
      return state;
    }
  }

  /**
   * Posts one pointer to the session's inbox socket for each thread with news
   *
   * A thread is pointed at once, and again only after the agent read it.
   * The line carries no message text and no token.
   *
   * @private
   */
  private push(): void {
    const socketPath = this.socketPath;
    if (!socketPath || !this.sessionId) {
      return;
    }
    for (const entry of this.getNews(this.sessionId.slice(0, 8))) {
      const key = entry.thread_ts ? `${entry.channel_id}:${entry.thread_ts}` : entry.channel_id;
      if (this.pushed.has(key)) {
        continue;
      }
      this.pushed.add(key);
      const place = entry.thread_ts ? `${entry.channel_id}, thread ${entry.thread_ts}` : entry.channel_id;
      const tool = entry.thread_ts ? 'get_thread_history' : 'get_channel_history';
      const text = `Slack: new activity in ${place}. Read it with ${tool} since ${entry.since}. Sent by this session's mcp-slack server.`;
      const from = `uds:${socketPath}`;
      const line = { msgV: 1, msg_id: randomUUID(), type: 'user', message: { role: 'user', content: `<cross-session-message from="${from}">\n${text}\n</cross-session-message>` }, priority: 'next', from };
      const socket = createConnection(socketPath, () => socket.end(`${JSON.stringify(line)}\n`));
      socket.on('error', (error) => console.error('Push failed:', error.message));
      socket.unref();
    }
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
   * Counts the news of the agent this process serves
   *
   * @returns {string | undefined} Like `3 (2 threads)`, `undefined` without news or without a known session
   */
  getPending(): string | undefined {
    if (!this.sessionId) {
      return undefined;
    }
    const news = this.getNews(this.sessionId.slice(0, 8));
    const count = news.reduce((total, entry) => total + entry.count, 0);
    return count > 0 ? `${count} (${news.length} ${news.length === 1 ? 'thread' : 'threads'})` : undefined;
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
    const state = this.getState(agent);
    if (!state.read[key] || Inbox.isNewer(ts, state.read[key])) {
      state.read[key] = ts;
      this.setState(agent, state);
    }
    this.pushed.delete(key);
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
    const state = this.getState(agent);
    if (!state.threads.includes(key)) {
      state.threads.push(key);
      this.setState(agent, state);
    }
  }

  /**
   * Adds or removes what an agent watches
   *
   * Removing a thread also stops following it.
   *
   * @param {string} agent - First 8 characters of the session UUID
   * @param {'add' | 'list' | 'remove'} action - What to do
   * @param {string} [channelId] - Channel id, needed to add or remove
   * @param {string} [threadTs] - Thread, the whole channel without it
   * @returns {{ threads: string[]; watched: string[] }} Everything followed and watched
   */
  setWatch(agent: string, action: 'add' | 'list' | 'remove', channelId?: string, threadTs?: string): { threads: string[]; watched: string[] } {
    const state = this.getState(agent);
    if (action !== 'list') {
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
    return { threads: state.threads, watched: state.watched };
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
