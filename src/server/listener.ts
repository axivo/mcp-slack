/**
 * Slack Socket Mode listener
 *
 * One process per machine holds the Socket Mode connection, since Slack
 * spreads the events of an app across its open connections. The others
 * follow and take over when its heartbeat stops. Events are appended to a
 * spool every process reads. A record points at a message and never
 * carries its text.
 *
 * @module server/listener
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { randomUUID } from 'crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A message event as Slack sends it, with the fields the listener reads
 */
type SlackEvent = {
  bot_id?: string;
  channel?: string;
  subtype?: string;
  text?: string;
  thread_ts?: string;
  ts?: string;
  type?: string;
  user?: string;
};

/**
 * What the listener needs to run
 */
type ListenerOptions = {
  appToken: string;
  channelIds?: string;
  getName?: (userId: string) => Promise<string | undefined>;
  getSignature: (text: string) => string | undefined;
  getStatusLine: (text: string) => string | undefined;
  notifyFrom?: string;
  stateDir: string;
};

/**
 * One line of the spool: where a message is and who it is for, no text
 */
export type SpoolRecord = {
  channel: string;
  from?: string;
  name?: string;
  seq: number;
  signature?: string;
  status?: string;
  threadTs?: string;
  to: string[];
  ts: string;
};

/**
 * Slack Socket Mode listener with a lock and a spool
 *
 * @class Listener
 */
export class Listener {
  private appToken: string;
  private channelIds: string[];
  private connecting = false;
  private cut = false;
  private getName: ((userId: string) => Promise<string | undefined>) | undefined;
  private getSignature: (text: string) => string | undefined;
  private getStatusLine: (text: string) => string | undefined;
  private id = randomUUID();
  private lastBeat = 0;
  private names = new Map<string, string>();
  private notifyFrom: string[];
  private owner = false;
  private retries = 0;
  private seen = new Set<string>();
  private seq = 0;
  private socket: WebSocket | undefined;
  private stateDir: string;
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;
  private static readonly apiUrl = 'https://slack.com/api/apps.connections.open';
  private static readonly beatMs = 3000;
  private static readonly maxNameChars = 40;
  private static readonly maxRetryMs = 30000;
  private static readonly maxSeen = 1000;
  private static readonly maxSpoolBytes = 1024 * 1024;
  private static readonly skipped = ['channel_join', 'channel_leave', 'message_changed', 'message_deleted', 'message_replied'];
  private static readonly staleMs = 10000;

  /**
   * Creates a new Listener instance
   *
   * @param {ListenerOptions} options - Token, state folder, filters and the signature reader
   */
  constructor(options: ListenerOptions) {
    this.appToken = options.appToken;
    this.channelIds = Listener.getList(options.channelIds);
    this.getName = options.getName;
    this.getSignature = options.getSignature;
    this.getStatusLine = options.getStatusLine;
    this.notifyFrom = Listener.getList(options.notifyFrom);
    this.stateDir = options.stateDir;
  }

  /**
   * Splits a comma separated setting
   *
   * @private
   * @static
   * @param {string} [value] - Setting
   * @returns {string[]} Entries, none when unset
   */
  private static getList(value?: string): string[] {
    return value ? value.split(',').map((entry) => entry.trim()).filter((entry) => entry.length > 0) : [];
  }

  /**
   * Takes the lock when nobody holds it, or when its heartbeat stopped
   *
   * Two followers can both find a stale lock, so `beat()` reads the lock
   * again each time and the one whose id is not in it lets go.
   *
   * @private
   * @returns {boolean} True when the lock was written by this process
   */
  private acquire(): boolean {
    const path = join(this.stateDir, 'listener.lock');
    try {
      writeFileSync(path, this.id, { flag: 'wx', mode: 0o600 });
      return true;
    } catch {
      try {
        if (Date.now() - statSync(path).mtimeMs < Listener.staleMs) {
          return false;
        }
        unlinkSync(path);
        writeFileSync(path, this.id, { flag: 'wx', mode: 0o600 });
        return true;
      } catch {
        return false;
      }
    }
  }

  /**
   * Keeps the lock alive, or tries to take it
   *
   * A beat that comes much later than the one before means the process was
   * stopped, as by a sleeping computer, where a connection can die without a
   * `close` event. The connection is then opened again.
   *
   * @private
   */
  private beat(): void {
    const path = join(this.stateDir, 'listener.lock');
    const stopped = this.lastBeat > 0 && Date.now() - this.lastBeat > Listener.staleMs;
    this.lastBeat = Date.now();
    if (!this.owner) {
      if (this.acquire()) {
        this.owner = true;
        this.seq = Math.max(this.seq, this.getLastSeq());
        this.cut = this.isCut();
        this.connect().catch((error) => this.retry(error));
      }
      return;
    }
    try {
      if (readFileSync(path, 'utf8') === this.id) {
        const now = new Date();
        utimesSync(path, now, now);
        if (stopped && this.socket) {
          const socket = this.socket;
          this.socket = undefined;
          socket.close();
          this.retry();
        }
        return;
      }
    } catch (error) {
      console.error('Listener lock lost:', error instanceof Error ? error.message : error);
    }
    this.owner = false;
    this.socket?.close();
    this.socket = undefined;
  }

