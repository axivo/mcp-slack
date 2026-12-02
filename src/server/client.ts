/**
 * Slack API client
 *
 * @module server/client
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { readFileSync } from 'fs';
import { mkdir, readFile, realpath, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, dirname, join, resolve, sep } from 'path';
import { fileURLToPath } from 'url';

/**
 * One change to a canvas
 */
type CanvasChange = {
  operation: 'delete' | 'insert_after' | 'insert_at_end' | 'insert_at_start' | 'insert_before' | 'rename' | 'replace';
  sectionId?: string;
  text?: string;
  title?: string;
};

/**
 * Options of a canvas read
 */
type CanvasContentOptions = {
  canvasId?: string;
  channelId?: string;
  text?: string;
};

/**
 * Content of a canvas, or the sections that contain a text when one was asked
 */
type CanvasContentResult = {
  canvasId: string;
  content?: string;
  sectionIds?: string[];
  truncated?: boolean;
};

/**
 * Options of a new canvas
 */
type CanvasOptions = {
  channelId?: string;
  text?: string;
  title?: string;
};

/**
 * Result of a canvas change
 */
type CanvasResult = {
  canvasId: string;
};

/**
 * A channel as returned to the agent
 */
type ChannelRow = {
  id: string;
  isMember: boolean;
  isPrivate: boolean;
  members: number;
  name: string;
  purpose: string;
  topic: string;
};

/**
 * Result of a channel listing
 */
type ChannelsResult = {
  channels: ChannelRow[];
  count: number;
  nextCursor: string;
};

/**
 * Result of an edit
 */
type EditResult = {
  channel: string;
  linked?: string[];
  text: string;
  ts: string;
};

/**
 * How a file reached the agent
 */
type FileDelivery = 'image' | 'refused' | 'resource' | 'saved' | 'text';

/**
 * A fetched file as returned to the agent, with its content when delivered inline
 */
type FileResult = {
  data?: string;
  delivered: FileDelivery;
  id: string;
  mimetype: string;
  name: string;
  path?: string;
  reason?: string;
  resolution?: '1024px' | 'original';
  size: number;
  text?: string;
  truncated?: boolean;
  user: string;
};

/**
 * A file attached to a message, as returned to the agent
 */
type FileRow = {
  id: string;
  mimetype: string;
  name: string;
  size: number;
};

/**
 * Result of a file fetch
 */
type FilesResult = {
  files: FileResult[];
  hasMore: boolean;
  nextFileIds: string[];
};

/**
 * Options of a channel history read
 */
type HistoryOptions = {
  before?: string;
  channelId: string;
  cursor?: string;
  from?: string;
  full?: boolean;
  limit: number;
  since?: string;
  text?: string;
  threads?: number;
};

/**
 * Links of one or more messages
 */
type LinkResult = {
  channel: string;
  links: { error?: string; link?: string; ts: string }[];
};

/**
 * Message a link points to, read from its address
 */
type LinkTarget = {
  channelId: string;
  threadTs?: string;
  ts: string;
};

/**
 * Options of a thread read from a link
 */
type LinkedOptions = {
  limit: number;
  link: string;
};

/**
 * Lists met so far in a message, the marker width and the next number of each level
 */
type ListState = {
  counts: number[];
  widths: number[];
};

/**
 * Options of a channel members read
 */
type MembersOptions = {
  channelId: string;
  cursor?: string;
  limit: number;
};

/**
 * Result of a channel members read
 */
type MembersResult = {
  channel: string;
  count: number;
  members: UserRow[];
  nextCursor: string;
};

/**
 * A member mentioned in a text a writer sent
 */
type MentionRow = {
  id: string;
  isBot: boolean;
  name: string;
  timezone?: string;
};

/**
 * A message as returned to the agent
 */
type MessageRow = {
  botId?: string;
  channel?: string;
  edited?: string;
  files?: FileRow[];
  from?: string;
  latestReply?: string;
  moreReplies?: boolean;
  name?: string;
  reactions?: ReactionRow[];
  replies?: MessageRow[];
  replyCount?: number;
  text: string;
  threadTs?: string;
  ts: string;
  user?: string;
  userName?: string;
  via?: string;
};

/**
 * Result of a channel history or thread read
 */
type MessagesResult = {
  channel: string;
  count: number;
  hasMore: boolean;
  latestTs: string;
  linkedTs?: string;
  matches?: number;
  messages: MessageRow[];
  nextCursor?: string;
  skipped?: number;
};

/**
 * Options of a paged listing
 */
type PageOptions = {
  cursor?: string;
  limit: number;
};

/**
 * Answer of Slack to a posted message
 */
type PostedResponse = SlackResponse & { channel: string; message?: { bot_profile?: { name?: string }; thread_ts?: string; username?: string }; name?: string; ts: string };

/**
 * Result of a posted message or reply
 */
type PostResult = {
  channel: string;
  link?: string;
  linked?: string[];
  mentions?: MentionRow[];
  name: string;
  threadTs?: string;
  ts: string;
};

/**
 * A custom profile field as returned to the agent
 */
type ProfileFieldRow = {
  label: string;
  value: string;
};

/**
 * Per endpoint request counter for the current window
 */
type RateCounter = {
  count: number;
  window: number;
};

/**
 * Result of a reaction
 */
type ReactionResult = {
  channel: string;
  reaction: string;
  ts: string;
};

/**
 * A reaction on a message, with who added it
 */
type ReactionRow = {
  count: number;
  name: string;
  users: string[];
};

/**
 * Options of a scheduled message
 */
type ScheduleOptions = {
  channelId: string;
  postAt: string;
  text: string;
  threadTs?: string;
};

/**
 * Result of scheduling a message
 */
type ScheduleResult = {
  channel: string;
  linked?: string[];
  mentions?: MentionRow[];
  postAt: string;
  scheduledMessageId: string;
};

/**
 * Options of a search over every channel the bot is a member of
 */
type SearchOptions = {
  before?: string;
  cursor?: string;
  from?: string;
  full?: boolean;
  limit: number;
  since?: string;
  text: string;
  threads: number;
};

/**
 * Result of a search over every channel the bot is a member of
 */
type SearchResult = Omit<MessagesResult, 'channel'> & { channels: string[] };

/**
 * Block of a message, or an element inside one, as sent by Slack
 */
type SlackBlock = {
  channel_id?: string;
  elements?: SlackBlock[];
  indent?: number;
  language?: string;
  level?: number;
  name?: string;
  offset?: number;
  range?: string;
  rows?: SlackBlock[][];
  style?: Record<string, boolean> | string;
  text?: string | { text?: string };
  type: string;
  url?: string;
  user_id?: string;
  usergroup_id?: string;
};

/**
 * Channel as sent by Slack
 */
type SlackChannel = {
  id: string;
  is_archived?: boolean;
  is_member?: boolean;
  is_private?: boolean;
  name?: string;
  num_members?: number;
  properties?: { canvas?: { file_id?: string }; tabs?: { data?: { file_id?: string }; type?: string }[] };
  purpose?: { value?: string };
  topic?: { value?: string };
};

/**
 * File as sent by Slack
 */
type SlackFile = {
  filetype?: string;
  id: string;
  mimetype?: string;
  name?: string;
  size?: number;
  thumb_1024?: string;
  title?: string;
  url_private?: string;
  url_private_download?: string;
  user?: string;
};

/**
 * Message as sent by Slack
 */
type SlackMessage = {
  app_id?: string;
  blocks?: SlackBlock[];
  bot_id?: string;
  edited?: { ts?: string };
  files?: SlackFile[];
  latest_reply?: string;
  reactions?: SlackReaction[];
  reply_count?: number;
  text?: string;
  thread_ts?: string;
  ts: string;
  user?: string;
  username?: string;
};

/**
 * Profile as sent by Slack, with the custom fields keyed by field id
 */
type SlackProfile = {
  fields?: Record<string, { value?: string }> | unknown[] | null;
  pronouns?: string;
  start_date?: string;
};

/**
 * A reaction as Slack sends it on a message
 */
type SlackReaction = {
  count?: number;
  name: string;
  users?: string[];
};

/**
 * Common envelope of every Slack Web API answer
 */
type SlackResponse = {
  error?: string;
  has_more?: boolean;
  ok: boolean;
  response_metadata?: { next_cursor?: string };
};

/**
 * User as sent by Slack
 */
type SlackUser = {
  deleted?: boolean;
  id: string;
  is_bot?: boolean;
  name?: string;
  profile?: { api_app_id?: string; display_name?: string; image_512?: string; image_original?: string; real_name?: string; status_emoji?: string; status_expiration?: number; status_text?: string; title?: string };
  real_name?: string;
  tz?: string;
};

/**
 * Result of the status check
 */
type StatusResult = {
  botId: string;
  team: string;
  teamId: string;
  user: string;
  userId: string;
  version: string;
};

/**
 * Options of a thread read
 */
type ThreadOptions = {
  channelId: string;
  from?: string;
  full?: boolean;
  limit: number;
  since?: string;
  text?: string;
  threadTs: string;
};

/**
 * Result of unscheduling a message
 */
type UnscheduleResult = {
  channel: string;
  scheduledMessageId: string;
};

/**
 * Options of sharing an uploaded file
 */
type UploadOptions = {
  channelId: string;
  fileId?: string;
  name?: string;
  path?: string;
  text: string;
  threadTs?: string;
};

/**
 * Result of sharing an uploaded file
 */
type UploadResult = {
  channel: string;
  fileId: string;
  link?: string;
  linked?: string[];
  mentions?: MentionRow[];
  threadTs?: string;
  ts?: string;
};

/**
 * A one-time upload URL as returned to the agent
 */
type UploadUrlResult = {
  fileId: string;
  size: number;
  uploadUrl: string;
};

/**
 * A user profile as returned to the agent
 */
type UserProfileRow = {
  deleted: boolean;
  displayName: string;
  fields: ProfileFieldRow[];
  imageOriginal: string;
  imageUrl: string;
  isBot: boolean;
  mention: string;
  name: string;
  pronouns: string;
  realName: string;
  startDate: string;
  statusEmoji: string;
  statusExpiration: string;
  statusText: string;
  timezone: string;
  title: string;
  userId: string;
};

/**
 * A user as returned to the agent
 */
type UserRow = {
  deleted: boolean;
  displayName: string;
  id: string;
  isBot: boolean;
  mention: string;
  name: string;
  realName: string;
  timezone: string;
};

/**
 * Options of a user search
 */
type UserSearchOptions = {
  cursor?: string;
  limit: number;
  text: string;
};

/**
 * Result of a user search
 */
type UserSearchResult = {
  count: number;
  hasMore: boolean;
  matches: number;
  nextCursor: string;
  users: UserRow[];
};

/**
 * Result of a user listing
 */
type UsersResult = {
  count: number;
  nextCursor: string;
  users: UserRow[];
};

/**
 * Slack API client
 *
 * Calls the Slack Web API with the bot token, one request per call, with a
 * per endpoint rate limit and a request timeout. Every answer is checked:
 * an HTTP error or a Slack `ok: false` throws with the Slack error code, so
 * the agent sees a failure as a failure.
 *
 * @class Client
 */
