/**
 * Slack Socket Mode listener
 *
 * One process per machine holds the Socket Mode connection, since Slack spreads
 * the events of an app across its open connections. A row of the `lease` table
 * says which one, and the others take over when it stops renewing it. Each
 * event is written to the `event` table, where every server of every computer
 * reads its unread posts. A record points at a message and never carries its
 * text.
 *
 * @module server/listener
 * @author AXIVO
 * @license BSD-3-Clause
 */

import type { AllMessageEvents, BotMessageEvent, GenericMessageEvent } from '@slack/types';
import { Failure } from '../lib/failure.js';
import { Message } from '../lib/message.js';

/**
 * A message as an edit event carries it, before or after the edit
 */
type EditedMessage = Partial<Pick<GenericMessageEvent, 'edited' | 'text' | 'thread_ts' | 'ts' | 'user'>> & {
  bot_id?: string;
  username?: string;
};

/**
 * One record of the `event` table: where a message is and who it is for
 */
type EventRecord = {
  added?: string[];
  author?: string;
  channel: string;
  from?: string;
  name?: string;
  postTs?: string;
  reaction?: boolean;
  threadTs?: string;
  to: string[];
  ts: string;
};

/**
 * What the listener needs to run
 */
type ListenerOptions = {
  appToken: () => Promise<string>;
  channelIds?: string;
  getBotId?: () => Promise<string | undefined>;
  getCalled?: (names: string[]) => Promise<string[]>;
  getMissedMessages?: (channelId: string, threadTs: string | undefined, oldest: string) => Promise<MissedMessages>;
  getName?: (userId: string) => Promise<string | undefined>;
  getNamed?: (username?: string, botId?: string) => string | undefined;
  getPost?: (channel: string, ts: string) => Promise<SlackEvent | undefined>;
  getReadBy?: (channel: string, threadTs: string, ts: string) => Promise<string[]>;
  getUploadNames?: (fileIds: string[]) => Promise<Map<string, string>>;
  loadNamed?: (messages: { username?: string }[]) => Promise<void>;
  notifyFrom?: string;
  relay?: Relay;
};

/**
 * What a catch-up read of a channel or a thread gives
 */
type MissedMessages = {
  messages: SlackEvent[];
  more: boolean;
  threads?: string[];
};

/**
 * A channel or a thread the relay plans to scan, from the place to read after
 */
type PlanRow = {
  channel: string;
  oldest: string;
  threadTs?: string;
};

/**
 * What passes records between computers, a database in practice
 */
type Relay = {
  lease: () => Promise<boolean>;
  plan: () => Promise<PlanRow[] | undefined>;
  release: () => Promise<void>;
  scanned: (channel: string, threadTs?: string, ts?: string) => Promise<void>;
  set: (record: EventRecord) => Promise<void>;
};

/**
 * A message event as Slack sends it, with the fields the listener reads
 *
 * The fields are picked from the types of `@slack/types`, so a name Slack
 * does not send fails the build. `type` and `subtype` stay strings, since an
 * envelope carries any event and Slack sends subtypes the types do not list.
 * Of a file only the id is read, and a catch-up row carries none.
 */
type SlackEvent = Partial<Pick<BotMessageEvent, 'bot_id' | 'channel' | 'text' | 'thread_ts' | 'ts' | 'username'>> &
  Partial<Pick<GenericMessageEvent, 'user'>> & {
    event_ts?: string;
    files?: { id: string }[];
    item?: { channel?: string; ts?: string; type?: string };
    message?: EditedMessage;
    previous_message?: EditedMessage;
    subtype?: string;
    type?: string;
  };

/**
 * A subtype of a message event that `@slack/types` knows
 */
type SlackSubtype = Exclude<AllMessageEvents['subtype'], undefined>;

/**
 * A thread or a channel to catch up, from the place to read after
 */
type Target = {
  channel: string;
  key: string;
  oldest: string;
  threadTs?: string;
};

/**
 * Slack Socket Mode listener with a lease
 *
 * @class Listener
 */