  /**
   * Opens a Socket Mode connection
   *
   * @private
   * @returns {Promise<void>}
   * @throws {Error} When Slack refuses to open a connection
   */
  private async connect(): Promise<void> {
    if (this.stopped || !this.owner || this.connecting || this.socket) {
      return;
    }
    this.connecting = true;
    try {
      await this.open();
    } finally {
      this.connecting = false;
    }
  }

  /**
   * Reads the sequence of the newest spooled record
   *
   * A new owner carries on from it, so a clock stepped back never gives a
   * record a sequence that readers already passed. A line cut short by an
   * owner who died while writing is passed over for the one before it.
   *
   * @private
   * @returns {number} Sequence, 0 without a readable record
   */
  private getLastSeq(): number {
    for (const file of ['events.jsonl', 'events.1.jsonl']) {
      let lines: string[] = [];
      try {
        lines = readFileSync(join(this.stateDir, file), 'utf8').split('\n').reverse();
      } catch {
        continue;
      }
      for (const line of lines) {
        try {
          const seq = (JSON.parse(line) as SpoolRecord | null)?.seq;
          if (Number.isFinite(seq)) {
            return Number(seq);
          }
        } catch {
          continue;
        }
      }
    }
    return 0;
  }

  /**
   * Builds the spool record of an event, if it is one to keep
   *
   * @private
   * @param {SlackEvent} event - Slack event
   * @returns {SpoolRecord | undefined} Record, `undefined` for an event that notifies nobody
   */
  private getRecord(event: SlackEvent): SpoolRecord | undefined {
    const { channel, ts } = event;
    if (event.type !== 'message' || !channel || !ts || Listener.skipped.includes(event.subtype ?? '')) {
      return undefined;
    }
    const from = event.user ?? event.bot_id;
    if ((this.channelIds.length > 0 && !this.channelIds.includes(channel)) || (this.notifyFrom.length > 0 && !this.notifyFrom.includes(from ?? ''))) {
      return undefined;
    }
    const text = event.text ?? '';
    const to = [...text.matchAll(/\*{1,2}([^*\n]{1,200}?):\*{1,2}/g)]
      .flatMap((match) => match[1].split(','))
      .map((name) => name.trim())
      .filter((name) => name === 'Everyone' || /^[A-Z][A-Za-z ]*@[0-9a-f]{8}$/.test(name));
    this.seq = Math.max(Date.now() * 1000, this.seq + 1);
    return {
      channel,
      from,
      name: this.getSender(event.user),
      seq: this.seq,
      signature: this.getSignature(text),
      status: this.getStatusLine(text),
      threadTs: event.thread_ts && event.thread_ts !== ts ? event.thread_ts : undefined,
      to,
      ts
    };
  }