export class Client {
  private botToken: string;
  private channelIds: string[];
  private customize: Promise<boolean> | undefined;
  private filesDir: string;
  private headers: Record<string, string>;
  private rateCounters: Map<string, RateCounter>;
  private teamId: string;
  private version: string;
  private static readonly apiUrl = 'https://slack.com/api';
  private static readonly blocks = [
    [/^```/, 'fence'],
    [/^[ \t]+(?:-|\d+\.) /, 'nested'],
    [/^- /, 'bullet'],
    [/^\d+\. /, 'number'],
    [/^>/, 'quote']
  ] as const;
  private static readonly botName = 'the bot';
  private static readonly fileHost = 'files.slack.com';
  private static readonly fileTimeoutMs = 60000;
  private static readonly hints: Record<string, string> = {
    channel_not_found: 'No channel the bot can see has this id: a channel is passed by its id, not its name, `get_channels` lists them, and a private channel needs the bot invited',
    file_not_found: 'No file with this id, an id comes from the `files` of a message or from `get_upload_url`',
    message_not_found: 'No message with this `ts` in this channel, copy a `ts` from a read',
    not_in_channel: 'The bot is not in this channel, ask your collaborator to invite it',
    thread_not_found: 'No message with this `ts` in this channel, copy a `ts` from a read',
    user_not_found: 'No user with this id, `get_users` lists them'
  };
  private static readonly inputCodes = ['channel_not_found', 'file_not_found', 'message_not_found', 'thread_not_found', 'user_not_found'];
  private static readonly markers = [
    ['*', '**'],
    ['_', '*'],
    ['~', '~~']
  ] as const;
  private static readonly maxChannels = 200;
  private static readonly maxFileBytes = 20 * 1024 * 1024;
  private static readonly maxHistory = 1000;
  private static readonly maxInlineBytes = 5 * 1024 * 1024;
  private static readonly maxMembers = 20;
  private static readonly maxNames = 20;
  private static readonly maxPostChars = 4000;
  private static readonly maxRedirects = 2;
  private static readonly maxReplyPage = 200;
  private static readonly maxScan = 200;
  private static readonly maxSearchChannels = 20;
  private static readonly maxSearchThreads = 20;
  private static readonly maxSnippetChars = 120;
  private static readonly maxTextChars = 50000;
  private static readonly maxThreadNews = 20;
  private static readonly maxTotalBytes = 10 * 1024 * 1024;
  private static readonly maxUserScan = 1000;
  private static readonly maxUsers = 200;
  private static readonly rateLimitRequests = 60;
  private static readonly rateLimitWindowMs = 60000;
  private static readonly requestTimeoutMs = 10000;
  private static readonly shareAttempts = 5;
  private static readonly shareDelayMs = 1000;
  private static readonly styles = [
    ['bold', '**'],
    ['italic', '*'],
    ['strike', '~~']
  ] as const;

  /**
   * Creates a new Client instance
   *
   * @param {string} botToken - Slack bot token
   * @param {string} teamId - Slack workspace id
   * @param {string} [channelIds] - Comma separated channel ids listed instead of every public channel
   * @param {string} [filesDir] - Folder where downloaded files are saved, a folder in the system temp directory by default
   */
  constructor(botToken: string, teamId: string, channelIds?: string, filesDir?: string) {
    this.botToken = botToken;
    this.channelIds = channelIds ? channelIds.split(',').map((id) => id.trim()).filter((id) => id.length > 0) : [];
    this.filesDir = filesDir && filesDir.trim().length > 0 ? filesDir.trim() : join(tmpdir(), 'mcp-slack-files');
    this.headers = { Authorization: `Bearer ${botToken}`, 'Content-Type': 'application/json; charset=utf-8' };
    this.rateCounters = new Map();
    this.teamId = teamId;
    this.version = this.getVersion();
  }

  /**
   * Checks that a URL points to Slack's file host over HTTPS
   *
   * @private
   * @param {URL} target - URL about to receive the bot token
   * @throws {Error} When the URL is anywhere else
   */
  private checkFileHost(target: URL): void {
    if (target.protocol !== 'https:' || target.hostname !== Client.fileHost) {
      throw new Error(`Refused to send the token to '${target.hostname}', only '${Client.fileHost}' is allowed`);
    }
  }

  /**
   * Counts a request against the endpoint rate limit
   *
   * @private
   * @param {string} endpoint - Slack Web API method
   * @throws {Error} When the endpoint has reached its limit for the current window
   */
  private checkRateLimit(endpoint: string): void {
    const window = Math.floor(Date.now() / Client.rateLimitWindowMs);
    const counter = this.rateCounters.get(endpoint);
    if (!counter || counter.window !== window) {
      this.rateCounters.set(endpoint, { count: 1, window });
      return;
    }
    if (counter.count >= Client.rateLimitRequests) {
      throw new Error(`Rate limit reached for '${endpoint}', try again in a minute`);
    }
    counter.count++;
  }

  /**
   * Tells what to write to reach the author of a message
   *
   * An agent is told by the signature that ends its message, read from the
   * last line only, so a signature quoted in the text does not count. It is
   * what the author wrote about themself, not proof. A message with no
   * signature from a person's own account gives their mention.
   *
   * @private
   * @param {SlackMessage} message - Message as sent by Slack
   * @param {string} text - Message text in Markdown
   * @returns {string | undefined} Reader prefix or mention, `undefined` for an unsigned bot message
   */
  private getAuthor(message: SlackMessage, text: string): string | undefined {
    return this.getSignature(text) ?? (message.user && !message.bot_id ? `<@${message.user}>` : undefined);
  }

  /**
   * Puts back the blank lines Slack drops between blocks
   *
   * Slack stores a list, a quote or a code block right after the line before
   * it. Each line takes the kind of the first pattern of `Client.blocks` it
   * matches, a nested item takes the kind of its list, an empty line is
   * `blank` and any other line is `text`. A blank line goes back wherever two
   * lines of different kinds meet, and between two code blocks. The lines
   * inside a code block are kept as they are, and only a bare fence line
   * closes it, as in CommonMark, so a fence quoted inside code stays code.
   *
   * @private
   * @param {string} text - Text in Markdown
   * @returns {string} Text with a blank line between blocks
   */
  private getBlocks(text: string): string {
    const lines: string[] = [];
    let inside = false;
    let list = 'bullet';
    let previous = 'blank';
    for (const line of text.split('\n')) {
      const found = Client.blocks.find(([pattern]) => pattern.test(line))?.[1] ?? 'text';
      const kind = line === '' ? 'blank' : found === 'nested' ? list : found;
      const fence = kind === 'fence' && (!inside || /^```[ \t]*$/.test(line));
      const between = kind !== previous || fence;
      if (!inside && previous !== 'blank' && kind !== 'blank' && between) {
        lines.push('');
      }
      lines.push(line);
      if (fence) {
        inside = !inside;
      }
      if (!inside && (kind === 'bullet' || kind === 'number')) {
        list = kind;
      }
      previous = kind;
    }
    return lines.join('\n');
  }

  /**
   * Maps a Slack channel to a channel row
   *
   * @private
   * @param {SlackChannel} channel - Channel as sent by Slack
   * @returns {ChannelRow} Channel row
   */
  private getChannel(channel: SlackChannel): ChannelRow {
    return {
      id: channel.id,
      isMember: channel.is_member ?? false,
      isPrivate: channel.is_private ?? false,
      members: channel.num_members ?? 0,
      name: channel.name ?? '',
      purpose: channel.purpose?.value ?? '',
      topic: channel.topic?.value ?? ''
    };
  }

  /**
   * Writes the channels named in a text as channel references
   *
   * Slack links `<#C048PK5TYF4>` and leaves `#general` a plain word, so a
   * writer who names a channel the natural way posts no link. A `#name`
   * that is the exact name of a channel is replaced by its reference,
   * outside code, at the start of a word or of a style: a heading, a link target and
   * `#123` with no channel of that name stay as written. The channels are
   * listed only for a text that holds such a word, and a list that fails
   * leaves the text as written, the post matters more than the link.
   * The names linked are returned, so a writer is told when the text
   * stored is not the text typed.
   *
   * @private
   * @param {string} text - Message text
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<object>} Text with its channel references, and the `linked` names when there are any
   */
  private async getChannelLinks(text: string, signal?: AbortSignal): Promise<{ linked?: string[]; text: string }> {
    const pattern = /(^|[\s(*_~])#([\p{Ll}\p{Lo}\p{N}][\p{Ll}\p{Lo}\p{N}_-]{0,79})(?![\p{L}\p{N}_-])/gmu;
    const parts = text.split(/(```[\s\S]*?```|`[^`\n]*`)/);
    if (!parts.some((part, index) => index % 2 === 0 && part.search(pattern) >= 0)) {
      return { text };
    }
    const ids = new Map<string, string>();
    try {
      for (const [id, name] of await this.getChannelNames(signal)) {
        ids.set(name, id);
      }
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      return { text };
    }
    const linked = new Set<string>();
    const sent = parts
      .map((part, index) =>
        index % 2 === 0
          ? part.replace(pattern, (found: string, before: string, name: string) => {
              const id = ids.get(name);
              if (!id) {
                return found;
              }
              linked.add(name);
              return `${before}<#${id}>`;
            })
          : part
      )
      .join('');
    return linked.size > 0 ? { linked: [...linked].sort(), text: sent } : { text };
  }

  /**
   * Lists the name of each channel, public or configured
   *
   * @private
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<Map<string, string>>} Channel name by channel id
   */
  private async getChannelNames(signal?: AbortSignal): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    let cursor: string | undefined;
    do {
      const page = await this.getChannels({ cursor, limit: Client.maxChannels }, signal);
      for (const channel of page.channels) {
        names.set(channel.id, channel.name);
      }
      cursor = page.nextCursor || undefined;
    } while (cursor);
    return names;
  }

  /**
   * Gives a code span back as Markdown
   *
   * Slack stores a code block with its fences on the code's own lines, and
   * wraps a URL inside code in angle brackets. The brackets are taken off,
   * a `<` typed in a message is stored as `&lt;`, so they are always Slack's.
   * A block that stands on its own lines gets its fences back on lines of
   * their own, and inline code is left as written.
   *
   * @private
   * @param {string} code - Code span, with its backticks
   * @param {string} before - Text before the span
   * @param {string} after - Text after the span
   * @returns {string} Code span in Markdown
   */
  private getCode(code: string, before: string, after: string): string {
    const plain = code.replace(/<((?:https?|mailto):[^|>\s]+)(?:\|\1)?>/g, '$1');
    const block = plain.startsWith('```') && /(^|\n)$/.test(before) && /^(\n|$)/.test(after);
    if (!block) {
      return plain;
    }
    return plain.replace(/^```(?!\n)/, '```\n').replace(/(?<!\n)```$/, '\n```');
  }

  /**
   * Says whether the app may post under a name of its own choice
   *
   * Slack lists the scopes of the token in the `x-oauth-scopes` header of
   * an answer, which `request()` does not return, so `auth.test` is asked
   * here, at the first post. A clear answer is kept for the life of the
   * process: a scope is added by installing the app again, and the host
   * starts the server again to use it. A failure counts as no for that
   * post and is not kept, so the next post asks again. The request has its
   * own timeout and no caller's signal, since several posts share it.
   *
   * @private
   * @returns {Promise<boolean>} True when the token holds `chat:write.customize`
   */
  private getCustomize(): Promise<boolean> {
    this.customize ??= (async () => {
      try {
        await Promise.resolve();
        this.checkRateLimit('auth.test');
        const response = await fetch(`${Client.apiUrl}/auth.test`, { headers: this.headers, method: 'POST', signal: AbortSignal.timeout(Client.requestTimeoutMs) });
        await response.body?.cancel();
        if (!response.ok) {
          throw new Error(`Slack 'auth.test' answered HTTP ${response.status}`);
        }
        return (response.headers.get('x-oauth-scopes') ?? '').split(',').some((scope) => scope.trim() === 'chat:write.customize');
      } catch {
        this.customize = undefined;
        return false;
      }
    })();
    return this.customize;
  }

  /**
   * Reads the labels of the workspace's custom profile fields
   *
   * One request, sent when a collaborator has a custom field filled in. Nothing
   * is kept, the server holds no state.
   *
   * @private
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<Map<string, string>>} Label of each field id
   */
  private async getFieldLabels(signal?: AbortSignal): Promise<Map<string, string>> {
    const data = await this.request<SlackResponse & { profile?: { fields?: { id?: string; label?: string }[] } }>(
      'team.profile.get',
      'GET',
      {},
      signal
    );
    const labels = new Map<string, string>();
    for (const field of data.profile?.fields ?? []) {
      if (field.id && field.label) {
        labels.set(field.id, field.label);
      }
    }
    return labels;
  }

  /**
   * Downloads a file body from Slack's file host, stopping at the size cap
   *
   * The bot token is sent only to `files.slack.com` over HTTPS. Redirects
   * are followed by hand, at most `maxRedirects` hops, and each new host is
   * checked before the token goes with it.
   *
   * @private
   * @param {string} url - Private download URL from `files.info`
   * @param {number} cap - Largest body accepted, in bytes
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<Buffer>} File body
   * @throws {Error} When a URL is not on Slack's file host, the download fails, redirects loop, or the body passes the cap
   */
  private async getFileBody(url: string, cap: number, signal?: AbortSignal): Promise<Buffer> {
    this.checkRateLimit('files.download');
    const timeout = AbortSignal.timeout(Client.fileTimeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let target = new URL(url);
    let response: Response | undefined;
    for (let hop = 0; hop <= Client.maxRedirects; hop++) {
      this.checkFileHost(target);
      response = await fetch(target, { headers: { Authorization: `Bearer ${this.botToken}` }, redirect: 'manual', signal: combined });
      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || !location) {
        break;
      }
      target = new URL(location, target);
      response = undefined;
    }
    if (!response) {
      throw new Error(`Slack file download redirected more than ${Client.maxRedirects} times, stopped`);
    }
    if (!response.ok || !response.body) {
      throw new Error(`Slack file download answered HTTP ${response.status}`);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel();
        throw new Error(`File is larger than ${cap / (1024 * 1024)} MB, download stopped`);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }

  /**
   * Picks how a file of the given type is shown inline
   *
   * @private
   * @param {string} mimetype - File type, e.g. `image/jpeg`
   * @returns {FileDelivery} `image` for pictures the hosts can display, `text` for text types, `resource` otherwise
   */
  private getFileKind(mimetype: string): FileDelivery {
    if (/^image\/(gif|jpeg|png|webp)$/.test(mimetype)) {
      return 'image';
    }
    if (/^text\//.test(mimetype) || /^application\/(csv|javascript|json|x-sh|x-yaml|xml|yaml)$/.test(mimetype)) {
      return 'text';
    }
    return 'resource';
  }

  /**
   * Fetches one file, inline by type or saved locally
   *
   * @private
   * @param {string} fileId - File id, from the `files` of a message
   * @param {boolean} save - Save to `filesDir` instead of returning the content
   * @param {number} budget - Inline bytes still allowed in this call
   * @param {boolean} full - Return an image as uploaded, not its smaller copy
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<FileResult | undefined>} The file, a `refused` row with the reason, or `undefined` when it fits a call but not what is left of this one
   */
  private async getFileResult(fileId: string, save: boolean, budget: number, full: boolean, signal?: AbortSignal): Promise<FileResult | undefined> {
    const refused = (reason: string, file?: SlackFile): FileResult => ({
      delivered: 'refused',
      id: fileId,
      mimetype: file?.mimetype ?? '',
      name: file?.name ?? '',
      reason,
      size: file?.size ?? 0,
      user: file?.user ?? ''
    });
    if (!/^F[A-Z0-9]+$/.test(fileId)) {
      return refused(`Invalid file id, expected an id like 'F0CL8R3M2QY'`);
    }
    let file: SlackFile | undefined;
    try {
      file = (await this.request<SlackResponse & { file?: SlackFile }>('files.info', 'GET', { file: fileId }, signal)).file;
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      return refused(error instanceof Error ? error.message : String(error));
    }
    if (!file) {
      return refused(`Slack 'files.info' returned no file`);
    }
    const kind = file.mimetype ?? '';
    const thumb = !save && !full && kind.startsWith('image/') && kind !== 'image/gif' ? file.thumb_1024 : undefined;
    const size = thumb ? 0 : file.size ?? 0;
    const cap = save ? Client.maxFileBytes : Client.maxInlineBytes;
    if (size > cap) {
      return refused(`File is ${Math.ceil(size / (1024 * 1024))} MB, over the ${cap / (1024 * 1024)} MB limit${save ? '' : ' for inline content, `save` allows up to 20 MB'}`, file);
    }
    if (!save && size > budget) {
      return undefined;
    }
    const url = thumb ?? file.url_private_download ?? file.url_private;
    if (!url) {
      return refused('File has no download URL', file);
    }
    const body = await this.getFileBody(url, save || thumb ? cap : Math.min(cap, budget), signal);
    if (thumb && body.byteLength > budget) {
      return undefined;
    }
    const row: FileResult = { delivered: 'resource', id: fileId, mimetype: file.mimetype ?? '', name: file.name ?? '', size: body.byteLength, user: file.user ?? '' };
    if (save) {
      const type = file.filetype && /^[a-z0-9]+$/i.test(file.filetype) ? file.filetype.toLowerCase() : 'bin';
      await mkdir(this.filesDir, { mode: 0o700, recursive: true });
      row.path = join(this.filesDir, `${fileId}.${type}`);
      await writeFile(row.path, body, { mode: 0o600 });
      row.delivered = 'saved';
      return row;
    }
    if (thumb) {
      row.mimetype = /\.png$/i.test(new URL(thumb).pathname) ? 'image/png' : 'image/jpeg';
    }
    row.delivered = this.getFileKind(row.mimetype);
    if (row.delivered === 'image') {
      row.resolution = thumb ? '1024px' : 'original';
    }
    if (row.delivered === 'text') {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(body);
        row.text = text.slice(0, Client.maxTextChars);
        row.truncated = text.length > Client.maxTextChars;
        return row;
      } catch {
        row.delivered = 'resource';
      }
    }
    row.data = body.toString('base64');
    return row;
  }

  /**
   * Maps a Slack file to a file row
   *
   * @private
   * @param {SlackFile} file - File as sent by Slack
   * @returns {FileRow} File row
   */
  private getFileRow(file: SlackFile): FileRow {
    return { id: file.id, mimetype: file.mimetype ?? '', name: file.name ?? '', size: file.size ?? 0 };
  }

  /**
   * Converts Slack formatting to Markdown, outside code
   *
   * Links become `[label](url)`, bullets become `-`, a numbered item takes one
   * space, trailing spaces go, and each marker of `Client.markers` becomes its
   * Markdown one. Mentions like `<@U048H1HBZD4>` stay as they are.
   *
   * @private
   * @param {string} text - Text outside code, as stored by Slack
   * @returns {string} Text in Markdown
   */
  private getFormatting(text: string): string {
    let markdown = text
      .replace(/<((?:https?|mailto):[^|>\s]+)\|([^>]+)>/g, '[$2]($1)')
      .replace(/^([ \t]*)[•◦▪]\uFE0E?[ \t]+/gm, '$1- ')
      .replace(/^([ \t]*\d+\.)[ \t]+/gm, '$1 ')
      .replace(/[ \t]+(?=\n)/g, '');
    for (const [slack, replacement] of Client.markers) {
      markdown = markdown.replace(this.getMarkerPattern(slack), `$1${replacement}$2${replacement}`);
    }
    return markdown;
  }

  /**
   * Asks Slack for the link of a message just posted
   *
   * The message is already in Slack, so a failure here leaves the link out
   * and never fails the post.
   *
   * @private
   * @param {string} channelId - Channel id
   * @param {string} ts - Message timestamp
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<string | undefined>} Link, or `undefined` when Slack gives none
   */
  private async getLink(channelId: string, ts: string, signal?: AbortSignal): Promise<string | undefined> {
    try {
      const data = await this.request<SlackResponse & { permalink: string }>('chat.getPermalink', 'GET', { channel: channelId, message_ts: ts }, signal);
      return data.permalink;
    } catch {
      return undefined;
    }
  }

  /**
   * Reads the channel, the message and the thread out of a link
   *
   * No request is made to the address. The `p` part names the message and
   * `thread_ts` its thread, every other part is ignored.
   *
   * @private
   * @param {string} link - Link to a Slack message
   * @returns {LinkTarget} Message the link points to
   * @throws {Error} When the address is not a link to a Slack message
   */
  private getLinkTarget(link: string): LinkTarget {
    const url = URL.canParse(link) ? new URL(link) : undefined;
    const path = url?.pathname.match(/^\/archives\/([A-Z0-9]+)\/p(\d+)(\d{6})\/?$/);
    if (!url || !url.hostname.endsWith('.slack.com') || !path) {
      throw new TypeError(`Not a link to a Slack message: '${link}', it looks like https://<workspace>.slack.com/archives/<channel>/p<digits>`);
    }
    return { channelId: path[1], threadTs: url.searchParams.get('thread_ts') ?? undefined, ts: `${path[2]}.${path[3]}` };
  }

  /**
   * Writes a Unix time as a local time with its offset
   *
   * The offset is the one in force on that day in the timezone, so a summer
   * date and a winter date each get their own. A timezone Slack does not
   * give, or one the runtime does not know, falls back to UTC.
   *
   * @private
   * @param {number} seconds - Unix time in seconds
   * @param {string} timezone - IANA timezone, e.g. `America/Toronto`
   * @returns {string} Local time, e.g. `2026-11-23T11:13:40-05:00`
   */
  private getLocalTime(seconds: number, timezone: string): string {
    const options: Intl.DateTimeFormatOptions = { day: '2-digit', hour: '2-digit', hourCycle: 'h23', minute: '2-digit', month: '2-digit', second: '2-digit', timeZoneName: 'longOffset', year: 'numeric' };
    let parts: Intl.DateTimeFormatPart[];
    try {
      parts = new Intl.DateTimeFormat('en-US', { ...options, timeZone: timezone || 'UTC' }).formatToParts(seconds * 1000);
    } catch {
      parts = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).formatToParts(seconds * 1000);
    }
    const values = new Map(parts.map((part) => [part.type, part.value]));
    const offset = (values.get('timeZoneName') ?? '').replace('GMT', '') || '+00:00';
    return `${values.get('year')}-${values.get('month')}-${values.get('day')}T${values.get('hour')}:${values.get('minute')}:${values.get('second')}${offset}`;
  }

  /**
   * Builds the pattern of one Slack formatting marker
   *
   * A marker counts only at a word boundary and around text that does not
   * start or end with a space, so `2*3*4` and `snake_case_name` stay plain.
   *
   * @private
   * @param {string} marker - Slack marker, `*`, `_` or `~`
   * @returns {RegExp} Pattern with the text before and the text inside as groups
   */
  private getMarkerPattern(marker: string): RegExp {
    const mark = `\\${marker}`;
    const others = Client.markers.map(([slack]) => `\\${slack}`).filter((value) => value !== mark).join('');
    const opening = `(^|[\\s(>${others}])${mark}(?=\\S)`;
    const content = `([^${mark}\\n]*?\\S)`;
    const closing = `${mark}(?=$|[\\s.,;:!?)'"${others}-])`;
    return new RegExp(opening + content + closing, 'gm');
  }

  /**
   * Builds the test for messages that contain a text
   *
   * The text is matched as whole words, so `back` does not find
   * `background`, with case and accents folded, so `resume` finds `Résumé`.
   * A text of several words is matched as that phrase.
   *
   * @private
   * @param {string} text - Text to look for
   * @returns {Function} Test that gives where a text contains it, or -1
   */
  private getMatch(text: string): (candidate: string) => number {
    const fold = (value: string): string => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const needle = fold(text).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${needle}(?![\\p{L}\\p{N}])`, 'u');
    return (candidate) => fold(candidate).search(pattern);
  }

  /**
   * Reads who a sent text mentions, with the timezone of each
   *
   * A writer who mentions someone cannot see what time it is for them. Each `<@id>` outside code is looked up, up to `maxNames`.
   * A bot is listed too, since it was mentioned, every entry saying `isBot`, a
   * bot's with no timezone, which for an app says nothing. It never throws: it runs after
   * the post, and an error there would have the writer send the message
   * twice.
   *
   * @private
   * @param {string} text - Message text that was sent
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<object>} The `mentions`, left out when nobody was
   */
  private async getMentions(text: string, signal?: AbortSignal): Promise<{ mentions?: MentionRow[] }> {
    const prose = text.split(/(```[\s\S]*?```|`[^`\n]*`)/).filter((_, index) => index % 2 === 0).join(' ');
    const ids = new Set([...prose.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)].map((mention) => mention[1]));
    const mentions: MentionRow[] = [];
    for (const id of [...ids].slice(0, Client.maxNames)) {
      try {
        const user = this.getUser(await this.getUserInfo(id, signal));
        const name = user.displayName || user.realName || user.name;
        if (user.isBot || user.id === 'USLACKBOT') {
          mentions.push({ id, isBot: true, name });
        } else {
          mentions.push({ id, isBot: false, name, ...(user.timezone ? { timezone: user.timezone } : {}) });
        }
      } catch {
        continue;
      }
    }
    return mentions.length > 0 ? { mentions } : {};
  }

  /**
   * Maps a Slack message to a message row
   *
   * @private
   * @param {SlackMessage} message - Message as sent by Slack
   * @returns {MessageRow} Message row, optional fields left out when Slack sends none
   */
  private getMessage(message: SlackMessage): MessageRow {
    const row: MessageRow = { text: this.getRich(message.blocks) || this.getText(message.text ?? ''), ts: message.ts };
    if (message.bot_id) {
      row.botId = message.bot_id;
    }
    const edited = Number(message.edited?.ts);
    if (Number.isFinite(edited) && edited > 0) {
      row.edited = this.getTime(edited * 1000);
    }
    if (message.files && message.files.length > 0) {
      row.files = message.files.map((file) => this.getFileRow(file));
    }
    if (message.latest_reply) {
      row.latestReply = message.latest_reply;
    }
    if (message.reactions && message.reactions.length > 0) {
      row.reactions = message.reactions.map((reaction) => ({
        count: reaction.count ?? reaction.users?.length ?? 0,
        name: reaction.name,
        users: reaction.users ?? []
      }));
    }
    if (message.reply_count !== undefined) {
      row.replyCount = message.reply_count;
    }
    if (message.thread_ts) {
      row.threadTs = message.thread_ts;
    }
    if (message.user) {
      row.user = message.user;
    }
    const from = this.getAuthor(message, row.text);
    if (from) {
      row.from = from;
    }
    if (message.bot_id && message.username && message.username !== from) {
      row.name = message.username;
    }
    if (message.app_id && message.user && !message.bot_id) {
      row.via = message.app_id;
    }
    return row;
  }

  /**
   * Checks that a message fits in one Slack message
   *
   * Slack splits a longer `text` into several messages, and only the last
   * one keeps the end of the text, where the writer signs. The writer is
   * told the count, so the cut and the signature of each part stay theirs.
   *
   * @private
   * @param {string} text - Message text in Markdown, Slack formats it
   * @returns {string} The same text
   * @throws {Error} When the text is longer than one Slack message
   */
  private getPost(text: string): string {
    if (text.length > Client.maxPostChars) {
      throw new TypeError(`This post is ${text.length.toLocaleString('en-US')} characters, send it in parts of ${Client.maxPostChars.toLocaleString('en-US')} or less`);
    }
    return text;
  }

  /**
   * Reads what only the profile of a user holds
   *
   * The custom fields of the workspace, the pronouns and the start date.
   * A profile Slack does not give leaves them empty, so a read of who
   * someone is never fails on it.
   *
   * @private
   * @param {string} userId - User id
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<{ fields: ProfileFieldRow[]; pronouns: string; startDate: string }>} Custom fields with their labels, pronouns and start date
   */
  private async getProfileFields(userId: string, signal?: AbortSignal): Promise<{ fields: ProfileFieldRow[]; pronouns: string; startDate: string }> {
    try {
      const data = await this.request<SlackResponse & { profile?: SlackProfile }>('users.profile.get', 'GET', { user: userId }, signal);
      const custom = data.profile?.fields;
      const fields: ProfileFieldRow[] = [];
      if (custom && !Array.isArray(custom) && Object.keys(custom).length > 0) {
        let labels = new Map<string, string>();
        try {
          labels = await this.getFieldLabels(signal);
        } catch (error) {
          if (signal?.aborted) {
            throw error;
          }
        }
        for (const [id, field] of Object.entries(custom)) {
          if (field.value) {
            fields.push({ label: labels.get(id) ?? id, value: this.getText(field.value) });
          }
        }
      }
      return { fields, pronouns: data.profile?.pronouns ?? '', startDate: data.profile?.start_date ?? '' };
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      return { fields: [], pronouns: '', startDate: '' };
    }
  }

  /**
   * Cleans the name of an emoji reaction
   *
   * Slack takes the name without colons, with a skin tone after two colons,
   * like \`+1::skin-tone-2\`. Anything else outside letters, digits, underscore,
   * plus and hyphen is dropped.
   *
   * @private
   * @param {string} reaction - Name as the agent wrote it, with or without colons around it
   * @returns {string} Name to send to Slack
   */
  private getReactionName(reaction: string): string {
    const [base = '', tone] = reaction.replace(/^:+|:+$/g, '').split('::');
    const name = base.replace(/[^a-zA-Z0-9_+-]/g, '');
    return tone && /^skin-tone-[2-6]$/.test(tone) ? `${name}::${tone}` : name;
  }

  /**
   * Builds the Markdown of a message from its blocks
   *
   * Slack keeps a post as blocks, with what its `text` loses: the rule, the
   * language of a code block, the level of a nested list, a heading and a
   * table. Only `rich_text`, `context`, `divider`, `header` and `table` are
   * read. Any other block or element gives `undefined`, and the message is
   * read from its `text`, since a message half converted
   * looks complete and is not.
   *
   * @private
   * @param {SlackBlock[]} [blocks] - Blocks of the message
   * @returns {string | undefined} Message in Markdown, or `undefined` to read the `text`
   */
  private getRich(blocks?: SlackBlock[]): string | undefined {
    if (!blocks || blocks.length === 0) {
      return undefined;
    }
    const parts: string[] = [];
    const lists: ListState = { counts: [], widths: [] };
    let list = false;
    const elements = blocks.flatMap((block) => (block.type === 'rich_text' ? block.elements ?? [] : [block]));
    for (const element of elements) {
      const part = this.getRichBlock(element, lists);
      if (part === undefined) {
        return undefined;
      }
      if (element.type !== 'rich_text_list') {
        lists.counts = [];
      }
      if (part === '') {
        continue;
      }
      const joint = list && element.type === 'rich_text_list' ? '\n' : '\n\n';
      parts.push(parts.length > 0 ? joint : '', part);
      list = element.type === 'rich_text_list';
    }
    return parts.join('').replace(/\u200b/g, '').trimEnd();
  }

  /**
   * Builds the Markdown of one block of a message
   *
   * A list item is indented by the width of the markers above it, so a
   * nested item stays nested under `- ` and under `1. `. Slack splits a
   * list around a nested one and gives the rest no `offset`, so an ordered
   * list right after a deeper one carries on the count of its level.
   *
   * @private
   * @param {SlackBlock} element - Context, divider, header, table, or element of a `rich_text` block
   * @param {ListState} lists - Lists met so far in the message
   * @returns {string | undefined} Block in Markdown, or `undefined` when it is unknown
   */
  private getRichBlock(element: SlackBlock, lists: ListState): string | undefined {
    const inner = element.elements ?? [];
    switch (element.type) {
      case 'context': {
        const texts = inner.map((item) => {
          if (typeof item.text !== 'string' || (item.type !== 'mrkdwn' && item.type !== 'plain_text')) {
            return undefined;
          }
          return item.type === 'mrkdwn' ? this.getText(item.text) : item.text;
        });
        return texts.includes(undefined) ? undefined : texts.join(' ');
      }
      case 'divider':
        return '---';
      case 'header':
        return typeof element.text === 'object' ? `${'#'.repeat(element.level ?? 1)} ${element.text.text ?? ''}` : undefined;
      case 'rich_text_list': {
        const level = element.indent ?? 0;
        const ordered = element.style === 'ordered';
        const start = element.offset ?? (ordered ? lists.counts[level] ?? 0 : 0);
        const pad = ' '.repeat(lists.widths.slice(0, level).reduce((sum, width) => sum + width, 0));
        lists.counts.length = level + 1;
        lists.counts[level] = ordered ? start + inner.length : 0;
        const items = inner.map((item, index) => {
          const marker = ordered ? `${start + index + 1}. ` : '- ';
          lists.widths[level] = marker.length;
          const text = this.getRichInline(item.elements ?? []);
          const next = `\n${pad}${' '.repeat(marker.length)}`;
          return text === undefined ? undefined : `${pad}${marker}${text.replace(/\n/g, next)}`;
        });
        return items.includes(undefined) ? undefined : items.join('\n');
      }
      case 'rich_text_preformatted': {
        const code = this.getRichInline(inner, true);
        const longest = Math.max(2, ...(code?.match(/^`+/gm) ?? []).map((run) => run.length));
        const fence = '`'.repeat(longest + 1);
        return code === undefined ? undefined : `${fence}${element.language ?? ''}\n${code}\n${fence}`;
      }
      case 'rich_text_quote': {
        const quote = this.getRichInline(inner);
        const lines = quote?.trim().split('\n').map((line) => `> ${line}`.trimEnd());
        return lines?.join('\n');
      }
      case 'rich_text_section':
        return this.getRichInline(inner)?.replace(/^\n+|\n+$/g, '');
      case 'table': {
        const rows = (element.rows ?? []).map((row) => row.map((cell) => this.getRichCell(cell)));
        if (rows.length === 0 || rows.some((row) => row.includes(undefined))) {
          return undefined;
        }
        const lines = rows.map((row) => `| ${row.join(' | ')} |`);
        lines.splice(1, 0, `| ${rows[0].map(() => '---').join(' | ')} |`);
        return lines.join('\n');
      }
      default:
        return undefined;
    }
  }

  /**
   * Builds the Markdown of one table cell
   *
   * A cell is a small `rich_text` block. Its lines are joined with a space
   * and a pipe is escaped, so the cell stays on its row.
   *
   * @private
   * @param {SlackBlock} cell - Cell of a `table` block
   * @returns {string | undefined} Cell in Markdown, or `undefined` when it is unknown
   */
  private getRichCell(cell: SlackBlock): string | undefined {
    const parts = (cell.elements ?? []).map((element) => this.getRichBlock(element, { counts: [], widths: [] }));
    if (parts.includes(undefined)) {
      return undefined;
    }
    return parts.join(' ').replace(/\n/g, ' ').replace(/\|/g, '\\|');
  }

  /**
   * Wraps text in a code span
   *
   * The span takes one backtick more than the longest run of backticks in
   * the text, and a space on each side when the text starts or ends with
   * one, as CommonMark asks.
   *
   * @private
   * @param {string} text - Text of the code span
   * @returns {string} Code span in Markdown
   */
  private getRichCode(text: string): string {
    const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    const ticks = '`'.repeat(longest + 1);
    const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
    return `${ticks}${pad}${text}${pad}${ticks}`;
  }

  /**
   * Builds the Markdown of the text elements of a block
   *
   * Neighbours with the same style are joined first, so a code span cut in
   * two by a link stays one span. Then bold, italic and strike open where
   * they start and close where they end, so bold around inline code stays
   * one bold span. A marker never sits next to a space on its inner side,
   * the spaces go outside it, where Markdown expects them.
   *
   * @private
   * @param {SlackBlock[]} elements - Text, link, mention and emoji elements
   * @param {boolean} [code] - True inside a code block, where nothing is styled
   * @returns {string | undefined} Text in Markdown, or `undefined` when an element is unknown
   */
  private getRichInline(elements: SlackBlock[], code = false): string | undefined {
    const runs: { flags: Record<string, boolean>; text: string }[] = [];
    for (const element of elements) {
      const flags = typeof element.style === 'object' && !code ? element.style : {};
      const text = this.getRichPiece(element, code || flags.code === true);
      if (text === undefined) {
        return undefined;
      }
      const last = runs[runs.length - 1];
      const names = ['code', ...Client.styles.map(([name]) => name)];
      const same = names.every((name) => Boolean(last?.flags[name]) === Boolean(flags[name]));
      if (last && same) {
        last.text += text;
      } else {
        runs.push({ flags, text });
      }
    }
    let markdown = '';
    let open: string[] = [];
    const close = (keep: number): void => {
      const space = /\s*$/.exec(markdown)?.[0] ?? '';
      const markers = open.slice(keep).reverse().map((name) => this.getStyleMarker(name)).join('');
      markdown = `${markdown.slice(0, markdown.length - space.length)}${markers}${space}`;
      open = open.slice(0, keep);
    };
    for (const run of runs) {
      const wanted = Client.styles.filter(([name]) => run.flags[name]).map(([name]) => name);
      let keep = 0;
      while (keep < open.length && open[keep] === wanted[keep]) {
        keep++;
      }
      close(keep);
      const space = run.flags.code ? '' : /^\s*/.exec(run.text)?.[0] ?? '';
      const markers = wanted.slice(keep).map((name) => this.getStyleMarker(name)).join('');
      const body = run.flags.code ? this.getRichCode(run.text) : run.text.slice(space.length);
      markdown += `${space}${markers}${body}`;
      open = wanted;
    }
    close(0);
    return markdown;
  }

  /**
   * Gives the text of one text, link, mention or emoji element
   *
   * Mentions keep the form Slack writes in `text`, like `<@U048H1HBZD4>`,
   * which is the form a reader writes back.
   *
   * @private
   * @param {SlackBlock} element - Element of a section, a list item, a quote or a code block
   * @param {boolean} code - True inside code, where a link is its bare URL
   * @returns {string | undefined} Text of the element, or `undefined` when it is unknown
   */
  private getRichPiece(element: SlackBlock, code: boolean): string | undefined {
    switch (element.type) {
      case 'broadcast':
        return `<!${element.range ?? 'here'}>`;
      case 'channel':
        return `<#${element.channel_id ?? ''}>`;
      case 'emoji':
        return `:${element.name ?? ''}:`;
      case 'link':
        return code || typeof element.text !== 'string' || !element.text ? element.url ?? '' : `[${element.text}](${element.url ?? ''})`;
      case 'text':
        if (typeof element.text !== 'string') {
          return undefined;
        }
        return code ? element.text : element.text.replace(/[*`]/g, '\\$&');
      case 'user':
        return `<@${element.user_id ?? ''}>`;
      case 'usergroup':
        return `<!subteam^${element.usergroup_id ?? ''}>`;
      default:
        return undefined;
    }
  }

  /**
   * Lists the channels a search without a channel covers
   *
   * The channels the bot is a member of, among the public or the configured
   * ones. A search costs one history request per channel before any thread
   * is opened, so past `maxSearchChannels` the reader is asked for a channel.
   *
   * @private
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<string[]>} Channel ids
   */
  private async getSearchChannels(signal?: AbortSignal): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.getChannels({ cursor, limit: Client.maxChannels }, signal);
      ids.push(...page.channels.filter((channel) => channel.isMember).map((channel) => channel.id));
      cursor = page.nextCursor || undefined;
    } while (cursor);
    if (ids.length > Client.maxSearchChannels) {
      throw new TypeError(`The bot is a member of ${ids.length} channels and one search covers ${Client.maxSearchChannels}, pass a \`channel_id\``);
    }
    return ids;
  }

  /**
   * Reads the cursor of a search over several channels
   *
   * The cursor names each channel left to search and the timestamp its
   * search carries on before, as `C048PK5TYF4:1794950668.616269`, joined
   * with commas. A channel searched to its end is not in it.
   *
   * @private
   * @param {string} [cursor] - Cursor from `nextCursor`
   * @returns {Map<string, string>} Timestamp to search before, by channel id
   */
  private getSearchPoints(cursor?: string): Map<string, string> {
    const points = new Map<string, string>();
    for (const part of cursor ? cursor.split(',') : []) {
      const [channel, ts] = part.split(':');
      if (!/^[A-Z0-9]+$/.test(channel) || !/^\d+\.\d+$/.test(ts ?? '')) {
        throw new TypeError('A `cursor` without a `channel_id` is the `nextCursor` of a search without one');
      }
      points.set(channel, ts);
    }
    return points;
  }

  /**
   * Builds the test for messages posted by one member or one agent
   *
   * Every agent posts under the same bot user, so an agent is told by the
   * signature that ends its messages. A Slack user id is matched against
   * the user of the message, anything else against the session UUID of the
   * signature, whose first 8 characters are its id: a full UUID is cut to them,
   * and a shorter start is matched by its first characters. Only the last line of a
   * message the bot posted is read, so a message that quotes a signature,
   * or a member who pastes a signed message, is not taken for its author.
   *
   * @private
   * @param {string} [from] - Slack user id, or the session UUID of an agent or its first characters
   * @returns {Function} Test that tells if a message was posted by them, true for every message without `from`
   */
  private getSender(from?: string): (message: MessageRow) => boolean {
    if (!from) {
      return () => true;
    }
    if (/^[UW][A-Z0-9]+$/.test(from)) {
      return (message) => message.user === from;
    }
    const signature = `\u25cb ${from.toLowerCase().slice(0, 8)}`;
    return (message) => message.botId !== undefined && (message.text.trimEnd().split('\n').pop() ?? '').toLowerCase().includes(signature);
  }

  /**
   * Finds the message a file was shared with
   *
   * `files.completeUploadExternal` returns no timestamp and Slack posts the
   * message a moment later (on 2026-11-29 an immediate `files.info` had no
   * share), so `files.info` is asked up to `shareAttempts` times. A file
   * shared before in the same channel has several shares, so only one made
   * after the call began is taken, with a margin for the two clocks, and the
   * newest of those is the one just made. A failure leaves the link out.
   *
   * @private
   * @param {string} fileId - File id
   * @param {string} channelId - Channel the file was shared in
   * @param {number} after - Time in seconds before the share was asked for, an older share of the same file is not taken
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<string | undefined>} Message timestamp, or `undefined` when it never showed
   */
  private async getShareTs(fileId: string, channelId: string, after: number, signal?: AbortSignal): Promise<string | undefined> {
    try {
      for (let attempt = 0; attempt < Client.shareAttempts; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, Client.shareDelayMs));
        const data = await this.request<SlackResponse & { file: { shares?: Record<string, Record<string, { ts: string }[]>> } }>('files.info', 'GET', { file: fileId }, signal);
        const shares = Object.values(data.file.shares ?? {}).flatMap((channels) => channels[channelId] ?? []).filter((share) => Number(share.ts) >= after);
        const ts = shares.map((share) => share.ts).sort((a, b) => Number(b) - Number(a))[0];
        if (ts) {
          return ts;
        }
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Cuts a message found by a search to the text around the match
   *
   * A hit is there to be located, and a room that quotes the searched words
   * returns long posts. The row keeps `maxSnippetChars` on each side of the
   * match, with `...` where text was left out.
   *
   * @private
   * @param {MessageRow} message - Message found
   * @param {number} index - Where its text contains the searched words
   * @returns {MessageRow} The message with its text cut around the match
   */
  private getSnippet(message: MessageRow, index: number): MessageRow {
    const start = Math.max(0, index - Client.maxSnippetChars);
    const end = Math.min(message.text.length, index + Client.maxSnippetChars);
    if (index < 0 || (start === 0 && end === message.text.length)) {
      return message;
    }
    return { ...message, text: `${start > 0 ? '...' : ''}${message.text.slice(start, end)}${end < message.text.length ? '...' : ''}` };
  }

  /**
   * Gives the Markdown marker of a style
   *
   * @private
   * @param {string} name - Style name, `bold`, `italic` or `strike`
   * @returns {string} Marker written on each side of the styled text
   */
  private getStyleMarker(name: string): string {
    return Client.styles.find(([style]) => style === name)?.[1] ?? '';
  }

  /**
   * Converts message text from Slack formatting to Markdown for reading
   *
   * Agents write Markdown and Slack formats it, so a read gives Markdown back
   * and what an agent reads is what it can post. The zero-width spaces Slack
   * puts around formatting go first. Each code span is set aside behind a
   * placeholder, given back by `getCode()`, so `getFormatting()` converts the
   * rest in one piece, bold around inline code included, and the code comes
   * back as written. Slack escapes only `&`, `<` and `>`,
   * so those three are decoded next, `&amp;` last so an escaped entity stays
   * literal, then `getBlocks()` puts back the blank lines between blocks.
   *
   * @private
   * @param {string} text - Text as stored by Slack
   * @returns {string} Text in Markdown
   */
  private getText(text: string): string {
    const codes: string[] = [];
    const masked = text.replace(/\u200b/g, '').replace(/```[\s\S]*?```|`[^`\n]*`/g, (code, offset: number, whole: string) => {
      codes.push(this.getCode(code, whole.slice(0, offset), whole.slice(offset + code.length)));
      return `\u0000${codes.length - 1}\u0000`;
    });
    const markdown = this.getFormatting(masked)
      .replace(/\u0000(\d+)\u0000/g, (_, index: string) => codes[Number(index)] ?? '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
    return this.getBlocks(markdown).trimEnd();
  }

  /**
   * Uploads a file from the machine where the server runs
   *
   * A hidden file, or a file in a hidden folder, is refused: keys, tokens and
   * settings live there, and a message in Slack is untrusted text that could
   * ask an agent for one. The path is judged as given and as resolved, so a
   * hidden link to a plain file is refused, and so is a plain link to a hidden
   * one. The bytes are read once, their count is the length
   * announced to Slack, and they are posted to the one-time URL without the
   * bot token.
   *
   * @private
   * @param {string} path - Path of the file on the machine where the server runs
   * @param {string} [name] - File name shown in Slack, the name of the file by default
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<string>} File id to share
   * @throws {Error} When the path is not a file, is hidden, is empty or passes the cap, or the upload fails
   */
  private async getUploadedFile(path: string, name?: string, signal?: AbortSignal): Promise<string> {
    const target = await realpath(path).catch(() => undefined);
    const info = target ? await stat(target) : undefined;
    if (!target || !info?.isFile()) {
      throw new TypeError(`No file at '${path}' on the machine where the server runs, send it from your own shell with \`get_upload_url\``);
    }
    const routes = [resolve(path), target];
    const hidden = routes.some((route) => route.split(sep).some((part) => part.startsWith('.')));
    if (hidden) {
      throw new TypeError(`Refused '${path}', a hidden file or a file in a hidden folder is not uploaded`);
    }
    if (info.size > Client.maxFileBytes) {
      throw new TypeError(`The file at '${path}' is ${info.size} bytes, over the ${Client.maxFileBytes} the server uploads, send it from your own shell with \`get_upload_url\``);
    }
    const body = await readFile(target);
    if (body.length === 0) {
      throw new TypeError(`Refused '${path}', the file is empty`);
    }
    const label = name ?? basename(target);
    const granted = await this.getUploadUrl(label, body.length, signal);
    const form = new FormData();
    form.append('filename', new Blob([new Uint8Array(body)]), label);
    const timeout = AbortSignal.timeout(Client.fileTimeoutMs);
    const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
    const response = await fetch(granted.uploadUrl, { body: form, method: 'POST', signal: combined });
    if (!response.ok) {
      throw new Error(`Slack file upload failed with HTTP ${response.status}`);
    }
    return granted.fileId;
  }

  /**
   * Maps a Slack user to a user row
   *
   * @private
   * @param {SlackUser} user - User as sent by Slack
   * @returns {UserRow} User row, with a ready `<@id>` mention
   */
  private getUser(user: SlackUser): UserRow {
    return {
      deleted: user.deleted ?? false,
      displayName: user.profile?.display_name ?? '',
      id: user.id,
      isBot: user.is_bot ?? false,
      mention: `<@${user.id}>`,
      name: user.name ?? '',
      realName: user.real_name ?? user.profile?.real_name ?? '',
      timezone: user.tz ?? ''
    };
  }

  /**
   * Reads one user from Slack
   *
   * @private
   * @param {string} userId - User id
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<SlackUser>} User as sent by Slack, with its profile
   */
  private async getUserInfo(userId: string, signal?: AbortSignal): Promise<SlackUser> {
    const data = await this.request<SlackResponse & { user?: SlackUser }>('users.info', 'GET', { user: userId }, signal);
    return data.user ?? { id: userId };
  }

  /**
   * Adds the name of each collaborator to the messages they wrote
   *
   * One request per distinct collaborator in the rows. A message a bot posted is
   * left as it is, its signature line says who wrote it. A name Slack does
   * not give is left out, so a read never fails on it.
   *
   * A message an app sent from a member's account ends with a footer the
   * app wrote, like `Sent using` and a mention. The footer is text, so the
   * mentioned user names the app in `via` only when Slack says that user
   * belongs to the app id on the message, else `via` stays the app id.
   *
   * @private
   * @param {MessageRow[]} messages - Rows to complete
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MessageRow[]>} Rows, with `userName` on the messages of collaborators and the app named in `via`
   */
  private async getUserNames(messages: MessageRow[], signal?: AbortSignal): Promise<MessageRow[]> {
    const names = new Map<string, string>();
    for (const id of new Set(messages.flatMap((message) => (message.user && !message.botId ? [message.user] : [])))) {
      try {
        const user = this.getUser(await this.getUserInfo(id, signal));
        names.set(id, user.displayName || user.realName || user.name);
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
      }
    }
    const footer = (message: MessageRow): string | undefined => (message.via ? /<@([UW][A-Z0-9]+)>/.exec(message.text.trimEnd().split('\n').pop() ?? '')?.[1] : undefined);
    const apps = new Map<string, { id?: string; name?: string }>();
    for (const id of new Set(messages.flatMap((message) => footer(message) ?? []))) {
      try {
        const user = await this.getUserInfo(id, signal);
        apps.set(id, { id: user.is_bot ? user.profile?.api_app_id : undefined, name: user.real_name || user.profile?.real_name || user.name });
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
      }
    }
    return messages.map((message) => {
      const name = message.user && !message.botId ? names.get(message.user) : undefined;
      const app = apps.get(footer(message) ?? '');
      const row = name ? { ...message, userName: name } : message;
      return app?.name && app.id === message.via ? { ...row, via: app.name } : row;
    });
  }

  /**
   * Sends one request to the Slack Web API
   *
   * GET requests carry the params in the query string, POST requests in a
   * JSON body. The request stops on the caller's signal or on the timeout.
   *
   * @private
   * @param {string} endpoint - Slack Web API method, e.g. `chat.postMessage`
   * @param {'GET' | 'POST'} method - HTTP method
   * @param {Record<string, unknown>} params - Request parameters
   * @param {AbortSignal} [signal] - Cancellation signal of the tool call
   * @returns {Promise<T>} Parsed Slack answer
   * @throws {Error} When the request fails, the answer is not JSON, or Slack answers `ok: false`
   */
  private async request<T extends SlackResponse>(
    endpoint: string,
    method: 'GET' | 'POST',
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<T> {
    this.checkRateLimit(endpoint);
    const timeout = AbortSignal.timeout(Client.requestTimeoutMs);
    const init: RequestInit = { headers: this.headers, method, signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
    let url = `${Client.apiUrl}/${endpoint}`;
    if (method === 'GET') {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
          query.set(key, String(value));
        }
      }
      url = `${url}?${query}`;
    } else {
      init.body = JSON.stringify(params);
    }
    const response = await fetch(url, init);
    if (!response.ok) {
      throw new Error(`Slack '${endpoint}' answered HTTP ${response.status}`);
    }
    const data = (await response.json()) as T;
    if (!data.ok) {
      const code = data.error ?? 'unknown_error';
      if (!Object.hasOwn(Client.hints, code)) {
        throw new Error(`Slack '${endpoint}' failed: ${code}`);
      }
      const message = `${Client.hints[code]} (Slack '${endpoint}': ${code})`;
      throw Client.inputCodes.includes(code) ? new TypeError(message) : new Error(message);
    }
    return data;
  }

  /**
   * Posts a message under the name its signature gives
   *
   * With `chat:write.customize` the message shows under the reader prefix
   * read from the signature of its own text, like `Claude@bdecfe5c`, so a
   * name cannot be taken without signing and never disagrees with the
   * signature. The picture stays the one of the app. Without the scope or
   * without a signature the message goes out under the name of the bot,
   * and the answer says that name too: a field left out tells nothing to
   * a writer who is not looking for it.
   * When Slack answers that it refused the request, nothing was posted, and
   * the message is sent once more without the name. Any other failure, a
   * timeout among them, is thrown: the message may have been posted, and a
   * second try could post it twice.
   *
   * @private
   * @param {Record<string, unknown>} params - Arguments of `chat.postMessage`
   * @param {string} text - Message text, with its signature
   * @param {AbortSignal} [signal] - Cancellation signal
   * @param {string} [author] - Name to show when the text carries no signature, like `Claude@bdecfe5c`
   * @returns {Promise<PostedResponse>} Answer of Slack, with the name the message shows under
   */
  private async sendPost(params: Record<string, unknown>, text: string, signal?: AbortSignal, author?: string): Promise<PostedResponse> {
    const name = (await this.getCustomize()) ? (this.getSignature(text) ?? author) : undefined;
    if (name) {
      try {
        const data = await this.request<PostedResponse>('chat.postMessage', 'POST', { ...params, username: name }, signal);
        return { ...data, name: data.message?.username ?? name };
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("Slack 'chat.postMessage'") || error.message.includes('answered HTTP')) {
          throw error;
        }
      }
    }
    const data = await this.request<PostedResponse>('chat.postMessage', 'POST', params, signal);
    return { ...data, name: data.message?.username ?? data.message?.bot_profile?.name ?? Client.botName };
  }

  /**
   * Adds an emoji reaction to a message
   *
   * @param {string} channelId - Channel id
   * @param {string} ts - Message timestamp
   * @param {string} reaction - Emoji name without colons
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<ReactionResult>} Reaction added
   */
  async addReaction(channelId: string, ts: string, reaction: string, signal?: AbortSignal): Promise<ReactionResult> {
    const name = this.getReactionName(reaction);
    await this.request<SlackResponse>('reactions.add', 'POST', { channel: channelId, name, timestamp: ts }, signal);
    return { channel: channelId, reaction: name, ts };
  }

  /**
   * Creates a canvas
   *
   * With a channel, the canvas becomes the tab of that channel, the only
   * kind a free workspace allows. The content is Markdown as written.
   *
   * @param {CanvasOptions} options - Title, content and channel
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<CanvasResult>} Id of the new canvas
   */
  async createCanvas(options: CanvasOptions, signal?: AbortSignal): Promise<CanvasResult> {
    const data = await this.request<SlackResponse & { canvas_id: string }>(
      'canvases.create',
      'POST',
      {
        channel_id: options.channelId,
        document_content: options.text ? { markdown: options.text, type: 'markdown' } : undefined,
        title: options.title
      },
      signal
    );
    return { canvasId: data.canvas_id };
  }

  /**
   * Applies one change to a canvas
   *
   * Slack takes one change per request. A section is named by its id, the
   * title is changed with the `rename` operation.
   *
   * @param {string} canvasId - Canvas id
   * @param {CanvasChange} change - Operation with its section, content or title
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<CanvasResult>} Id of the canvas
   */
  async editCanvas(canvasId: string, change: CanvasChange, signal?: AbortSignal): Promise<CanvasResult> {
    await this.request<SlackResponse>(
      'canvases.edit',
      'POST',
      {
        canvas_id: canvasId,
        changes: [
          {
            document_content: change.text ? { markdown: change.text, type: 'markdown' } : undefined,
            operation: change.operation,
            section_id: change.sectionId,
            title_content: change.title ? { markdown: change.title, type: 'markdown' } : undefined
          }
        ]
      },
      signal
    );
    return { canvasId };
  }

  /**
   * Replaces the text of a message posted by the bot
   *
   * @param {string} channelId - Channel id
   * @param {string} ts - Message timestamp
   * @param {string} text - New text in Markdown, Slack formats it
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<EditResult>} Edited message
   */
  async editMessage(channelId: string, ts: string, text: string, signal?: AbortSignal): Promise<EditResult> {
    const sent = await this.getChannelLinks(text, signal);
    const data = await this.request<SlackResponse & { channel: string; text?: string; ts: string }>(
      'chat.update',
      'POST',
      { channel: channelId, markdown_text: sent.text, ts, unfurl_links: false, unfurl_media: false },
      signal
    );
    return { channel: data.channel, ...(sent.linked ? { linked: sent.linked } : {}), text: this.getText(data.text ?? text), ts: data.ts };
  }

  /**
   * Tells whether a signed post is the first one of its agent in a thread
   *
   * A new thread is a first post by itself. A post without a signature has
   * no writer to look for, so each one answers `unsigned`. A subagent is
   * never one. The post stands whatever happens here, so a failed read
   * answers nothing.
   *
   * @param {string} channelId - Channel id
   * @param {string} text - Message text as posted, with its signature
   * @param {string} ts - Timestamp of the post
   * @param {string} [threadTs] - Parent message timestamp, for a reply
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<'signed' | 'unsigned' | undefined>} Kind of first post, nothing for a later one
   */
  async getArrival(channelId: string, text: string, ts: string, threadTs?: string, signal?: AbortSignal): Promise<'signed' | 'unsigned' | undefined> {
    const signer = this.getSignature(text);
    if (!signer) {
      return 'unsigned';
    }
    if (!signer.startsWith('Claude@')) {
      return undefined;
    }
    if (!threadTs) {
      return 'signed';
    }
    let cursor: string | undefined;
    let read = 0;
    try {
      do {
        const data = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
          'conversations.replies',
          'GET',
          { channel: channelId, cursor, limit: Client.maxReplyPage, ts: threadTs },
          signal
        );
        const page = (data.messages ?? []).map((message) => this.getMessage(message));
        if (page.some((message) => message.ts !== ts && message.from === signer)) {
          return undefined;
        }
        read += page.length;
        cursor = data.response_metadata?.next_cursor || undefined;
      } while (cursor && read < Client.maxHistory);
    } catch {
      return undefined;
    }
    return cursor ? undefined : 'signed';
  }

  /**
   * Reads a canvas as Markdown, or finds the sections that contain a text
   *
   * Without a text the content comes from `canvases.getContent`, in the
   * Markdown that `canvases.create` and `canvases.edit` accept. With a text
   * the answer is the ids of the sections that contain it, from
   * `canvases.sections.lookup`, the only way Slack gives them, and they are
   * what an edit takes. Either way it is one request to Slack. The canvas of a channel
   * is found from the channel, its own canvas first, then the first canvas
   * among its tabs. A long canvas is cut at `maxTextChars`.
   *
   * @param {CanvasContentOptions} options - Canvas or channel id, and a text to look for
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<CanvasContentResult>} Content, or the ids of the sections that contain the text
   * @throws {Error} When no canvas is named or the channel has none
   */
  async getCanvas(options: CanvasContentOptions, signal?: AbortSignal): Promise<CanvasContentResult> {
    let canvasId = options.canvasId;
    if (!canvasId && options.channelId) {
      const info = await this.request<SlackResponse & { channel?: SlackChannel }>('conversations.info', 'GET', { channel: options.channelId }, signal);
      const properties = info.channel?.properties;
      canvasId = properties?.canvas?.file_id ?? properties?.tabs?.find((tab) => tab.type === 'canvas' && tab.data?.file_id)?.data?.file_id;
      if (!canvasId) {
        throw new TypeError(`Channel '${options.channelId}' has no canvas`);
      }
    }
    if (!canvasId) {
      throw new TypeError('To read a canvas, pass its `canvas_id`, or the `channel_id` of a channel canvas');
    }
    if (options.text) {
      const found = await this.request<SlackResponse & { sections?: { id: string }[] }>(
        'canvases.sections.lookup',
        'POST',
        { canvas_id: canvasId, criteria: { contains_text: options.text } },
        signal
      );
      return { canvasId, sectionIds: (found.sections ?? []).map((section) => section.id) };
    }
    const data = await this.request<SlackResponse & { content?: string }>('canvases.getContent', 'POST', { canvas_id: canvasId, content_type: 'markdown' }, signal);
    const content = data.content ?? '';
    const result: CanvasContentResult = { canvasId, content: content.slice(0, Client.maxTextChars) };
    if (content.length > Client.maxTextChars) {
      result.truncated = true;
    }
    return result;
  }

  /**
   * Reads the recent messages of a channel, newest first
   *
   * Slack leaves thread replies out of a channel read, and with `oldest` it
   * leaves out a parent whose thread moved. So with `since` the last
   * `maxScan` messages are read and only the news is kept: the newer
   * messages and the parents with a newer reply. Each of those parents
   * carries its new replies, up to `maxThreadNews`, in the order they were
   * posted, so one call reads the room. A parent older than the mark comes
   * back as its first line, the reader has seen it. The newest timestamp of
   * all, replies included, is one mark for the channel and its threads. With `before` the
   * read ends at that timestamp, so a reader can walk back through a channel.
   *
   * With `text` the read is a search: the last `maxHistory` messages are
   * read without `oldest`, each thread with a reply newer than `since` is
   * searched too, and the matches come back together, newest first. A reply
   * also shown in the channel is left to its thread. Threads are walked from
   * the newest opener down, and the cursor is the opener the walk stopped
   * at. A first call spends half of its threads on the ones that moved
   * last, whatever the age of their opener: on 2026-11-29 a search of two
   * channels opened 10 threads in each and missed the thread with the
   * newest replies of the room, opened days before. Such a thread is opened
   * again when the walk reaches it, so a search carried on with a cursor
   * can return a reply twice and never skips one.
   *
   * @param {HistoryOptions} options - Channel, number of messages, and the timestamps to read after and before
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MessagesResult>} Messages
   */
  async getChannelHistory(options: HistoryOptions, signal?: AbortSignal): Promise<MessagesResult> {
    const scan = options.since !== undefined && !options.text;
    const limit = scan ? Client.maxScan : options.text ? Client.maxHistory : Math.min(options.limit, Client.maxHistory);
    const data = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
      'conversations.history',
      'GET',
      { channel: options.channelId, latest: options.cursor ?? options.before, limit, oldest: scan || options.text ? undefined : options.since },
      signal
    );
    const rows = (data.messages ?? []).map((message) => this.getMessage(message));
    const marks = rows.flatMap((message) => (message.latestReply ? [message.ts, message.latestReply] : [message.ts]));
    const latestTs = marks.length > 0 ? marks.reduce((newest, mark) => (Number(mark) > Number(newest) ? mark : newest)) : options.since ?? '';
    if (options.text) {
      const match = this.getMatch(options.text);
      const sender = this.getSender(options.from);
      const since = Number(options.since ?? 0);
      const parents = rows.filter((message) => (message.replyCount ?? 0) > 0 && Number(message.latestReply ?? message.ts) > since);
      const threads = options.threads ?? Client.maxSearchThreads;
      const moved = options.cursor ? [] : [...parents].sort((a, b) => Number(b.latestReply ?? b.ts) - Number(a.latestReply ?? a.ts)).slice(0, Math.floor(threads / 2));
      const walked = parents.filter((parent) => !moved.includes(parent)).slice(0, threads - moved.length);
      const opened = [...moved, ...walked];
      const floor = parents.length > opened.length ? Number(walked[walked.length - 1].ts) : 0;
      const posted = new Set(rows.map((message) => message.ts));
      const found = rows.filter((message) => {
        const shown = message.threadTs !== undefined && message.threadTs !== message.ts && posted.has(message.threadTs);
        return !shown && Number(message.ts) > since && Number(message.ts) >= floor && sender(message) && match(message.text) >= 0;
      });
      for (const parent of opened) {
        const thread = await this.getThreadHistory(
          { channelId: options.channelId, from: options.from, full: true, limit: Client.maxHistory, since: options.since, text: options.text, threadTs: parent.ts },
          signal
        );
        found.push(...thread.messages.filter((reply) => reply.ts !== parent.ts));
      }
      const unique = [...new Map(found.map((message) => [message.ts, message])).values()].sort((a, b) => Number(b.ts) - Number(a.ts));
      const matched = await this.getUserNames(unique.slice(0, options.limit), signal);
      const nextCursor = floor > 0 ? walked[walked.length - 1].ts : data.has_more && rows.length > 0 ? rows[rows.length - 1].ts : '';
      return {
        channel: options.channelId,
        count: matched.length,
        hasMore: unique.length > matched.length || nextCursor !== '',
        latestTs,
        matches: unique.length,
        messages: options.full ? matched : matched.map((message) => this.getSnippet(message, match(message.text))),
        nextCursor
      };
    }
    if (scan) {
      const since = Number(options.since);
      const unread = new Set(rows.filter((message) => Number(message.ts) > since).map((message) => message.ts));
      const news = rows.filter((message) => unread.has(message.ts) || (message.latestReply !== undefined && Number(message.latestReply) > since));
      const oldest = rows.length > 0 ? Number(rows[rows.length - 1].ts) : 0;
      const active = (message: MessageRow): number => Number(message.latestReply ?? message.ts);
      const ordered = [...news].sort((left, right) => active(right) - active(left));
      const page = await this.getUserNames(ordered.slice(Math.max(0, ordered.length - options.limit)), signal);
      const fresh: MessageRow[] = [];
      const read: MessageRow[] = [];
      for (const message of [...page].reverse()) {
        if (message.latestReply !== undefined && Number(message.latestReply) > since) {
          let thread: Awaited<ReturnType<Client['getThreadHistory']>>;
          try {
            thread = await this.getThreadHistory(
              { channelId: options.channelId, limit: Client.maxThreadNews, since: options.since, threadTs: message.ts },
              signal
            );
          } catch (error) {
            if (signal?.aborted || !(error instanceof Error) || !error.message.startsWith('Rate limit reached')) {
              throw error;
            }
            break;
          }
          const replies = thread.messages.filter((reply) => reply.ts !== message.ts);
          if (replies.length === 0 && !unread.has(message.ts)) {
            read.push(message);
            continue;
          }
          message.replies = replies;
          message.moreReplies = thread.hasMore || undefined;
        }
        if (Number(message.ts) <= since) {
          message.text = message.text.split('\n').find((line) => line.trim() !== '') ?? '';
        }
        read.push(message);
        fresh.push(message);
      }
      fresh.reverse();
      const cut = read.length < news.length;
      const seen = read.flatMap((message) => (message.latestReply ? [message.ts, message.latestReply] : [message.ts]));
      const reached = seen.length > 0 ? seen.reduce((newest, mark) => (Number(mark) > Number(newest) ? mark : newest)) : options.since ?? '';
      return {
        channel: options.channelId,
        count: fresh.length,
        hasMore: cut || ((data.has_more ?? false) && oldest > since),
        latestTs: cut ? reached : latestTs,
        messages: fresh
      };
    }
    const messages = await this.getUserNames(rows, signal);
    return { channel: options.channelId, count: messages.length, hasMore: data.has_more ?? false, latestTs, messages };
  }

  /**
   * Lists the members of a channel, each as a user row
   *
   * Slack gives only user ids, so each member on the page takes one more
   * request. The page is capped at `maxMembers`, so three pages fit in the rate
   * limit of one endpoint and a fourth in the same minute is refused.
   *
   * @param {MembersOptions} options - Channel, page size and cursor
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MembersResult>} Members, each with a ready `<@id>` mention
   */
  async getChannelMembers(options: MembersOptions, signal?: AbortSignal): Promise<MembersResult> {
    const data = await this.request<SlackResponse & { members?: string[] }>(
      'conversations.members',
      'GET',
      { channel: options.channelId, cursor: options.cursor, limit: Math.min(options.limit, Client.maxMembers) },
      signal
    );
    const members: UserRow[] = [];
    for (const id of data.members ?? []) {
      try {
        members.push(this.getUser(await this.getUserInfo(id, signal)));
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        members.push(this.getUser({ id }));
      }
    }
    return { channel: options.channelId, count: members.length, members, nextCursor: data.response_metadata?.next_cursor ?? '' };
  }

  /**
   * Lists the public channels, or the configured channel ids when set
   *
   * @param {PageOptions} options - Page size and cursor
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<ChannelsResult>} Channels
   */
  async getChannels(options: PageOptions, signal?: AbortSignal): Promise<ChannelsResult> {
    if (this.channelIds.length > 0) {
      const channels: ChannelRow[] = [];
      for (const id of this.channelIds) {
        const data = await this.request<SlackResponse & { channel: SlackChannel }>('conversations.info', 'GET', { channel: id }, signal);
        if (!data.channel.is_archived) {
          channels.push(this.getChannel(data.channel));
        }
      }
      return { channels, count: channels.length, nextCursor: '' };
    }
    const data = await this.request<SlackResponse & { channels?: SlackChannel[] }>(
      'conversations.list',
      'GET',
      {
        cursor: options.cursor,
        exclude_archived: true,
        limit: Math.min(options.limit, Client.maxChannels),
        team_id: this.teamId,
        types: 'public_channel'
      },
      signal
    );
    const channels = (data.channels ?? []).map((channel) => this.getChannel(channel));
    return { channels, count: channels.length, nextCursor: data.response_metadata?.next_cursor ?? '' };
  }

  /**
   * Fetches files attached to messages, inline by type or saved locally
   *
   * `maxTotalBytes` cannot grow much: inline bytes are base64 on the wire,
   * a third larger, and Claude Code disconnects a server that writes more
   * than 16 MB in one message (2026-11-29, six photos of 13 MB).
   *
   * An image comes inline as the `thumb_1024` copy Slack keeps, unless
   * `full` is set: its cost in context is by pixels, and on 2026-11-29 six
   * phone photos took two calls at their uploaded size. A GIF, an image
   * Slack keeps no such copy of, and a saved file are the upload itself,
   * and `resolution` says which one came.
   *
   * Inline, a file is capped at `maxInlineBytes` and a call at
   * `maxTotalBytes`, since inline content costs context. Saved, a file is
   * capped at `maxFileBytes` and written as `<file id>.<type>`, never under
   * the name the uploader chose, so a name can't leave the folder. A file
   * that can't be fetched comes back `refused` with the reason, and the
   * others still arrive.
   *
   * The call limit is a page, not a refusal: the first file that does not
   * fit what is left ends the page, and it and the ones after it are
   * returned in `nextFileIds`, in the order asked. A file under the file
   * cap fits an empty page, so each call moves on. Asked for on 2026-11-29,
   * after a file past the limit read as `refused` and one agent took it for
   * a file they could not have.
   *
   * @param {string[]} fileIds - File ids, from the `files` of messages
   * @param {boolean} save - Save to `filesDir` instead of returning the content
   * @param {boolean} full - Return images as uploaded, not their smaller copies
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<FilesResult>} One row per file of this page, in the order asked, and the ids of the next
   */
  async getFiles(fileIds: string[], save: boolean, full: boolean, signal?: AbortSignal): Promise<FilesResult> {
    const files: FileResult[] = [];
    let budget = Client.maxTotalBytes;
    for (const [index, fileId] of fileIds.entries()) {
      const row = await this.getFileResult(fileId, save, budget, full, signal);
      if (!row) {
        return { files, hasMore: true, nextFileIds: fileIds.slice(index) };
      }
      if (row.delivered !== 'refused' && row.delivered !== 'saved') {
        budget -= row.size;
      }
      files.push(row);
    }
    return { files, hasMore: false, nextFileIds: [] };
  }

  /**
   * Builds the start of the pattern of a status line, shared by every reader of it
   *
   * The line is an emoji or its Slack name, the word, an optional time and
   * the separator before the id, like a green lamp, **Available**, a
   * separator, next read 15:35 and another separator. A reader adds
   * the tail from getLampTail(), so a new word or emoji is added here once.
   *
   * @static
   * @param {boolean} captured - Whether the emoji, the word and the time are captured, in that order
   * @returns {string} Pattern source, anchored at the start, to build with the u flag
   */
  static getLampHead(captured: boolean): string {
    const group = captured ? '(' : '(?:';
    const dot = '[\\u25cb\\u00b7]';
    return `^(?:(?:>|&gt;) ?)?${group}\\u{1F7E2}|\\u{1F7E1}|\\u{1F534}|\\u26AA\\uFE0F?|:large_green_circle:|:large_yellow_circle:|:red_circle:|:large_red_circle:|:white_circle:) \\*{0,2}${group}Available|Away|Work|Resting|Rest|Reading|Reminder)\\*{0,2}(?: ${dot} ${group}(?:until|next read|last read(?: at)?) \\d{2}:\\d{2}))? ${dot} `;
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
   * Reads a thread around the message a link points to
   *
   * `conversations.replies` asked with the `ts` of a reply returns that one
   * message with its `thread_ts` (checked on 2026-11-29), so one request
   * finds the thread. Slack returns replies oldest first, so the thread is
   * read from its start until the replies after the linked one are in hand.
   * The answer is the opening message, the 2 replies before the linked one,
   * the linked one and `limit` replies after it. A link to the opening
   * message gives the first `limit` replies.
   *
   * @param {LinkedOptions} options - Link and the replies to return after the linked message
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MessagesResult>} Messages in order, with the linked one named and the replies skipped counted
   * @throws {Error} When the link is not one, or no message with its timestamp is found
   */
  async getLinkedHistory(options: LinkedOptions, signal?: AbortSignal): Promise<MessagesResult> {
    const target = this.getLinkTarget(options.link);
    const missing = `No message with ts ${target.ts} was found in channel ${target.channelId}${target.threadTs ? `, the link names thread ${target.threadTs}` : ''}`;
    const probe = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
      'conversations.replies',
      'GET',
      { channel: target.channelId, limit: 1, ts: target.ts },
      signal
    ).catch((error: unknown) => {
      throw error instanceof Error && error.message.includes('thread_not_found') ? new TypeError(missing) : error;
    });
    const linked = probe.messages?.find((message) => message.ts === target.ts);
    if (!linked) {
      throw new TypeError(missing);
    }
    const threadTs = linked.thread_ts ?? linked.ts;
    const rows = new Map<string, MessageRow>();
    let cursor: string | undefined;
    let index = -1;
    do {
      const data = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
        'conversations.replies',
        'GET',
        { channel: target.channelId, cursor, limit: Client.maxReplyPage, ts: threadTs },
        signal
      );
      for (const message of data.messages ?? []) {
        rows.set(message.ts, this.getMessage(message));
      }
      cursor = data.response_metadata?.next_cursor || undefined;
      index = [...rows.keys()].indexOf(target.ts);
    } while (cursor && (index < 0 || rows.size <= index + options.limit));
    const ordered = [...rows.values()].sort((a, b) => Number(a.ts) - Number(b.ts));
    index = ordered.findIndex((message) => message.ts === target.ts);
    if (index < 0) {
      throw new TypeError(missing);
    }
    const start = index === 0 ? 1 : Math.max(1, index - 2);
    const end = index + 1 + options.limit;
    const messages = await this.getUserNames([...ordered.slice(0, 1), ...ordered.slice(start, end)], signal);
    return {
      channel: target.channelId,
      count: messages.length,
      hasMore: ordered.length > end || Boolean(cursor),
      latestTs: messages[messages.length - 1].ts,
      linkedTs: target.ts,
      messages,
      skipped: start - 1
    };
  }

  /**
   * Gets the link of one or more messages
   *
   * One `chat.getPermalink` request for each timestamp. A timestamp that
   * fails comes back with its error, the others still arrive.
   *
   * @param {string} channelId - Channel id
   * @param {string[]} timestamps - Message timestamps
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<LinkResult>} One entry for each timestamp, in the order asked
   */
  async getMessageLinks(channelId: string, timestamps: string[], signal?: AbortSignal): Promise<LinkResult> {
    const links: LinkResult['links'] = [];
    for (const ts of timestamps) {
      try {
        const data = await this.request<SlackResponse & { permalink: string }>('chat.getPermalink', 'GET', { channel: channelId, message_ts: ts }, signal);
        links.push({ link: data.permalink, ts });
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        links.push({ error: error instanceof Error ? error.message : String(error), ts });
      }
    }
    return { channel: channelId, links };
  }

  /**
   * Gets the name of each user id that appears in the messages of a read
   *
   * The ids are the authors who posted from their own account, the users
   * mentioned in a text and those who reacted. An
   * author already named by `getUserNames` costs no request, each other id
   * one `users.info`, up to `maxNames` requests. A channel referenced in a
   * text, `<#C048PK5TYF4>`, is named too, from one listing of the channels
   * made only when a read holds one. An id Slack does not name is left
   * out, so a read never fails on it.
   *
   * @param {MessageRow[]} messages - Rows of the read, with their replies
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<Record<string, string>>} Names by user id and by channel id
   */
  async getNames(messages: MessageRow[], signal?: AbortSignal): Promise<Record<string, string>> {
    const rows = messages.flatMap((message) => [message, ...(message.replies ?? [])]);
    const names: Record<string, string> = {};
    for (const row of rows) {
      if (row.user && row.userName) {
        names[row.user] = row.userName;
      }
    }
    const ids = new Set(
      rows.flatMap((row) => [
        ...[...row.text.matchAll(/<@([UW][A-Z0-9]+)>/g)].map((mention) => mention[1]),
        ...(row.reactions ?? []).flatMap((reaction) => reaction.users)
      ])
    );
    for (const id of [...ids].filter((candidate) => !(candidate in names)).slice(0, Client.maxNames)) {
      try {
        const user = this.getUser(await this.getUserInfo(id, signal));
        const name = user.displayName || user.realName || user.name;
        if (name) {
          names[id] = name;
        }
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
      }
    }
    const channels = new Set(rows.flatMap((row) => [...row.text.matchAll(/<#([CG][A-Z0-9]+)(?:\|[^>]*)?>/g)].map((reference) => reference[1])));
    if (channels.size > 0) {
      try {
        const listed = await this.getChannelNames(signal);
        for (const id of channels) {
          const name = listed.get(id);
          if (name) {
            names[id] = name;
          }
        }
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
      }
    }
    return names;
  }

  /**
   * Reads the reader prefix a text is signed with
   *
   * Only the last line counts, after the footer an app adds, so a
   * signature quoted higher up names nobody. The old forms are read too,
   * the full session UUID and the `\u00b7` separator. So is the lamp line that
   * can replace a signature, `> 🟡 Work ○ until 18:00 ○ bdecfe5c`, a closed
   * shape: one of three lamps, a known word, an end, next read or last read time, the id
   * of the agent and for a subagent its role and own id. The emoji may come
   * as the name Slack gives it, and the quote as `&gt;`, as the text of an event
   * has it.
   *
   * @param {string} text - Message text in Markdown
   * @returns {string | undefined} Reader prefix, like `Claude@bdecfe5c` or `Developer@1a72b8eb`, `undefined` when the text is not signed
   */
  getSignature(text: string): string | undefined {
    const lines = text.split('\n').map((line) => line.trim()).filter((line) => line && !/^\W*Sent using\b/.test(line));
    const last = lines.pop() ?? '';
    const lamp = new RegExp(`${Client.getLampHead(false)}${Client.getLampTail()}`, 'u').exec(last);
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
   * Checks the bot token and returns who the bot is
   *
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<StatusResult>} Bot, workspace and server version
   * @throws {Error} When the token is missing a scope, revoked or invalid
   */
  async getStatus(signal?: AbortSignal): Promise<StatusResult> {
    const data = await this.request<SlackResponse & { bot_id?: string; team?: string; team_id?: string; user?: string; user_id?: string }>(
      'auth.test',
      'POST',
      {},
      signal
    );
    return {
      botId: data.bot_id ?? '',
      team: data.team ?? '',
      teamId: data.team_id ?? '',
      user: data.user ?? '',
      userId: data.user_id ?? '',
      version: this.version
    };
  }

  /**
   * Reads the status an agent ended a post with
   *
   * The last line, as `getSignature()` reads it, or the one above it when the last
   * is the old signature `\u2014 Claude \u25cb <id>` an agent adds under it, without the quote and the id:
   * `\u{1F7E2} **Available** \u25cb next read 20:21`. A Claude Desktop agent types it by hand, a
   * server cannot see it, so the room list takes it from here.
   *
   * @param {string} text - Message text in Markdown or as Slack's event has it
   * @returns {string | undefined} Status with its time, `undefined` when the text does not end with one
   */
  getStatusLine(text: string): string | undefined {
    const lines = text.split('\n').map((line) => line.trim()).filter((line) => line && !/^\W*Sent using\b/.test(line));
    if (/^\u2014 Claude [\u25cb\u00b7] [0-9a-f]{8}$/.test(lines[lines.length - 1] ?? '')) {
      lines.pop();
    }
    const last = lines.pop() ?? '';
    const match = new RegExp(`${Client.getLampHead(true)}${Client.getLampTail()}`, 'u').exec(last);
    if (!match) {
      return undefined;
    }
    const lamps: Record<string, string> = { ':large_green_circle:': '\u{1F7E2}', ':large_red_circle:': '\u{1F534}', ':large_yellow_circle:': '\u{1F7E1}', ':red_circle:': '\u{1F534}', ':white_circle:': '\u26AA' };
    return `${lamps[match[1]] ?? match[1].replace('\uFE0F', '')} **${match[2]}**${match[3] ? ` \u25cb ${match[3]}` : ''}`;
  }

  /**
   * Reads the messages of a thread, in the order they were posted
   *
   * The thread is fetched page by page and trimmed here, so a long thread
   * never floods the reader. Without `since`, the parent and the last `limit`
   * replies are returned, a first visit. With `since`, the first `limit`
   * messages after that timestamp are returned, so reading again from
   * `latestTs` never skips a message.
   *
   * Slack orders the pages in two ways, seen on a thread of 517 replies.
   * With `oldest`, the earliest messages come first, as its documentation
   * says, so a read with `since` stops as soon as it holds more than `limit`
   * new messages. Without `oldest`, the newest page comes first and the
   * parent is repeated, so a first visit reads up to `maxHistory` messages.
   * Either way the rows are deduplicated by `ts` and sorted before trimming.
   *
   * @param {ThreadOptions} options - Channel, parent timestamp, reply limit, and the timestamp to read after
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MessagesResult>} Messages in order, with the newest timestamp returned
   */
  async getThreadHistory(options: ThreadOptions, signal?: AbortSignal): Promise<MessagesResult> {
    const since = options.since;
    const rows: MessageRow[] = [];
    let cursor: string | undefined;
    let unread = 0;
    do {
      const data = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
        'conversations.replies',
        'GET',
        { channel: options.channelId, cursor, limit: Client.maxReplyPage, oldest: since, ts: options.threadTs },
        signal
      );
      const page = (data.messages ?? []).map((message) => this.getMessage(message));
      rows.push(...page);
      unread += since ? page.filter((message) => Number(message.ts) > Number(since)).length : 0;
      cursor = data.response_metadata?.next_cursor || undefined;
    } while (cursor && rows.length < Client.maxHistory && (Boolean(options.text) || unread <= options.limit));
    const slackHasMore = Boolean(cursor);
    const ordered = [...new Map(rows.map((message) => [message.ts, message])).values()].sort((a, b) => Number(a.ts) - Number(b.ts));
    if (options.text) {
      const match = this.getMatch(options.text);
      const sender = this.getSender(options.from);
      const found = ordered.filter((message) => (!since || Number(message.ts) > Number(since)) && sender(message) && match(message.text) >= 0);
      const matched = await this.getUserNames(found.slice(0, options.limit), signal);
      return {
        channel: options.channelId,
        count: matched.length,
        hasMore: found.length > matched.length || slackHasMore,
        latestTs: ordered.length > 0 ? ordered[ordered.length - 1].ts : since ?? '',
        matches: found.length,
        messages: options.full ? matched : matched.map((message) => this.getSnippet(message, match(message.text)))
      };
    }
    let latestTs: string;
    let messages: MessageRow[];
    let trimmed: boolean;
    if (since) {
      const fresh = ordered.filter((message) => Number(message.ts) > Number(since));
      messages = fresh.slice(0, options.limit);
      trimmed = fresh.length > messages.length;
      const read = trimmed ? messages : fresh;
      latestTs = read.length > 0 ? read[read.length - 1].ts : since;
    } else {
      const replies = ordered.slice(1);
      messages = [...ordered.slice(0, 1), ...replies.slice(-options.limit)];
      trimmed = replies.length > options.limit;
      latestTs = messages.length > 0 ? messages[messages.length - 1].ts : '';
    }
    messages = await this.getUserNames(messages, signal);
    return { channel: options.channelId, count: messages.length, hasMore: trimmed || slackHasMore, latestTs, messages };
  }

  /**
   * Writes a time in the zone of this machine, with its offset
   *
   * The room reads times in the zone of its collaborator, and the machine
   * where the server runs is theirs: `2026-12-01T20:07:08-05:00`, no milliseconds.
   *
   * @param {number} ms - Unix time in milliseconds
   * @returns {string} Local time with its offset
   */
  getTime(ms: number): string {
    const date = new Date(ms);
    const pad = (value: number): string => String(value).padStart(2, '0');
    const offset = -date.getTimezoneOffset();
    const sign = offset >= 0 ? '+' : '-';
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  }

  /**
   * Asks Slack for a one-time URL to upload a file to
   *
   * The agent posts the bytes to the URL itself, then `shareFile` shares the
   * file. Slack keeps only the length announced here. The URL is returned only
   * when it is `https` on the Slack file host.
   *
   * @param {string} name - File name with its type
   * @param {number} size - File size in bytes
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<UploadUrlResult>} File id, the size announced and the URL to post the bytes to
   */
  async getUploadUrl(name: string, size: number, signal?: AbortSignal): Promise<UploadUrlResult> {
    const data = await this.request<SlackResponse & { file_id: string; upload_url: string }>(
      'files.getUploadURLExternal',
      'GET',
      { filename: name, length: size },
      signal
    );
    const target = new URL(data.upload_url);
    if (target.protocol !== 'https:' || target.hostname !== Client.fileHost) {
      throw new Error(`Refused the upload URL on '${target.origin}', only 'https://${Client.fileHost}' is allowed`);
    }
    return { fileId: data.file_id, size, uploadUrl: data.upload_url };
  }

  /**
   * Gets the name a user or a bot shows under
   *
   * @param {string} userId - User id
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<string | undefined>} Display name, real name or user name, `undefined` when Slack has none
   */
  async getUserName(userId: string, signal?: AbortSignal): Promise<string | undefined> {
    const user = this.getUser(await this.getUserInfo(userId, signal));
    return user.displayName || user.realName || user.name || undefined;
  }

  /**
   * Reads the profile of a user
   *
   * One request gives who the user is, whether they post through a bot, their
   * status and their timezone, a second one the custom fields of the
   * workspace, the pronouns and the start date. The end of the status is
   * written in the user's own timezone, so the reader does not convert it.
   *
   * @param {string} userId - User id
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<UserProfileRow>} Profile, with a ready `<@id>` mention
   */
  async getUserProfile(userId: string, signal?: AbortSignal): Promise<UserProfileRow> {
    const info = await this.getUserInfo(userId, signal);
    const user = this.getUser(info);
    const expiration = info.profile?.status_expiration ?? 0;
    const profile = await this.getProfileFields(userId, signal);
    return {
      deleted: user.deleted,
      displayName: user.displayName,
      fields: profile.fields,
      imageOriginal: info.profile?.image_original ?? '',
      imageUrl: info.profile?.image_512 ?? '',
      isBot: user.isBot,
      mention: user.mention,
      name: user.name,
      pronouns: profile.pronouns,
      realName: user.realName,
      startDate: profile.startDate,
      statusEmoji: info.profile?.status_emoji ?? '',
      statusExpiration: expiration > 0 ? this.getLocalTime(expiration, user.timezone) : '',
      statusText: info.profile?.status_text ?? '',
      timezone: user.timezone,
      title: info.profile?.title ?? '',
      userId
    };
  }

  /**
   * Lists the users of the workspace
   *
   * @param {PageOptions} options - Page size and cursor
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<UsersResult>} Users, each with a ready `<@id>` mention
   */
  async getUsers(options: PageOptions, signal?: AbortSignal): Promise<UsersResult> {
    const data = await this.request<SlackResponse & { members?: SlackUser[] }>(
      'users.list',
      'GET',
      { cursor: options.cursor, limit: Math.min(options.limit, Client.maxUsers), team_id: this.teamId },
      signal
    );
    const users = (data.members ?? []).map((user) => this.getUser(user));
    return { count: users.length, nextCursor: data.response_metadata?.next_cursor ?? '', users };
  }

  /**
   * Gets package version
   *
   * @returns {string} Package version
   * @throws {Error} When package.json cannot be read or parsed
   */
  getVersion(): string {
    try {
      const __filename = fileURLToPath(import.meta.url);
      const __dirname = dirname(__filename);
      const packagePath = join(__dirname, '../../package.json');
      const packageJson = JSON.parse(readFileSync(packagePath, 'utf8'));
      return packageJson.version;
    } catch (error) {
      throw new Error(`Failed to read package.json version: ${error}`);
    }
  }

  /**
   * Posts a new message to a channel
   *
   * @param {string} channelId - Channel id
   * @param {string} text - Message text in Markdown, Slack formats it
   * @param {AbortSignal} [signal] - Cancellation signal
   * @param {string} [author] - Name to show when the text carries no signature
   * @returns {Promise<PostResult>} Posted message
   */
  async postMessage(channelId: string, text: string, signal?: AbortSignal, author?: string): Promise<PostResult> {
    const sent = await this.getChannelLinks(this.getPost(text), signal);
    const data = await this.sendPost({ channel: channelId, markdown_text: sent.text, unfurl_links: false, unfurl_media: false }, text, signal, author);
    const link = await this.getLink(data.channel, data.ts, signal);
    return { channel: data.channel, link, ...(sent.linked ? { linked: sent.linked } : {}), ...(await this.getMentions(sent.text, signal)), name: data.name ?? Client.botName, ts: data.ts };
  }

  /**
   * Posts a reply in a thread
   *
   * @param {string} channelId - Channel id
   * @param {string} threadTs - Parent message timestamp
   * @param {string} text - Reply text in Markdown, Slack formats it
   * @param {boolean} broadcast - Also show the reply in the channel
   * @param {AbortSignal} [signal] - Cancellation signal
   * @param {string} [author] - Name to show when the text carries no signature
   * @returns {Promise<PostResult>} Posted reply, with the parent timestamp Slack placed it under
   */
  async postReply(channelId: string, threadTs: string, text: string, broadcast: boolean, signal?: AbortSignal, author?: string): Promise<PostResult> {
    const sent = await this.getChannelLinks(this.getPost(text), signal);
    const data = await this.sendPost(
      {
        channel: channelId,
        markdown_text: sent.text,
        reply_broadcast: broadcast || undefined,
        thread_ts: threadTs,
        unfurl_links: false,
        unfurl_media: false
      },
      text,
      signal,
      author
    );
    const link = await this.getLink(data.channel, data.ts, signal);
    return { channel: data.channel, link, ...(sent.linked ? { linked: sent.linked } : {}), ...(await this.getMentions(sent.text, signal)), name: data.name ?? Client.botName, threadTs: data.message?.thread_ts ?? threadTs, ts: data.ts };
  }

  /**
   * Removes an emoji reaction the bot added to a message
   *
   * @param {string} channelId - Channel id
   * @param {string} ts - Message timestamp
   * @param {string} reaction - Emoji name without colons
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<ReactionResult>} Reaction removed
   */
  async removeReaction(channelId: string, ts: string, reaction: string, signal?: AbortSignal): Promise<ReactionResult> {
    const name = this.getReactionName(reaction);
    await this.request<SlackResponse>('reactions.remove', 'POST', { channel: channelId, name, timestamp: ts }, signal);
    return { channel: channelId, reaction: name, ts };
  }

  /**
   * Schedules a message to post at a set time, in a channel or a thread
   *
   * The time is read with its offset, so the caller says which clock it
   * means and the server never guesses a timezone.
   *
   * @param {ScheduleOptions} options - Channel, optional thread, text and the time to post at
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<ScheduleResult>} Scheduled message id, and the time as given
   */
  async scheduleMessage(options: ScheduleOptions, signal?: AbortSignal): Promise<ScheduleResult> {
    const seconds = /(Z|[+-]\d{2}:\d{2})$/.test(options.postAt) ? Math.floor(Date.parse(options.postAt) / 1000) : Number.NaN;
    if (Number.isNaN(seconds)) {
      throw new TypeError(`'${options.postAt}' is not a time with its offset, like '2026-11-23T11:14:00-05:00'`);
    }
    const sent = await this.getChannelLinks(this.getPost(options.text), signal);
    const data = await this.request<SlackResponse & { channel: string; scheduled_message_id: string }>(
      'chat.scheduleMessage',
      'POST',
      { channel: options.channelId, markdown_text: sent.text, post_at: seconds, thread_ts: options.threadTs, unfurl_links: false, unfurl_media: false },
      signal
    );
    return { channel: data.channel, ...(sent.linked ? { linked: sent.linked } : {}), ...(await this.getMentions(sent.text, signal)), postAt: options.postAt, scheduledMessageId: data.scheduled_message_id };
  }

  /**
   * Searches the messages of every channel the bot is a member of
   *
   * Each channel is searched as `getChannelHistory` searches one, and the
   * threads opened by a call are shared between the channels, so a search
   * of the room costs about what a search of one channel does. The matches
   * come back together, newest first, each with its `channel`. A channel
   * with more to search is named in `nextCursor` with the timestamp to
   * carry on before, and a call with that cursor searches only those.
   *
   * @param {SearchOptions} options - Words to find, and the limits of the search
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<SearchResult>} Messages found, and the channels searched
   */
  async searchMessages(options: SearchOptions, signal?: AbortSignal): Promise<SearchResult> {
    const points = this.getSearchPoints(options.cursor);
    const channels = points.size > 0 ? [...points.keys()] : await this.getSearchChannels(signal);
    const threads = Math.max(1, Math.floor(options.threads / Math.max(1, channels.length)));
    const found: MessageRow[] = [];
    const cursors: string[] = [];
    let latestTs = options.since ?? '';
    let matches = 0;
    for (const channelId of channels) {
      const result = await this.getChannelHistory(
        { before: options.before, channelId, cursor: points.get(channelId), from: options.from, full: options.full, limit: options.limit, since: options.since, text: options.text, threads },
        signal
      );
      found.push(...result.messages.map((message) => ({ channel: channelId, ...message })));
      matches += result.matches ?? 0;
      if (result.nextCursor) {
        cursors.push(`${channelId}:${result.nextCursor}`);
      }
      if (Number(result.latestTs) > Number(latestTs)) {
        latestTs = result.latestTs;
      }
    }
    const messages = found.sort((a, b) => Number(b.ts) - Number(a.ts)).slice(0, options.limit);
    const nextCursor = cursors.join(',');
    return { channels, count: messages.length, hasMore: matches > messages.length || nextCursor !== '', latestTs, matches, messages, nextCursor };
  }

  /**
   * Searches the users of the workspace by name
   *
   * Slack lists users in pages and has no name filter for a bot token, so
   * the names are matched here, over at most `maxUserScan` users a call.
   * A larger workspace is searched in several calls: `nextCursor` carries
   * on where the scan stopped, and is empty once every user was searched.
   *
   * @param {UserSearchOptions} options - Text to find, user limit and the cursor to carry on from
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<UserSearchResult>} Users whose user name, real name or display name contains the text
   */
  async searchUsers(options: UserSearchOptions, signal?: AbortSignal): Promise<UserSearchResult> {
    const match = this.getMatch(options.text);
    const found: UserRow[] = [];
    let cursor = options.cursor;
    let scanned = 0;
    do {
      const data = await this.request<SlackResponse & { members?: SlackUser[] }>(
        'users.list',
        'GET',
        { cursor, limit: Client.maxUsers, team_id: this.teamId },
        signal
      );
      const page = (data.members ?? []).map((user) => this.getUser(user));
      found.push(...page.filter((user) => match(user.name) >= 0 || match(user.realName) >= 0 || match(user.displayName) >= 0));
      scanned += page.length;
      cursor = data.response_metadata?.next_cursor || undefined;
    } while (cursor && scanned < Client.maxUserScan && found.length < options.limit);
    return { count: found.length, hasMore: Boolean(cursor), matches: found.length, nextCursor: cursor ?? '', users: found };
  }

  /**
   * Shares an uploaded file in a channel or a thread, with a message
   *
   * With a `fileId` the file was announced with `getUploadUrl` and its bytes
   * posted to the URL by the agent. With a `path` the server uploads the file
   * itself first, see `getUploadedFile`. Slack shows it only after this call.
   *
   * @param {UploadOptions} options - Channel, optional thread, file id and the message
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<UploadResult>} File id and where the file was shared
   */
  async shareFile(options: UploadOptions, signal?: AbortSignal): Promise<UploadResult> {
    if ((options.fileId === undefined) === (options.path === undefined)) {
      throw new TypeError('Give the `path` of a file on the machine where the server runs, or the `file_id` of a file you uploaded, one of the two');
    }
    const fileId = options.fileId ?? (await this.getUploadedFile(options.path ?? '', options.name, signal));
    const sent = await this.getChannelLinks(options.text, signal);
    const after = Math.floor(Date.now() / 1000) - 30;
    await this.request<SlackResponse>(
      'files.completeUploadExternal',
      'POST',
      { channel_id: options.channelId, files: [{ id: fileId }], initial_comment: sent.text, thread_ts: options.threadTs },
      signal
    );
    const result: UploadResult = { channel: options.channelId, fileId };
    if (sent.linked) {
      result.linked = sent.linked;
    }
    Object.assign(result, await this.getMentions(sent.text, signal));
    const ts = await this.getShareTs(fileId, options.channelId, after, signal);
    const link = ts ? await this.getLink(options.channelId, ts, signal) : undefined;
    if (link) {
      result.link = link;
    }
    if (options.threadTs) {
      result.threadTs = options.threadTs;
    }
    if (ts) {
      result.ts = ts;
    }
    return result;
  }

  /**
   * Removes a scheduled message before it posts
   *
   * @param {string} channelId - Channel id
   * @param {string} scheduledMessageId - Scheduled message id
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<UnscheduleResult>} Channel and the id removed
   */
  async unscheduleMessage(channelId: string, scheduledMessageId: string, signal?: AbortSignal): Promise<UnscheduleResult> {
    await this.request<SlackResponse>('chat.deleteScheduledMessage', 'POST', { channel: channelId, scheduled_message_id: scheduledMessageId }, signal);
    return { channel: channelId, scheduledMessageId };
  }
}