export class Listener {
  private appToken: () => Promise<string>;
  private asking: Map<string, Promise<void>> = new Map();
  private beating: boolean = false;
  private botId: string | undefined;
  private botIdWarned: boolean = false;
  private catchUpDelay: number;
  private catching: boolean = false;
  private channelIds: string[];
  private connecting: boolean = false;
  private cutKeys: Set<string> = new Set();
  private getBotId: (() => Promise<string | undefined>) | undefined;
  private getCalled: ((names: string[]) => Promise<string[]>) | undefined;
  private getMissedMessages: ListenerOptions['getMissedMessages'];
  private getName: ((userId: string) => Promise<string | undefined>) | undefined;
  private getNamed: ((username?: string, botId?: string) => string | undefined) | undefined;
  private getPost: ((channel: string, ts: string) => Promise<SlackEvent | undefined>) | undefined;
  private getReadBy: ListenerOptions['getReadBy'];
  private loadNamed: ((messages: { username?: string }[]) => Promise<void>) | undefined;
  private getUploadNames: ((fileIds: string[]) => Promise<Map<string, string>>) | undefined;
  private lastBeat: number = 0;
  private lastCatchUp: number = 0;
  private names: Map<string, string> = new Map();
  private notifyFrom: string[];
  private owner: boolean = false;
  private relay: Relay | undefined;
  private relayDown: boolean = false;
  private relayQueue: Promise<void> = Promise.resolve();
  private relayWaiting: number = 0;
  private retries: number = 0;
  private seen: Set<string> = new Set();
  private socket: WebSocket | undefined;
  private stopped: boolean = false;
  private timer: NodeJS.Timeout | undefined;
  private static readonly apiUrl = 'https://slack.com/api/apps.connections.open';
  private static readonly beatMs = 10000;
  private static readonly catchUpMs = 5 * 60 * 1000;
  private static readonly catchUpOverlapSeconds = 120;
  private static readonly idPattern = /^[A-Z0-9]+$/;
  private static readonly maxCatchUpKeys = 20;
  private static readonly maxCatchUpMs = 30 * 60 * 1000;
  private static readonly maxNameChars = 40;
  private static readonly maxRelayWaiting = 500;
  private static readonly maxRetryMs = 30000;
  private static readonly maxSeen = 1000;
  private static readonly nameWaitMs = 2000;
  private static readonly relayAheadSeconds = 300;
  private static readonly relayMs = 60 * 1000;
  private static readonly skipped: string[] = [
    'channel_join',
    'channel_leave',
    'channel_name',
    'channel_purpose',
    'channel_topic',
    'message_changed',
    'message_deleted',
    'message_replied'
  ] satisfies SlackSubtype[];
  private static readonly staleMs = 30000;
  private static readonly stampPattern = /^\d+\.\d+$/;

  /**
   * Creates a new Listener instance
   *
   * @param {ListenerOptions} options - Token, filters, name readers and the relay
   */
  constructor(options: ListenerOptions) {
    this.appToken = options.appToken;
    this.catchUpDelay = Listener.catchUpMs;
    this.channelIds = Message.getEntries(options.channelIds);
    this.getBotId = options.getBotId;
    this.getCalled = options.getCalled;
    this.getMissedMessages = options.getMissedMessages;
    this.getName = options.getName;
    this.getNamed = options.getNamed;
    this.getPost = options.getPost;
    this.getReadBy = options.getReadBy;
    this.getUploadNames = options.getUploadNames;
    this.loadNamed = options.loadNamed;
    this.notifyFrom = Message.getEntries(options.notifyFrom);
    this.relay = options.relay;
  }

  /**
   * Keeps the lease of this computer, or tries to take it
   *
   * One row of the `lease` table for each computer says which process holds
   * the Socket Mode connection. The holder renews it at each beat, and a
   * process that asks wins only once the time of the row has passed, by the
   * clock of the database, so two cannot both win. Two processes that both
   * hear Slack for a moment cost nothing: the table keeps one row for a
   * message. With a database that does not answer nothing changes, the
   * holder keeps its connection and the others wait. A beat that comes much
   * later than the one before means the process was stopped, as by a
   * sleeping computer, where a connection can die without a `close` event.
   * The connection is then opened again. A connection that dies quietly
   * while the computer is awake is not noticed: the WebSocket of Node shows
   * no pings, and silence is also what a quiet workspace sends, so the
   * catch-up writes what it missed, late but not lost.
   *
   * @private
   * @returns {Promise<void>}
   */
  private async beat(): Promise<void> {
    if (this.beating || this.stopped || !this.relay) {
      return;
    }
    this.beating = true;
    const stopped = this.lastBeat > 0 && Date.now() - this.lastBeat > Listener.staleMs;
    this.lastBeat = Date.now();
    try {
      const held = await this.relay.lease();
      this.setRelayState(false);
      if (this.stopped) {
        return;
      }
      if (!held) {
        if (this.owner) {
          this.owner = false;
          this.socket?.close();
          this.socket = undefined;
        }
        return;
      }
      if (!this.owner) {
        this.owner = true;
        this.connect().catch((error) => this.retry(error));
        return;
      }
      if (stopped && this.socket) {
        const socket = this.socket;
        this.socket = undefined;
        socket.close();
        this.retry();
      }
      if (stopped) {
        this.lastCatchUp = 0;
      }
      if (Date.now() - this.lastCatchUp >= this.catchUpDelay) {
        this.catchUp().catch((error) => console.error('Listener catch-up failed:', Failure.getReason(error)));
      }
    } catch (error) {
      this.setRelayState(true, error);
    } finally {
      this.beating = false;
    }
  }