  /**
   * Gets the name of a member who wrote, when it is known
   *
   * A record is written at once, so the name is asked for in the background
   * the first time a member writes and is there from their next message on.
   * A name is not text of a message, but a member chooses it and a session
   * reads it in a push, so only letters, digits, space, dot, hyphen and
   * underscore are kept, `maxNameChars` at most.
   *
   * @private
   * @param {string} [userId] - User id of the event
   * @returns {string | undefined} Name kept for that user, `undefined` until Slack gave one
   */
  private getSender(userId?: string): string | undefined {
    if (!userId || !this.getName) {
      return undefined;
    }
    if (!this.names.has(userId)) {
      this.names.set(userId, '');
      this.getName(userId)
        .then((found) => {
          const name = (found ?? '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, Listener.maxNameChars);
          if (name) {
            this.names.set(userId, name);
          } else {
            this.names.delete(userId);
          }
        })
        .catch(() => {
          this.names.delete(userId);
        });
    }
    return this.names.get(userId) || undefined;
  }

  /**
   * Acknowledges an envelope and spools its message
   *
   * @private
   * @param {WebSocket} socket - Connection the envelope came on
   * @param {string} data - Envelope as JSON
   */
  private handle(socket: WebSocket, data: string): void {
    try {
      const envelope = JSON.parse(data) as { envelope_id?: string; payload?: { event?: SlackEvent }; type?: string };
      if (envelope.envelope_id) {
        socket.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
      }
      if (envelope.type === 'hello') {
        this.retries = 0;
      }
      if (envelope.type === 'disconnect') {
        socket.close();
      }
      const record = envelope.payload?.event ? this.getRecord(envelope.payload.event) : undefined;
      if (record && !this.seen.has(`${record.channel}:${record.ts}`)) {
        this.seen.add(`${record.channel}:${record.ts}`);
        if (this.seen.size > Listener.maxSeen) {
          this.seen.delete(this.seen.values().next().value ?? '');
        }
        this.write(record);
      }
    } catch (error) {
      console.error('Listener event skipped:', error instanceof Error ? error.message : error);
    }
  }

  /**
   * Tells whether the spool ends in the middle of a line
   *
   * An owner who died while writing leaves such a line, and the next record
   * appended to it would be lost with it.
   *
   * @private
   * @returns {boolean} True when the last line has no end
   */
  private isCut(): boolean {
    try {
      const text = readFileSync(join(this.stateDir, 'events.jsonl'), 'utf8');
      return text.length > 0 && !text.endsWith('\n');
    } catch {
      return false;
    }
  }

  /**
   * Asks Slack for a connection and opens it
   *
   * The address Slack gives is used only when it is `wss` on a host of
   * `slack.com`, as a file is fetched only from `files.slack.com`.
   *
   * @private
   * @returns {Promise<void>}
   * @throws {Error} When Slack refuses to open a connection, or gives one outside `slack.com`
   */
  private async open(): Promise<void> {
    const response = await fetch(Listener.apiUrl, { headers: { Authorization: `Bearer ${this.appToken}` }, method: 'POST', signal: AbortSignal.timeout(Listener.staleMs) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Slack 'apps.connections.open' answered HTTP ${response.status}`);
    }
    const data = (await response.json()) as { error?: string; ok: boolean; url?: string };
    if (!data.ok || !data.url) {
      throw new Error(`Slack 'apps.connections.open' failed: ${data.error ?? response.status}`);
    }
    if (this.stopped || !this.owner) {
      return;
    }
    const target = new URL(data.url);
    if (target.protocol !== 'wss:' || !target.hostname.endsWith('.slack.com')) {
      throw new Error(`Slack 'apps.connections.open' gave a connection outside slack.com, '${target.hostname}'`);
    }
    const socket = new WebSocket(data.url);
    socket.addEventListener('message', (message) => this.handle(socket, String(message.data)));
    socket.addEventListener('close', () => {
      if (this.socket === socket) {
        this.socket = undefined;
        this.retry();
      }
    });
    this.socket = socket;
  }

  /**
   * Connects again after a delay that grows with each failure
   *
   * @private
   * @param {unknown} [error] - What failed, if anything
   */
  private retry(error?: unknown): void {
    if (error) {
      console.error('Listener connection failed:', error instanceof Error ? error.message : error);
    }
    if (this.stopped || !this.owner) {
      return;
    }
    const delay = Math.min(1000 * 2 ** this.retries++, Listener.maxRetryMs);
    setTimeout(() => this.connect().catch((failure) => this.retry(failure)), delay).unref();
  }

  /**
   * Appends a record, keeping one older spool when the current one is full
   *
   * @private
   * @param {SpoolRecord} record - Record to append
   */
  private write(record: SpoolRecord): void {
    const path = join(this.stateDir, 'events.jsonl');
    if (existsSync(path) && statSync(path).size > Listener.maxSpoolBytes) {
      renameSync(path, join(this.stateDir, 'events.1.jsonl'));
    }
    appendFileSync(path, `${this.cut ? '\n' : ''}${JSON.stringify(record)}\n`, { mode: 0o600 });
    this.cut = false;
  }

  /**
   * Creates the state folder and starts the heartbeat
   *
   * A folder that already exists is used only when it is private: a real
   * folder, not a link, owned by this user and closed to everyone else.
   *
   * @returns {void}
   * @throws {Error} When the state folder is not private
   */
  start(): void {
    mkdirSync(this.stateDir, { mode: 0o700, recursive: true });
    const stats = lstatSync(this.stateDir);
    if (!stats.isDirectory() || stats.uid !== process.getuid?.() || (stats.mode & 0o077) !== 0) {
      throw new Error(`State folder '${this.stateDir}' is not private, it must be your own folder with mode 700`);
    }
    this.beat();
    this.timer = setInterval(() => this.beat(), Listener.beatMs);
    this.timer.unref();
  }

  /**
   * Closes the connection and gives the lock back
   *
   * @returns {void}
   */
  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.socket?.close();
    this.socket = undefined;
    if (this.owner) {
      this.owner = false;
      try {
        unlinkSync(join(this.stateDir, 'listener.lock'));
      } catch (error) {
        console.error('Listener lock not removed:', error instanceof Error ? error.message : error);
      }
    }
  }
}
