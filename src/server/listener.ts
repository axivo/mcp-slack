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
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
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
  getSignature: (text: string) => string | undefined;
  notifyFrom?: string;
  stateDir: string;
};

/**
 * One line of the spool: where a message is and who it is for, no text
 */
export type SpoolRecord = {
  channel: string;
  from?: string;
  seq: number;
  signature?: string;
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
  private getSignature: (text: string) => string | undefined;
  private id = randomUUID();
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
    this.getSignature = options.getSignature;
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
   * @private
   */
  private beat(): void {
    const path = join(this.stateDir, 'listener.lock');
    if (!this.owner) {
      if (this.acquire()) {
        this.owner = true;
        this.connect().catch((error) => this.retry(error));
      }
      return;
    }
    try {
      if (readFileSync(path, 'utf8') === this.id) {
        const now = new Date();
        utimesSync(path, now, now);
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
    if (this.stopped || !this.owner) {
      return;
    }
    const response = await fetch(Listener.apiUrl, { headers: { Authorization: `Bearer ${this.appToken}` }, method: 'POST', signal: AbortSignal.timeout(Listener.staleMs) });
    const data = (await response.json()) as { error?: string; ok: boolean; url?: string };
    if (!data.ok || !data.url) {
      throw new Error(`Slack 'apps.connections.open' failed: ${data.error ?? response.status}`);
    }
    if (this.stopped || !this.owner) {
      return;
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
      seq: this.seq,
      signature: this.getSignature(text),
      threadTs: event.thread_ts && event.thread_ts !== ts ? event.thread_ts : undefined,
      to,
      ts
    };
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
    setTimeout(() => {
      if (!this.socket) {
        this.connect().catch((failure) => this.retry(failure));
      }
    }, delay).unref();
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
    appendFileSync(path, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  }

  /**
   * Creates the state folder and starts the heartbeat
   *
   * @returns {void}
   */
  start(): void {
    mkdirSync(this.stateDir, { mode: 0o700, recursive: true });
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