  /**
   * Writes the messages Slack never sent to any connection
   *
   * Slack sends each event to one of the open connections of an app, so a
   * restart or a sleeping computer loses events without a word. The owner asks
   * the database for the turn, and reads each thread and channel the workspace
   * wrote in lately, from the place the last scan got to, and writes what it
   * finds, as a record with no text like a live one. A message the table
   * already has is left as it is. The read marks then decide who it is an
   * unread post for, so a post an agent already read starts no turn. Without
   * the turn, or with a database that does not answer, nothing is scanned: what
   * a scan finds could not be kept. A thread that fails is passed over until
   * the next round and keeps the place it had read to, so a deleted one does
   * not stop the others and a timeout loses nothing, and the wait doubles, up
   * to `maxCatchUpMs`, only when Slack limits the requests or every thread
   * failed. A channel with more missed posts than ten pages hold keeps the
   * newest, said once in the log. The place moves only once every post found is
   * written, so a post whose write failed is read again. What is scanned goes
   * by what the workspace wrote in lately, not by who follows.
   *
   * @private
   * @returns {Promise<void>}
   */
  private async catchUp(): Promise<void> {
    if (!this.getMissedMessages || this.catching || this.stopped || !this.owner) {
      return;
    }
    this.catching = true;
    this.lastCatchUp = Date.now();
    const start = (Date.now() / 1000 - Listener.catchUpOverlapSeconds).toFixed(6);
    try {
      const targets = await this.getShared();
      if (!targets) {
        this.catchUpDelay = Listener.relayMs;
        return;
      }
      await this.loadBotId();
      const planned = targets.length;
      let failed = 0;
      for (const { channel, key, oldest, threadTs } of targets) {
        let missed: MissedMessages;
        try {
          missed = await this.getMissedMessages(channel, threadTs, oldest);
        } catch (error) {
          const message = Failure.getReason(error);
          if (Failure.getCode(error) === 'rate_limited') {
            throw error;
          }
          failed++;
          console.error(`Listener catch-up skipped ${key}:`, message);
          this.markScanned(channel, threadTs, key);
          continue;
        }
        if (this.stopped || !this.owner) {
          return;
        }
        const { messages, more } = missed;
        for (const thread of threadTs ? [] : missed.threads ?? []) {
          const room = targets.length < planned + Listener.maxCatchUpKeys;
          const listed = targets.some((target) => target.channel === channel && target.threadTs === thread);
          if (Listener.stampPattern.test(thread) && room && !listed) {
            targets.push({ channel, key: Listener.getKey(channel, thread), oldest, threadTs: thread });
          }
        }
        if (more && !threadTs && !this.cutKeys.has(key)) {
          this.cutKeys.add(key);
          console.error(`Listener catch-up read the newest ${messages.length} posts of ${key}, older ones were left`);
        }
        let newest = oldest;
        const writes: Promise<boolean>[] = [];
        for (const message of [...messages].sort((left, right) => Number(left.ts) - Number(right.ts))) {
          newest = Number(message.ts) > Number(newest) ? message.ts ?? newest : newest;
          if (!message.ts || this.seen.has(`${channel}:${message.ts}`)) {
            continue;
          }
          await this.loadName(message.user);
          const missed = { ...message, channel, type: 'message' as const };
          const record = this.getRecord(missed, await this.getCalled?.(Message.getCalled(message.text ?? '')));
          if (record) {
            this.setSeen(record);
            writes.push(this.write(record));
          }
        }
        const kept = (await Promise.all(writes)).every(Boolean);
        if (!kept) {
          console.error(`Listener catch-up of ${key} keeps its place, a post was not written`);
        }
        const place = !kept ? undefined : more && threadTs ? newest : start;
        this.markScanned(channel, threadTs, key, place);
      }
      if (targets.length > 0 && failed >= targets.length) {
        throw new Error('every thread failed');
      }
      this.catchUpDelay = Listener.catchUpMs;
    } catch (error) {
      this.catchUpDelay = Math.min(this.catchUpDelay * 2, Listener.maxCatchUpMs);
      throw error;
    } finally {
      this.catching = false;
    }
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
   * Gets whom a new text names that the old one did not
   *
   * @private
   * @param {string} old - Text before the edit
   * @param {string} text - Text after it
   * @returns {Promise<string[]>} Reader prefixes, and the workspace for a new mention of the bot
   */
  private async getAdded(old: string, text: string): Promise<string[]> {
    const named = async (value: string): Promise<string[]> => [
      ...Message.getReaders(value),
      ...(await this.getCalled?.(Message.getCalled(value)) ?? []),
      ...(this.botId && Message.isWorkspaceMention(value, this.botId, true) ? [Message.workspace] : [])
    ];
    const known = new Set(await named(old));
    return (await named(text)).filter((name) => !known.has(name));
  }

  /**
   * Builds the record of an edit made to a post, by a person or an agent
   *
   * It is for those who already read the post, so nobody keeps the old text,
   * and those the edit names for the first time. An agent that has not read
   * the post reads the new text anyway. The edit of a person wakes them, the
   * edit of an agent waits for their next push, unless it names them. Slack
   * also sends this event when it adds a link preview, which leaves the text
   * as it was, so only a changed text counts. The record carries the time of
   * the edit, and the time of the post, so the read starts before the post. An
   * edit made while no connection was open is not found by the catch-up.
   *
   * @private
   * @param {SlackEvent} event - `message` event of subtype `message_changed`
   * @returns {Promise<EventRecord | undefined>} Record, `undefined` for an edit that is for nobody
   */
  private async getEditRecord(event: SlackEvent): Promise<EventRecord | undefined> {
    const { channel, message, previous_message: before } = event;
    const ts = message?.edited?.ts;
    const postTs = message?.ts;
    if (!channel || !ts || !postTs) {
      return undefined;
    }
    await this.loadNamed?.([message]);
    const author = this.getNamed?.(message.username, message.bot_id);
    const from = author ? message.bot_id : message.user;
    if (!from || (!author && (message.bot_id || from === this.botId))) {
      return undefined;
    }
    const text = message.text ?? '';
    const old = before?.text;
    const unlisted = this.channelIds.length > 0 && !this.channelIds.includes(channel);
    const unwanted = this.notifyFrom.length > 0 && !this.notifyFrom.includes(from);
    if (old === undefined || old === text || unlisted || unwanted) {
      return undefined;
    }
    const threadTs = message.thread_ts ?? postTs;
    const places = threadTs === postTs ? [postTs, ''] : [threadTs];
    const readers = await Promise.all(places.map((place) => this.getReadBy?.(channel, place, postTs) ?? []));
    const added = (await this.getAdded(old, text)).filter((name) => name !== author);
    const to = [...new Set([...readers.flat(), ...added])].filter((name) => name !== author);
    if (to.length === 0) {
      return undefined;
    }
    if (!author) {
      await this.loadName(from);
    }
    const name = author ? undefined : this.getSender(from);
    return { added, author, channel, from, name, postTs, threadTs, to, ts };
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
   * Builds the record of a reaction a person added to the post of an agent
   *
   * It wakes the writer of the post and nobody else: `reaction` keeps
   * followers out. A reaction of this app is
   * left out, agents would wake each other all day. The event has no thread
   * and no writer, so the post is read. The record carries the time of the
   * reaction, its own and not the one of the post.
   *
   * @private
   * @param {SlackEvent} event - `reaction_added` event
   * @returns {Promise<EventRecord | undefined>} Record, `undefined` for a reaction that notifies nobody
   */
  private async getReactionRecord(event: SlackEvent): Promise<EventRecord | undefined> {
    const { item, event_ts: ts, user } = event;
    const channel = item?.channel;
    if (item?.type !== 'message' || !channel || !item.ts || !ts || !user || !this.botId || user === this.botId) {
      return undefined;
    }
    const unlisted = this.channelIds.length > 0 && !this.channelIds.includes(channel);
    if (unlisted || (this.notifyFrom.length > 0 && !this.notifyFrom.includes(user))) {
      return undefined;
    }
    const post = await this.getPost?.(channel, item.ts);
    if (post) {
      await this.loadNamed?.([post]);
    }
    const writer = this.getNamed?.(post?.username, post?.bot_id);
    if (!writer) {
      return undefined;
    }
    await this.loadName(user);
    return {
      channel,
      from: user,
      name: this.getSender(user),
      threadTs: post?.thread_ts ?? item.ts,
      reaction: true,
      to: [writer],
      ts
    };
  }

  /**
   * Builds the record of an event, if it is one to keep
   *
   * A notice of a join, a leave, a new name, purpose or topic asks nothing of
   * anyone and would cost every follower of the channel a turn, so it is
   * skipped, as are edits, deletes and the reply count of a thread. A notice
   * that a channel was archived is kept, since it says no reply can come
   * there.
   *
   * @private
   * @param {SlackEvent} event - Slack event
   * @param {string[]} [byName] - Agents the text calls by name
   * @returns {EventRecord | undefined} Record, `undefined` for an event that notifies nobody
   */
  private getRecord(event: SlackEvent, byName: string[] = []): EventRecord | undefined {
    const { channel, ts } = event;
    if (event.type !== 'message' || !channel || !ts || Listener.skipped.includes(event.subtype ?? '')) {
      return undefined;
    }
    const from = event.user ?? event.bot_id;
    const unlisted = this.channelIds.length > 0 && !this.channelIds.includes(channel);
    const unwanted = this.notifyFrom.length > 0 && !this.notifyFrom.includes(from ?? '');
    if (unlisted || unwanted) {
      return undefined;
    }
    const text = event.text ?? '';
    const readers = [...new Set([...Message.getReaders(text), ...byName])];
    const named = this.getNamed?.(event.username, event.bot_id);
    const caller = named !== undefined || (event.user !== undefined && !event.bot_id);
    const threaded = Boolean(event.thread_ts && event.thread_ts !== ts && event.subtype !== 'thread_broadcast');
    const called = caller && this.botId && Message.isWorkspaceMention(text, this.botId, threaded);
    const to = called ? [Message.workspace, ...readers] : readers;
    return {
      author: named,
      channel,
      from,
      name: this.getSender(event.user),
      threadTs: event.thread_ts && event.thread_ts !== ts ? event.thread_ts : undefined,
      to,
      ts
    };
  }

  /**
   * Gets the name of a member who wrote, when it is known
   *
   * The first message of a member starts the request for their name, which
   * `loadName()` waits for, and the answer is kept for the next ones.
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
      const asked = this.getName(userId)
        .then((found) => {
          const name = (found ?? '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, Listener.maxNameChars);
          if (name) {
            this.names.set(userId, name);
          } else {
            this.names.delete(userId);
          }
        })
        .catch((error) => {
          this.names.delete(userId);
          console.error(`Name of ${userId} not read, tried again at its next post:`, Failure.getReason(error));
        })
        .finally(() => {
          this.asking.delete(userId);
        });
      this.asking.set(userId, asked);
    }
    return this.names.get(userId) || undefined;
  }

  /**
   * Asks the relay whether this computer scans for all of them this round
   *
   * With a relay one computer at a time asks Slack, and what it finds reaches
   * the others through the relay: 20 computers that each scanned what their
   * agents follow would pass the limit Slack sets for the whole app. A row
   * of the plan is input from the database and is checked like one. A
   * computer told the turn is not due asks again a minute later, which
   * costs one query and no request to Slack: asking only every 5 minutes
   * let a due turn wait up to 5 more.
   *
   * @private
   * @returns {Promise<Target[] | null | undefined>} What to scan, `null` when another computer has the turn, `undefined` without a relay or when it does not answer, and nothing is scanned then
   */
  private async getShared(): Promise<Target[] | null | undefined> {
    if (!this.relay) {
      return undefined;
    }
    try {
      const plan = await this.relay.plan();
      this.setRelayState(false);
      if (!plan) {
        return null;
      }
      const ahead = Date.now() / 1000 + Listener.relayAheadSeconds;
      return plan
        .filter((row) => Listener.isPlanRow(row, ahead))
        .filter((row) => this.channelIds.length === 0 || this.channelIds.includes(row.channel))
        .slice(0, Listener.maxCatchUpKeys)
        .map((row) => ({
          channel: row.channel,
          key: Listener.getKey(row.channel, row.threadTs),
          oldest: row.oldest,
          threadTs: row.threadTs
        }));
    } catch (error) {
      this.setRelayState(true, error);
      return undefined;
    }
  }

  /**
   * Acknowledges an envelope and writes its message
   *
   * @private
   * @param {WebSocket} socket - Connection the envelope came on
   * @param {string} data - Envelope as JSON
   * @returns {Promise<void>}
   */
  private async handle(socket: WebSocket, data: string): Promise<void> {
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
      const event = envelope.payload?.event;
      const fileId = event?.bot_id && !event.username ? event.files?.[0]?.id : undefined;
      if (event && fileId) {
        event.username = (await this.getUploadNames?.([fileId]))?.get(fileId);
      }
      await this.loadBotId();
      await this.loadName(event?.user);
      await this.loadNamed?.(event ? [event] : []);
      const called = event ? await this.getCalled?.(Message.getCalled(event.text ?? '')) : undefined;
      const record = event?.type === 'reaction_added'
        ? await this.getReactionRecord(event)
        : event?.subtype === 'message_changed'
          ? await this.getEditRecord(event)
          : event ? this.getRecord(event, called) : undefined;
      if (record && !this.seen.has(`${record.channel}:${record.ts}`)) {
        this.setSeen(record);
        void this.write(record);
      }
    } catch (error) {
      console.error('Listener event skipped:', Failure.getReason(error));
    }
  }

  /**
   * Whether a row of the plan holds a channel and Slack times
   *
   * A row comes from the database, so it is checked like input, and a place
   * to read after that lies ahead of now is refused.
   *
   * @private
   * @static
   * @param {PlanRow} row - Row of the plan
   * @param {number} ahead - Latest place taken, in seconds
   * @returns {boolean} `true` when the row can be scanned
   */
  private static isPlanRow(row: PlanRow, ahead: number): boolean {
    if (typeof row?.channel !== 'string' || !Listener.idPattern.test(row.channel)) {
      return false;
    }
    if (typeof row.oldest !== 'string' || !Listener.stampPattern.test(row.oldest) || Number(row.oldest) > ahead) {
      return false;
    }
    return row.threadTs === undefined || (typeof row.threadTs === 'string' && Listener.stampPattern.test(row.threadTs));
  }

  /**
   * Asks once for the user id of the bot, to know a mention of the workspace
   *
   * A failure is not kept, so the next message asks again, and is logged the
   * first time only. Until the id is known a mention reads as an ordinary post.
   *
   * @private
   * @returns {Promise<void>}
   */
  private async loadBotId(): Promise<void> {
    this.botId ??= await this.getBotId?.().catch((error) => {
      if (!this.botIdWarned) {
        this.botIdWarned = true;
        const reason = Failure.getReason(error);
        console.error('Listener bot id not read, a mention of the bot reads as an ordinary post:', reason);
      }
      return undefined;
    });
  }

  /**
   * Waits for the name of a member not known yet, so their first message after
   * a start does not show as an id
   *
   * The wait ends after `nameWaitMs`, so a slow Slack holds no notification
   * back. The record then goes without the name, and the answer is still
   * kept when it comes.
   *
   * @private
   * @param {string} [userId] - User id of the event
   * @returns {Promise<void>}
   */
  private async loadName(userId?: string): Promise<void> {
    this.getSender(userId);
    const asked = userId ? this.asking.get(userId) : undefined;
    if (!asked) {
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([asked, new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Listener.nameWaitMs);
    })]);
    clearTimeout(timer);
  }

  /**
   * Saves how far a catch-up read a thread or a channel
   *
   * A save that fails is logged, and the next round reads from the place
   * saved before.
   *
   * @private
   * @param {string} channel - Channel id
   * @param {string | undefined} threadTs - Thread, the whole channel without it
   * @param {string} key - What the log calls the thread or the channel
   * @param {string} [place] - Where the next read starts, the place kept as it was without it
   * @returns {void}
   */
  private markScanned(channel: string, threadTs: string | undefined, key: string, place?: string): void {
    this.relay?.scanned(channel, threadTs, place).catch((error) => {
      console.error(`Listener scan place of ${key} not saved:`, Failure.getReason(error));
    });
  }

  /**
   * Asks Slack for a connection and opens it
   *
   * The app token is read at each connection, so one an administrator
   * replaced is taken up with no restart. The address Slack gives is used
   * only when it is `wss` on a host of `slack.com`, as a file is fetched only
   * from `files.slack.com`.
   *
   * @private
   * @returns {Promise<void>}
   * @throws {Error} When Slack refuses to open a connection, or gives one outside `slack.com`
   */
  private async open(): Promise<void> {
    const response = await fetch(Listener.apiUrl, {
      headers: { Authorization: `Bearer ${await this.appToken()}` },
      method: 'POST',
      signal: AbortSignal.timeout(Listener.staleMs)
    });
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
    socket.addEventListener('message', (message) => void this.handle(socket, String(message.data)));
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
   * @returns {void}
   */
  private retry(error?: unknown): void {
    if (error) {
      console.error('Listener connection failed:', Failure.getReason(error));
    }
    if (this.stopped || !this.owner) {
      return;
    }
    const delay = Math.min(1000 * 2 ** this.retries++, Listener.maxRetryMs);
    setTimeout(() => this.connect().catch((failure) => this.retry(failure)), delay).unref();
  }

  /**
   * Notes whether the relay answers, and says it when that changes
   *
   * @private
   * @param {boolean} down - Whether the last read or write failed
   * @param {unknown} [error] - What failed
   * @returns {void}
   */
  private setRelayState(down: boolean, error?: unknown): void {
    if (down === this.relayDown) {
      return;
    }
    this.relayDown = down;
    if (down) {
      console.error(`Listener relay is off until the database answers: ${Failure.getReason(error)}`);
    } else {
      console.error('Listener relay works again');
    }
  }

  /**
   * Remembers a message as written, `maxSeen` of them at most
   *
   * @private
   * @param {EventRecord} record - Record about to be written
   * @returns {void}
   */
  private setSeen(record: EventRecord): void {
    this.seen.add(`${record.channel}:${record.ts}`);
    if (this.seen.size > Listener.maxSeen) {
      this.seen.delete(this.seen.values().next().value ?? '');
    }
  }

  /**
   * Writes a record to the `event` table, in the background
   *
   * The writes go one at a time, in the order they came, so a catch-up that
   * finds many posts opens one connection and not one for each. When
   * `maxRelayWaiting` records wait, the database is down or far behind, and a
   * new one is left to the catch-up, which reads it from Slack again once
   * the database answers. A record left out or not written is taken out of
   * `seen`, since the catch-up skips a message it has seen. A live event
   * does not wait for its write, and the catch-up does, to keep its place.
   *
   * @private
   * @param {EventRecord} record - Record to write
   * @returns {Promise<boolean>} Whether the record was written
   */
  private write(record: EventRecord): Promise<boolean> {
    const relay = this.relay;
    const key = `${record.channel}:${record.ts}`;
    if (relay && this.relayWaiting < Listener.maxRelayWaiting) {
      this.relayWaiting += 1;
      const written = this.relayQueue
        .then(() => relay.set(record))
        .then(
          () => {
            this.setRelayState(false);
            return true;
          },
          (error) => {
            this.seen.delete(key);
            this.setRelayState(true, error);
            return false;
          }
        )
        .finally(() => {
          this.relayWaiting -= 1;
        });
      this.relayQueue = written.then(() => undefined);
      return written;
    }
    this.seen.delete(key);
    return Promise.resolve(false);
  }

  /**
   * Starts the heartbeat
   *
   * @returns {void}
   */
  start(): void {
    this.beat().catch(() => undefined);
    this.timer = setInterval(() => {
      this.beat().catch(() => undefined);
    }, Listener.beatMs);
    this.timer.unref();
  }

  /**
   * Closes the connection and gives the lease back
   *
   * The time of the row is set to now, so the next process of this computer
   * that asks takes over at once.
   *
   * @returns {Promise<void>}
   */
  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    this.socket?.close();
    this.socket = undefined;
    if (this.owner) {
      this.owner = false;
      await this.relay?.release().catch((error) => {
        console.error('Listener lease not given back:', Failure.getReason(error));
      });
    }
  }
}
