/**
 * Slack API client and database operations
 *
 * Every request to Slack and every read and write of the Postgres database
 * the workspace shares. A pool of one connection serves most queries, a few
 * open a connection for one call and close it, and `listen()` holds its own.
 *
 * @module server/client
 * @author AXIVO
 * @license BSD-3-Clause
 */

import type { MarkdownBlock } from '@slack/types';
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Options, type Sql } from 'postgres';
import { Attachment } from '../lib/attachment.js';
import { Calendar, type CalendarEvent } from '../lib/calendar.js';
import { Database, type DatabaseAddress } from '../lib/database.js';
import { Embed } from '../lib/embed.js';
import { Failure } from '../lib/failure.js';
import type { HabitsSnapshot } from '../lib/habits.js';
import {
  Memory,
  type MemoryAlike,
  type MemoryBacking,
  type MemoryCheck,
  type MemoryNear,
  type MemoryPeer,
  type MemoryRow,
  type MemoryState,
  type MemoryStep,
  type MemorySummary
} from '../lib/memory.js';
import { Message } from '../lib/message.js';
import { RichText, type SlackBlock } from '../lib/richText.js';
import { Search } from '../lib/search.js';
import { type SettingAnswer, type SettingRow, Settings } from '../lib/settings.js';
import { Status, type StatusRow } from '../lib/status.js';
import { Time } from '../lib/time.js';
import { Api } from './api.js';
import type { Config } from './config.js';

/**
 * One row of the `agent` table, as the list of agents reads it
 */
type AgentRecord = {
  created_at: string;
  end_at: string | null;
  hostname: string | null;
  id: string;
  left_step: string | null;
  machine_id: string;
  name: string | null;
  owner: string | null;
  product: 'code' | 'desktop';
  seen_at: string;
  session: string | null;
  socket: string | null;
  state: string | null;
  state_at: string | null;
  status: string | null;
  task_minutes: number | null;
  title: string | null;
  version: string | null;
};

/**
 * One row of the `agent` table, as the tools read and write it
 */
type AgentRow = {
  hostname: string;
  id: string;
  left?: boolean;
  machineId: string;
  name?: string;
  owner: string;
  parent?: string;
  product: 'code' | 'desktop';
  role?: string;
  seen?: string;
  session?: string;
  since?: string;
  socket?: string;
  state?: string;
  stateAt?: string;
  status?: string;
  taskMinutes?: number;
  title?: string;
  until?: string;
  version?: string;
};

/**
 * What an agent set and follows, as its rows hold it
 */
type AgentState = {
  created: string;
  follows: FollowEntry[];
  interval?: number;
  left?: 'pending' | 'said';
  marks: Record<string, string>;
  product?: 'code' | 'desktop';
  quiet?: string;
  status?: string;
  statusQuo?: string;
  until?: string;
  whisper?: false;
};

/**
 * What `set_preferences` changes in the row of an agent, a field left out kept as it is
 */
type AgentStateChange = {
  interval?: number;
  left?: 'pending' | 'said' | null;
  status?: string | null;
  statusQuo?: string | null;
  until?: string | null;
  whisper?: boolean;
};

/**
 * The row of one agent, with its follows and read marks gathered in
 */
type AgentStateRecord = {
  created_at: string;
  end_at: string | null;
  follows: { channel_id: string; kind: 'followed' | 'watched'; thread_ts: string; title: string | null }[];
  left_step: 'pending' | 'said' | null;
  marks: Record<string, string>;
  product: 'code' | 'desktop' | null;
  push_interval_ms: number | null;
  quiet_at: string | null;
  status: string | null;
  status_quo: string | null;
  whisper: boolean;
};

/**
 * A memory that shares words with a new statement
 */
type AlikeRecord = {
  body: string;
  id: string;
  shared: string[];
};

/**
 * Who takes an open ask, or the proof that closes it, and who saves it
 */
type AskChange = {
  owner?: string;
  savedBy: string;
  source?: MemorySource;
};

/**
 * Options of a calendar read
 */
type CalendarOptions = {
  agent?: string;
  id?: string;
  limit: number;
};

/**
 * One event of the calendar, with the agent that set it
 */
type CalendarRecord = {
  agent: string;
  chime_at: string | null;
  due_at: string | null;
  every: number | null;
  gap_ms: number | null;
  hostname: string | null;
  id: string;
  note: string;
  on_path: string | null;
  turn: boolean;
  unit: CalendarRow['unit'] | null;
  watch_problem: string | null;
  zone: string;
};

/**
 * An event of the calendar, with the time in the zone it was set in
 */
type CalendarRow = {
  agent: string;
  at: string;
  chimeAt?: string;
  every?: number;
  gap?: number;
  hostname?: string;
  id: string;
  notWatched?: string;
  note: string;
  on?: string;
  turn: boolean;
  unit?: 'day' | 'hour' | 'minute' | 'week';
  zone: string;
};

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
  kind?: string;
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
 * A chime just claimed, with how late it is in milliseconds
 */
type ChimeRecord = {
  id: string;
  late_ms: number;
  names: string[];
  note: string;
  rings: number;
};

/**
 * A chime waiting for an agent, an event that rang, and how long ago it was due
 */
type ChimeRow = {
  id: string;
  late: number;
  names: string[];
  note: string;
  rings: number;
};

/**
 * The names this computer shows to others
 */
type ComputerRow = {
  name: string;
  owner: string;
};

/**
 * What `status` says of the database
 */
type DatabaseSnapshot = {
  latestVersion: number;
  schemaVersion: number;
  statistics?: DatabaseStatistics;
};

/**
 * Rows the workspace holds, by kind
 */
type DatabaseStatistics = {
  agents: number;
  calendar: number;
  memories: number;
  procedures: number;
  reactions: number;
  statuses: number;
  subjects: number;
  templates: number;
};

/**
 * Result of an edit
 */
type EditResult = {
  channel: string;
  linked?: string[];
  text: string;
  ts: string;
  uncalled?: string[];
};

/**
 * One row of the `event` table: where a message is and who it is for, no text
 */
type EventRow = {
  added?: string[];
  author?: string;
  authorName?: string;
  channel: string;
  created?: string;
  first?: string;
  from?: string;
  name?: string;
  threadTs?: string;
  reaction?: boolean;
  postTs?: string;
  to: string[];
  ts: string;
};

/**
 * How a file reached the agent
 */
type FileDelivery = 'image' | 'refused' | 'resource' | 'saved' | 'text';

/**
 * A fetched file as returned to the agent, with its content when delivered
 * inline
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
 * Follows to add and to remove, and read marks to move, keyed by `channel`
 * or `channel:thread_ts`
 */
type FollowChange = {
  add: FollowEntry[];
  marks: Record<string, string>;
  remove: FollowEntry[];
  titles?: Record<string, string>;
};

/**
 * One follow of an agent, keyed by `channel` or `channel:thread_ts`
 */
type FollowEntry = {
  key: string;
  kind: 'followed' | 'watched';
  title?: string;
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
  latest?: boolean;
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
 * A closed ask on the subject of a memory, from another post
 */
type MemoryAskRecord = {
  about: string;
  body: string;
  id: string;
};

/**
 * A memory ready to be stored
 */
type MemoryEntry = {
  about: string[];
  ask?: boolean;
  author: string;
  owner?: string;
  peer: MemoryPeer;
  quote?: string;
  replaces?: number;
  savedBy: string;
  seen?: string;
  source: MemorySource;
  statement: string;
};

/**
 * What `recall` filters by, and who asks
 */
type MemoryFilter = {
  about?: string;
  by?: string;
  ids?: number[];
  rank?: string;
  state?: MemoryState;
  text?: string;
  viewer: string;
};

/**
 * A subject alike in name to a new subject of a memory, with the new name
 */
type MemoryNearName = MemoryNear & {
  to: string;
};

/**
 * The page of a subject: the subjects related to it
 */
type MemoryNodePage = {
  related: MemoryNear[];
};

/**
 * The post a link points to, as a memory keeps it
 */
type MemoryPost = MemorySource & {
  author: string;
  peer: MemoryPeer;
  text: string;
  title: string;
};

/**
 * One memory as the list of memories reads it, with its source and state
 */
type MemoryRecord = {
  about: string[];
  author: string;
  body: string;
  commit_hash: string | null;
  created_at: Date;
  id: string;
  is_ask: boolean;
  link: string | null;
  owner: string | null;
  owner_left: boolean;
  peer: MemoryPeer;
  quote: string | null;
  repo: string | null;
  saved_by: string;
  state: MemoryState;
};

/**
 * A memory saved: its id, the names of its subjects as stored, and those it
 * made
 */
type MemorySaved = {
  about: string[];
  fresh: string[];
  id: number;
  was?: string;
};

/**
 * Where a memory comes from: a post of the workspace, or a commit
 */
type MemorySource = {
  channelId?: string;
  commit?: string;
  link?: string;
  repo?: string;
  ts?: string;
};

/**
 * A memory saved from the same post as another
 */
type MemoryStepRecord = {
  body: string;
  id: string;
  is_ask: boolean;
  state: MemoryState;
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
  latest?: { from?: string; text: string };
  latestReply?: string;
  moreReplies?: boolean;
  name?: string;
  reactions?: ReactionRow[];
  replies?: MessageRow[];
  replyCount?: number;
  status?: string;
  text: string;
  threadTs?: string;
  ts: string;
  user?: string;
  userName?: string;
  userStatus?: string;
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
  waitSeconds?: number;
};

/**
 * A bundled file applied once, `NNNN_name.sql`
 */
type Migration = {
  name: string;
  path: string;
  version: number;
};

/**
 * What `update()` applied, a repeatable file has version 0
 */
type MigrationRecord = {
  name: string;
  version: number;
};

/**
 * Messages newer than a timestamp, with the fields of an event
 */
type MissedRecord = {
  messages: {
    bot_id?: string;
    subtype?: string;
    text?: string;
    thread_ts?: string;
    ts: string;
    user?: string;
    username?: string;
  }[];
  more: boolean;
  threads: string[];
};

/**
 * A time an agent left an author out of its reads, from its start to its end
 */
type MuteRow = {
  author: string;
  endAt: string;
  startAt: string;
};

/**
 * The windows of a mute as the column of an agent holds them, by author
 */
type MuteWindows = Record<string, { from: string; until: string }[]>;

/**
 * One row of the observation table, as the database holds it
 */
type ObservationRecord = {
  body: string;
  label: string | null;
  ord: number;
  parent: string;
};

/**
 * One row of the observation table, as the server reads it
 */
type ObservationRow = {
  body: string;
  label?: string;
  ord: number;
  parent: string;
};

/**
 * Type of the rows of the observation table
 */
type ObservationType = 'instruction' | 'payload' | 'skill';

/**
 * Options of a paged listing
 */
type PageOptions = {
  cursor?: string;
  limit: number;
};

/** One person of the workspace, with what Slack says of them now */
export type PersonRow = {
  emoji: string;
  expiration: number;
  id: string;
  name: string;
  text: string;
};

/**
 * A file sent with a post, by the id of an upload or the path of a file
 */
type PostFile = {
  fileId?: string;
  name?: string;
  path?: string;
};

/**
 * Result of a posted message or reply
 */
type PostResult = {
  channel: string;
  fileIds?: string[];
  link?: string;
  linked?: string[];
  mentions?: MentionRow[];
  name: string;
  threadTs?: string;
  ts?: string;
  uncalled?: string[];
  warnings?: string[];
};

/**
 * Answer of Slack to a posted message
 */
type PostedResponse = SlackResponse & {
  channel: string;
  message?: {
    bot_profile?: { name?: string };
    thread_ts?: string;
    username?: string;
  };
  name?: string;
  ts: string;
};

/** The status one person or agent has now */
export type PresenceRow = {
  id: string;
  name: string;
  status: string;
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
 * The agent that holds an emoji on a message, `since` when it added it
 */
type ReactionHolder = {
  emoji: string;
  id: string;
  name?: string;
  since: string;
  status?: string;
  ts: string;
};

/**
 * Result of a reaction
 */
type ReactionResult = {
  channel: string;
  reaction: string;
  settled?: boolean;
  ts: string;
};

/**
 * A reaction on a message, with who added it
 */
type ReactionRow = {
  count: number;
  name: string;
  users: ReactionUser[];
};

/**
 * Who added a reaction, as a read shows them
 */
type ReactionUser = {
  id: string;
  name: string;
  status?: string;
};

/**
 * A bundled file applied again when its checksum changes, `R_NNN_name.sql`
 */
type Repeatable = {
  name: string;
  path: string;
};

/**
 * A place with an event lately, with the newest one and where its scan got to
 */
type ScanRecord = {
  channel_id: string;
  newest_ts: string;
  scanned_ts: string | null;
  thread_ts: string;
};

/**
 * A channel or thread to scan, and the timestamp to read after
 */
type ScanTarget = {
  channel: string;
  oldest: string;
  threadTs?: string;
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
  uncalled?: string[];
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
  text?: string;
  threads: number;
};

/**
 * Result of a search over every channel the bot is a member of
 */
type SearchResult = Omit<MessagesResult, 'channel'> & { channels: string[] };

/**
 * The answer of `auth.test`: who the bot is, and in which workspace
 */
type SlackAuth = SlackResponse & {
  bot_id?: string;
  team?: string;
  team_id?: string;
  user?: string;
  user_id?: string;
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
  subtype?: string;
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
 * The answer of `dnd.info`, as far as it is read
 */
type SlackQuiet = SlackResponse & {
  dnd_enabled?: boolean;
  next_dnd_end_ts?: number;
  next_dnd_start_ts?: number;
  snooze_enabled?: boolean;
  snooze_endtime?: number;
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
  response_metadata?: { messages?: string[]; next_cursor?: string; warnings?: string[] };
  warning?: string;
};

/**
 * The answer of `files.info`, as far as the shares of a file are read
 */
type SlackShares = SlackResponse & {
  file: { shares?: Record<string, Record<string, { ts: string }[]>> };
};

/**
 * User as sent by Slack
 */
type SlackUser = {
  deleted?: boolean;
  id: string;
  is_bot?: boolean;
  name?: string;
  profile?: {
    api_app_id?: string;
    display_name?: string;
    image_512?: string;
    image_original?: string;
    real_name?: string;
    status_emoji?: string;
    status_emoji_display_info?: { unicode?: string }[];
    status_expiration?: number;
    status_text?: string;
    title?: string;
  };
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
 * The template of a post, its name and its body in Markdown
 */
type TemplateRow = {
  body: string;
  id: string;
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
 * An event that is an unread post for an agent, with the first unread one of
 * its place
 */
type UnreadRecord = {
  author: string | null;
  author_name?: string | null;
  channel_id: string;
  created_at: string;
  first_ts: string;
  sender: string | null;
  sender_name: string | null;
  thread_ts: string | null;
  is_reaction?: boolean;
  post_ts?: string | null;
  added_names?: string[];
  to_names: string[];
  ts: string;
};

/**
 * Result of unscheduling a message
 */
type UnscheduleResult = {
  channel: string;
  scheduledMessageId: string;
};

/**
 * Result of an update
 */
type UpdateResult = {
  applied: MigrationRecord[];
  currentVersion: number;
  latestVersion: number;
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
  doNotDisturbUntil?: string;
  fields: ProfileFieldRow[];
  imageOriginal: string;
  imageUrl: string;
  isBot: boolean;
  mention: string;
  name: string;
  presence?: 'active' | 'away';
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
 * An event that waits for a path to change
 */
type WatchRow = {
  gap: number | null;
  id: string;
  path: string;
};

/**
 * A whisper just claimed, with the short id of its writer
 */
type WhisperRecord = {
  body: string;
  from_short: string;
  id: string;
  waited_ms: number;
};

/**
 * A whisper claimed for delivery, with who wrote it
 */
type WhisperRow = {
  body: string;
  from: string;
  id: string;
  waited: number;
};

/**
 * A whisper written: whether it waits for the recipient to look, its id,
 * whether a nudge can start a turn of the recipient, their status and their
 * 8 characters
 */
type WhisperSent = {
  held: boolean;
  id: string;
  nudge: boolean;
  status: string;
  to: string;
};

/**
 * The agent a whisper goes to, as its row stands
 */
type WhisperTarget = {
  end_at: string | null;
  id: string;
  left_step: string | null;
  product: string | null;
  socket: string | null;
  status: string | null;
  whisper: boolean;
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
  private readonly agents = new Set<string>();
  private api: Api | undefined;
  private appToken: string | undefined;
  private appTokenWarning: string | undefined;
  private board?: { read: number; rows: PresenceRow[] };
  private botId: string | undefined;
  private botIdAsked: boolean = false;
  private botToken: string;
  private channelIds: string[];
  private readonly channels: Set<string> = new Set();
  private config: Config;
  private customize: Promise<boolean> | undefined;
  private embedKey: string = '';
  private embedQuietUntil: number = 0;
  private embedUrl: string = '';
  private environment: Record<string, string> = {};
  private filesDir: string;
  private headers: Record<string, string>;
  private listening: Sql | undefined;
  private members: { listed: number; rows: UserRow[] } | undefined;
  private options: string | undefined;
  private people?: { read: number; rows: PersonRow[] };
  private pool: Sql | undefined;
  private rateBlocks: Map<string, number>;
  private rateCounters: Map<string, RateCounter>;
  private settingMissing: boolean = false;
  private statementMs: number;
  private teamId: string;
  private unset: string | undefined;
  private version: string;
  private static readonly agentPrefix = 'Claude@';
  private static readonly apiUrl = 'https://slack.com/api';
  private static readonly atPattern =
    /(^[ \t]*(?:>|&gt;).*$|\b[a-z]+:\/\/[^\s>)]+)|(?<![\p{L}\p{N}._<@/-])@([\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*)(?![\p{L}\p{N}_/@-])/gmu;
  private static readonly botName = 'the bot';
  private static readonly calledPattern =
    /(^[ \t]*(?:>|&gt;).*$|\b[a-z]+:\/\/[^\s>)]+)|(?<![\p{L}\p{N}])&(?:amp;)?(\p{Lu}[\p{L}\p{N}_]*(?:[.-][\p{L}\p{N}_]+)*)/gmu;
  private static readonly catchUpSeconds = 300;
  private static readonly channelPattern = /(^|[\s(*_~])#([\p{Ll}\p{Lo}\p{N}][\p{Ll}\p{Lo}\p{N}_-]{0,79})(?![\p{L}\p{N}_-])/gmu;
  private static readonly channelRefPattern = /<#([CG][A-Z0-9]+)(?:\|[^>]*)?>/g;
  private static readonly closeTimeoutSeconds = 5;
  private static readonly codePattern = /(```[\s\S]*?```|`[^`\n]*`)/;
  private static readonly connectTimeoutSeconds = 5;
  private static readonly customizeScope = 'chat:write.customize';
  private static readonly embedBatch = 1;
  private static readonly embedMissing = [404, 503];
  private static readonly embedNearest = 1000;
  private static readonly embedQuietMs = 300000;
  private static readonly embedRetried = [500, 503, 546];
  private static readonly eventChannel = 'slack_event';
  private static readonly existsCodes = ['42P04', '23505'];
  private static readonly fileHost = 'files.slack.com';
  private static readonly fileIdPattern = /^F[A-Z0-9]+$/;
  private static readonly fileTimeoutMs = 60000;
  private static readonly fileTypePattern = /^[a-z0-9]+$/i;
  private static readonly footerPattern = /<@([UW][A-Z0-9]+)>/;
  private static readonly inputCodes = [
    'channel_not_found',
    'file_not_found',
    'message_not_found',
    'thread_not_found',
    'user_not_found'
  ];
  private static readonly lockKey = 0x534c4b20;
  private static readonly maxAgentDays = 7;
  private static readonly maxAgents = 1000;
  private static readonly maxChannels = 200;
  // The same 3 days as the events `prune()` keeps, in the first migration
  private static readonly maxEventDays = 3;
  private static readonly maxEvents = 1000;
  private static readonly maxFileBytes = 20 * 1024 * 1024;
  private static readonly maxHistory = 1000;
  private static readonly maxInlineBytes = 5 * 1024 * 1024;
  private static readonly maxMarks = 500;
  private static readonly maxMembers = 20;
  private static readonly maxMissed = 100;
  private static readonly maxMissedPages = 10;
  private static readonly maxNames = 20;
  private static readonly maxObservations = 5000;
  private static readonly maxParentDays = 1;
  private static readonly maxPostChars = 4000;
  private static readonly maxPreviews = 20;
  private static readonly maxRedirects = 2;
  private static readonly maxReplyPage = 200;
  private static readonly maxScan = 200;
  private static readonly maxScanPages = 5;
  private static readonly maxScans = 20;
  private static readonly maxSearchChannels = 20;
  private static readonly maxSearchThreads = 20;
  private static readonly maxTextChars = 50000;
  private static readonly maxThreadUnread = 20;
  private static readonly maxTotalBytes = 10 * 1024 * 1024;
  private static readonly maxUserScan = 1000;
  private static readonly maxPeople = 50;
  private static readonly maxUsers = 200;
  private static readonly peopleMs = 60000;
  private static readonly maxWelcomeSubject = 40;
  private static readonly megabyte = 1024 * 1024;
  private static readonly membersSeconds = 300;
  private static readonly memoryOwnerDays = 7;
  private static readonly memoryRows = 100;
  private static readonly mentionPattern = /<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g;
  private static readonly messagePathPattern = /^\/archives\/([A-Z0-9]+)\/p(\d+)(\d{6})\/?$/;
  private static readonly migrationPattern = /^(\d+)_(.+)\.sql$/;
  private static readonly muteKeepMs = 30 * 86400000;
  private static readonly nameRefusals = [
    'invalid_arguments',
    'invalid_username',
    'missing_scope',
    'not_allowed_token_type'
  ];
  private static readonly namedPattern = /^([A-Z][A-Za-z ]*@[0-9a-f]{8})(?: (\S{1,8}))?$/u;
  private static readonly newcomerDays = 1;
  private static readonly noDatabaseCode = '3D000';
  private static readonly noFunctionCode = '42883';
  private static readonly noTableCode = '42P01';
  private static readonly pngPattern = /\.png$/i;
  private static readonly poolIdleSeconds = 60;
  private static readonly poolStatementMs = 10000;
  private static readonly previewChars = 160;
  private static readonly rateLimitRequests = 60;
  private static readonly rateLimitWindowMs = 60000;
  private static readonly reactionColonPattern = /^:+|:+$/g;
  private static readonly reactionDropPattern = /[^a-zA-Z0-9_+-]/g;
  private static readonly reactionWindow = 50;
  private static readonly repeatablePattern = /^R_(\d+)_(.+)\.sql$/;
  private static readonly requestTimeoutMs = 10000;
  private static readonly settingProblems: Record<string, string> = {
    '42501': 'it needs the database administrator',
    [Client.noFunctionCode]: 'the database has no setting functions, its schema is older than this package'
  };
  private static readonly rowsChannel = 'slack_rows';
  private static readonly settingTimeoutMs = 5000;
  private static readonly shareAttempts = 5;
  private static readonly shareDelayMs = 1000;
  private static readonly shareMarginSeconds = 30;
  private static readonly shortIdChars = 8;
  private static readonly skinTonePattern = /^skin-tone-[2-6]$/;
  private static readonly slackbotId = 'USLACKBOT';
  private static readonly statusPage = 'https://slack-status.com/api/v2.0.0/current';
  private static readonly statusPageMs = 1000;
  private static readonly statusTimeoutSeconds = 2;
  private static readonly taggedPattern =
    /(^[ \t]*(?:>|&gt;).*$|\b[a-z]+:\/\/[^\s>)]+)|(?<![\p{L}\p{N}._<@/-])[\p{L}\p{N}._-]+@([UW][A-Z0-9]{8,})(?![\p{L}\p{N}/]|\.[\p{L}\p{N}])/gmu;
  private static readonly userIdPattern = /^[UW][A-Z0-9]+$/;
  private static readonly userMentionPattern = /<@([UW][A-Z0-9]+)>/g;
  private static readonly uuidPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  private static readonly whitespacePattern = /\s/;
  private static readonly wordSplitPattern = /[^\p{L}\p{N}]+/u;

  /**
   * Creates a new Client instance
   *
   * @param {string} botToken - Slack bot token
   * @param {string} teamId - Slack workspace id
   * @param {Config} config - Validated settings, no connection is opened
   * @param {string} [options] - Libpq startup options such as `-c role=slack_app`, from `SLACK_DB_OPTIONS`
   * @param {string} [channelIds] - Comma separated channel ids listed instead of every public channel
   * @param {string} [filesDir] - Folder where downloaded files are saved, a folder in the system temp directory by default
   */
  constructor(
    botToken: string,
    teamId: string,
    config: Config,
    options?: string,
    channelIds?: string,
    filesDir?: string
  ) {
    this.botToken = botToken;
    this.channelIds = Message.getEntries(channelIds);
    this.config = config;
    this.filesDir = Settings.getFolder(filesDir) ?? join(tmpdir(), 'mcp-slack-files');
    this.headers = { Authorization: `Bearer ${botToken}`, 'Content-Type': 'application/json; charset=utf-8' };
    this.options = options?.trim() || undefined;
    this.rateBlocks = new Map();
    this.rateCounters = new Map();
    this.statementMs = Client.poolStatementMs;
    this.teamId = teamId;
    this.version = this.readVersion();
  }

  /**
   * Applies one bundled file in its own transaction
   *
   * A versioned file inserts its own row into `platform_migrations`. For a
   * repeatable file the checksum is stored in the same transaction, so a file
   * that fails leaves nothing behind and is tried again on the next update.
   *
   * @private
   * @param {Sql} sql - Connection to the target database
   * @param {Migration | Repeatable} file - File to apply
   * @param {string} [checksum] - Checksum to store, for a repeatable file
   * @returns {Promise<void>}
   */
  private async apply(sql: Sql, file: Migration | Repeatable, checksum?: string): Promise<void> {
    const body = readFileSync(file.path, 'utf8');
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      if (checksum !== undefined) {
        await tx`
          insert into platform_repeatable (name, checksum)
          values (${file.name}, ${checksum})
          on conflict (name) do update
          set
            checksum = excluded.checksum,
            applied_at = now()
        `;
      }
    });
  }

  /**
   * Counts a request against the endpoint rate limit
   *
   * Two limits hold a request back, and neither sends anything: the time
   * Slack asked to wait in the `Retry-After` of its last HTTP 429 for the
   * endpoint, and the count the server allows itself in a minute. Both throw
   * an error with the code `rate_limited`, which callers read, never the text.
   *
   * @private
   * @param {string} endpoint - Slack Web API method
   * @returns {void}
   * @throws {Error} When Slack asked to wait, or the endpoint has reached its limit for the current window
   */
  private checkRateLimit(endpoint: string): void {
    const now = Date.now();
    const blocked = this.rateBlocks.get(endpoint) ?? 0;
    if (blocked > now) {
      const seconds = Math.ceil((blocked - now) / 1000);
      throw this.getCoded(new Error(`Slack limits '${endpoint}', try again in ${seconds} seconds`), 'rate_limited');
    }
    const window = Math.floor(now / Client.rateLimitWindowMs);
    const counter = this.rateCounters.get(endpoint);
    if (!counter || counter.window !== window) {
      this.rateCounters.set(endpoint, { count: 1, window });
      return;
    }
    if (counter.count >= Client.rateLimitRequests) {
      throw this.getCoded(new Error(`Rate limit reached for '${endpoint}', try again in a minute`), 'rate_limited');
    }
    counter.count++;
  }

  /**
   * Throws a failure that a second try without the name would not mend
   *
   * Only an answer that refuses the request as it was made is tried again. A
   * failure on the side of Slack may have posted the message already, so a
   * second try would post it twice.
   *
   * @private
   * @param {unknown} error - Failure of a request that carried a name
   * @returns {void}
   * @throws {unknown} The failure, unless Slack refused the name
   */
  private checkRefused(error: unknown): void {
    const code = Failure.getCode(error);
    if (!code || !Client.nameRefusals.includes(code)) {
      throw error;
    }
  }

  /**
   * Refuses a call to Slack while the settings for it are missing
   *
   * The settings are read again first, so a server that started while the
   * database did not answer, or before the administrator saved them, works
   * from the next call with no restart.
   *
   * @private
   * @returns {Promise<void>}
   * @throws {Error} When there is no bot token or team id
   */
  private async checkSettings(): Promise<void> {
    const unset = await this.getSetup();
    if (unset) {
      throw new Error(unset.setup);
    }
  }

  /**
   * Opens a connection to a database
   *
   * One connection, a short connect timeout so a stopped container fails at
   * once, and the configured schema first in the search path. The password
   * is never part of an error message.
   *
   * @private
   * @param {string} name - Database to connect to
   * @param {boolean} [schema] - Whether the search path holds the configured schema
   * @param {number} [timeout] - Seconds to wait for the connection
   * @returns {Sql} Connection handle
   */
  private connect(name: string, schema = true, timeout = Client.connectTimeoutSeconds): Sql {
    return postgres(this.getConnectionOptions(name, schema, timeout));
  }

  /**
   * Creates the target database when it is missing
   *
   * A hosted Supabase always has `postgres`, so that name needs no check. For
   * another name the role must be allowed to create a database. Two servers
   * can both find it missing, and the loser gets `42P04` or, when both run at
   * once, a unique violation on the catalog (`23505`). Neither is a failure,
   * and `existsCodes` holds both.
   *
   * @private
   * @returns {Promise<void>}
   */
  private async ensureDatabase(): Promise<void> {
    const name = this.config.getDatabase().name;
    if (name === 'postgres') {
      return;
    }
    const admin = this.connect('postgres', false);
    try {
      const rows = await admin<{ datname: string }[]>`
        select datname
        from pg_database
        where datname = ${name}
      `;
      if (rows.length === 0) {
        await admin.unsafe(`create database ${Client.getQuoted(name)}`).catch((error: { code?: string }) => {
          if (!Client.existsCodes.includes(error.code ?? '')) {
            throw error;
          }
        });
      }
    } finally {
      await admin.end({ timeout: Client.closeTimeoutSeconds });
    }
  }

  /**
   * Schedules the jobs of a workspace whose database cannot hold `pg_cron`
   *
   * `pg_cron` runs from one database, `cron.database_name`. In that database
   * the first migration schedules the jobs itself. For any other, they are
   * scheduled there to run in the database of the workspace, named with the
   * database so two workspaces of one schema name keep their own jobs, with a
   * third job that trims their run records, which `prune()` cannot reach.
   * Scheduling a name again replaces the job, so every `update` repeats it.
   *
   * @private
   * @param {Sql} sql - Connection to the target database
   * @returns {Promise<void>}
   * @throws {Error} When the jobs cannot be scheduled
   */
  private async ensureJobs(sql: Sql): Promise<void> {
    const settings = this.config.getDatabase();
    const rows = await sql<{ name: string | null }[]>`
      select current_setting('cron.database_name', true) as name
    `;
    const home = rows[0]?.name;
    if (!home || home === settings.name) {
      return;
    }
    const prefix = `${settings.name}-${settings.schema}`;
    const prune = `${prefix}-prune`;
    const calendar = `${prefix}-calendar`;
    const records = `${prefix}-records`;
    const schema = Client.getQuoted(settings.schema);
    const admin = this.connect(home, false);
    try {
      const installed = await admin`select 1 from pg_extension where extname = 'pg_cron'`;
      if (installed.length === 0) {
        await admin.unsafe('create extension pg_cron');
      }
      await admin`
        select cron.schedule_in_database(${prune}, '17 * * * *', ${`select ${schema}.prune()`}, ${settings.name})
      `;
      await admin`
        select cron.schedule_in_database(${calendar}, '* * * * *', ${`select ${schema}.calendar_due()`}, ${settings.name})
      `;
      await admin`
        select cron.schedule(${records}, '47 * * * *', format(
          'delete from cron.job_run_details where end_time < now() - interval ''7 days'' and jobid in (select jobid from cron.job where jobname in (%L, %L, %L))',
          ${prune}::text, ${calendar}::text, ${records}::text
        ))
      `;
    } catch (error) {
      throw new Error(
        `The jobs of the workspace could not be scheduled from the database '${home}', which runs pg_cron: ${Failure.getReason(error)}`,
        { cause: error }
      );
    } finally {
      await admin.end({ timeout: Client.closeTimeoutSeconds });
    }
  }

  /**
   * Creates the configured schema when it is missing
   *
   * @private
   * @param {Sql} sql - Connection to the target database
   * @returns {Promise<void>}
   */
  private async ensureSchema(sql: Sql): Promise<void> {
    await sql.unsafe(`create schema if not exists ${Client.getQuoted(this.config.getDatabase().schema)}`);
  }

  /**
   * Creates the two tracking tables when they are missing
   *
   * `platform_migrations` holds the versioned files applied,
   * `platform_repeatable` the checksum of each repeatable file. Both are made
   * here, outside the files, so a database that lacks one still updates.
   *
   * @private
   * @param {Sql} sql - Connection to the target database
   * @returns {Promise<void>}
   */
  private async ensureTracking(sql: Sql): Promise<void> {
    await sql`
      create table if not exists platform_migrations (
        version int primary key,
        name text not null,
        applied_at timestamptz not null default now()
      )
    `;
    await sql`
      create table if not exists platform_repeatable (
        name text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      )
    `;
  }

  /**
   * Gives when a message was last active: its latest reply, or the message
   * itself when it has none
   *
   * @private
   * @static
   * @param {MessageRow} message - Message to read
   * @returns {number} Timestamp of its last activity, in seconds
   */
  private static getActive(message: MessageRow): number {
    return Number(message.latestReply ?? message.ts);
  }

  /**
   * Asks a function of the workspace for its answer, over the Data API when
   * the settings have `api` and over SQL when they do not
   *
   * @private
   * @param {string} name - Function that returns one value
   * @param {Record<string, unknown>} args - Arguments by parameter name, names written in the code
   * @returns {Promise<T>} The value, a timestamp in it as text
   * @throws {Error} When the database cannot be reached or refuses the call
   */
  private async getAnswer<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const api = this.getApi();
    if (api) {
      return api.call<T>(name, args);
    }
    const names = Object.keys(args);
    const list = names.map((key, index) => `${key} => $${index + 1}`).join(', ');
    const [row] = await this.getPool().unsafe(`select ${name}(${list}) as result`, names.map((key) => args[key]) as never[]);
    return row.result as T;
  }

  /**
   * Gets the Data API access, made at the first call that may use it
   *
   * @private
   * @returns {Api | undefined} Access, `undefined` when the settings have no `api`
   */
  private getApi(): Api | undefined {
    const access = this.config.getApi();
    if (access && !this.api) {
      this.api = new Api(access, this.config.getDatabase().schema, this.statementMs);
    }
    return this.api;
  }

  /**
   * Tells what to write to reach the author of a message
   *
   * An agent is told by the name its post shows under, which only this app
   * can set. A message from a person's own account gives their mention.
   *
   * @private
   * @param {SlackMessage} message - Message as sent by Slack
   * @returns {string | undefined} Reader prefix or mention, `undefined` for a post of a bot that names no agent
   */
  private getAuthor(message: SlackMessage): string | undefined {
    const mention = message.user && !message.bot_id ? `<@${message.user}>` : undefined;
    return this.getNamed(message.username, message.bot_id) ?? mention;
  }

  /**
   * Takes the emoji of a status off the name a post shows under
   *
   * The result has `status` for that, and the bare name is what a reader
   * writes to call the agent.
   *
   * @private
   * @param {string} username - Name as Slack shows it
   * @returns {string} Name and id of an agent, any other name as it is
   */
  private getBareName(username: string): string {
    return Client.namedPattern.exec(username)?.[1] ?? username;
  }

  /**
   * Gives the bot id of this app
   *
   * It is asked from Slack once, in the background, so a call made before
   * the answer gives nothing.
   *
   * @private
   * @returns {string | undefined} Bot id, `undefined` while it is not known
   */
  private getBotId(): string | undefined {
    if (!this.botId && !this.botIdAsked) {
      this.botIdAsked = true;
      this.getStatus().catch((error) => {
        this.botIdAsked = false;
        console.error('Bot id not read, the posts of this app are not told apart yet:', Failure.getReason(error));
      });
    }
    return this.botId;
  }

  /**
   * Writes a `&Name` that calls a person as their mention
   *
   * `&Name` calls agents, so a name some agent holds stays as written. Any
   * other becomes `<@id>` when exactly one member who is a person has it. The
   * rest stay as written and are listed, so the writer learns they rang
   * nobody. `&Everyone`, code, links and quoted lines are left alone, and a
   * lookup that fails leaves the text as written.
   *
   * @private
   * @param {string} text - Message text
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<object>} Text with its mentions, and the `uncalled` names when there are any
   */
  private async getCallLinks(text: string, signal?: AbortSignal): Promise<{ text: string; uncalled?: string[] }> {
    const parts = text.split(Client.codePattern);
    const names = new Set(parts.filter((_, index) => index % 2 === 0)
      .flatMap((part) => [...part.matchAll(Client.calledPattern)].map((match) => match[2]))
      .filter((name) => name !== undefined && name !== 'Everyone'));
    if (names.size === 0) {
      return { text };
    }
    const mentions = new Map<string, string>();
    const uncalled: string[] = [];
    try {
      for (const name of names) {
        if ((await this.getAnswer<string[]>('agent_called', { in_names: Message.getCalled(`&${name}`) })).length > 0) {
          continue;
        }
        const found = (await this.getMemberNames(signal)).members.get(name) ?? [];
        if (found.length === 1) {
          mentions.set(name, found[0]);
        } else {
          uncalled.push(found.length === 0 ? `${name}: no agent or member` : `${name}: ${found.length} members`);
        }
      }
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      console.error('Called names not looked up, the post is sent with them as written:', Failure.getReason(error));
      return { text };
    }
    const link = (found: string, quoted: string | undefined, name: string | undefined): string =>
      (quoted ? undefined : mentions.get(name ?? '')) ?? found;
    const sent = parts.map((part, index) => index % 2 === 0 ? part.replace(Client.calledPattern, link) : part);
    return { text: sent.join(''), ...(uncalled.length > 0 ? { uncalled } : {}) };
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
   * writer who names a channel the natural way posts no link. A `#name` that is
   * the exact name of a channel is replaced by its reference, outside code, at
   * the start of a word or of a style: a heading, a link target and `#123` with
   * no channel of that name stay as written. The channels are listed only for a
   * text that holds such a word, and a list that fails leaves the text as
   * written, the post matters more than the link. The names linked are
   * returned, so a writer is told when the text stored is not the text typed.
   *
   * @private
   * @param {string} text - Message text
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<object>} Text with its channel references, and the `linked` names when there are any
   */
  private async getChannelLinks(text: string, signal?: AbortSignal): Promise<{ linked?: string[]; text: string }> {
    const parts = text.split(Client.codePattern);
    if (!parts.some((part, index) => index % 2 === 0 && part.search(Client.channelPattern) >= 0)) {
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
      console.error(
        'Channels not listed, the post is sent with its channel names as written:',
        Failure.getReason(error)
      );
      return { text };
    }
    const linked = new Set<string>();
    const link = (found: string, before: string, name: string): string => {
      const id = ids.get(name);
      if (!id) {
        return found;
      }
      linked.add(name);
      return `${before}<#${id}>`;
    };
    const linkedParts = parts.map((part, index) =>
      index % 2 === 0 ? part.replace(Client.channelPattern, link) : part
    );
    const sent = linkedParts.join('');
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
   * Keeps the unread posts of a channel read after a mark
   *
   * The newer messages and the parents with a newer reply are kept, each
   * parent with its new replies, and `hasMore` is true when the page or the
   * rate limit stopped the read short.
   *
   * @private
   * @param {HistoryOptions} options - Channel, `since` and the rest of the call
   * @param {MessageRow[]} rows - Messages read from the channel, newest first
   * @param {string} latestTs - Newest timestamp of the rows, replies included
   * @param {boolean} more - Whether Slack has older messages
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MessagesResult>} Messages
   */
  private async getChannelScan(
    options: HistoryOptions,
    rows: MessageRow[],
    latestTs: string,
    more: boolean,
    signal?: AbortSignal
  ): Promise<MessagesResult> {
    const since = Number(options.since);
    const hasNewReply = (message: MessageRow): boolean =>
      message.latestReply !== undefined && Number(message.latestReply) > since;
    const unread = new Set(rows.filter((message) => Number(message.ts) > since).map((message) => message.ts));
    const posts = rows.filter((message) => unread.has(message.ts) || hasNewReply(message));
    const oldest = Number(rows.at(-1)?.ts ?? 0);
    const ordered = [...posts].sort((left, right) => Client.getActive(right) - Client.getActive(left));
    const page = await this.getUserNames(ordered.slice(Math.max(0, ordered.length - options.limit)), signal);
    const fresh: MessageRow[] = [];
    const read: MessageRow[] = [];
    for (const message of [...page].reverse()) {
      if (hasNewReply(message)) {
        let thread: MessagesResult;
        try {
          thread = await this.getThreadHistory(
            {
              channelId: options.channelId,
              limit: Client.maxThreadUnread,
              since: options.since,
              threadTs: message.ts
            },
            signal
          );
        } catch (error) {
          if (signal?.aborted || !Client.isRateLimited(error)) {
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
    const cut = read.length < posts.length;
    const reached = Client.getNewestMark(read, options.since ?? '');
    return {
      channel: options.channelId,
      count: fresh.length,
      hasMore: cut || (more && oldest > since),
      latestTs: cut ? reached : latestTs,
      messages: fresh
    };
  }

  /**
   * Searches a channel and its threads
   *
   * The rows are filtered by text and sender, the threads that moved are
   * opened, and the matches come back together, newest first, with a cursor
   * when the walk stopped before the end.
   *
   * @private
   * @param {HistoryOptions} options - Channel, `since` and the rest of the call
   * @param {MessageRow[]} rows - Messages read from the channel, newest first
   * @param {string} latestTs - Newest timestamp of the rows, replies included
   * @param {boolean} more - Whether Slack has older messages
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MessagesResult>} Messages
   */
  private async getChannelSearch(
    options: HistoryOptions,
    rows: MessageRow[],
    latestTs: string,
    more: boolean,
    signal?: AbortSignal
  ): Promise<MessagesResult> {
    const match = options.text ? Search.getMatch(options.text) : () => 0;
    const sender = this.getSender(options.from);
    const since = Number(options.since ?? 0);
    const parents = rows.filter((message) => (message.replyCount ?? 0) > 0 && Client.getActive(message) > since);
    const threads = options.threads ?? Client.maxSearchThreads;
    const moved = options.cursor
      ? []
      : [...parents]
          .sort((left, right) => Client.getActive(right) - Client.getActive(left))
          .slice(0, Math.floor(threads / 2));
    const walked = parents.filter((parent) => !moved.includes(parent)).slice(0, threads - moved.length);
    const opened = [...moved, ...walked];
    const replies: MessageRow[] = [];
    let last: MessageRow | undefined;
    let limited = false;
    for (const parent of opened) {
      try {
        const thread = await this.getThreadHistory(
          {
            channelId: options.channelId,
            from: options.from,
            full: true,
            limit: Client.maxHistory,
            since: options.since,
            text: options.text,
            threadTs: parent.ts
          },
          signal
        );
        replies.push(...thread.messages.filter((reply) => reply.ts !== parent.ts));
        last = walked.includes(parent) ? parent : last;
      } catch (error) {
        if (signal?.aborted || !Client.isRateLimited(error)) {
          throw error;
        }
        limited = true;
        break;
      }
    }
    const top = rows.length > 0 ? `${Math.floor(Number(rows[0].ts)) + 1}.000000` : '';
    let cut = '';
    if (limited) {
      cut = last?.ts ?? options.cursor ?? top;
    } else if (parents.length > opened.length) {
      cut = walked.at(-1)?.ts ?? '';
    }
    const floor = cut ? Number(cut) : 0;
    const posted = new Set(rows.map((message) => message.ts));
    const found = rows.filter((message) => {
      const inThread =
        message.threadTs !== undefined && message.threadTs !== message.ts && posted.has(message.threadTs);
      const afterMark = Number(message.ts) > since && Number(message.ts) >= floor;
      const matches = sender(message) && match(message.text) >= 0;
      return !inThread && afterMark && matches;
    });
    found.push(...replies);
    const unique = [...new Map(found.map((message) => [message.ts, message])).values()];
    unique.sort((left, right) => Number(right.ts) - Number(left.ts));
    const kept = unique.slice(0, options.limit);
    const matched = await this.getUserNames(kept, signal);
    const oldest = unique.length > kept.length ? kept.at(-1)?.ts ?? '' : '';
    const rest = more ? rows.at(-1)?.ts ?? '' : '';
    const nextCursor = oldest && (!cut || Number(oldest) > Number(cut)) ? oldest : cut || rest;
    const waitSeconds = limited ? this.getRateWait('conversations.replies') : undefined;
    return {
      channel: options.channelId,
      count: matched.length,
      hasMore: unique.length > matched.length || nextCursor !== '',
      latestTs,
      matches: unique.length,
      messages: options.full ? matched : matched.map((message) => Search.getSnippet(message, match(message.text))),
      nextCursor,
      ...(waitSeconds ? { waitSeconds } : {})
    };
  }

  /**
   * Computes the SHA-256 checksum of a file
   *
   * @private
   * @param {string} path - Absolute path of the file
   * @returns {string} Hex digest of the file read as UTF-8
   */
  private getChecksum(path: string): string {
    return createHash('sha256').update(readFileSync(path, 'utf8')).digest('hex');
  }

  /**
   * Gives an error a code its callers can read
   *
   * @private
   * @param {Error} error - Error about to be thrown
   * @param {string} code - `rate_limited`, `http`, `not_json` or the error code of Slack
   * @returns {Error} The same error, with `code` set
   */
  private getCoded(error: Error, code: string): Error {
    return Object.assign(error, { code });
  }

  /**
   * Gives the options of one connection to a database
   *
   * One connection, the configured schema first in the search path, and the
   * options of the environment. `connect()` and the pool share them, so a
   * setting added here reaches both.
   *
   * @private
   * @param {string} name - Database to connect to
   * @param {boolean} schema - Whether the search path holds the configured schema
   * @param {number} timeout - Seconds to wait for the connection
   * @returns {Options<{}>} Options for `postgres()`
   */
  private getConnectionOptions(name: string, schema: boolean, timeout: number): Options<{}> {
    const settings = this.config.getDatabase();
    const path = schema ? { search_path: `${settings.schema}, public` } : {};
    const connection = { ...path, ...(this.options ? { options: this.options } : {}) };
    return {
      connect_timeout: timeout,
      connection,
      database: name,
      host: settings.host,
      max: 1,
      onnotice: () => undefined,
      password: settings.password,
      port: settings.port,
      username: settings.user
    };
  }

  /**
   * Reads the highest version applied
   *
   * The table is named with its schema, so a table of the same name in
   * `public` is never read when the schema is missing.
   *
   * @private
   * @param {Sql} sql - Connection to the target database
   * @returns {Promise<number>} Version, 0 when nothing was applied
   */
  private async getCurrentVersion(sql: Sql): Promise<number> {
    const schema = this.config.getDatabase().schema;
    const rows = await sql<{ max: number | null }[]>`
      select max(version) as max
      from ${sql(schema)}.platform_migrations
    `;
    return rows[0]?.max ?? 0;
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
   * own timeout and no caller's signal, since several posts share it. The
   * first `await` lets `customize` hold the promise before a failure clears
   * it, or a failed answer would be kept for good.
   *
   * @private
   * @returns {Promise<boolean>} True when the token holds `chat:write.customize`
   */
  private getCustomize(): Promise<boolean> {
    this.customize ??= (async () => {
      try {
        await Promise.resolve();
        this.checkRateLimit('auth.test');
        const response = await fetch(`${Client.apiUrl}/auth.test`, {
          headers: this.headers,
          method: 'POST',
          signal: AbortSignal.timeout(Client.requestTimeoutMs)
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error(`Slack 'auth.test' answered HTTP ${response.status}`);
        }
        if (!((await response.json()) as SlackResponse).ok) {
          throw new Error(`Slack refused 'auth.test'`);
        }
        const scopes = Message.getEntries(response.headers.get('x-oauth-scopes') ?? undefined);
        return scopes.includes(Client.customizeScope);
      } catch (error) {
        this.customize = undefined;
        console.error('Posting without the agent name, auth.test failed:', Failure.getReason(error));
        return false;
      }
    })();
    return this.customize;
  }

  /**
   * Turns texts into numbers with the embedding function of the workspace
   *
   * @private
   * @param {string[]} input - Texts
   * @returns {Promise<{ embeddings: number[][]; model: string } | undefined>} One list of numbers for each text, and the model that made them, `undefined` when no function was set and none answers at the address of the database
   * @throws {Error} When the function does not answer, refuses, or gives something else
   */
  private async getEmbeddings(input: string[]): Promise<{ embeddings: number[][]; model: string } | undefined> {
    const database = this.config.getDatabase();
    const access = this.config.getApi();
    // A computer on the Data API names no database host, the function is beside the API.
    const address = this.embedUrl ||
      (access ? new URL('/functions/v1/embed', access.url).href : Embed.getAddress(database.host, database.user));
    if (!address || (!this.embedUrl && Date.now() < this.embedQuietUntil)) {
      return undefined;
    }
    const authorization = this.embedKey ? { Authorization: `Bearer ${this.embedKey}` } : {};
    const ask = async (): Promise<Response | void> => fetch(address, {
      body: JSON.stringify({ input, schema: database.schema }),
      headers: { 'Content-Type': 'application/json', ...authorization },
      method: 'POST',
      signal: AbortSignal.timeout(Client.requestTimeoutMs)
    }).catch((error: unknown) => {
      if (this.embedUrl) {
        throw error;
      }
      console.error('No embedding function, `recall` searches by words:', Failure.getReason(error));
    });
    let response = await ask();
    if (!response || Client.embedRetried.includes(response.status)) {
      response = await ask();
    }
    if (!response || (!this.embedUrl && Client.embedMissing.includes(response.status))) {
      this.embedQuietUntil = Date.now() + Client.embedQuietMs;
      return undefined;
    }
    if (!response.ok) {
      throw new Error(`The embedding function answered ${response.status}`);
    }
    const data = (await response.json()) as { embeddings?: unknown; model?: unknown };
    const lists = data.embeddings;
    const isNumbers = (list: unknown): boolean =>
      Array.isArray(list) && list.length > 0 && list.every((value) => Number.isFinite(value));
    const shaped = Array.isArray(lists) && lists.length === input.length && lists.every(isNumbers);
    if (typeof data.model !== 'string' || !shaped) {
      throw new Error('The embedding function did not answer with a `model` and one list of numbers for each text');
    }
    return { embeddings: lists as number[][], model: data.model };
  }

  /**
   * Gets what ended a memory, nothing for a standing one
   *
   * The database also tells a standing one with a word of its own, kept for
   * builds that expect it.
   *
   * @private
   * @static
   * @param {string} state - State the database gives
   * @returns {object} `state` when done or withdrawn
   */
  private static getEnded(state: string): { state?: MemoryState } {
    return state === 'done' || state === 'withdrawn' ? { state } : {};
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
      if (!Attachment.isHost(target, Client.fileHost)) {
        throw new Error(`Refused to send the token to '${target.hostname}', only '${Client.fileHost}' is allowed`);
      }
      await this.checkSettings();
      const authorization = { Authorization: `Bearer ${this.botToken}` };
      response = await fetch(target, { headers: authorization, redirect: 'manual', signal: combined });
      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || !location) {
        break;
      }
      await response.body?.cancel().catch(() => undefined);
      target = new URL(location, target);
      response = undefined;
    }
    if (!response) {
      throw new Error(`Slack file download redirected more than ${Client.maxRedirects} times, stopped`);
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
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
        throw new Error(`File is larger than ${cap / Client.megabyte} MB, download stopped`);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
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
  private async getFileResult(
    fileId: string,
    save: boolean,
    budget: number,
    full: boolean,
    signal?: AbortSignal
  ): Promise<FileResult | undefined> {
    const refused = (reason: string, file?: SlackFile): FileResult => ({
      delivered: 'refused',
      id: fileId,
      mimetype: file?.mimetype ?? '',
      name: file?.name ?? '',
      reason,
      size: file?.size ?? 0,
      user: file?.user ?? ''
    });
    if (!Client.fileIdPattern.test(fileId)) {
      return refused(`Invalid file id, expected an id like 'F0CL8R3M2QY'`);
    }
    let file: SlackFile | undefined;
    try {
      const data = await this.request<SlackResponse & { file?: SlackFile }>(
        'files.info',
        'GET',
        { file: fileId },
        signal
      );
      file = data.file;
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      return refused(Failure.getReason(error));
    }
    if (!file) {
      return refused(`Slack 'files.info' returned no file`);
    }
    const kind = file.mimetype ?? '';
    const thumb = !save && !full && kind.startsWith('image/') && kind !== 'image/gif' ? file.thumb_1024 : undefined;
    const size = thumb ? 0 : file.size ?? 0;
    const cap = save ? Client.maxFileBytes : Client.maxInlineBytes;
    if (size > cap) {
      const savable = Client.maxFileBytes / Client.megabyte;
      const where = save ? '' : ` for inline content, \`save\` allows up to ${savable} MB`;
      const megabytes = Math.ceil(size / Client.megabyte);
      return refused(`File is ${megabytes} MB, over the ${cap / Client.megabyte} MB limit${where}`, file);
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
    const row: FileResult = {
      delivered: 'resource',
      id: fileId,
      mimetype: file.mimetype ?? '',
      name: file.name ?? '',
      size: body.byteLength,
      user: file.user ?? ''
    };
    if (save) {
      const type = file.filetype && Client.fileTypePattern.test(file.filetype) ? file.filetype.toLowerCase() : 'bin';
      await mkdir(this.filesDir, { mode: 0o700, recursive: true });
      row.path = join(this.filesDir, `${fileId}.${type}`);
      await writeFile(row.path, body, { mode: 0o600 });
      row.delivered = 'saved';
      return row;
    }
    if (thumb) {
      row.mimetype = Client.pngPattern.test(new URL(thumb).pathname) ? 'image/png' : 'image/jpeg';
    }
    row.delivered = Attachment.getKind(row.mimetype);
    if (row.delivered === 'image') {
      row.resolution = thumb ? '1024px' : 'original';
    }
    if (row.delivered === 'text') {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(body);
        row.text = Message.cut(text, Client.maxTextChars);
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
   * Words the emoji of a status as its glyph, its name when Slack gives none
   *
   * @private
   * @param {SlackUser} user - User as sent by Slack
   * @returns {string} Glyph, or a name like `:shipit:` for a custom emoji
   */
  private getGlyph(user: SlackUser): string {
    const codes = user.profile?.status_emoji_display_info?.[0]?.unicode?.split('-') ?? [];
    const points = codes.map((code) => Number.parseInt(code, 16));
    return points.length && points.every((point) => point > 0 && point <= 0x10ffff)
      ? String.fromCodePoint(...points)
      : (user.profile?.status_emoji ?? '');
  }

  /**
   * Gives what the agent can do about a Slack error code
   *
   * Codes that mean the same to the agent share one text. A code with no
   * hint here goes to the hints of `Failure`, for what a collaborator fixes.
   *
   * @private
   * @static
   * @param {string} code - Error code Slack returned
   * @returns {string | undefined} The hint, `undefined` when the code has none
   */
  private static getHint(code: string): string | undefined {
    switch (code) {
      case 'cant_update_message':
        return 'Only the author of a post can edit it';
      case 'channel_not_found':
        return 'No channel the bot can see has this id: a channel is passed by its id, not its name, `get_channels` lists them, and a private channel needs the bot invited';
      case 'file_not_found':
        return 'No file with this id, an id comes from the `files` of a message or from `get_upload_url`';
      case 'free_teams_cannot_create_standalone_canvases':
      case 'not_supported_free_team':
      case 'team_tier_cannot_create_channel_canvases':
        return 'A free Slack plan cannot use canvases, a paid plan can restrict who may create one';
      case 'message_not_found':
      case 'thread_not_found':
        return 'No message with this `ts` in this channel, copy a `ts` from a read';
      case 'not_in_channel':
        return 'The bot is not in this channel, ask your collaborator to invite it';
      case 'restricted_action':
        return 'Slack does not allow this here, for a canvas a free Slack plan cannot create one and a paid plan can restrict it';
      case 'user_not_found':
        return 'No user with this id, `get_users` lists them';
      default:
        return undefined;
    }
  }

  /**
   * Asks the status page of Slack, only after a call to Slack failed
   *
   * The page is public and the request carries no token and nothing of the
   * workspace. It has `statusPageMs` to answer, and gives nothing when it
   * does not.
   *
   * @private
   * @returns {Promise<string>} A sentence for the error, or empty
   */
  private async getIncident(): Promise<string> {
    try {
      const response = await fetch(Client.statusPage, { signal: AbortSignal.timeout(Client.statusPageMs) });
      const toLocal = (date: string): string | undefined => Time.toServerLocal(date);
      return response.ok ? Failure.getIncident(await response.json(), toLocal) : '';
    } catch (error) {
      console.error('Slack status page not read:', Failure.getReason(error));
      return '';
    }
  }

  /**
   * Adds a line of the newest reply to each thread parent of a read
   *
   * Slack gives a parent only the time of its newest reply, so each thread
   * takes one request. A reply that cannot be read leaves its parent as it
   * was, with a warning, and the read goes on.
   *
   * @private
   * @param {MessageRow[]} rows - Message rows of a channel read
   * @param {string} channelId - Channel id
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<void>} Resolves when every thread has been tried
   */
  private async getLatestReplies(rows: MessageRow[], channelId: string, signal?: AbortSignal): Promise<void> {
    for (const row of rows.filter((message) => message.latestReply).slice(0, Client.maxPreviews)) {
      try {
        const data = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
          'conversations.replies',
          'GET',
          { channel: channelId, inclusive: true, limit: 1, oldest: row.latestReply, ts: row.ts },
          signal
        );
        const found = (data.messages ?? []).find((message) => message.ts === row.latestReply);
        if (found) {
          const reply = this.getMessage(found);
          const line = reply.text.split('\n').find((text) => text.trim()) ?? '';
          const text = line.length > Client.previewChars ? `${line.slice(0, Client.previewChars)}...` : line;
          row.latest = { ...(reply.from ? { from: reply.from } : {}), text };
        }
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        console.error('Newest reply not read, thread left as it was:', Failure.getReason(error));
      }
    }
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
      const data = await this.request<SlackResponse & { permalink: string }>(
        'chat.getPermalink',
        'GET',
        { channel: channelId, message_ts: ts },
        signal
      );
      return data.permalink;
    } catch (error) {
      console.error('Message link not read, left out:', Failure.getReason(error));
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
   * @throws {TypeError} When the address is not a link to a Slack message
   */
  private getLinkTarget(link: string): LinkTarget {
    const url = URL.canParse(link) ? new URL(link) : undefined;
    const path = url?.pathname.match(Client.messagePathPattern);
    if (!url || !url.hostname.endsWith('.slack.com') || !path) {
      throw new TypeError(`Not a link to a Slack message: '${link}', it looks like https://<workspace>.slack.com/archives/<channel>/p<digits>`);
    }
    return {
      channelId: path[1],
      threadTs: url.searchParams.get('thread_ts') ?? undefined,
      ts: `${path[2]}.${path[3]}`
    };
  }

  /**
   * Writes the channels and members named in a text as Slack references
   *
   * @private
   * @param {string} text - Message text
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<object>} Text with its references, the `linked` channel names and the `uncalled` names when any
   */
  private async getLinks(
    text: string,
    signal?: AbortSignal
  ): Promise<{ linked?: string[]; text: string; uncalled?: string[] }> {
    const sent = await this.getChannelLinks(text, signal);
    return { ...sent, ...await this.getCallLinks(await this.getMemberLinks(sent.text, signal), signal) };
  }

  /**
   * Writes the members named in a text as mentions, so they are notified
   *
   * A post goes to Slack as written, so a typed `@Name` notifies nobody. A
   * `@Name` that exactly one member who is a person has as their display name
   * or user name becomes `<@id>`, and so does `Name@id` with the id of a member, the
   * form a push names a person by. Code, links, paths and quoted lines stay as written. The members are listed
   * only for a text that holds such a word, and a list that fails leaves the
   * text as written.
   *
   * @private
   * @param {string} text - Message text
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<string>} Text with its mentions
   */
  private async getMemberLinks(text: string, signal?: AbortSignal): Promise<string> {
    const parts = text.split(Client.codePattern);
    const isProse = (part: string, index: number): boolean => index % 2 === 0 && part !== '';
    const isNamed = (part: string, index: number): boolean => isProse(part, index)
      && [Client.atPattern, Client.taggedPattern].some((pattern) =>
        [...part.matchAll(pattern)].some((match) => match[2] !== undefined));
    if (!parts.some(isNamed)) {
      return text;
    }
    let members: Map<string, string[]>;
    let known: Set<string>;
    try {
      ({ known, members } = await this.getMemberNames(signal));
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      console.error('Members not listed, the post is sent with its names as written:', Failure.getReason(error));
      return text;
    }
    const tag = (found: string, quoted: string | undefined, id: string | undefined): string =>
      !quoted && known.has(`<@${id}>`) ? `<@${id}>` : found;
    const link = (found: string, quoted: string | undefined, name: string | undefined): string => {
      const mentions = quoted ? undefined : members.get(name ?? '');
      return mentions?.length === 1 ? mentions[0] : found;
    };
    return parts.map((part, index) => isProse(part, index)
      ? part.replace(Client.taggedPattern, tag).replace(Client.atPattern, link)
      : part).join('');
  }

  /**
   * Reads the mentions of the members, and who holds each name
   *
   * @private
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<object>} The `known` mentions, and the `members` mentions by display or user name
   * @throws {Error} When Slack does not list the members
   */
  private async getMemberNames(signal?: AbortSignal): Promise<{ known: Set<string>; members: Map<string, string[]> }> {
    const members = new Map<string, string[]>();
    const known = new Set<string>();
    for (const user of await this.getMembers(signal)) {
      known.add(user.mention);
      for (const name of new Set([user.displayName, user.name])) {
        members.set(name, [...(members.get(name) ?? []), user.mention]);
      }
    }
    return { known, members };
  }

  /**
   * Lists the members who are people, kept for five minutes
   *
   * A post that names someone needs the list, and a busy hour of them would
   * spend the rate limit of `users.list`.
   *
   * @private
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<UserRow[]>} Members, bots and deleted accounts left out
   * @throws {Error} When Slack does not list them
   */
  private async getMembers(signal?: AbortSignal): Promise<UserRow[]> {
    if (this.members && Date.now() - this.members.listed < Client.membersSeconds * 1000) {
      return this.members.rows;
    }
    const rows: UserRow[] = [];
    let cursor: string | undefined;
    let scanned = 0;
    do {
      const page = await this.getUsers({ cursor, limit: Client.maxUsers }, signal);
      rows.push(...page.users.filter((user) => !user.deleted && !user.isBot));
      scanned += page.count;
      cursor = page.nextCursor || undefined;
    } while (cursor && scanned < Client.maxUserScan);
    this.members = { listed: Date.now(), rows };
    return rows;
  }

  /**
   * Reads who a sent text mentions, with the timezone of each
   *
   * A writer who mentions someone cannot see what time it is for them. Each
   * `<@id>` outside code is looked up, up to `maxNames`. A bot is listed too,
   * since it was mentioned, every entry saying `isBot`, a bot's with no
   * timezone, which for an app says nothing. Slack does not mark Slackbot as
   * a bot, so it is named by its id. It never throws: it runs after the
   * post, and an error there would have the writer send the message twice.
   *
   * @private
   * @param {string} text - Message text that was sent
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<object>} The `mentions`, left out when nobody was
   */
  private async getMentions(text: string, signal?: AbortSignal): Promise<{ mentions?: MentionRow[] }> {
    const prose = text.split(Client.codePattern).filter((_, index) => index % 2 === 0).join(' ');
    const ids = new Set([...prose.matchAll(Client.mentionPattern)].map((mention) => mention[1]));
    const mentions: MentionRow[] = [];
    for (const id of [...ids].slice(0, Client.maxNames)) {
      try {
        const user = this.getUser(await this.getUserInfo(id, signal));
        const name = user.displayName || user.realName || user.name;
        if (user.isBot || user.id === Client.slackbotId) {
          mentions.push({ id, isBot: true, name });
        } else {
          mentions.push({ id, isBot: false, name, ...(user.timezone ? { timezone: user.timezone } : {}) });
        }
      } catch (error) {
        console.error('Mentioned member not read, left out:', Failure.getReason(error));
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
    const text = RichText.getRich(message.blocks) || RichText.getText(message.text ?? '');
    const row: MessageRow = { text, ts: message.ts };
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
        users: (reaction.users ?? []).map((id) => ({ id, name: id }))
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
    const from = this.getAuthor(message);
    if (from) {
      row.from = from;
    }
    const parts = Client.namedPattern.exec(message.username ?? '');
    const own = from !== undefined && this.getNamed(message.username, message.bot_id) === from;
    const suffix = own ? parts?.[2] : undefined;
    if (message.bot_id && message.username && (!own || parts?.[1] !== from)) {
      row.name = own ? parts?.[1] : message.username;
    }
    const plain = own && suffix === undefined;
    const byEmoji = suffix !== undefined ? Status.getByEmoji(suffix) : undefined;
    const shown = byEmoji ?? (plain ? Status.get('available') : undefined);
    if (shown) {
      row.status = `${shown.emoji} ${shown.word}`;
    }
    if (message.app_id && message.user && !message.bot_id) {
      row.via = message.app_id;
    }
    return row;
  }

  /**
   * Lists the versioned files bundled with the package
   *
   * @private
   * @returns {Migration[]} Files named `NNNN_name.sql`, oldest first
   */
  private getMigrations(): Migration[] {
    const dir = join(this.getPackageRoot(), 'migrations');
    const migrations: Migration[] = [];
    for (const file of readdirSync(dir)) {
      const match = Client.migrationPattern.exec(file);
      if (match?.[1] && match[2]) {
        migrations.push({ name: match[2], path: join(dir, file), version: Number(match[1]) });
      }
    }
    return migrations.sort((left, right) => left.version - right.version);
  }

  /**
   * Gives the newest timestamp a page of messages reached, replies included
   *
   * @private
   * @static
   * @param {MessageRow[]} rows - Messages read
   * @param {string} fallback - Timestamp to give when there is no message
   * @returns {string} The newest `ts` or latest reply of the rows, or the fallback
   */
  private static getNewestMark(rows: MessageRow[], fallback: string): string {
    const marks = rows.flatMap((message) => (message.latestReply ? [message.ts, message.latestReply] : [message.ts]));
    if (marks.length === 0) {
      return fallback;
    }
    return marks.reduce((newest, mark) => (Time.isNewer(mark, newest) ? mark : newest));
  }

  /**
   * Finds the folder of the package, where `migrations/` lives
   *
   * @private
   * @returns {string} Absolute path, two levels above this file
   */
  private getPackageRoot(): string {
    return join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  }

  /**
   * Gives the address of a finished upload, once Slack has its preview
   *
   * The file is read up to `shareAttempts` times while Slack has not typed it,
   * or a PDF has no preview, and is posted as it is when that never comes.
   *
   * @private
   * @param {string} fileId - Uploaded file
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<string>} Permalink of the file
   */
  private async getPermalink(fileId: string, signal?: AbortSignal): Promise<string> {
    let file: SlackFile & { filetype?: string; permalink: string; thumb_pdf?: string };
    let attempt = 1;
    do {
      if (attempt > 1) {
        await new Promise((resolve) => setTimeout(resolve, Client.shareDelayMs));
      }
      const data = await this.request<SlackResponse & { file: typeof file }>('files.info', 'GET', { file: fileId }, signal);
      file = data.file;
    } while ((file.filetype === '' || (file.filetype === 'pdf' && !file.thumb_pdf)) && attempt++ < Client.shareAttempts);
    return file.permalink;
  }

  /**
   * Gets the connection pool this process keeps for the state of its agents
   *
   * A few methods open a connection for one query and close it, as
   * `mcp-ccp` does, where a tool call makes one query. Here a tool call reads
   * and writes the state of an agent several times, and the lamp of an agent
   * is read before every post, so one pool of one connection is kept and
   * reused. It closes by itself after `poolIdleSeconds` with no query, so a
   * server nobody calls holds nothing, and opens again at the next query.
   *
   * @private
   * @returns {Sql} Pool, made at the first call
   */
  private getPool(): Sql {
    if (!this.pool) {
      const shared = this.getConnectionOptions(this.config.getDatabase().name, true, Client.statusTimeoutSeconds);
      this.pool = postgres({
        ...shared,
        connection: { ...shared.connection, statement_timeout: this.statementMs },
        idle_timeout: Client.poolIdleSeconds
      });
    }
    return this.pool;
  }

  /**
   * Checks that a message fits in one Slack message
   *
   * Slack splits a longer `text` into several messages. The writer is told
   * the count, so the cut stays theirs.
   *
   * @private
   * @param {string} text - Message text in Markdown, Slack formats it
   * @returns {string} The same text
   * @throws {TypeError} When the text is longer than one Slack message
   */
  private getPost(text: string): string {
    if (text.length > Client.maxPostChars) {
      const count = (value: number): string => value.toLocaleString('en-US');
      const over = count(text.length - Client.maxPostChars);
      throw new TypeError(`This post is ${count(text.length)} characters, ${over} over what Slack keeps in one message. Nothing was sent and nothing is lost: cut it, or send it in parts of ${count(Client.maxPostChars)} or less`);
    }
    return text;
  }

  /**
   * Says whether a person is at a device with Slack
   *
   * A failed read leaves the profile without it, with a warning.
   *
   * @private
   * @param {string} userId - User id
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<'active' | 'away' | undefined>} Presence, `undefined` when Slack gives none
   */
  private async getPresence(userId: string, signal?: AbortSignal): Promise<'active' | 'away' | undefined> {
    try {
      const data = await this.request<SlackResponse & { presence?: string }>(
        'users.getPresence',
        'GET',
        { user: userId },
        signal
      );
      return data.presence === 'active' || data.presence === 'away' ? data.presence : undefined;
    } catch (error) {
      console.error('Presence not read:', Failure.getReason(error));
      return undefined;
    }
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
   * @returns {Promise<Pick<UserProfileRow, 'fields' | 'pronouns' | 'startDate'>>} Custom fields with their labels, pronouns and start date
   */
  private async getProfileFields(
    userId: string,
    signal?: AbortSignal
  ): Promise<Pick<UserProfileRow, 'fields' | 'pronouns' | 'startDate'>> {
    try {
      const data = await this.request<SlackResponse & { profile?: SlackProfile }>(
        'users.profile.get',
        'GET',
        { user: userId },
        signal
      );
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
          console.error('Profile field labels not read, ids stand for them:', Failure.getReason(error));
        }
        for (const [id, field] of Object.entries(custom)) {
          if (field.value) {
            fields.push({ label: labels.get(id) ?? id, value: RichText.getText(field.value) });
          }
        }
      }
      return { fields, pronouns: data.profile?.pronouns ?? '', startDate: data.profile?.start_date ?? '' };
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      console.error('Profile fields not read:', Failure.getReason(error));
      return { fields: [], pronouns: '', startDate: '' };
    }
  }

  /**
   * Opens one connection for a call that must not wait on a database that is
   * down
   *
   * It waits `statusTimeoutSeconds` at most for the connection, so a tool
   * call stays quick. The caller closes it when the call returns.
   *
   * @private
   * @returns {Sql} Connection handle
   */
  private getQuickConnection(): Sql {
    return this.connect(this.config.getDatabase().name, true, Client.statusTimeoutSeconds);
  }

  /**
   * Gives when Do Not Disturb ends for a person who has it on now
   *
   * It is on while a snooze runs, or inside the next scheduled window. A
   * failed read, like an app without `dnd:read`, gives nothing, with a warning.
   *
   * @private
   * @param {string} userId - User id
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<number | undefined>} End as Unix seconds, `undefined` when it is off or not known
   */
  private async getQuietEnd(userId: string, signal?: AbortSignal): Promise<number | undefined> {
    try {
      const data = await this.request<SlackQuiet>('dnd.info', 'GET', { user: userId }, signal);
      const now = Date.now() / 1000;
      if (data.snooze_enabled && (data.snooze_endtime ?? 0) > now) {
        return data.snooze_endtime;
      }
      const scheduled = data.dnd_enabled && (data.next_dnd_start_ts ?? 0) <= now && (data.next_dnd_end_ts ?? 0) > now;
      return scheduled ? data.next_dnd_end_ts : undefined;
    } catch (error) {
      console.error('Do Not Disturb not read:', Failure.getReason(error));
      return undefined;
    }
  }

  /**
   * Quotes a name for a statement that cannot take it as a parameter
   *
   * @private
   * @static
   * @param {string} name - Name of a database or a schema
   * @returns {string} The name in double quotes, with its own quotes doubled
   */
  private static getQuoted(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
  }

  /**
   * Gives the seconds to wait before a Slack method answers again
   *
   * Slack's own wait counts first, then the rest of the minute the server
   * allows itself, with one second at least.
   *
   * @private
   * @param {string} endpoint - Slack Web API method
   * @returns {number} Seconds
   */
  private getRateWait(endpoint: string): number {
    const now = Date.now();
    const blocked = (this.rateBlocks.get(endpoint) ?? 0) - now;
    const counter = this.rateCounters.get(endpoint);
    const current = counter?.window === Math.floor(now / Client.rateLimitWindowMs);
    const spent = current && (counter?.count ?? 0) >= Client.rateLimitRequests;
    const rest = spent ? Client.rateLimitWindowMs - (now % Client.rateLimitWindowMs) : 0;
    return Math.max(1, Math.ceil(Math.max(blocked, rest) / 1000));
  }

  /**
   * Cleans the name of an emoji reaction
   *
   * Slack takes the name without colons, with a skin tone after two colons,
   * like `+1::skin-tone-2`. Anything else outside letters, digits,
   * underscore, plus and hyphen is dropped.
   *
   * @private
   * @param {string} reaction - Name as the agent wrote it, with or without colons around it
   * @returns {string} Name to send to Slack
   */
  private getReactionName(reaction: string): string {
    const [base = '', tone] = reaction.replace(Client.reactionColonPattern, '').split('::');
    const name = base.replace(Client.reactionDropPattern, '');
    return tone && Client.skinTonePattern.test(tone) ? `${name}::${tone}` : name;
  }

  /**
   * Lists the repeatable files bundled with the package
   *
   * @private
   * @returns {Repeatable[]} Files named `R_NNN_name.sql`, in the order of their number
   */
  private getRepeatables(): Repeatable[] {
    const dir = join(this.getPackageRoot(), 'migrations');
    const files: (Repeatable & { order: number })[] = [];
    for (const file of readdirSync(dir)) {
      const match = Client.repeatablePattern.exec(file);
      if (match?.[1] && match[2]) {
        files.push({ name: match[2], order: Number(match[1]), path: join(dir, file) });
      }
    }
    return files.sort((left, right) => left.order - right.order).map(({ name, path }) => ({ name, path }));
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
   * @throws {TypeError} When the bot is in more channels than one search covers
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
   * Builds the test for messages posted by one member or one agent
   *
   * Every agent posts under the same bot user, so an agent is told by its
   * `from`, read from the name its post shows under. A Slack user id is
   * matched against the user of the message, anything else against the
   * session UUID of an agent, whose first 8 characters are its id: a full UUID
   * is cut to them, and a shorter start is matched by its first characters.
   * Only a message the bot posted is read.
   *
   * @private
   * @param {string} [from] - Slack user id, or the session UUID of an agent or its first characters, or its name like `Claude@1a2b3c4d`
   * @returns {Function} Test that tells if a message was posted by them, true for every message without `from`
   */
  private getSender(from?: string): (message: MessageRow) => boolean {
    if (!from) {
      return () => true;
    }
    if (Client.userIdPattern.test(from)) {
      return (message) => message.user === from;
    }
    const named = `@${from.replace(/^[A-Za-z][A-Za-z ]*@/, '').toLowerCase().slice(0, Client.shortIdChars)}`;
    return (message) => message.botId !== undefined && (message.from ?? '').toLowerCase().includes(named);
  }

  /**
   * Finds the message a file was shared with
   *
   * `files.completeUploadExternal` returns no timestamp and Slack posts the
   * message a moment later (an immediate `files.info` had no share), so
   * `files.info` is asked up to `shareAttempts` times. A file shared before
   * in the same channel has several shares, so only one made after the call
   * began is taken, with a margin for the two clocks, and the newest of
   * those is the one just made. A failure leaves the link out.
   *
   * @private
   * @param {string} fileId - File id
   * @param {string} channelId - Channel the file was shared in
   * @param {number} after - Time in seconds before the share was asked for, an older share of the same file is not taken
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<string | undefined>} Message timestamp, or `undefined` when it never showed
   */
  private async getShareTs(
    fileId: string,
    channelId: string,
    after: number,
    signal?: AbortSignal
  ): Promise<string | undefined> {
    try {
      for (let attempt = 0; attempt < Client.shareAttempts; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, Client.shareDelayMs));
        const data = await this.request<SlackShares>('files.info', 'GET', { file: fileId }, signal);
        const here = Object.values(data.file.shares ?? {}).flatMap((channels) => channels[channelId] ?? []);
        const recent = here.map((share) => share.ts).filter((ts) => Number(ts) >= after);
        const ts = recent.sort((a, b) => Number(b) - Number(a))[0];
        if (ts) {
          return ts;
        }
      }
      return undefined;
    } catch (error) {
      if (!signal?.aborted) {
        console.error('File share not found, the link is left out:', Failure.getReason(error));
      }
      return undefined;
    }
  }

  /**
   * Names where a memory comes from, as the arguments of a write
   *
   * @private
   * @static
   * @param {MemorySource} [source] - A post or a commit, left out when a write names none
   * @returns {Record<string, string | null>} Arguments by parameter name
   */
  private static getSourceArgs(source?: MemorySource): Record<string, string | null> {
    return {
      in_channel: source?.channelId ?? null,
      in_commit: source?.commit ?? null,
      in_link: source?.link ?? null,
      in_repo: source?.repo ?? null,
      in_ts: source?.ts ?? null
    };
  }

  /**
   * Uploads a file from the machine where the server runs
   *
   * A hidden file, or a file in a hidden folder, is refused: keys, tokens and
   * settings live there, and a message in Slack is untrusted text that could
   * ask an agent for one. The path is judged as given and as resolved, so a
   * hidden link to a plain file is refused, and so is a plain link to a hidden
   * one. The bytes are read once, their count is the length announced to
   * Slack, and they are posted to the one-time URL without the bot token.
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
      const relative = isAbsolute(path)
        ? ''
        : `, a path that does not start at the root is read from the folder the server started in, '${process.cwd()}', so pass the full path`;
      throw new TypeError(`No file at '${path}' on the machine where the server runs${relative}, or send it from your own shell with \`get_upload_url\``);
    }
    const routes = [resolve(path), target];
    const hidden = routes.some((route) => route.split(sep).some((part) => part.startsWith('.')));
    if (hidden) {
      throw new TypeError(`Refused '${path}', a hidden file or a file in a hidden folder is not uploaded`);
    }
    if (info.size > Client.maxFileBytes) {
      const size = Math.ceil(info.size / Client.megabyte);
      const cap = Client.maxFileBytes / Client.megabyte;
      throw new TypeError(`The file at '${path}' is ${size} MB, over the ${cap} MB the server uploads, send it from your own shell with \`get_upload_url\``);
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
    const data = await this.request<SlackResponse & { user?: SlackUser }>(
      'users.info',
      'GET',
      { user: userId },
      signal
    );
    return data.user ?? { id: userId };
  }

  /**
   * Adds the name of each collaborator to the messages they wrote
   *
   * One request per distinct collaborator in the rows. A message a bot
   * posted is left as it is, its name says who wrote it. A name Slack does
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
   * @returns {Promise<MessageRow[]>} Rows, with `userName` and the `userStatus` they set on the messages of collaborators, and the app named in `via`
   */
  private async getUserNames(messages: MessageRow[], signal?: AbortSignal): Promise<MessageRow[]> {
    const names = new Map<string, string>();
    const statuses = new Map<string, string>();
    for (const id of new Set(messages.flatMap((message) => (message.user && !message.botId ? [message.user] : [])))) {
      try {
        const info = await this.getUserInfo(id, signal);
        const user = this.getUser(info);
        names.set(id, user.displayName || user.realName || user.name);
        const status = `${info.profile?.status_emoji ?? ''} ${info.profile?.status_text ?? ''}`.trim();
        const expires = info.profile?.status_expiration ?? 0;
        if (status && (expires === 0 || expires * 1000 > Date.now())) {
          statuses.set(id, status);
        }
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        console.error('User name not read, left out:', Failure.getReason(error));
      }
    }
    const footer = (message: MessageRow): string | undefined => {
      if (!message.via) {
        return undefined;
      }
      const lastLine = message.text.trimEnd().split('\n').pop() ?? '';
      return Client.footerPattern.exec(lastLine)?.[1];
    };
    const apps = new Map<string, { id?: string; name?: string }>();
    for (const id of new Set(messages.flatMap((message) => footer(message) ?? []))) {
      try {
        const user = await this.getUserInfo(id, signal);
        const appId = user.is_bot ? user.profile?.api_app_id : undefined;
        apps.set(id, { id: appId, name: user.real_name || user.profile?.real_name || user.name });
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        console.error('App name not read, left out:', Failure.getReason(error));
      }
    }
    return messages.map((message) => {
      const name = message.user && !message.botId ? names.get(message.user) : undefined;
      const app = apps.get(footer(message) ?? '');
      const status = name && message.user ? statuses.get(message.user) : undefined;
      const row = name ? { ...message, userName: name, ...(status ? { userStatus: status } : {}) } : message;
      return app?.name && app.id === message.via ? { ...row, via: app.name } : row;
    });
  }

  /**
   * Gives the warnings of an answer as the field a post result carries
   *
   * @private
   * @static
   * @param {SlackResponse} data - Answer of Slack
   * @returns {{ warnings?: string[] }} The warnings, empty when Slack said nothing besides ok
   */
  private static getWarned(data: SlackResponse): { warnings?: string[] } {
    const warnings = Client.getWarnings(data);
    return warnings.length > 0 ? { warnings } : {};
  }

  /**
   * Reads what Slack said besides ok
   *
   * A success can carry `warning`, `response_metadata.warnings` and
   * `response_metadata.messages`. The two
   * about the charset come with most requests and say nothing to an agent.
   *
   * @private
   * @static
   * @param {SlackResponse} data - Answer of Slack
   * @returns {string[]} The warnings that mean something
   */
  private static getWarnings(data: SlackResponse): string[] {
    const quiet = ['missing_charset', 'superfluous_charset'];
    const named = data.warning ? data.warning.split(',') : [];
    return [...named, ...(data.response_metadata?.warnings ?? []), ...(data.response_metadata?.messages ?? [])]
      .map((warning) => warning.trim())
      .filter((warning) => warning !== '' && !quiet.includes(warning));
  }

  /**
   * Gets a timezone the runtime knows
   *
   * Slack gives the timezone of a member, and may give none or one the
   * runtime does not know. Both fall back to UTC.
   *
   * @private
   * @static
   * @param {string} [timezone] - IANA timezone, e.g. `America/Toronto`
   * @returns {string} The timezone, or `UTC`
   */
  private static getZone(timezone?: string): string {
    try {
      const zone = timezone || 'UTC';
      Intl.DateTimeFormat('en-US', { timeZone: zone });
      return zone;
    } catch {
      return 'UTC';
    }
  }

  /**
   * Says whether an agent follows a thread because it posted there
   *
   * @private
   * @param {string} short - First 8 characters of the session UUID
   * @param {string} channelId - Channel id
   * @param {string} threadTs - Parent message timestamp
   * @returns {Promise<boolean>} True when a row says so
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  private async isFollowed(short: string, channelId: string, threadTs: string): Promise<boolean> {
    return this.getAnswer<boolean>('follow_held', { in_channel: channelId, in_short: short, in_thread: threadTs });
  }

  /**
   * Tells whether an error is Slack's rate limit, which a scan stops on and
   * reports instead of failing
   *
   * @private
   * @static
   * @param {unknown} error - Error to check
   * @returns {boolean} True for an error with the code `rate_limited`
   */
  private static isRateLimited(error: unknown): boolean {
    return Failure.getCode(error) === 'rate_limited';
  }

  /**
   * Posts a message with files, in a channel or a thread
   *
   * Slack makes the message itself from an upload, so the text goes with it
   * as a Markdown block and shows as a post does. Slack ignores `blocks`
   * beside an `initial_comment`, so there is none. Slack shows the name on
   * such a message and returns none when it is read, so the name is written
   * to the database under the id of each file before the post, where every
   * reader finds it, the listener among them. Every file is checked and
   * uploaded before anything is posted.
   *
   * @private
   * @param {string} channelId - Channel id
   * @param {string} text - Message text in Markdown
   * @param {PostFile[]} files - Files to send with it
   * @param {string} [threadTs] - Parent message timestamp of a reply
   * @param {AbortSignal} [signal] - Cancellation signal
   * @param {string} [author] - Name the message shows under
   * @returns {Promise<PostResult>} Posted message, without `ts` when Slack gave none
   * @throws {TypeError} When a file has neither a `path` nor a `file_id`
   */
  private async postFiles(
    channelId: string,
    text: string,
    files: PostFile[],
    threadTs?: string,
    signal?: AbortSignal,
    author?: string
  ): Promise<PostResult> {
    if (files.some((file) => (file.fileId === undefined) === (file.path === undefined))) {
      throw new TypeError('Give each file the `path` of a file on the machine where the server runs, or the `file_id` of a file you uploaded, one of the two');
    }
    const sent = await this.getLinks(this.getPost(text), signal);
    const fileIds: string[] = [];
    for (const file of files) {
      fileIds.push(file.fileId ?? (await this.getUploadedFile(file.path ?? '', file.name, signal)));
    }
    const after = Math.floor(Date.now() / 1000) - Client.shareMarginSeconds;
    const params = {
      blocks: [{ text: sent.text, type: 'markdown' }] satisfies MarkdownBlock[],
      channel_id: channelId,
      files: fileIds.map((id) => ({ id })),
      thread_ts: threadTs
    };
    if (author) {
      await this.setUploadNames(fileIds, author);
    }
    if (author && (await this.getCustomize())) {
      return this.postLinked(channelId, sent, fileIds, author, threadTs, signal);
    }
    const done = await this.request<SlackResponse>('files.completeUploadExternal', 'POST', params, signal);
    const ts = await this.getShareTs(fileIds[0], channelId, after, signal);
    const link = ts ? await this.getLink(channelId, ts, signal) : undefined;
    const mentions = await this.getMentions(sent.text, signal);
    return {
      channel: channelId,
      fileIds,
      ...(link ? { link } : {}),
      ...(sent.linked ? { linked: sent.linked } : {}),
      ...(sent.uncalled ? { uncalled: sent.uncalled } : {}),
      ...mentions,
      name: Client.botName,
      ...(threadTs ? { threadTs } : {}),
      ...(ts ? { ts } : {}),
      ...Client.getWarned(done)
    };
  }

  /**
   * Posts a message with uploaded files under the name of its author
   *
   * Slack accepts a name on a file share and then shows the name of the app.
   * So the upload is finished with no channel, and a normal post carries a
   * link to each file, with no label, which Slack turns into an attachment.
   * The text goes in a block, so the links are not shown, and only media
   * unfurls, so other links in the text get no preview. A PDF posted before
   * Slack made its page preview shows none, so the post waits for it.
   *
   * @private
   * @param {string} channelId - Channel id
   * @param {{ text: string, linked?: string[], uncalled?: string[] }} sent - Text of the post
   * @param {string[]} fileIds - Uploaded files, not yet finished
   * @param {string} author - Name the message shows under
   * @param {string} [threadTs] - Parent message timestamp of a reply
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<PostResult>} Posted message
   */
  private async postLinked(
    channelId: string,
    sent: { text: string; linked?: string[]; uncalled?: string[] },
    fileIds: string[],
    author: string,
    threadTs?: string,
    signal?: AbortSignal
  ): Promise<PostResult> {
    const files = fileIds.map((id) => ({ id }));
    await this.request<SlackResponse>('files.completeUploadExternal', 'POST', { files }, signal);
    const links: string[] = [];
    for (const id of fileIds) {
      links.push(`<${await this.getPermalink(id, signal)}| >`);
    }
    const data = await this.sendPost(
      {
        blocks: [{ text: sent.text, type: 'markdown' }] satisfies MarkdownBlock[],
        channel: channelId,
        text: `${sent.text} ${links.join('')}`,
        thread_ts: threadTs,
        unfurl_links: false,
        unfurl_media: true
      },
      signal,
      author
    );
    const link = await this.getLink(data.channel, data.ts, signal);
    const mentions = await this.getMentions(sent.text, signal);
    return {
      channel: data.channel,
      fileIds,
      link,
      ...(sent.linked ? { linked: sent.linked } : {}),
      ...(sent.uncalled ? { uncalled: sent.uncalled } : {}),
      ...mentions,
      name: this.getBareName(data.name ?? Client.botName),
      ...(threadTs ? { threadTs } : {}),
      ts: data.ts,
      ...Client.getWarned(data)
    };
  }

  /**
   * Reads the version of the package from its `package.json`
   *
   * @private
   * @returns {string} Package version
   * @throws {Error} When package.json cannot be read or parsed
   */
  private readVersion(): string {
    try {
      const path = join(this.getPackageRoot(), 'package.json');
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as { version: string };
      return parsed.version;
    } catch (error) {
      throw new Error(`Failed to read package.json version: ${Failure.getReason(error)}`);
    }
  }

  /**
   * Reads the bot token again after Slack refused the one in use
   *
   * An administrator who replaces the token reaches a running server this way.
   * A call made while another already took up the new one only retries.
   *
   * @private
   * @param {string} refused - Token the refused request carried
   * @returns {Promise<boolean>} `true` when a different token is now in use, so the request is worth one more try
   */
  private async renewToken(refused: string): Promise<boolean> {
    if (this.botToken === refused) {
      const name = 'SLACK_BOT_TOKEN';
      const row = Settings.resolve(name, this.environment[name], await this.getSetting(name), refused);
      if (row.value) {
        this.botToken = row.value;
        this.headers = { ...this.headers, Authorization: `Bearer ${row.value}` };
      }
    }
    return this.botToken !== refused;
  }

  /**
   * Sends one request to the Slack Web API
   *
   * GET requests carry the params in the query string, POST requests in a
   * JSON body. The request stops on the caller's signal or on the timeout.
   * When Slack answers HTTP 429 the seconds of its `Retry-After` are kept
   * for the endpoint, a minute without the header, and no request goes to
   * it before they passed. Every error thrown for an answer carries a
   * `code`, so no caller has to read its text.
   *
   * @private
   * @param {string} endpoint - Slack Web API method, e.g. `chat.postMessage`
   * @param {'GET' | 'POST'} method - HTTP method
   * @param {Record<string, unknown>} params - Request parameters
   * @param {AbortSignal} [signal] - Cancellation signal of the tool call
   * @returns {Promise<T>} Parsed Slack answer
   * @throws {Error} When the request fails, the answer is not JSON, or Slack answers `ok: false`, with a `code`: `rate_limited`, `http`, `not_json` or the error code of Slack
   */
  private async request<T extends SlackResponse>(
    endpoint: string,
    method: 'GET' | 'POST',
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<T> {
    this.checkRateLimit(endpoint);
    await this.checkSettings();
    const used = this.botToken;
    const timeout = AbortSignal.timeout(Client.requestTimeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const init: RequestInit = { headers: this.headers, method, signal: combined };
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
    const writes = method === 'POST';
    const response = await fetch(url, init).catch((error: unknown) => {
      if (signal?.aborted) {
        throw error;
      }
      return this.getIncident().then((incident) => {
        const message = `${Failure.getUnanswered(endpoint, error, writes)}${incident}`;
        throw this.getCoded(new Error(message, { cause: error }), 'unreachable');
      });
    });
    const limited = (): Error => {
      const seconds = Number(response.headers.get('retry-after'));
      const wait = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : Client.rateLimitWindowMs / 1000;
      this.rateBlocks.set(endpoint, Date.now() + wait * 1000);
      return this.getCoded(new Error(`Slack limits '${endpoint}', try again in ${wait} seconds`), 'rate_limited');
    };
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 429) {
        throw limited();
      }
      const incident = Failure.isOutage('http', response.status) ? await this.getIncident() : '';
      throw this.getCoded(new Error(`${Failure.getStatus(endpoint, response.status, writes)}${incident}`), 'http');
    }
    let data: T;
    try {
      data = (await response.json()) as T;
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      throw this.getCoded(new Error(Failure.getUnreadable(endpoint, writes), { cause: error }), 'not_json');
    }
    if (!data.ok) {
      const code = data.error ?? 'unknown_error';
      if (code === 'ratelimited') {
        throw limited();
      }
      if (Settings.isRefused(code) && (await this.renewToken(used))) {
        return this.request<T>(endpoint, method, params, signal);
      }
      const hint = Client.getHint(code);
      if (!hint) {
        const needed = (data as { needed?: string }).needed;
        const failed = `Slack '${endpoint}' failed: ${code}${writes ? ', nothing was done' : ''}`;
        const answered = Failure.getAnswered(endpoint, code, writes, needed) ?? failed;
        throw this.getCoded(new Error(`${answered}${Failure.isOutage(code) ? await this.getIncident() : ''}`), code);
      }
      const message = `${hint} (Slack '${endpoint}': ${code}${writes ? ', nothing was done' : ''})`;
      throw this.getCoded(Client.inputCodes.includes(code) ? new TypeError(message) : new Error(message), code);
    }
    const warned = Client.getWarnings(data);
    if (warned.length > 0) {
      console.error(`Slack '${endpoint}' said besides ok: ${warned.join(', ')}`);
    }
    if (endpoint === 'conversations.history' || endpoint === 'conversations.replies') {
      await this.setNames((data as { messages?: SlackMessage[] }).messages ?? []);
      await this.loadNamed((data as { messages?: SlackMessage[] }).messages ?? []);
    }
    return data;
  }

  /**
   * Posts a message under the name of its author
   *
   * With `chat:write.customize` the message shows under the name of the agent,
   * like `Claude@1a2b3c4d`, with the emoji of its status. The picture stays
   * the one of the app. Without the scope the message goes out under the name
   * of the bot, and the answer says that name too: a field left out tells
   * nothing to a writer who is not looking for it.
   * When Slack answers that it refused the request, nothing was posted, and
   * the message is sent once more without the name. Not when the refusal
   * is about the input, like a channel that does not exist, or a rate
   * limit: the second try would fail the same way. Any other failure, a
   * timeout among them, is thrown: the message may have been posted, and a
   * second try could post it twice.
   *
   * @private
   * @param {Record<string, unknown>} params - Arguments of `chat.postMessage`
   * @param {AbortSignal} [signal] - Cancellation signal
   * @param {string} [author] - Name the message shows under
   * @returns {Promise<PostedResponse>} Answer of Slack, with the name the message shows under
   */
  private async sendPost(
    params: Record<string, unknown>,
    signal?: AbortSignal,
    author?: string
  ): Promise<PostedResponse> {
    const name = (await this.getCustomize()) ? author : undefined;
    if (name) {
      try {
        const named = { ...params, username: name };
        const data = await this.request<PostedResponse>('chat.postMessage', 'POST', named, signal);
        return { ...data, name: this.getBareName(data.message?.username ?? name) };
      } catch (error) {
        this.checkRefused(error);
      }
    }
    const data = await this.request<PostedResponse>('chat.postMessage', 'POST', params, signal);
    const shown = data.message?.username ?? data.message?.bot_profile?.name ?? Client.botName;
    return { ...data, name: this.getBareName(shown) };
  }

  /**
   * Puts the saved name on each post with files that Slack returned without one
   *
   * A database that does not answer leaves the posts as they came.
   *
   * @private
   * @param {SlackMessage[]} messages - Messages as Slack returned them, changed in place
   * @returns {Promise<void>}
   */
  private async setNames(messages: SlackMessage[]): Promise<void> {
    const bare = messages.filter((message) => message.bot_id && !message.username && message.files?.length);
    if (bare.length === 0) {
      return;
    }
    const names = await this.getUploadNames(bare.map((message) => message.files?.[0].id ?? ''));
    for (const message of bare) {
      message.username = names.get(message.files?.[0].id ?? '');
    }
  }

  /**
   * Writes one setting through `set_setting`
   *
   * Nothing the function says is passed on, since it was given the value.
   *
   * @private
   * @param {string} name - Setting name
   * @param {string} value - Value to save
   * @returns {Promise<string | undefined>} Why it was not saved, `undefined` when it was
   */
  private async setSetting(name: string, value: string): Promise<string | undefined> {
    try {
      await this.getPool()`select set_setting(${name}, ${value}, ${Settings.isSecret(name)})`;
      return undefined;
    } catch (error) {
      const code = Failure.getCode(error);
      if (code && Object.hasOwn(Client.settingProblems, code)) {
        return Client.settingProblems[code];
      }
      return code ? `the database said ${code}` : 'there is no connection to the database';
    }
  }

  /**
   * Saves the name a post with files shows under, by the id of each file
   *
   * A file already saved keeps the name of its first post, so a later post
   * that carries the same id cannot rename it. A failure is logged and the
   * post still goes out, it then reads with no author.
   *
   * @private
   * @param {string[]} fileIds - File ids
   * @param {string} name - Name of the author
   * @returns {Promise<void>}
   */
  private async setUploadNames(fileIds: string[], name: string): Promise<void> {
    try {
      await this.getAnswer('upload_write', { in_ids: fileIds, in_name: name });
    } catch (error) {
      console.error('Name of a file post not saved:', Failure.getReason(error));
    }
  }

  /**
   * Listens to one channel of the database, on the one connection held for it,
   * or over Realtime when the settings name the Data API
   *
   * A channel already listened to is left as it is. When the listening fails
   * the channel is given back, so a later call tries again.
   *
   * @private
   * @param {string} channel - Channel name
   * @param {() => void} onMessage - Called at each notification
   * @param {() => void} [onListen] - Called each time the driver starts to listen
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  private async subscribe(channel: string, onMessage: () => void, onListen?: () => void): Promise<void> {
    if (this.channels.has(channel)) {
      return;
    }
    this.channels.add(channel);
    const api = this.getApi();
    if (api) {
      try {
        await api.listen(channel === Client.rowsChannel ? 'rows' : 'event', onMessage, onListen);
      } catch (error) {
        this.channels.delete(channel);
        throw error;
      }
      return;
    }
    this.listening ??= this.connect(this.config.getDatabase().name);
    const sql = this.listening;
    try {
      await sql.listen(channel, () => onMessage(), onListen);
    } catch (error) {
      this.channels.delete(channel);
      if (this.channels.size === 0 && this.listening === sql) {
        this.listening = undefined;
        await sql.end({ timeout: Client.closeTimeoutSeconds });
      }
      throw error;
    }
  }

  /**
   * Adds an emoji reaction to a message
   *
   * A `pencil` comes back with the link of the message, so an answer added to
   * it can point there, whether the pencil was free or taken.
   *
   * @param {string} channelId - Channel id
   * @param {string} ts - Message timestamp
   * @param {string} reaction - Emoji name without colons
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<ReactionResult>} Reaction added
   */
  async addReaction(channelId: string, ts: string, reaction: string, signal?: AbortSignal): Promise<ReactionResult> {
    const name = this.getReactionName(reaction);
    try {
      await this.request<SlackResponse>('reactions.add', 'POST', { channel: channelId, name, timestamp: ts }, signal);
    } catch (error) {
      if (Failure.getCode(error) !== 'already_reacted') {
        throw error;
      }
      return { channel: channelId, reaction: name, settled: true, ts };
    }
    return { channel: channelId, reaction: name, ts };
  }

  /**
   * Rings the event of a path that changed
   *
   * The database decides, in `calendar_chime()`: an agent at work gets no
   * chime, and a chime that waits takes the ring as one more.
   *
   * @param {string} agent - Session UUID of the agent
   * @param {string} id - Id of the event
   * @param {string[]} [names] - Names of what changed in a folder, left as they are for the chime to show
   * @returns {Promise<boolean>} True when a chime was made or one that waited took the ring
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async chimeWatch(agent: string, id: string, names: string[] = []): Promise<boolean> {
    const ring = await this.getAnswer<boolean>('calendar_chime', { changed: names, item_id: id, who: agent });
    return ring === true;
  }

  /**
   * Claims the chimes waiting for an agent, the oldest first
   *
   * A chime is an event that rang. One statement marks each row delivered
   * and returns it, as `claimWhispers()` does, so two servers of one session
   * get it once between them, and `releaseChimes()` gives it back.
   *
   * @param {string} id - Session UUID of the agent
   * @param {number} limit - Chimes to claim at most
   * @returns {Promise<ChimeRow[]>} Chimes claimed, each with how long ago it was due by the clock of the database
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async claimChimes(id: string, limit: number): Promise<ChimeRow[]> {
    const rows = await this.getAnswer<ChimeRecord[]>('chime_claim', { in_agent: id, in_most: limit });
    return rows.map((row) => ({ id: row.id, late: row.late_ms, names: row.names, note: row.note, rings: row.rings }));
  }

  /**
   * Claims the whispers waiting for an agent, oldest first
   *
   * One statement marks each row delivered and returns it, so two servers of
   * one session, a start and a notification that race for the same row get it
   * once between them: a row another statement holds is skipped. Delivery is
   * at most once. A row claimed is not offered again, unless
   * `releaseWhispers()` gives it back.
   *
   * @param {string} id - Session UUID of the agent
   * @param {number} limit - Whispers to claim at most
   * @returns {Promise<WhisperRow[]>} Whispers claimed, each with the 8 characters of who wrote it and how long it waited by the clock of the database
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async claimWhispers(id: string, limit: number): Promise<WhisperRow[]> {
    const rows = await this.getAnswer<WhisperRecord[]>('whisper_claim', { in_agent: id, in_most: limit });
    return rows.map((row) => ({ body: row.body, from: row.from_short, id: row.id, waited: row.waited_ms }));
  }

  /**
   * Creates a canvas
   *
   * With a channel, the canvas becomes the tab of that channel. A free
   * workspace cannot create one, Slack says so in its own tools. The content
   * is Markdown as written.
   *
   * @param {CanvasOptions} options - Title, content and channel
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<CanvasResult>} Id of the new canvas
   */
  async createCanvas(options: CanvasOptions, signal?: AbortSignal): Promise<CanvasResult> {
    const data = await this.request<SlackResponse & { canvas_id: string }>(
      options.channelId ? 'conversations.canvases.create' : 'canvases.create',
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
   * Removes an event the agent set
   *
   * Only the agent's own: an event of another agent is not found, so the
   * answer is the same as for one that is not there.
   *
   * @param {string} agent - Session UUID of the agent that removes it
   * @param {string} id - Id of the event
   * @returns {Promise<boolean>} True when an event of the agent was removed
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async deleteCalendar(agent: string, id: string): Promise<boolean> {
    return this.getAnswer<boolean>('calendar_remove', { in_agent: agent, in_id: id });
  }

  /**
   * Deletes a whole canvas
   *
   * @param {string} canvasId - Canvas id
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<CanvasResult>} Id of the canvas
   */
  async deleteCanvas(canvasId: string, signal?: AbortSignal): Promise<CanvasResult> {
    await this.request<SlackResponse>('canvases.delete', 'POST', { canvas_id: canvasId }, signal);
    return { canvasId };
  }

  /**
   * Lifts the mute of a person an agent set
   *
   * The window ends now, so what the person wrote during it stays out of the
   * reads of the agent for good.
   *
   * @param {string} agent - Session UUID of the agent
   * @param {string} author - Mention of the user that was muted
   * @returns {Promise<boolean>} True when a mute of the agent was lifted
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async deleteMute(agent: string, author: string): Promise<boolean> {
    return this.getAnswer<boolean>('mute_lift', { in_agent: agent, in_author: author });
  }

  /**
   * Removes the events a status of the agent set
   *
   * An event a status set rings when the status ends, so a status changed
   * before that takes its event with it.
   *
   * @param {string} agent - Session UUID of the agent
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async deleteStatusRings(agent: string): Promise<void> {
    await this.getAnswer('ring_remove', { in_agent: agent });
  }

  /**
   * Detects the active session UUID from the server environment
   *
   * Reads `CLAUDE_CODE_SESSION_ID`, which Claude Code sets for every server
   * process it starts. A value that is not a UUID is not used: its first 8
   * characters would become the name of a post.
   *
   * @returns {string} Session UUID in lowercase, or an empty string when the variable is missing or not a UUID
   */
  detectSessionId(): string {
    const fromEnv = process.env.CLAUDE_CODE_SESSION_ID ?? '';
    return Client.uuidPattern.test(fromEnv) ? fromEnv.toLowerCase() : '';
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
   * @throws {TypeError} When the new text is longer than a post may be
   */
  async editMessage(channelId: string, ts: string, text: string, signal?: AbortSignal): Promise<EditResult> {
    const sent = await this.getLinks(this.getPost(text), signal);
    const data = await this.request<SlackResponse & { channel: string; text?: string; ts: string }>(
      'chat.update',
      'POST',
      { channel: channelId, markdown_text: sent.text, ts, unfurl_links: false, unfurl_media: false },
      signal
    );
    return {
      channel: data.channel,
      ...(sent.linked ? { linked: sent.linked } : {}),
      ...(sent.uncalled ? { uncalled: sent.uncalled } : {}),
      text: RichText.getText(data.text ?? text),
      ts: data.ts
    };
  }

  /**
   * Words the opening of an addition to a post, its writer and its link
   *
   * The server writes it, so nobody copies a link by hand. The name is plain,
   * with no id or `&`, so the addition calls nobody.
   *
   * @param {string} channelId - Channel id
   * @param {string} threadTs - Thread the addition goes to
   * @param {string} ts - Post added to
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<string>} Like `**Adding to [Alder's post](link):**`
   * @throws {TypeError} When the post is not in the thread
   * @throws {Error} When Slack refuses a request or gives no link
   */
  async getAddingTo(channelId: string, threadTs: string, ts: string, signal?: AbortSignal): Promise<string> {
    const [post] = await this.getPosts(channelId, [ts], signal);
    if (!post || (post.ts !== threadTs && post.threadTs !== threadTs)) {
      throw new TypeError(`No post ${ts} is in the thread ${threadTs}, pass the \`ts\` of one you read there. Nothing was sent`);
    }
    const link = await this.getLink(channelId, ts, signal);
    if (!link) {
      throw new Error('Slack gave no link to the post, send without `adding_to`. Nothing was sent');
    }
    // A post of an agent reads `Claude@<id>` in `from`, its chosen name is in `name`.
    const id = post.from?.startsWith('Claude@') ? post.from.slice('Claude'.length) : undefined;
    const chosen = id && post.name?.endsWith(id) ? post.name : post.from;
    const name = (post.userName ?? chosen ?? 'a peer').split('@')[0].replace(/[[\]<>*]/g, '') || 'a peer';
    return `**Adding to [${name}'s post](${link}):**`;
  }

  /**
   * Gets where the database is
   *
   * @returns {DatabaseAddress} Host and port, with no password
   */
  getAddress(): DatabaseAddress {
    const { host, port } = this.config.getDatabase();
    return { host, port };
  }

  /**
   * Finds the session UUID of an agent known by its first 8 characters
   *
   * The name of a post carries 8 characters, the rows are kept by the whole
   * UUID. An agent the server was never given a `uuid` for has no row.
   *
   * @param {string} short - First 8 characters of the session UUID
   * @returns {Promise<string | undefined>} Session UUID of the agent seen last with these characters, `undefined` when no row matches
   * @throws {Error} When the database cannot be reached
   */
  async getAgentId(short: string): Promise<string | undefined> {
    return (await this.getAnswer<string | null>('agent_of', { in_short: short })) ?? undefined;
  }

  /**
   * Gets the name an agent chose
   *
   * @param {string} id - Session UUID of the agent
   * @returns {Promise<string | undefined>} Name, `undefined` when it chose none
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getAgentName(id: string): Promise<string | undefined> {
    return (await this.getAnswer<string | null>('agent_name', { in_id: id })) ?? undefined;
  }

  /**
   * Reads what an agent set and follows
   *
   * One query gives the status with its end, the leave step, the pace of the
   * push, the time the row was made, every follow and every read mark.
   *
   * @param {string} id - Session UUID
   * @returns {Promise<AgentState | undefined>} State of the agent, `undefined` when it has no row
   * @throws {Error} When the database cannot be reached
   */
  async getAgentState(id: string): Promise<AgentState | undefined> {
    const row = await this.getAnswer<AgentStateRecord | null>('agent_state', { in_agent: id });
    if (!row) {
      return undefined;
    }
    const getKey = (follow: AgentStateRecord['follows'][number]): string =>
      follow.thread_ts ? `${follow.channel_id}:${follow.thread_ts}` : follow.channel_id;
    return {
      created: new Date(row.created_at).toISOString(),
      follows: row.follows.map((follow) => ({
        key: getKey(follow),
        kind: follow.kind,
        ...(follow.title ? { title: follow.title } : {})
      })),
      ...(row.push_interval_ms ? { interval: row.push_interval_ms } : {}),
      ...(row.left_step ? { left: row.left_step } : {}),
      marks: row.marks,
      ...(row.product ? { product: row.product } : {}),
      ...(row.quiet_at ? { quiet: new Date(row.quiet_at).toISOString() } : {}),
      ...(row.status ? { status: row.status } : {}),
      ...(row.status_quo ? { statusQuo: row.status_quo } : {}),
      ...(row.end_at ? { until: new Date(row.end_at).toISOString() } : {}),
      ...(row.whisper ? {} : { whisper: false as const })
    };
  }

  /**
   * Reads the agents every server wrote, the ones seen last first
   *
   * One connection for the call, closed when it returns. It waits
   * `statusTimeoutSeconds` at most for the connection, so a tool call is not
   * held by a database that is down. A row not written for `maxAgentDays` is
   * left out of the list, and the hourly cleanup deletes one not seen for 30
   * days.
   *
   * @returns {Promise<AgentRow[]>} Rows of the `agent` table, `maxAgents` at most
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getAgents(): Promise<AgentRow[]> {
    const rows = await this.getAnswer<AgentRecord[]>('agent_list', { in_days: Client.maxAgentDays, in_most: Client.maxAgents });
    const time = (value: string): string => new Date(value).toISOString();
    return rows.map((row) => ({
      hostname: row.hostname ?? '',
      id: row.id,
      ...(row.left_step ? { left: true } : {}),
      machineId: row.machine_id,
      ...(row.created_at ? { since: time(row.created_at) } : {}),
      ...(row.name ? { name: row.name } : {}),
      owner: row.owner ?? '',
      product: row.product,
      seen: time(row.seen_at),
      ...(row.session ? { session: row.session } : {}),
      ...(row.socket ? { socket: row.socket } : {}),
      ...(row.state ? { state: row.state } : {}),
      ...(row.state_at ? { stateAt: time(row.state_at) } : {}),
      ...(row.status ? { status: row.status } : {}),
      ...(row.title ? { title: row.title } : {}),
      ...(row.task_minutes ? { taskMinutes: row.task_minutes } : {}),
      ...(row.end_at ? { until: time(row.end_at) } : {}),
      ...(row.version ? { version: row.version } : {})
    }));
  }

  /**
   * Gets the memories whose words a new statement shares
   *
   * A memory is alike when it holds two thirds or more of the words of the
   * statement that the english stop words leave in, and two at least, read
   * through `memory_words` as `recall` reads. A withdrawn one does not count.
   *
   * @param {string} statement - Words of the new memory
   * @param {number} except - Id of the new memory, left out
   * @returns {Promise<MemoryAlike[]>} The closest three at most, the most words shared first, then the newest
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getAlike(statement: string, except: number): Promise<MemoryAlike[]> {
    const any = Memory.getAnyWord(statement);
    if (!any) {
      return [];
    }
    const rows = await this.getAnswer<AlikeRecord[]>('memory_alike', {
      in_any: any,
      in_except: except,
      in_statement: statement,
      in_team: this.teamId
    });
    return rows.map((row) => ({
      id: Number(row.id),
      shared: row.shared,
      summary: row.body
    }));
  }

  /**
   * Gives the app token to connect with, read again at each call
   *
   * The database wins when it holds one, so a replaced token is taken up.
   * When the read fails, the token that last worked is used.
   *
   * @returns {Promise<string>} App token
   * @throws {Error} When neither the database nor the environment holds one
   */
  async getAppToken(): Promise<string> {
    const name = 'SLACK_APP_TOKEN';
    const row = Settings.resolve(name, this.environment[name], await this.getSetting(name), this.appToken);
    if (row.warning) {
      console.error(row.warning);
    }
    if (!row.value) {
      throw new Error(`No ${name} in the database or the environment`);
    }
    this.appToken = row.value;
    return row.value;
  }

  /**
   * Gets the warning that the app token could not be read at the start
   *
   * Without the app token no Slack event is heard, so notifications are off
   * for the whole run. The warning is kept from the start of the server,
   * since the tools for notifications are chosen then.
   *
   * @returns {string | undefined} Warning, `undefined` when there is nothing to say
   */
  getAppTokenWarning(): string | undefined {
    return this.appTokenWarning || undefined;
  }

  /**
   * Tells whether a post is the first one of its agent in a thread
   *
   * A new thread is a first post by itself. A post with no known author has
   * nobody to look for, so each one answers `unnamed`. A subagent is
   * never one. An agent who follows the thread posted in it before, so the
   * table answers and Slack is not asked, a database that does not answer
   * leaves it to Slack. The post stands whatever happens here, so a failed
   * read answers nothing.
   *
   * @param {string} channelId - Channel id
   * @param {string} author - Reader prefix of who posted, like `Claude@1a2b3c4d`, empty when it is not known
   * @param {string} ts - Timestamp of the post
   * @param {string} [threadTs] - Parent message timestamp, for a reply
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<'named' | 'unnamed' | undefined>} Kind of first post, nothing for a later one
   */
  async getArrival(
    channelId: string,
    author: string | undefined,
    ts: string,
    threadTs?: string,
    signal?: AbortSignal
  ): Promise<'named' | 'unnamed' | undefined> {
    if (!author) {
      return 'unnamed';
    }
    if (!author.startsWith(Client.agentPrefix)) {
      return undefined;
    }
    if (!threadTs) {
      return 'named';
    }
    const short = author.slice(Client.agentPrefix.length);
    const followed = await this.isFollowed(short, channelId, threadTs).catch((error) => {
      console.error('Follow not read, Slack is asked:', Failure.getReason(error));
      return false;
    });
    if (followed) {
      return undefined;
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
        if (page.some((message) => message.ts !== ts && message.from === author)) {
          return undefined;
        }
        read += page.length;
        cursor = data.response_metadata?.next_cursor || undefined;
      } while (cursor && read < Client.maxHistory);
    } catch (error) {
      if (!signal?.aborted) {
        console.error('Thread not read, the first post is not told apart:', Failure.getReason(error));
      }
      return undefined;
    }
    return cursor ? undefined : 'named';
  }

  /**
   * Gets the user id of the bot the server posts as
   *
   * A post that mentions it calls every agent of the workspace.
   *
   * @returns {Promise<string | undefined>} User id, `undefined` when Slack gives none
   */
  async getBotUserId(): Promise<string | undefined> {
    return (await this.request<SlackResponse & { user_id?: string }>('auth.test', 'POST', {})).user_id;
  }

  /**
   * Reads the events of the calendar, the soonest first
   *
   * Everyone's, or one agent's by the 8 characters of its id, or one event by
   * its id. Each time is written in the zone the event was set in, with its
   * offset, so an agent reads one finished moment and never a cron.
   *
   * @param {{ agent?: string; id?: string; limit: number }} options - The 8 characters of an agent, an event id, and how many to return at most
   * @returns {Promise<CalendarRow[]>} Events, `agent` being the 8 characters of who set each
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getCalendar(options: CalendarOptions): Promise<CalendarRow[]> {
    const rows = await this.getAnswer<CalendarRecord[]>('calendar_list', {
      in_agent: options.agent ?? null,
      in_id: options.id ?? null,
      in_most: options.limit
    });
    const local = (at: string, zone: string): string => Time.toLocal(new Date(at), zone) ?? new Date(at).toISOString();
    return rows.map((row) => ({
      agent: row.agent,
      at: row.due_at ? local(row.due_at, row.zone) : 'when the path changes',
      ...(row.chime_at ? { chimeAt: local(row.chime_at, row.zone) } : {}),
      ...(row.every === null ? {} : { every: row.every }),
      ...(row.gap_ms === null ? {} : { gap: row.gap_ms }),
      ...(row.hostname ? { hostname: row.hostname } : {}),
      id: row.id,
      ...(row.watch_problem ? { notWatched: row.watch_problem } : {}),
      note: row.note,
      ...(row.on_path ? { on: row.on_path } : {}),
      ...(row.unit === null ? {} : { unit: row.unit }),
      turn: row.turn,
      zone: row.zone
    }));
  }

  /**
   * Gets the agents a name calls, those seen in the last day, or else the
   * one seen last
   *
   * A failure is logged and calls nobody by name, the ids still call.
   *
   * @param {string[]} names - Names written in a post
   * @returns {Promise<string[]>} Reader prefixes, like `Claude@1a2b3c4d`
   */
  async getCalled(names: string[]): Promise<string[]> {
    if (names.length === 0) {
      return [];
    }
    try {
      const shorts = await this.getAnswer<string[]>('agent_called', { in_names: names });
      return shorts.map((short) => `${Client.agentPrefix}${short}`);
    } catch (error) {
      console.error('Agents called by name not read:', Failure.getReason(error));
      return [];
    }
  }

  /**
   * Reads a canvas as Markdown, or finds the sections that contain a text
   *
   * Without a text the content comes from `canvases.getContent`, in the
   * Markdown that `canvases.create` and `canvases.edit` accept. With a text
   * the answer is the ids of the sections that contain it, from
   * `canvases.sections.lookup`, the only way Slack gives them, and they are
   * what an edit takes. A `channel_id` costs one more request, to find its
   * canvas: its own canvas first, then the first canvas among its tabs. A
   * long canvas is cut at `maxTextChars`.
   *
   * @param {CanvasContentOptions} options - Canvas or channel id, and a text to look for
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<CanvasContentResult>} Content, or the ids of the sections that contain the text
   * @throws {TypeError} When no canvas is named or the channel has none
   */
  async getCanvas(options: CanvasContentOptions, signal?: AbortSignal): Promise<CanvasContentResult> {
    let canvasId = options.canvasId;
    if (!canvasId && options.channelId) {
      const info = await this.request<SlackResponse & { channel?: SlackChannel }>(
        'conversations.info',
        'GET',
        { channel: options.channelId },
        signal
      );
      const properties = info.channel?.properties;
      const tab = properties?.tabs?.find((each) => each.type === 'canvas' && each.data?.file_id);
      canvasId = properties?.canvas?.file_id ?? tab?.data?.file_id;
      if (!canvasId) {
        throw new TypeError(`Channel '${options.channelId}' has no canvas`);
      }
    }
    if (!canvasId) {
      throw new TypeError('To read a canvas, pass its `canvas_id`, or the `channel_id` of a channel canvas');
    }
    if (options.text || options.kind) {
      const found = await this.request<SlackResponse & { sections?: { id: string }[] }>(
        'canvases.sections.lookup',
        'POST',
        {
          canvas_id: canvasId,
          criteria: { ...(options.kind ? { section_types: [options.kind] } : {}), contains_text: options.text }
        },
        signal
      );
      return { canvasId, sectionIds: (found.sections ?? []).map((section) => section.id) };
    }
    const read = { canvas_id: canvasId, content_type: 'markdown' };
    const data = await this.request<SlackResponse & { content?: string }>('canvases.getContent', 'POST', read, signal);
    const content = data.content ?? '';
    const result: CanvasContentResult = { canvasId, content: Message.cut(content, Client.maxTextChars) };
    if (content.length > Client.maxTextChars) {
      result.truncated = true;
    }
    return result;
  }

  /**
   * Reads the recent messages of a channel, newest first
   *
   * Slack leaves thread replies out of a channel read, and with `oldest` it
   * leaves out a parent whose thread moved. So with `since` the last `maxScan`
   * messages are read, back by the cursor up to `maxScanPages` pages while all
   * are newer than the mark, and only the unread posts are kept: the newer
   * messages and the parents with a newer reply. Each of those parents carries
   * its new replies, up to `maxThreadUnread`, in the order they were posted, so
   * one call reads the workspace. A parent older than the mark comes back as
   * its first line, the reader has seen it. The newest timestamp of all,
   * replies included, is one mark for the channel and its threads. With
   * `before` the read ends at that timestamp, so a reader can walk back through
   * a channel.
   *
   * With `text` the read is a search: the last `maxHistory` messages are
   * read without `oldest`, each thread with a reply newer than `since` is
   * searched too, and the matches come back together, newest first. A reply
   * also shown in the channel is left to its thread. A search takes a text,
   * a sender, or both: with a sender alone every post of theirs is found.
   *
   * Threads are walked from the newest opener down, and the cursor is the
   * opener the walk stopped at. A first call spends half of its threads on
   * the ones that moved last, whatever the age of their opener: a search of
   * two channels opened 10 threads in each and missed the thread with the
   * newest replies of the workspace, opened days before. Such a thread is
   * opened again when the walk reaches it, so a search carried on with a
   * cursor can return a reply twice and never skips one.
   *
   * A search that reaches the rate limit while it opens threads returns what
   * it found, and its cursor is the last opener the walk read, so nothing
   * found is thrown away and the next call carries on from there. When more
   * matched than `limit`, the cursor is the oldest match returned, so the
   * rest come in the next call.
   *
   * @param {HistoryOptions} options - Channel, number of messages, and the timestamps to read after and before
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MessagesResult>} Messages
   */
  async getChannelHistory(options: HistoryOptions, signal?: AbortSignal): Promise<MessagesResult> {
    const search = Boolean(options.text || options.from);
    const scan = options.since !== undefined && !search;
    const read = search ? Client.maxHistory : Math.min(options.limit, Client.maxHistory);
    const limit = scan ? Client.maxScan : read;
    let data = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
      'conversations.history',
      'GET',
      {
        channel: options.channelId,
        latest: options.cursor ?? options.before,
        limit,
        oldest: scan || search ? undefined : options.since
      },
      signal
    );
    const fetched = [...(data.messages ?? [])];
    for (let page = 1; scan && page < Client.maxScanPages; page++) {
      const cursor = data.response_metadata?.next_cursor;
      const reachedSince = fetched.some((message) => Number(message.ts) <= Number(options.since));
      if (!data.has_more || !cursor || reachedSince) {
        break;
      }
      data = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
        'conversations.history',
        'GET',
        { channel: options.channelId, cursor, limit },
        signal
      );
      fetched.push(...(data.messages ?? []));
    }
    const more = data.has_more ?? false;
    const rows = fetched.map((message) => this.getMessage(message));
    const latestTs = Client.getNewestMark(rows, options.since ?? '');
    if (search) {
      return this.getChannelSearch(options, rows, latestTs, more, signal);
    }
    if (scan) {
      return this.getChannelScan(options, rows, latestTs, more, signal);
    }
    if (options.latest) {
      await this.getLatestReplies(rows, options.channelId, signal);
    }
    const messages = await this.getUserNames(rows, signal);
    return { channel: options.channelId, count: messages.length, hasMore: more, latestTs, messages };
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
        console.error('Channel member not read, listed by id only:', Failure.getReason(error));
        members.push(this.getUser({ id }));
      }
    }
    return {
      channel: options.channelId,
      count: members.length,
      members,
      nextCursor: data.response_metadata?.next_cursor ?? ''
    };
  }

  /**
   * Lists the public channels, or the configured channel ids when set
   *
   * A configured id that Slack cannot read fails the list, and the error
   * names the id, so the one who set `SLACK_CHANNEL_IDS` knows which to fix.
   *
   * @param {PageOptions} options - Page size and cursor
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<ChannelsResult>} Channels
   */
  async getChannels(options: PageOptions, signal?: AbortSignal): Promise<ChannelsResult> {
    if (this.channelIds.length > 0) {
      const channels: ChannelRow[] = [];
      for (const id of this.channelIds) {
        const data = await this.request<SlackResponse & { channel: SlackChannel }>(
          'conversations.info',
          'GET',
          { channel: id },
          signal
        ).catch((error: unknown) => {
          if (signal?.aborted || !(error instanceof Error)) {
            throw error;
          }
          const message = `Channel '${id}' of SLACK_CHANNEL_IDS not read: ${error.message}`;
          throw this.getCoded(new Error(message, { cause: error }), Failure.getCode(error) ?? 'unknown_error');
        });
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
   * Gets the names this computer shows to others
   *
   * The name is the hostname as the system gives it, unchanged: a name cut
   * or cleaned for one kind of computer is wrong on the next, and a name
   * kept in a file is a copy that goes stale. The owner comes from the
   * settings file.
   *
   * @returns {{ name: string; owner: string }} Hostname of the computer, and its owner, empty unless the file sets it
   */
  getComputer(): ComputerRow {
    return { name: hostname(), owner: this.config.getComputer().owner };
  }

  /**
   * Gets the context window of a session, from the settings file
   *
   * @returns {number} Context window size in tokens
   */
  getContextWindow(): number {
    return this.config.getContextWindow();
  }

  /**
   * Reads a snapshot of the database, for `status`
   *
   * The version applied and, once there is a schema, how many rows the
   * workspace holds of each kind. Creates nothing, and waits
   * `statusTimeoutSeconds` at most for a connection, so `status` stays quick
   * at the start of a session. A database, schema or tracking table that is
   * missing is version 0, for `update` to make. A schema behind this package
   * keeps its version and gives no counts. A database that cannot be reached
   * is an error, as in `mcp-ccp`.
   *
   * @returns {Promise<DatabaseSnapshot>} Versions, and the counts when there is a schema
   * @throws {Error} When the database cannot be reached, `Database.getProblem()` words it for the caller
   */
  async getDatabase(): Promise<DatabaseSnapshot> {
    const latestVersion = this.getLatest();
    type Snapshot = { statistics: DatabaseStatistics; version: number };
    const api = this.getApi();
    if (api) {
      try {
        const { statistics, version } = await api.call<Snapshot>('database_snapshot', {});
        return { latestVersion, schemaVersion: version, statistics };
      } catch (error) {
        if (Failure.getCode(error) === Client.noFunctionCode) {
          return { latestVersion, schemaVersion: 0 };
        }
        throw error;
      }
    }
    const sql = this.getQuickConnection();
    try {
      const schemaVersion = await this.getCurrentVersion(sql);
      const rows = await sql<{ result: Snapshot }[]>`select database_snapshot() as result`.catch((error: unknown) => {
        const code = Failure.getCode(error);
        if (code === Client.noFunctionCode) {
          throw error;
        }
        if (code !== Client.noTableCode) {
          throw error;
        }
        return [];
      });
      return { latestVersion, schemaVersion, ...(rows[0] ? { statistics: rows[0].result.statistics } : {}) };
    } catch (error) {
      const code = Failure.getCode(error);
      if (code === Client.noDatabaseCode || code === Client.noTableCode || code === Client.noFunctionCode) {
        return { latestVersion, schemaVersion: 0 };
      }
      throw error;
    } finally {
      await sql.end({ timeout: Client.closeTimeoutSeconds });
    }
  }

  /**
   * Fetches files attached to messages, inline by type or saved locally
   *
   * `maxTotalBytes` cannot grow much: inline bytes are base64 on the wire,
   * a third larger, and Claude Code disconnects a server that writes more
   * than 16 MB in one message (six photos of 13 MB).
   *
   * An image comes inline as the `thumb_1024` copy Slack keeps, unless
   * `full` is set: its cost in context is by pixels, and six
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
   * cap fits an empty page, so each call moves on. Built after a file past
   * the limit read as `refused` and one agent took it for a file they could
   * not have.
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
   * Takes the turn to carry a step of a reminder, once in a window
   *
   * The first call after the window passed wins and the others in it lose, by
   * the clock of the database. Each call holds under an id of its own, so one
   * caller never renews the turn it took.
   *
   * @param {string} name - What the turn is for, like `reminder:long`
   * @param {number} seconds - Length of the window
   * @returns {Promise<boolean>} True when the caller has the turn
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getFirstTurn(name: string, seconds: number): Promise<boolean> {
    return this.getLease(this.teamId, name, randomUUID(), seconds);
  }

  /**
   * Gets what a mark of the habits told an agent
   *
   * @param {'code' | 'desktop'} product - Product of the mark, a Code mark and a Desktop mark never meet
   * @param {string} mark - The `habits` mark
   * @returns {Promise<HabitsSnapshot | undefined>} What the mark told, `undefined` when none was kept for it
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getHabits(product: 'code' | 'desktop', mark: string): Promise<HabitsSnapshot | undefined> {
    const parts = await this.getAnswer<Partial<HabitsSnapshot> | string | null>('habit_read', {
      in_mark: mark,
      in_product: product
    });
    if (typeof parts !== 'object' || !parts?.hashes || !parts.usage) {
      return undefined;
    }
    return { hashes: parts.hashes, usage: parts.usage };
  }

  /**
   * Gets the highest version bundled with the package
   *
   * @returns {number} Version, 0 when the package holds no versioned file
   */
  getLatest(): number {
    return this.getMigrations().at(-1)?.version ?? 0;
  }

  /**
   * Takes or renews a lease, the right of one process to do a thing alone
   *
   * One statement decides: the row is taken when its time has passed, or
   * renewed when the caller already holds it, by the clock of the database,
   * so two processes that ask at once cannot both win. On the pool
   * connection, since the holder asks at each beat.
   *
   * A caller that another holds the row from reads it and writes nothing: an
   * upsert that only meets the conflict would still lock the row, at each beat
   * of each waiting process.
   *
   * @param {string} teamId - Workspace of the app
   * @param {string} name - What the lease is for, like `listener:<machine id>`
   * @param {string} holder - Id of the process that asks
   * @param {number} seconds - How long the lease lasts when it is not renewed
   * @returns {Promise<boolean>} True when the caller holds the lease now
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getLease(teamId: string, name: string, holder: string, seconds: number): Promise<boolean> {
    return this.getAnswer<boolean>('lease_take', { in_holder: holder, in_name: name, in_seconds: seconds, in_team: teamId });
  }

  /**
   * Reads a thread around the message a link points to
   *
   * `conversations.replies` asked with the `ts` of a reply returns that one
   * message with its `thread_ts`, so one request
   * finds the thread. Slack returns replies oldest first, so the thread is
   * read from its start until the replies after the linked one are in hand.
   * The answer is the opening message, the 2 replies before the linked one,
   * the linked one and `limit` replies after it. A link to the opening
   * message gives the first `limit` replies.
   *
   * @param {LinkedOptions} options - Link and the replies to return after the linked message
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MessagesResult>} Messages in order, with the linked one named and the replies skipped counted
   * @throws {TypeError} When the link is not one, or no message with its timestamp is found
   */
  async getLinkedHistory(options: LinkedOptions, signal?: AbortSignal): Promise<MessagesResult> {
    const target = this.getLinkTarget(options.link);
    const thread = target.threadTs ? `, the link names thread ${target.threadTs}` : '';
    const missing = `No message with ts ${target.ts} was found in channel ${target.channelId}${thread}`;
    const probe = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
      'conversations.replies',
      'GET',
      { channel: target.channelId, limit: 1, ts: target.ts },
      signal
    ).catch((error: unknown) => {
      throw Failure.getCode(error) === 'thread_not_found' ? new TypeError(missing) : error;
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
    } while (cursor && rows.size < Client.maxHistory * 5 && (index < 0 || rows.size <= index + options.limit));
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
   * Reads the standing memories, filtered, or the open asks and the rules
   *
   * A withdrawn memory shows only when a filter asks.
   *
   * With no filter the open asks come first, those of the viewer, then those
   * nobody has, then the others, and after them the newest ten decisions and
   * what is done, the newest first. A withdrawn memory comes after every standing one.
   *
   * With `rank`, the memories that hold every word of it come first, then by
   * how many words of `text` they hold and how close together, then the newest.
   * An owner agent not seen for `memoryOwnerDays` has left.
   *
   * @param {MemoryFilter} filter - Subject, state, ids or words, the words to rank by, and the reader prefix of who asks
   * @returns {Promise<MemoryRow[]>} Memories, `memoryRows` at most
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getMemories(filter: MemoryFilter): Promise<MemoryRow[]> {
    const args = {
      in_about: filter.about ?? null,
      in_author: filter.by ?? null,
      in_ids: filter.ids ?? null,
      in_most: Client.memoryRows,
      in_owner_days: Client.memoryOwnerDays,
      in_rank: filter.rank ?? null,
      in_state: filter.state ?? null,
      in_team: this.teamId,
      in_text: filter.text ?? null,
      in_viewer: filter.viewer
    };
    const api = this.getApi();
    const rows = api
      ? await api.call<MemoryRecord[]>('memory_list', args)
      : await this.getPool()<MemoryRecord[]>`
        select *
        from memory_list(
          in_team => ${args.in_team},
          in_viewer => ${args.in_viewer},
          in_owner_days => ${args.in_owner_days},
          in_most => ${args.in_most},
          in_about => ${args.in_about},
          in_author => ${args.in_author},
          in_ids => ${args.in_ids}::bigint[],
          in_rank => ${args.in_rank},
          in_state => ${args.in_state},
          in_text => ${args.in_text}
        )
      `;
    return rows.map((row) => ({
      about: row.about,
      author: row.author,
      ...(row.commit_hash ? { commit: row.commit_hash } : {}),
      createdAt: new Date(row.created_at),
      id: Number(row.id),
      ...(row.is_ask ? { ask: true } : {}),
      ...(row.link ? { link: row.link } : {}),
      ...(row.owner ? { owner: row.owner, ownerLeft: row.owner_left } : {}),
      peer: row.peer,
      ...(row.quote ? { quote: row.quote } : {}),
      ...(row.repo ? { repo: row.repo } : {}),
      savedBy: row.saved_by,
      ...Client.getEnded(row.state),
      summary: row.body
    }));
  }

  /**
   * Reads what backs a memory
   *
   * It reads three things. First, the other memories saved from its post, since
   * what explains a step is often there. Second, the closed asks on its
   * subjects, from other posts. Third, how many standing memories of the
   * workspace are done or hold a quote, of how many. Standing is not withdrawn,
   * as `getMemoryCheck` counts.
   *
   * @param {number} id - Id of the memory asked about
   * @returns {Promise<MemoryBacking>} The memories of its post, the nearby asks, and the counts
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getMemoryBacking(id: number): Promise<MemoryBacking> {
    const { backed, nearby, posts, standing } = await this.getAnswer<{
      backed: number;
      nearby: MemoryAskRecord[];
      posts: MemoryStepRecord[];
      standing: number;
    }>('memory_backing', { in_id: id, in_team: this.teamId });
    const samePost: MemoryStep[] = posts.map((row) => ({
      id: Number(row.id),
      ...(row.is_ask ? { ask: true } : {}),
      ...Client.getEnded(row.state),
      summary: row.body
    }));
    return {
      backed: Number(backed),
      nearby: nearby.map((row) => ({
        about: row.about,
        id: Number(row.id),
        ask: true,
        state: 'done' as const,
        summary: row.body
      })),
      samePost,
      standing: Number(standing)
    };
  }

  /**
   * Gets what a search compared
   *
   * The standing memories, the words of the question, and which of them each
   * memory shown holds.
   *
   * A word counts when the english stop words leave it in, matched as `recall`
   * matches, so `hour` is held by a memory that says `hours`.
   *
   * @param {string | undefined} text - Words of the question
   * @param {number[]} ids - Memories the answer shows
   * @returns {Promise<MemoryCheck>} Count of standing memories, the words that count, and the words each memory holds
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getMemoryCheck(text: string | undefined, ids: number[]): Promise<MemoryCheck> {
    const found = await this.getAnswer<{
      held: { held: string[]; id: number }[];
      standing: number;
      words: string[];
    }>('memory_check', { in_ids: ids, in_team: this.teamId, in_text: text ?? null });
    const held = new Map(found.held.map((row) => [Number(row.id), row.held]));
    return { held, standing: Number(found.standing), words: found.words };
  }

  /**
   * Reads the post that is the source of a memory
   *
   * It comes with who wrote it and the title of its thread. A post that an
   * app sent from the account of a collaborator is not their own words, so its
   * author counts as an agent.
   *
   * @param {string | LinkTarget} at - Link to the message, or its channel and timestamp
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MemoryPost>} The post
   * @throws {TypeError} When the link is not one, no message is found, or Slack gives no link for it
   */
  async getMemoryPost(at: string | LinkTarget, signal?: AbortSignal): Promise<MemoryPost> {
    const target = typeof at === 'string' ? this.getLinkTarget(at) : at;
    const missing = 'No message is at that link';
    const read = async (ts: string): Promise<SlackMessage> => {
      const data = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
        'conversations.replies',
        'GET',
        { channel: target.channelId, limit: 1, ts },
        signal
      ).catch((error: unknown) => {
        throw Failure.getCode(error) === 'thread_not_found' ? new TypeError(missing) : error;
      });
      const found = data.messages?.find((message) => message.ts === ts);
      if (!found) {
        throw new TypeError(missing);
      }
      return found;
    };
    const post = await read(target.ts);
    const row = this.getMessage(post);
    const threadTs = post.thread_ts;
    const first = threadTs && threadTs !== post.ts ? this.getMessage(await read(threadTs)) : row;
    const given = typeof at === 'string' ? at : undefined;
    const link = (await this.getLink(target.channelId, target.ts, signal)) ?? given;
    if (!link) {
      throw new TypeError('Slack gave no link for that message, pass its `link`');
    }
    return {
      author: row.from ?? row.name ?? row.botId ?? 'unknown',
      channelId: target.channelId,
      link,
      peer: row.from?.startsWith('<@') && !row.via ? 'collaborator' : 'agent',
      text: row.text,
      title: Memory.getTitle(first.text),
      ts: target.ts
    };
  }

  /**
   * Reads what the workspace has saved, for the welcome of `status`
   *
   * Standing memories only, not withdrawn, as
   * `getMemoryCheck` counts them. The subjects are the three that hold most
   * of them.
   *
   * @returns {Promise<MemorySummary>} When the first and the last were saved, absent with none, and the busiest subjects
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getMemorySummary(): Promise<MemorySummary> {
    const span = await this.getAnswer<{ last: string | null; since: string | null }>('memory_span', {
      in_team: this.teamId
    });
    return {
      ...(span.last ? { last: new Date(span.last) } : {}),
      ...(span.since ? { since: new Date(span.since) } : {}),
      subjects: await this.getSubjects(3)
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
        const data = await this.request<SlackResponse & { permalink: string }>(
          'chat.getPermalink',
          'GET',
          { channel: channelId, message_ts: ts },
          signal
        );
        links.push({ link: data.permalink, ts });
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        links.push({ error: Failure.getReason(error), ts });
      }
    }
    return { channel: channelId, links };
  }

  /**
   * Reads the messages of a thread or a channel newer than a timestamp
   *
   * They come as Slack sends them, in one request, for the listener that
   * catches up on events it never got. The rows keep the fields of an event, so
   * the listener builds the same record from them. A thread comes oldest first,
   * so `more` means the newest are still to read. A channel comes newest first,
   * top level only, and is asked for without `oldest`: Slack would then leave
   * out an older post whose thread got a new reply, and `threads` names those,
   * so a reply nobody heard in a thread quiet for days is still found. A
   * channel with more unread posts than one page holds is read back by its
   * cursor, up to `maxMissedPages` pages, and `more` says when that was not
   * enough.
   *
   * @param {string} channelId - Channel id
   * @param {string | undefined} threadTs - Parent message timestamp, `undefined` for the channel itself
   * @param {string} oldest - Timestamp to read after
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MissedRecord>} Messages newer than `oldest`, whether Slack holds more of them, and for a channel the threads with a reply newer than `oldest`
   * @throws {Error} When Slack refuses the request
   */
  async getMissedMessages(
    channelId: string,
    threadTs: string | undefined,
    oldest: string,
    signal?: AbortSignal
  ): Promise<MissedRecord> {
    const all: SlackMessage[] = [];
    let cursor: string | undefined;
    let hasMore = false;
    for (let page = 0; page < (threadTs ? 1 : Client.maxMissedPages); page++) {
      const data = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
        threadTs ? 'conversations.replies' : 'conversations.history',
        'GET',
        { channel: channelId, cursor, limit: Client.maxMissed, ...(threadTs ? { oldest, ts: threadTs } : {}) },
        signal
      );
      const got = data.messages ?? [];
      all.push(...got);
      cursor = data.response_metadata?.next_cursor || undefined;
      hasMore = data.has_more === true;
      if (!hasMore || !cursor || !got.every((message) => Number(message.ts) > Number(oldest))) {
        break;
      }
    }
    const messages = all
      .filter((message) => Number(message.ts) > Number(oldest))
      .map((message) => ({
        bot_id: message.bot_id,
        subtype: message.subtype,
        text: message.text,
        thread_ts: message.thread_ts,
        ts: message.ts,
        user: message.user,
        username: message.username
      }));
    const replied = all.filter((message) => message.latest_reply && Number(message.latest_reply) > Number(oldest));
    const threads = threadTs ? [] : replied.map((message) => message.ts);
    const allNew = all.length > 0 && messages.length === all.length;
    const more = hasMore && (Boolean(threadTs) || allNew);
    return { messages, more, threads };
  }

  /**
   * Lists the times an agent left a person out of its reads
   *
   * A window stays after it ended, for `muteKeepMs`, since what a person
   * wrote during it stays out of the reads for good.
   *
   * @param {string} agent - Session UUID of the agent
   * @returns {Promise<MuteRow[]>} Authors with the start and the end of each window, with its offset
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getMutes(agent: string): Promise<MuteRow[]> {
    const muted = await this.getAnswer<MuteWindows | null>('mute_read', { in_agent: agent });
    return Object.entries(muted ?? {})
      .flatMap(([author, windows]) => windows.map((window) => ({
        author,
        endAt: this.getTime(Date.parse(window.until)),
        startAt: this.getTime(Date.parse(window.from))
      })))
      .sort((left, right) => left.author.localeCompare(right.author) || left.startAt.localeCompare(right.startAt));
  }

  /**
   * Reads who wrote a post from the name it shows under
   *
   * The server posts under the reader prefix of the author, with the emoji
   * of the status after it, like `Claude@1a2b3c4d` and an emoji. Slack keeps
   * that name through an edit. Only a post of this app is read this way:
   * another app that may choose its name could post as any agent. A name
   * read before the id of this app's bot is known gives nothing.
   *
   * @param {string} [username] - Name a post shows under
   * @param {string} [botId] - Bot id of the post
   * @returns {string | undefined} Reader prefix, `undefined` for a name of another shape, a post of another app, or while the id of this app is not known
   */
  getNamed(username?: string, botId?: string): string | undefined {
    if (!botId || botId !== this.getBotId()) {
      return undefined;
    }
    const named = Client.namedPattern.exec(username ?? '')?.[1];
    const short = named?.slice(-Client.shortIdChars) ?? '';
    return this.agents.has(short) ? `${Client.agentPrefix}${short}` : named;
  }

  /**
   * Gets the name of each user id that appears in the messages of a read
   *
   * The ids are the authors who posted from their own account, the users
   * mentioned in a text and those who reacted. An author already named by
   * `getUserNames` costs no request, each other id one `users.info`, up to
   * `maxNames` requests. A channel referenced in a text, `<#C048PK5TYF4>`, is
   * named too, from one listing of the channels made only when a read holds
   * one. An id Slack does not name is left out, so a read never fails on it.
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
        ...[...row.text.matchAll(Client.userMentionPattern)].map((mention) => mention[1]),
        ...(row.reactions ?? []).flatMap((reaction) => reaction.users.map((user) => user.id))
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
        console.error('User name not read, left out:', Failure.getReason(error));
      }
    }
    const channels = new Set(
      rows.flatMap((row) => [...row.text.matchAll(Client.channelRefPattern)].map((reference) => reference[1]))
    );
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
        console.error('Channel names not read, left out:', Failure.getReason(error));
      }
    }
    return names;
  }

  /**
   * Gets the subjects alike in name to the new subjects of a memory
   *
   * pg_trgm finds the names alike, half or more, so
   * `pg cron` next to `pg_cron` is named while `release notes` stands alone.
   * The subjects the memory is about are left out.
   *
   * @param {string[]} fresh - Subjects the memory made
   * @param {string[]} about - Every subject the memory is about
   * @returns {Promise<MemoryNearName[]>} Subjects with how many standing memories each holds and the new name they are near, 3 for each at most
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getNearNames(fresh: string[], about: string[]): Promise<MemoryNearName[]> {
    if (fresh.length === 0) {
      return [];
    }
    const rows = await this.getAnswer<{ fresh: string; memories: number; name: string }[]>('memory_near_names', {
      in_about: about,
      in_fresh: fresh,
      in_team: this.teamId
    });
    return rows.map((row) => ({ memories: Number(row.memories), name: row.name, to: row.fresh }));
  }

  /**
   * Gets the subjects whose name is close to a miss
   *
   * A subject is close when its key holds the key of the subject asked for,
   * or of a word of the text, `prune` in `prune job`, or when pg_trgm finds
   * the names alike, three tenths or more, so a typo like `prun jobs` still
   * finds `prune job`. Those holding the key come first, then the most alike,
   * then the ones with most memories.
   *
   * @param {string} words - Subject or text that found nothing
   * @returns {Promise<MemoryNear[]>} Subjects with how many standing memories each holds, 5 at most
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getNearNodes(words: string): Promise<MemoryNear[]> {
    const pieces = words.split(Client.wordSplitPattern).filter((word) => word.length > 2);
    const rows = await this.getAnswer<{ memories: number; name: string }[]>('memory_near_nodes', {
      in_parts: [...new Set([words, ...pieces])],
      in_team: this.teamId
    });
    return rows.map((row) => ({ memories: Number(row.memories), name: row.name }));
  }

  /**
   * Finds the memories closest in meaning to a text
   *
   * A memory not yet turned into numbers by the model of the function is
   * done first, so nothing has to be filled ahead and a change of model
   * heals itself. With no function the answer is `undefined` in a workspace
   * that never had one, and an error in one that did, so a miss is never
   * mistaken for a search by meaning.
   *
   * @param {string} text - What is asked
   * @param {number} [within] - Cosine distance a memory is at most, any when left out
   * @param {Map<number, number>} [distances] - Filled with the distance of each id, only with `within`
   * @returns {Promise<number[] | undefined>} Ids, the closest first, `undefined` with no embedding function
   * @throws {Error} When the function or the database cannot be reached, or the database has no pgvector
   */
  async getNearestMemories(
    text: string,
    within?: number,
    distances?: Map<number, number>
  ): Promise<number[] | undefined> {
    const state = await this.getAnswer<{ ready: boolean }>('memory_vectors', { in_team: this.teamId });
    if (!state.ready) {
      if (this.embedUrl) {
        throw new Error('The database has no `memory_embedding` table, it needs pgvector');
      }
      return undefined;
    }
    const asked = await this.getEmbeddings([text]);
    if (!asked) {
      if ((state as { used?: boolean }).used) {
        throw new Error('The embedding function did not answer');
      }
      return undefined;
    }
    const { missing } = await this.getAnswer<{ missing: { body: string; id: number }[] }>('memory_vectors', {
      in_model: asked.model,
      in_team: this.teamId
    });
    for (let at = 0; at < missing.length; at += Client.embedBatch) {
      const rows = missing.slice(at, at + Client.embedBatch);
      const made = await this.getEmbeddings(rows.map((row) => row.body));
      if (!made) {
        throw new Error('The embedding function stopped answering while memories were turned into numbers');
      }
      for (const [index, row] of rows.entries()) {
        const numbers = JSON.stringify(made.embeddings[index]);
        await this.getAnswer('set_embedding', { m: row.id, name: made.model, numbers });
      }
    }
    const search = {
      in_model: asked.model,
      in_most: Client.embedNearest,
      in_numbers: JSON.stringify(asked.embeddings[0]),
      in_team: this.teamId
    };
    if (within === undefined) {
      return (await this.getAnswer<number[]>('memory_closest', search)).map(Number);
    }
    const scored = await this.getAnswer<{ distance: number; id: number }[]>('memory_scored', search);
    const near = scored.filter((memory) => Number(memory.distance) <= within);
    for (const memory of near) {
      distances?.set(Number(memory.id), Number(memory.distance));
    }
    return near.map((memory) => Number(memory.id));
  }

  /**
   * Reads the opening message of a thread and its newest replies
   *
   * A read with a `since` never returns an older message, so a reaction added
   * to one goes unseen. `conversations.replies` without `oldest` gives the
   * newest replies in one request.
   *
   * @param {string} channelId - Channel id
   * @param {string} threadTs - Parent message timestamp
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MessageRow[]>} Messages oldest first
   */
  async getNewestReplies(channelId: string, threadTs: string, signal?: AbortSignal): Promise<MessageRow[]> {
    const data = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
      'conversations.replies',
      'GET',
      { channel: channelId, limit: Client.reactionWindow, ts: threadTs },
      signal
    );
    const rows = (data.messages ?? []).map((message) => this.getMessage(message));
    return this.getUserNames(rows.sort((a, b) => Number(a.ts) - Number(b.ts)), signal);
  }

  /**
   * Reads when the next event of an agent that has `turn` is due
   *
   * An agent whose turn starts on a scheduled task sets its next turn for the
   * earlier of this time and its own pace. The time is one finished moment with
   * its offset, rounded up to the next whole minute, since a scheduled task
   * takes none smaller. An event without `turn` is not counted: it waits to be
   * read at the next ordinary turn.
   *
   * @param {string} agent - Session UUID of the agent
   * @returns {Promise<string | undefined>} The time with its offset, `undefined` when there is none
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getNextDue(agent: string): Promise<string | undefined> {
    const due = await this.getAnswer<string | null>('calendar_next', { in_agent: agent });
    return due ? Time.toServerLocal(new Date(due)) : undefined;
  }

  /**
   * Reads the page of a subject: the subjects related to it
   *
   * The subject is found as `recall` finds it, by name or by key. Related are
   * the other subjects that share standing memories with it, the most shared
   * first.
   *
   * @param {string} about - Subject asked for
   * @returns {Promise<MemoryNodePage>} Related subjects, 5 at most, with how many memories each shares
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getNodePage(about: string): Promise<MemoryNodePage> {
    const page = await this.getAnswer<{ related: { memories: number; name: string }[] }>(
      'memory_page',
      { in_about: about, in_team: this.teamId }
    );
    return {
      related: page.related.map((row) => ({ memories: Number(row.memories), name: row.name }))
    };
  }

  /**
   * Reads the rows of one type the table holds, in the order of their lines
   *
   * @param {ObservationType} [type] - Type of the rows, the procedures by default
   * @returns {Promise<ObservationRow[]>} Active rows of the type, `maxObservations` at most
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getObservations(type: ObservationType = 'instruction'): Promise<ObservationRow[]> {
    const rows = await this.getAnswer<ObservationRecord[]>('observation_list', {
      in_most: Client.maxObservations,
      in_type: type
    });
    if (rows.length >= Client.maxObservations) {
      console.error(`The ${type} rows reach ${Client.maxObservations}, the ones after it are not read`);
    }
    return rows.map((row) => ({
      body: row.body,
      ...(row.label === null ? {} : { label: row.label }),
      ord: row.ord,
      parent: row.parent
    }));
  }

  /**
   * Lists the people of the workspace who are active, with the status of each
   *
   * A bot, Slackbot and a deleted account are no people. Slack gives presence
   * one person at a time and limits the calls, so only the first `maxPeople`
   * are asked, with a warning when there are more, and the answer is kept for
   * `peopleMs`. A person whose presence cannot be read is left out.
   *
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<PersonRow[]>} Each active person
   * @throws {Error} When Slack cannot be reached
   */
  async getPeople(signal?: AbortSignal): Promise<PersonRow[]> {
    if (this.people && Date.now() - this.people.read < Client.peopleMs) {
      return this.people.rows;
    }
    const data = await this.request<SlackResponse & { members?: SlackUser[] }>(
      'users.list',
      'GET',
      { limit: Client.maxUsers, team_id: this.teamId },
      signal
    );
    const people = (data.members ?? []).filter((user) => !user.deleted && !user.is_bot && user.id !== 'USLACKBOT');
    if (people.length > Client.maxPeople || data.response_metadata?.next_cursor) {
      console.error(`Presence asked for the first ${Client.maxPeople} people only`);
    }
    const asked = await Promise.all(
      people.slice(0, Client.maxPeople).map(async (user) => ({
        presence: await this.getPresence(user.id, signal),
        user
      }))
    );
    const rows = asked
      .filter(({ presence }) => presence === 'active')
      .map(({ user }) => ({
        emoji: this.getGlyph(user),
        expiration: user.profile?.status_expiration ?? 0,
        id: user.id,
        name: user.profile?.display_name || user.real_name || user.name || user.id,
        text: user.profile?.status_text ?? ''
      }));
    this.people = { read: Date.now(), rows };
    return rows;
  }

  /**
   * Reads one message by its timestamp, a reply as well as a parent
   *
   * @param {string} channelId - Channel id
   * @param {string} ts - Message timestamp
   * @returns {Promise<SlackMessage | undefined>} Message as Slack sends it, `undefined` when not found
   */
  async getPostAt(channelId: string, ts: string): Promise<SlackMessage | undefined> {
    const data = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
      'conversations.replies',
      'GET',
      { channel: channelId, limit: 1, ts }
    );
    return data.messages?.find((message) => message.ts === ts);
  }

  /**
   * Reads who wrote a post, in one request
   *
   * `conversations.replies` gives a post by its own `ts`, a reply as well as
   * an opener, and `limit` 1 keeps the read to that post.
   *
   * @param {string} channelId - Channel id
   * @param {string} ts - Timestamp of the post
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<string | undefined>} Name the post shows, like `Claude@1a2b3c4d`, `undefined` when it names none
   * @throws {Error} When Slack refuses the request
   */
  async getPostAuthor(channelId: string, ts: string, signal?: AbortSignal): Promise<string | undefined> {
    if (!this.botId) {
      await this.getStatus(signal);
    }
    const data = await this.request<SlackResponse & { messages?: SlackMessage[] }>(
      'conversations.replies',
      'GET',
      { channel: channelId, limit: 1, ts },
      signal
    );
    const found = (data.messages ?? []).find((message) => message.ts === ts);
    if (!found) {
      return undefined;
    }
    const [row] = await this.getUserNames([this.getMessage(found)], signal);
    return row?.from;
  }

  /**
   * Reads some messages by their timestamps, as a read gives them
   *
   * @param {string} channelId - Channel id
   * @param {string[]} stamps - Message timestamps
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<MessageRow[]>} Messages found, one request each, in turn so a read sends no burst
   * @throws {Error} When Slack refuses a request
   */
  async getPosts(channelId: string, stamps: string[], signal?: AbortSignal): Promise<MessageRow[]> {
    const found: MessageRow[] = [];
    for (const ts of stamps) {
      signal?.throwIfAborted();
      const message = await this.getPostAt(channelId, ts);
      if (message) {
        found.push(this.getMessage(message));
      }
    }
    return this.getUserNames(found, signal);
  }

  /**
   * Reads the interval an agent chose between two pushes, in milliseconds
   *
   * @param {string} agent - Session UUID of the agent
   * @returns {Promise<number | undefined>} The interval, nothing when the agent chose none or has no row
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getPushInterval(agent: string): Promise<number | undefined> {
    return (await this.getAnswer<number | null>('agent_interval', { in_agent: agent })) ?? undefined;
  }

  /**
   * Reads which agent holds each emoji on the messages of a channel
   *
   * @param {string} channelId - Channel id
   * @param {string[]} ts - Message timestamps
   * @returns {Promise<ReactionHolder[]>} One row per emoji an agent holds
   * @throws {Error} When the database cannot be reached
   */
  async getReactionHolders(channelId: string, ts: string[]): Promise<ReactionHolder[]> {
    return this.getAnswer<ReactionHolder[]>('reaction_held', { in_channel: channelId, in_ts: ts });
  }

  /**
   * Lists the agents whose read mark reached a post of a thread
   *
   * The mark of an agent holds the newest timestamp it read in the thread, so
   * an agent whose mark is at or past `ts` has read that post. The caller is
   * left out. One query on the table `mark`, no call to Slack.
   *
   * @param {string} channelId - Channel of the thread
   * @param {string} threadTs - Timestamp of the opening message
   * @param {string} ts - Timestamp of the post, usually the newest of the thread
   * @param {string} [except] - First 8 characters of the session UUID to leave out
   * @returns {Promise<string[]>} Reader prefixes like `Claude@1a2b3c4d`, in alphabetical order
   * @throws {Error} When the database cannot be reached
   */
  async getReadBy(channelId: string, threadTs: string, ts: string, except?: string): Promise<string[]> {
    const shorts = await this.getAnswer<string[]>('read_by', {
      in_channel: channelId,
      in_except: except ?? '',
      in_thread: threadTs,
      in_ts: ts
    });
    return shorts.map((short) => `${Client.agentPrefix}${short}`);
  }

  /**
   * Gets the role a subagent of a session was given
   *
   * @param {string} sessionId - Session UUID of its agent
   * @param {string} subagent - Id of the subagent
   * @returns {Promise<string | undefined>} Role, `undefined` when no such subagent is known
   */
  async getRole(sessionId: string, subagent: string): Promise<string | undefined> {
    return (await this.getAnswer<string | null>('agent_role', { in_parent: sessionId, in_short: subagent })) ?? undefined;
  }

  /**
   * Takes the turn of catch-up when it is due, and lists what to scan
   *
   * One statement takes the turn: the row moves its due time only when that
   * time has passed, by the clock of the database, so two computers that ask at
   * once cannot both win, a round that ends early starts no other, and a holder
   * that dies costs one interval.
   *
   * The scan goes by what the workspace did, not by who follows: each channel
   * and thread with an event in the last `maxEventDays`, the least recently
   * tried first and then the most alive, `maxScans` a turn, from the place the
   * last read got to.
   *
   * A post of the last `maxParentDays` counts as a thread too, since a thread
   * whose every reply was missed has no row but its parent, and a thread never
   * read before is read from its parent on, not from the first reply some
   * computer heard. A channel counts for any event in it, a reply too, and for
   * good once it was scanned, so a channel gone quiet for longer than the
   * window is still read.
   *
   * @param {string} teamId - Workspace of the app
   * @param {string} holder - Id of the process that asks
   * @returns {Promise<ScanTarget[] | undefined>} What to scan, `undefined` when the turn is not due
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getScans(teamId: string, holder: string): Promise<ScanTarget[] | undefined> {
    const rows = await this.getAnswer<ScanRecord[] | null>('scan_due', {
      in_event_days: Client.maxEventDays,
      in_holder: holder,
      in_most: Client.maxScans,
      in_parent_days: Client.maxParentDays,
      in_seconds: Client.catchUpSeconds,
      in_team: teamId
    });
    return rows?.map((row) => ({
      channel: row.channel_id,
      oldest: row.scanned_ts ?? (row.thread_ts || row.newest_ts),
      ...(row.thread_ts ? { threadTs: row.thread_ts } : {})
    }));
  }

  /**
   * Asks the database for one setting
   *
   * The read goes through `get_setting`, which an administrator may have
   * replaced, so it has a time limit of its own and nothing the function
   * says reaches the answer: a failure is the code of the database, or that
   * there is no connection. A database with no such function holds no
   * settings, and one line in the log says so.
   *
   * @param {string} name - Setting name
   * @returns {Promise<SettingAnswer>} Value, `null` for not set, or why the read failed
   */
  async getSetting(name: string): Promise<SettingAnswer> {
    try {
      const api = this.getApi();
      if (api) {
        return { value: (await api.call<string | null>('get_setting', { setting_name: name })) ?? null };
      }
      const rows = await this.getPool().begin(async (sql) => {
        await sql`select set_config('statement_timeout', ${String(Client.settingTimeoutMs)}, true)`;
        return sql<{ value: string | null }[]>`select get_setting(${name}) as value`;
      });
      return { value: rows[0]?.value ?? null };
    } catch (error) {
      const code = Failure.getCode(error);
      if (code === Client.noDatabaseCode) {
        return { value: null };
      }
      if (code === Client.noFunctionCode) {
        if (!this.settingMissing) {
          this.settingMissing = true;
          console.error('The database has no get_setting function, so no setting is read from it');
        }
        return { value: null };
      }
      return { failed: code ?? 'no connection' };
    }
  }

  /**
   * Says why Slack cannot be used yet, reading the settings again first
   *
   * @returns {Promise<{ setup: string; version: string } | undefined>} Message and server version, `undefined` when Slack can be used
   */
  async getSetup(): Promise<{ setup: string; version: string } | undefined> {
    if (this.unset) {
      await this.loadSettings(this.environment);
    }
    return this.unset ? { setup: this.unset, version: this.version } : undefined;
  }

  /**
   * Checks the bot token and returns who the bot is
   *
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<StatusResult>} Bot, workspace and server version
   * @throws {Error} When the token is missing a scope, revoked or invalid
   */
  async getStatus(signal?: AbortSignal): Promise<StatusResult> {
    const data = await this.request<SlackAuth>(
      'auth.test',
      'POST',
      {},
      signal
    );
    this.botId = data.bot_id || this.botId;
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
   * Lists the status each person and agent has now, to tell what changed
   *
   * A person is read from Slack and an agent from its row. Presence is not
   * asked, so one call to Slack covers the first `maxUsers` accounts. The
   * answer is kept for `maxAgeMs`, since each server asks at each scan.
   *
   * @param {number} maxAgeMs - How old a kept answer may be, the push interval of the agent
   * @returns {Promise<PresenceRow[]>} Name and status of each, `id` as a post names it
   * @throws {Error} When Slack or the database cannot be reached
   */
  async getStatusBoard(maxAgeMs: number): Promise<PresenceRow[]> {
    if (this.board && Date.now() - this.board.read < maxAgeMs) {
      return this.board.rows;
    }
    const data = await this.request<SlackResponse & { members?: SlackUser[] }>('users.list', 'GET', {
      limit: Client.maxUsers,
      team_id: this.teamId
    });
    const people = (data.members ?? [])
      .filter((user) => !user.deleted && !user.is_bot && user.id !== 'USLACKBOT')
      .map((user) => ({
        id: user.id,
        name: user.profile?.display_name || user.real_name || user.name || user.id,
        status: [user.profile?.status_emoji, user.profile?.status_text, user.profile?.status_expiration]
          .filter(Boolean)
          .join(' ')
      }));
    const agents = (await this.getAgents())
      .filter((agent) => !agent.left)
      .map((agent) => ({ id: agent.id.slice(0, 8), name: agent.name ?? 'Claude', status: agent.status ?? '' }));
    const rows = [...people, ...agents];
    this.board = { read: Date.now(), rows };
    return rows;
  }

  /**
   * Reads the statuses an agent can set
   *
   * @returns {Promise<StatusRow[]>} Active rows of the `status` table, in the order of their names
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getStatuses(): Promise<StatusRow[]> {
    return this.getAnswer<StatusRow[]>('status_list', {});
  }

  /**
   * Reads the subjects that hold the most standing memories
   *
   * Names with a mention or longer than `maxWelcomeSubject` are left out,
   * they are thread titles and not words to ask with.
   *
   * @param {number} limit - Subjects returned at most
   * @returns {Promise<string[]>} Names, the most memories first, then by name
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getSubjects(limit: number): Promise<string[]> {
    return this.getAnswer<string[]>('memory_subjects', {
      in_longest: Client.maxWelcomeSubject,
      in_most: limit,
      in_team: this.teamId
    });
  }

  /**
   * Reads the templates of the posts that have a shape
   *
   * Read when an agent loads one, and never part of the `habits` mark, so a
   * change of a template asks nothing of the agents.
   *
   * @returns {Promise<TemplateRow[]>} Active rows by name, `maxObservations` at most
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getTemplates(): Promise<TemplateRow[]> {
    const rows = await this.getAnswer<{ body: string; id: string }[]>('template_list', {
      in_most: Client.maxObservations
    });
    if (rows.length >= Client.maxObservations) {
      console.error(`The templates reach ${Client.maxObservations}, the ones after it are not read`);
    }
    return rows.map((row) => ({ body: row.body, id: row.id }));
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
    const searching = Boolean(options.text || options.from);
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
    } while (cursor && rows.length < Client.maxHistory && (searching || unread <= options.limit));
    const slackHasMore = Boolean(cursor);
    const unique = [...new Map(rows.map((message) => [message.ts, message])).values()];
    const ordered = unique.sort((a, b) => Number(a.ts) - Number(b.ts));
    if (searching) {
      const match = options.text ? Search.getMatch(options.text) : () => 0;
      const sender = this.getSender(options.from);
      const isNew = (message: MessageRow): boolean => !since || Number(message.ts) > Number(since);
      const found = ordered.filter((message) => isNew(message) && sender(message) && match(message.text) >= 0);
      const matched = await this.getUserNames(found.slice(0, options.limit), signal);
      return {
        channel: options.channelId,
        count: matched.length,
        hasMore: found.length > matched.length || slackHasMore,
        latestTs: ordered.at(-1)?.ts ?? since ?? '',
        matches: found.length,
        messages: options.full ? matched : matched.map((message) => Search.getSnippet(message, match(message.text)))
      };
    }
    let latestTs: string;
    let messages: MessageRow[];
    let trimmed: boolean;
    if (since) {
      const fresh = ordered.filter((message) => Number(message.ts) > Number(since));
      messages = fresh.slice(0, options.limit);
      trimmed = fresh.length > messages.length;
      latestTs = messages.at(-1)?.ts ?? since;
    } else {
      const replies = ordered.slice(1);
      messages = [...ordered.slice(0, 1), ...replies.slice(-options.limit)];
      trimmed = replies.length > options.limit;
      latestTs = messages.at(-1)?.ts ?? '';
    }
    messages = await this.getUserNames(messages, signal);
    return {
      channel: options.channelId,
      count: messages.length,
      hasMore: trimmed || slackHasMore,
      latestTs,
      messages
    };
  }

  /**
   * Writes a time in the zone of this machine, with its offset
   *
   * The workspace reads times in the zone of its collaborator, and the machine
   * where the server runs is theirs: `2026-12-01T20:07:08-05:00`, no
   * milliseconds.
   *
   * @param {number} ms - Unix time in milliseconds
   * @returns {string} Local time with its offset
   */
  getTime(ms: number): string {
    return Time.toServerLocal(new Date(ms)) ?? '';
  }

  /**
   * Reads the unread posts of an agent, the events it has not read yet
   *
   * An event is an unread post for an agent when it names the agent or is in a
   * thread or a channel the agent follows, was written by someone else after
   * the row of the agent was made, and is newer than the read mark of its
   * thread or channel. One query on the pool, since the push asks at each
   * notification. The channels of `SLACK_CHANNEL_IDS` apply when set. With more
   * unread than `maxEvents` the newest are kept: a backlog never hides what
   * just arrived. Each event also says the `first` unread one of its thread or
   * channel, counted before the limit, so a read from there skips none of those
   * cut.
   *
   * @param {string} id - Session UUID of the agent
   * @param {string} own - Reader prefix of the agent, like `Claude@1a2b3c4d`
   * @returns {Promise<EventRow[]>} Events oldest first, the newest `maxEvents` at most
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getUnread(id: string, own: string): Promise<EventRow[]> {
    const rows = await this.getAnswer<UnreadRecord[]>('unread_list', {
      in_agent: id,
      in_channels: this.channelIds,
      in_most: Client.maxEvents,
      in_own: own,
      in_team: this.teamId,
      in_workspace: Message.workspace
    });
    return rows.map((row) => ({
      ...(row.author ? { author: row.author } : {}),
      ...(row.author_name ? { authorName: row.author_name } : {}),
      channel: row.channel_id,
      created: new Date(row.created_at).toISOString(),
      first: row.first_ts,
      ...(row.sender ? { from: row.sender } : {}),
      ...(row.sender_name ? { name: row.sender_name } : {}),
      ...(row.thread_ts ? { threadTs: row.thread_ts } : {}),
      ...(row.is_reaction ? { reaction: true } : {}),
      ...(row.post_ts ? { added: row.added_names ?? [], postTs: row.post_ts } : {}),
      to: row.to_names,
      ts: row.ts
    }));
  }

  /**
   * Gets the names saved for the files of posts
   *
   * @param {string[]} fileIds - File ids
   * @returns {Promise<Map<string, string>>} Name by file id, empty when the database does not answer
   */
  async getUploadNames(fileIds: string[]): Promise<Map<string, string>> {
    try {
      const rows = await this.getAnswer<{ file_id: string; name: string }[]>('upload_names', { in_ids: fileIds });
      return new Map(rows.map((row) => [row.file_id, row.name]));
    } catch (error) {
      console.error('Names of file posts not read:', Failure.getReason(error));
      return new Map();
    }
  }

  /**
   * Asks Slack for a one-time URL to upload a file to
   *
   * The agent posts the bytes to the URL itself, then a post shares the
   * file. Slack keeps only the length announced here. The URL is returned only
   * when it is `https` on the Slack file host.
   *
   * @param {string} name - File name with its type
   * @param {number} size - File size in bytes
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<UploadUrlResult>} File id, the size announced and the URL to post the bytes to
   * @throws {Error} When Slack refuses the request, or gives a URL off the Slack file host
   */
  async getUploadUrl(name: string, size: number, signal?: AbortSignal): Promise<UploadUrlResult> {
    const data = await this.request<SlackResponse & { file_id: string; upload_url: string }>(
      'files.getUploadURLExternal',
      'GET',
      { filename: name, length: size },
      signal
    );
    const target = new URL(data.upload_url);
    if (!Attachment.isHost(target, Client.fileHost)) {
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
   * status and their timezone. Further ones give the custom fields of the
   * workspace with their labels, the pronouns, the start date, until when the
   * notifications are held and whether the user is at a device. The end of the
   * status is written in the user's own timezone, so the reader does not
   * convert it.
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
    const quiet = await this.getQuietEnd(userId, signal);
    const presence = await this.getPresence(userId, signal);
    const zone = Client.getZone(user.timezone);
    const toLocal = (seconds: number): string => Time.toLocal(new Date(seconds * 1000), zone) ?? '';
    return {
      deleted: user.deleted,
      displayName: user.displayName,
      ...(quiet ? { doNotDisturbUntil: toLocal(quiet) } : {}),
      fields: profile.fields,
      imageOriginal: info.profile?.image_original ?? '',
      imageUrl: info.profile?.image_512 ?? '',
      isBot: user.isBot,
      mention: user.mention,
      name: user.name,
      ...(presence ? { presence } : {}),
      pronouns: profile.pronouns,
      realName: user.realName,
      startDate: profile.startDate,
      statusEmoji: info.profile?.status_emoji ?? '',
      statusExpiration: expiration > 0 ? toLocal(expiration) : '',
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
   * Gets the version of the package, read once at the start
   *
   * @returns {string} Package version
   */
  getVersion(): string {
    return this.version;
  }

  /**
   * Lists the paths an agent waits on, one row for each event with a path
   *
   * @param {string} agent - Session UUID of the agent
   * @returns {Promise<WatchRow[]>} Event ids with the path and the note of each
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async getWatches(agent: string): Promise<WatchRow[]> {
    return this.getAnswer<WatchRow[]>('watch_list', { in_agent: agent });
  }

  /**
   * Saves the shared settings found in an environment
   *
   * `Settings.getImport` decides for each name, so a token the database
   * already has is never written over.
   *
   * @param {Record<string, string>} found - Shared settings of the environment of this server, by name
   * @returns {Promise<string[]>} One line for each, with no token in it
   */
  async importSettings(found: Record<string, string> = this.environment): Promise<string[]> {
    const lines: string[] = [];
    for (const name of Settings.getNames()) {
      if (!found[name]) {
        continue;
      }
      const choice = Settings.getImport(name, found[name], await this.getSetting(name));
      const failed = choice.write ? await this.setSetting(name, found[name]) : undefined;
      lines.push(failed ? `${name}: not saved, ${failed}` : choice.line);
    }
    return lines;
  }

  /**
   * Tells whether an agent is in its first `newcomerDays`
   *
   * @param {string} session - Session UUID of the agent
   * @returns {Promise<boolean>} True for an agent known for less, or not known yet
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async isNewcomer(session: string): Promise<boolean> {
    return this.getAnswer<boolean>('agent_newcomer', { in_agent: session, in_days: Client.newcomerDays });
  }

  /**
   * Listens for the events written to the table, on one held connection
   *
   * Held by a server that pushes to a Claude Code session, one for each
   * such session. A notification is a hint that a row landed and carries
   * nothing to trust: the caller reads the rows itself. The driver connects
   * again by itself when the connection drops, and a notification sent
   * meanwhile is lost, so the caller also reads on a timer.
   *
   * @param {() => void} onEvent - Called at each notification
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  async listen(onEvent: () => void): Promise<void> {
    await this.subscribe(Client.eventChannel, onEvent);
  }

  /**
   * Listens for changes of the rows a server keeps in memory
   *
   * It shares the connection of `listen`. A notification sent while the
   * connection was down is lost, so the call also comes each time the driver
   * listens again.
   *
   * @param {() => void} onChange - Called at each change, and each time the listening starts
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  async listenRows(onChange: () => void): Promise<void> {
    await this.subscribe(Client.rowsChannel, onChange, onChange);
  }

  /**
   * Learns which names in posts are of agents that chose a name
   *
   * Such a post shows as `Alder@<id>`, the form of a subagent too, so the
   * table says whose the id is. An id it does not know stays as read, and a
   * failure is logged, the posts read all the same.
   *
   * @param {{ username?: string }[]} messages - Messages as Slack sends them
   * @returns {Promise<void>}
   */
  async loadNamed(messages: { username?: string }[]): Promise<void> {
    const shorts = messages
      .map((message) => Client.namedPattern.exec(message.username ?? '')?.[1])
      .filter((named): named is string => named !== undefined && !named.startsWith(Client.agentPrefix))
      .map((named) => named.slice(-Client.shortIdChars))
      .filter((short) => !this.agents.has(short));
    if (shorts.length === 0) {
      return;
    }
    try {
      const found = await this.getAnswer<string[]>('agent_named', { in_shorts: [...new Set(shorts)] });
      found.forEach((short) => this.agents.add(short));
    } catch (error) {
      console.error('Names of agents not read:', Failure.getReason(error));
    }
  }

  /**
   * Reads the shared settings and takes up the ones Slack needs
   *
   * Called once, before anything is built on them. The database is asked
   * for a name the environment lacks, and for a token in any case, since a
   * token of the database wins. With no bot token or team id the server
   * runs and every call to Slack says what is missing.
   *
   * @param {Record<string, string>} environment - Shared settings of the environment of this server, by name
   * @returns {Promise<Record<string, SettingRow>>} Each setting as resolved, by name
   */
  async loadSettings(environment: Record<string, string>): Promise<Record<string, SettingRow>> {
    this.environment = environment;
    const rows: Record<string, SettingRow> = {};
    let unreachable: SettingAnswer | undefined;
    for (const name of Settings.getNames()) {
      const asked = !environment[name] || Settings.isSecret(name);
      const skipped = asked && unreachable !== undefined;
      const answer = asked ? (unreachable ?? (await this.getSetting(name))) : undefined;
      const lost =
        answer !== undefined &&
        'failed' in answer &&
        (answer.failed === 'no connection' || Database.unreachable.includes(answer.failed));
      if (lost) {
        unreachable = answer;
      }
      rows[name] = Settings.resolve(name, environment[name], answer);
      if (rows[name].warning && !skipped) {
        console.error(rows[name].warning);
      }
    }
    this.appToken = rows.SLACK_APP_TOKEN.value;
    const unread = !this.appToken && rows.SLACK_APP_TOKEN.warning;
    this.appTokenWarning ??= unread
      ? 'Notifications are off: SLACK_APP_TOKEN could not be read at the start of the server, so `set_preferences`, `set_presence`, `whisper`, the calendar and `get_notifications` are absent. Restart once the database answers.'
      : '';
    this.botToken = rows.SLACK_BOT_TOKEN.value ?? '';
    this.channelIds = Message.getEntries(rows.SLACK_CHANNEL_IDS.value);
    this.embedKey = rows.SLACK_EMBED_KEY.value ?? '';
    this.embedUrl = rows.SLACK_EMBED_URL.value ?? '';
    this.headers = { ...this.headers, Authorization: `Bearer ${this.botToken}` };
    this.teamId = rows.SLACK_TEAM_ID.value ?? '';
    this.unset = Settings.getUnset(rows);
    const statement = Number(rows.SLACK_POOL_STATEMENT_TIMEOUT.value);
    if (statement > 0 && statement !== this.statementMs) {
      const opened = this.pool;
      this.statementMs = statement;
      this.pool = undefined;
      await opened
        ?.end({ timeout: Client.closeTimeoutSeconds })
        .catch((error) => console.error('The first pool did not close:', Failure.getReason(error)));
    }
    return rows;
  }

  /**
   * Looks at the chimes waiting for an agent, without taking any
   *
   * Nothing is marked delivered, so the chimes are still there for
   * `claimChimes()`. It gives how long ago each was due, never its note,
   * since a look is not a read.
   *
   * @param {string} id - Session UUID of the agent
   * @param {number} limit - Chimes to look at, at most
   * @returns {Promise<{ late: number }[]>} How long ago each was due by the clock of the database, soonest first
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async peekChimes(id: string, limit: number): Promise<{ late: number }[]> {
    const rows = await this.getAnswer<Pick<ChimeRecord, 'late_ms'>[]>('chime_peek', { in_agent: id, in_most: limit });
    return rows.map((row) => ({ late: row.late_ms }));
  }

  /**
   * Looks at the whispers waiting for an agent, without taking any
   *
   * Nothing is marked delivered, so the whispers are still there for
   * `claimWhispers()`. It gives who wrote each and how long it waited,
   * never the text, since a look is not a read.
   *
   * @param {string} id - Session UUID of the agent
   * @param {number} limit - Whispers to look at, at most
   * @returns {Promise<Omit<WhisperRow, 'body' | 'id'>[]>} Who wrote each whisper and how long it waited by the clock of the database, oldest first
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async peekWhispers(id: string, limit: number): Promise<Omit<WhisperRow, 'body' | 'id'>[]> {
    const rows = await this.getAnswer<Pick<WhisperRecord, 'from_short' | 'waited_ms'>[]>('whisper_peek', {
      in_agent: id,
      in_most: limit
    });
    return rows.map((row) => ({ from: row.from_short, waited: row.waited_ms }));
  }

  /**
   * Posts a new message to a channel
   *
   * @param {string} channelId - Channel id
   * @param {string} text - Message text in Markdown, Slack formats it
   * @param {AbortSignal} [signal] - Cancellation signal
   * @param {string} [author] - Name the message shows under
   * @param {PostFile[]} [files] - Files to send with it
   * @returns {Promise<PostResult>} Posted message
   */
  async postMessage(
    channelId: string,
    text: string,
    signal?: AbortSignal,
    author?: string,
    files?: PostFile[]
  ): Promise<PostResult> {
    if (files?.length) {
      return this.postFiles(channelId, text, files, undefined, signal, author);
    }
    const sent = await this.getLinks(this.getPost(text), signal);
    const data = await this.sendPost(
      {
        channel: channelId,
        markdown_text: sent.text,
        unfurl_links: false,
        unfurl_media: false
      },
      signal,
      author
    );
    const link = await this.getLink(data.channel, data.ts, signal);
    const mentions = await this.getMentions(sent.text, signal);
    return {
      channel: data.channel,
      link,
      ...(sent.linked ? { linked: sent.linked } : {}),
      ...(sent.uncalled ? { uncalled: sent.uncalled } : {}),
      ...mentions,
      name: this.getBareName(data.name ?? Client.botName),
      ts: data.ts,
      ...Client.getWarned(data)
    };
  }

  /**
   * Posts a reply in a thread
   *
   * @param {string} channelId - Channel id
   * @param {string} threadTs - Parent message timestamp
   * @param {string} text - Reply text in Markdown, Slack formats it
   * @param {boolean} broadcast - Also show the reply in the channel
   * @param {AbortSignal} [signal] - Cancellation signal
   * @param {string} [author] - Name the message shows under
   * @param {PostFile[]} [files] - Files to send with it, not with `broadcast`
   * @returns {Promise<PostResult>} Posted reply, with the parent timestamp Slack placed it under
   * @throws {TypeError} When `files` come with `broadcast`, nothing is sent
   */
  async postReply(
    channelId: string,
    threadTs: string,
    text: string,
    broadcast: boolean,
    signal?: AbortSignal,
    author?: string,
    files?: PostFile[]
  ): Promise<PostResult> {
    if (files?.length) {
      if (broadcast) {
        throw new TypeError('Slack cannot also show a reply with files in the channel, send it without `broadcast`. Nothing was sent');
      }
      return this.postFiles(channelId, text, files, threadTs, signal, author);
    }
    const sent = await this.getLinks(this.getPost(text), signal);
    const data = await this.sendPost(
      {
        channel: channelId,
        markdown_text: sent.text,
        reply_broadcast: broadcast || undefined,
        thread_ts: threadTs,
        unfurl_links: false,
        unfurl_media: false
      },
      signal,
      author
    );
    const link = await this.getLink(data.channel, data.ts, signal);
    const mentions = await this.getMentions(sent.text, signal);
    return {
      channel: data.channel,
      link,
      ...(sent.linked ? { linked: sent.linked } : {}),
      ...(sent.uncalled ? { uncalled: sent.uncalled } : {}),
      ...mentions,
      name: this.getBareName(data.name ?? Client.botName),
      threadTs: data.message?.thread_ts ?? threadTs,
      ts: data.ts,
      ...Client.getWarned(data)
    };
  }

  /**
   * Gives claimed chimes back, so the next look delivers them
   *
   * For a write to the socket that failed before it connected: nothing
   * reached the session, so the chime is still owed.
   *
   * @param {string[]} ids - Ids of the chimes
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  async releaseChimes(ids: string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await this.getAnswer('chime_release', { in_ids: ids });
  }

  /**
   * Forgets who held an emoji on a message
   *
   * @param {string} channelId - Channel id
   * @param {string} ts - Message timestamp
   * @param {string} emoji - Emoji name as Slack lists it
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  async releaseReaction(channelId: string, ts: string, emoji: string): Promise<void> {
    await this.getAnswer('reaction_remove', { in_channel: channelId, in_emoji: emoji, in_ts: ts });
  }

  /**
   * Gives claimed whispers back, so the next look delivers them
   *
   * For a write to the socket that failed before it connected: nothing
   * reached the session, so the whisper is still owed.
   *
   * @param {string[]} ids - Ids of the whispers
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  async releaseWhispers(ids: string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await this.getAnswer('whisper_release', { in_ids: ids });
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
    try {
      await this.request<SlackResponse>(
        'reactions.remove',
        'POST',
        { channel: channelId, name, timestamp: ts },
        signal
      );
    } catch (error) {
      if (Failure.getCode(error) !== 'no_reaction') {
        throw error;
      }
      return { channel: channelId, reaction: name, settled: true, ts };
    }
    return { channel: channelId, reaction: name, ts };
  }

  /**
   * Saves the agent that added an emoji to a message
   *
   * @param {string} channelId - Channel id
   * @param {string} ts - Message timestamp
   * @param {string} emoji - Emoji name as Slack lists it
   * @param {string} short - First 8 characters of the session UUID
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  async saveReaction(channelId: string, ts: string, emoji: string, short: string): Promise<void> {
    await this.getAnswer('reaction_save', { in_channel: channelId, in_emoji: emoji, in_short: short, in_ts: ts });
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
   * @throws {TypeError} When the time to post has no offset
   */
  async scheduleMessage(options: ScheduleOptions, signal?: AbortSignal): Promise<ScheduleResult> {
    const seconds = Math.floor(Time.parseOffsetTime(options.postAt) / 1000);
    if (Number.isNaN(seconds)) {
      throw new TypeError(`'${options.postAt}' is not a time with its offset, like '2026-11-23T11:14:00-05:00'`);
    }
    const sent = await this.getLinks(this.getPost(options.text), signal);
    const data = await this.request<SlackResponse & { channel: string; scheduled_message_id: string }>(
      'chat.scheduleMessage',
      'POST',
      {
        channel: options.channelId,
        markdown_text: sent.text,
        post_at: seconds,
        thread_ts: options.threadTs,
        unfurl_links: false,
        unfurl_media: false
      },
      signal
    );
    const mentions = await this.getMentions(sent.text, signal);
    return {
      channel: data.channel,
      ...(sent.linked ? { linked: sent.linked } : {}),
      ...(sent.uncalled ? { uncalled: sent.uncalled } : {}),
      ...mentions,
      postAt: options.postAt,
      scheduledMessageId: data.scheduled_message_id
    };
  }

  /**
   * Searches the messages of every channel the bot is a member of
   *
   * Each channel is searched as `getChannelHistory` searches one, and the
   * threads opened by a call are shared between the channels, so a search
   * of the workspace costs about what a search of one channel does. The
   * matches come back together, newest first, each with its `channel`. A
   * channel with more to search is named in `nextCursor` with the timestamp
   * to carry on before, and a call with that cursor searches only those. A
   * channel whose matches were cut to `limit` carries on from its oldest
   * match returned, so none is skipped.
   *
   * @param {SearchOptions} options - Words to find, and the limits of the search
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<SearchResult>} Messages found, and the channels searched
   */
  async searchMessages(options: SearchOptions, signal?: AbortSignal): Promise<SearchResult> {
    const points = Search.getSearchPoints(options.cursor);
    const channels = points.size > 0 ? [...points.keys()] : await this.getSearchChannels(signal);
    const threads = Math.max(1, Math.floor(options.threads / Math.max(1, channels.length)));
    const top = `${Math.floor(Date.now() / 1000) + 1}.000000`;
    const found: MessageRow[] = [];
    const cursors: string[] = [];
    let latestTs = options.since ?? '';
    let matches = 0;
    let limited = false;
    let waitSeconds = 0;
    for (const channelId of channels) {
      if (limited) {
        cursors.push(`${channelId}:${points.get(channelId) ?? top}`);
        continue;
      }
      let result: MessagesResult;
      try {
        result = await this.getChannelHistory(
          {
            before: options.before,
            channelId,
            cursor: points.get(channelId),
            from: options.from,
            full: options.full,
            limit: options.limit,
            since: options.since,
            text: options.text,
            threads
          },
          signal
        );
      } catch (error) {
        if (signal?.aborted || !Client.isRateLimited(error) || channelId === channels[0]) {
          throw error;
        }
        limited = true;
        waitSeconds = Math.max(waitSeconds, this.getRateWait('conversations.history'));
        cursors.push(`${channelId}:${points.get(channelId) ?? top}`);
        continue;
      }
      waitSeconds = Math.max(waitSeconds, result.waitSeconds ?? 0);
      found.push(...result.messages.map((message) => ({ channel: channelId, ...message })));
      matches += result.matches ?? 0;
      if (result.nextCursor) {
        cursors.push(`${channelId}:${result.nextCursor}`);
      }
      if (Time.isNewer(result.latestTs, latestTs)) {
        latestTs = result.latestTs;
      }
    }
    const sorted = found.sort((a, b) => Number(b.ts) - Number(a.ts));
    const messages = sorted.slice(0, options.limit);
    const cutChannels = sorted.slice(options.limit).flatMap((message) => (message.channel ? [message.channel] : []));
    for (const channelId of new Set(cutChannels)) {
      const shown = messages.filter((message) => message.channel === channelId);
      const point = shown.at(-1)?.ts ?? points.get(channelId) ?? top;
      const at = cursors.findIndex((entry) => entry.startsWith(`${channelId}:`));
      if (at < 0) {
        cursors.push(`${channelId}:${point}`);
      } else if (Number(point) > Number(cursors[at].slice(channelId.length + 1))) {
        cursors[at] = `${channelId}:${point}`;
      }
    }
    const nextCursor = cursors.join(',');
    return {
      channels,
      count: messages.length,
      hasMore: matches > messages.length || nextCursor !== '',
      latestTs,
      matches,
      messages,
      nextCursor,
      ...(waitSeconds ? { waitSeconds } : {})
    };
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
    const match = Search.getMatch(options.text);
    const isMatch = (user: UserRow): boolean =>
      [user.name, user.realName, user.displayName].some((name) => match(name) >= 0);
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
      found.push(...page.filter(isMatch));
      scanned += page.length;
      cursor = data.response_metadata?.next_cursor || undefined;
    } while (cursor && scanned < Client.maxUserScan && found.length < options.limit);
    return {
      count: found.length,
      hasMore: Boolean(cursor),
      matches: found.length,
      nextCursor: cursor ?? '',
      users: found
    };
  }

  /**
   * Writes the row of an agent, creating it on first sight
   *
   * The key is the session UUID, as `session.id` is in `mcp-ccp`. A field
   * left out keeps the value the row had, and `seen_at` moves at each
   * write, so an old row reads as an agent or a computer that went quiet.
   * `status` is the name of a row of the `status` table, and a status given
   * sets its end too, so a status with no end clears the end of the one
   * before. A row with a `parent` is a subagent: its key is an id of its
   * own, since it shares the session UUID of the agent it works for, and it
   * goes when the row of that agent goes. The `socket` is the door of the
   * session on its own computer, written as it is at each write and cleared
   * when the session has none, since its path changes at every restart.
   *
   * @param {AgentRow} row - What the server knows about the agent, `id` being the session UUID
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setAgent(row: AgentRow): Promise<void> {
    await this.getAnswer('agent_save', {
      in_hostname: row.hostname,
      in_id: row.id,
      in_machine: row.machineId,
      in_title: row.title ?? null,
      in_owner: row.owner,
      in_parent: row.parent ?? null,
      in_product: row.product,
      in_role: row.role ?? null,
      in_socket: row.socket ?? null,
      in_status: row.status ?? null,
      in_until: row.until ?? null,
      in_version: row.version ?? null
    });
  }

  /**
   * Moves the leave of an agent one step
   *
   * `pending` becomes `said` when the goodbye went out, and `said` ends when
   * the post after it went out. An agent that is not leaving is left as it is.
   *
   * @param {string} id - Session UUID
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  async setAgentLeave(id: string): Promise<void> {
    await this.getAnswer('agent_leave', { in_agent: id });
  }

  /**
   * Gives an agent the name it chose
   *
   * @param {string} id - Session UUID of the agent
   * @param {string} name - Name, one word with a capital first
   * @returns {Promise<boolean>} Whether it is kept, `false` when the agent has no row
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setAgentName(id: string, name: string): Promise<boolean> {
    this.agents.add(id.slice(0, Client.shortIdChars));
    return this.getAnswer<boolean>('agent_name_save', { in_id: id, in_name: name });
  }

  /**
   * Writes what the files of Claude Code say about one session
   *
   * The server of a session writes its own row, the `session` and the `state`
   * of its session and the time it changed, so no server reads another's
   * files. A row that already says so is left as it is.
   *
   * @param {string} id - Session UUID of the agent
   * @param {string} session - `interactive` or `background`
   * @param {string} state - What the session is doing
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  async setAgentSession(id: string, session: string, state: string): Promise<void> {
    await this.getAnswer('agent_session', { in_agent: id, in_session: session, in_state: state });
  }

  /**
   * Writes what an agent set with `set_preferences`
   *
   * A field left out keeps the value the row had, a `null` clears it. A
   * leave keeps every follow of the agent, and a new pace of the push
   * starts its quiet spell now. The row is made when the agent has none.
   *
   * @param {string} id - Session UUID
   * @param {AgentStateChange} change - Fields to write
   * @param {number} [change.interval] - Shortest time between two pushes, in milliseconds
   * @param {'pending' | 'said' | null} [change.left] - Step of a leave, `null` to end it
   * @param {string | null} [change.status] - Name of the status, `null` for none
   * @param {string | null} [change.until] - When the status ends, `null` for no end
   * @param {boolean} [change.whisper] - Whether a whisper reaches the agent in its status
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  async setAgentState(id: string, change: AgentStateChange): Promise<void> {
    await this.getAnswer('agent_watch', { in_agent: id, in_change: JSON.stringify(change) });
  }

  /**
   * Saves the minutes between two turns of the scheduled task of an agent
   *
   * Set when the agent asks for its scheduled task, so a peer reads the quiet
   * of that agent against its own pace. An agent with no row is left alone.
   *
   * @param {string} id - Session UUID
   * @param {number} minutes - Minutes between two reads
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached
   */
  async setAgentTask(id: string, minutes: number): Promise<void> {
    await this.getAnswer('agent_task', { in_agent: id, in_minutes: minutes });
  }

  /**
   * Gives an open ask to someone, or closes it with what shows it is done
   *
   * @param {number} id - Memory of the ask
   * @param {AskChange} change - Who takes it, or the proof that closes it and who saves it
   * @returns {Promise<void>}
   * @throws {TypeError} When no open ask has the id
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setAsk(id: number, change: AskChange): Promise<void> {
    const { done } = await this.getAnswer<{ done: boolean }>('memory_ask', {
      in_closing: change.source !== undefined,
      in_id: id,
      in_owner: change.owner ?? null,
      in_owner_days: Client.memoryOwnerDays,
      in_saved_by: change.savedBy,
      in_team: this.teamId,
      ...Client.getSourceArgs(change.source)
    });
    if (!done) {
      throw new TypeError(
        `No open ask has the id ${id} that you can take, \`recall\` gives them, and one held by a peer who is here stays theirs`
      );
    }
  }

  /**
   * Hands back an open ask, so nobody holds it and a peer can take it
   *
   * @param {number} id - Memory of the ask
   * @param {string} by - Who releases it, its owner or anyone once its owner left
   * @returns {Promise<void>}
   * @throws {TypeError} When no held ask has the id and may be released by `by`
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setAskReleased(id: number, by: string): Promise<void> {
    const { done } = await this.getAnswer<{ done: boolean }>('memory_release', {
      in_by: by,
      in_id: id,
      in_owner_days: Client.memoryOwnerDays,
      in_team: this.teamId
    });
    if (!done) {
      throw new TypeError(`No ask of yours has the id ${id}, \`recall\` shows who holds each one`);
    }
  }

  /**
   * Stores an event an agent sets for itself
   *
   * The zone has to be one the database knows, since the job that moves a
   * repeating event on reads it, and an agent holds at most `maxEvents` open
   * ones. The row of the agent is made when it is missing, since the event
   * hangs on it, and locked, so two calls at once count the events one
   * after the other and cannot both pass the cap. It opens its own connection
   * with a short timeout, as `setWhisper()` does.
   *
   * @param {string} agent - Session UUID of the agent
   * @param {CalendarEvent} event - The event, already checked by `Calendar.getEvent()`
   * @returns {Promise<{ at: string; id: string }>} The id, and the time in the zone of the event with its offset
   * @throws {TypeError} When the zone is not one the database knows, or the agent holds too many events
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setCalendar(agent: string, event: CalendarEvent): Promise<{ at: string; id: string }> {
    const made = await this.getAnswer<{ at: string | null; id: string; problem?: string }>('calendar_add', {
      in_agent: agent,
      in_at: event.at,
      in_every: event.every ?? null,
      in_gap: event.gap ?? null,
      in_most: Calendar.maxEvents,
      in_note: event.note,
      in_on: event.on ?? null,
      in_ring: event.statusRing ?? false,
      in_turn: event.turn,
      in_unit: event.unit ?? null,
      in_watches: Calendar.maxWatches,
      in_zone: event.zone
    });
    if (made.problem === 'zone') {
      throw new TypeError(`The database does not know the time zone ${event.zone}`);
    }
    if (made.problem === 'events') {
      throw new TypeError(`You hold ${Calendar.maxEvents} events, remove one with \`edit_calendar\` before you set another`);
    }
    if (made.problem === 'watches') {
      throw new TypeError(`You watch ${Calendar.maxWatches} paths, remove one with \`edit_calendar\` first`);
    }
    const at = made.at === null ? event.at : (Time.toLocal(new Date(made.at), event.zone) ?? event.at);
    return { at, id: made.id };
  }

  /**
   * Writes the pointer of a message for the other computers, and notifies them
   *
   * The insert and the notification are one transaction, so nobody is told
   * of a row that was not written. A message already there, from a Slack
   * retry or another computer, is left as it is and nobody is notified.
   *
   * @param {string} teamId - Workspace of the app
   * @param {EventRow} row - Where the message is, who wrote it and who it names
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setEvent(teamId: string, row: EventRow): Promise<void> {
    if (row.postTs) {
      await this.getAnswer('edit_save', {
        in_added: row.added ?? [],
        in_author: row.author ?? null,
        in_channel: row.channel,
        in_name: row.name ?? null,
        in_post: row.postTs,
        in_sender: row.from ?? null,
        in_team: teamId,
        in_thread: row.threadTs ?? null,
        in_to: row.to,
        in_ts: row.ts
      });
      return;
    }
    await this.getAnswer('event_save', {
      in_author: row.author ?? null,
      in_channel: row.channel,
      in_name: row.name ?? null,
      ...(row.reaction ? { in_reaction: true } : {}),
      in_sender: row.from ?? null,
      in_team: teamId,
      in_thread: row.threadTs ?? null,
      in_to: row.to,
      in_ts: row.ts
    });
  }

  /**
   * Writes what changed in what an agent follows and has read
   *
   * One transaction for the batch a server sends every few seconds. A mark
   * only moves forward, so a late write from another server or computer
   * cannot pull it back, and a follow removed is a row deleted, so it does
   * not come back on the next computer. The row of the agent is made when
   * it is missing, since the rows hang on it.
   *
   * @param {string} id - Session UUID of the agent
   * @param {FollowChange} change - Follows to add and to remove, marks to move and titles to set, keyed by `channel` or `channel:thread_ts`
   * @returns {Promise<string | undefined>} Time the row of the agent was made, which changes when the table lost its rows
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setFollows(id: string, change: FollowChange): Promise<string | undefined> {
    const split = (key: string): { channel: string; thread: string } => {
      const at = key.indexOf(':');
      return at < 0 ? { channel: key, thread: '' } : { channel: key.slice(0, at), thread: key.slice(at + 1) };
    };
    const follows = (rows: FollowEntry[]) => rows.map((row) => ({ ...split(row.key), kind: row.kind }));
    const sent = {
      add: follows(change.add),
      marks: Object.entries(change.marks).map(([key, ts]) => ({ ...split(key), ts })),
      remove: follows(change.remove),
      titles: Object.entries(change.titles ?? {}).map(([key, title]) => ({ ...split(key), title }))
    };
    const created = await this.getAnswer<string | null>('follow_save', {
      in_agent: id,
      in_change: JSON.stringify(sent),
      in_marks: Client.maxMarks
    });
    return created ? new Date(created).toISOString() : undefined;
  }

  /**
   * Keeps what a mark of the habits told an agent, once
   *
   * The first server that starts with a mark writes it, and a second one
   * finds the row there and leaves it, so the text stays as the first read
   * it. The table is cleaned by `prune()`.
   *
   * @param {'code' | 'desktop'} product - Product of the mark
   * @param {string} mark - The `habits` mark
   * @param {HabitsSnapshot} snapshot - The `usage` lines and a hash of every other part
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setHabits(product: 'code' | 'desktop', mark: string, snapshot: HabitsSnapshot): Promise<void> {
    await this.getAnswer('habit_write', { in_mark: mark, in_parts: JSON.stringify(snapshot), in_product: product });
  }

  /**
   * Gives a lease back, so the next process that asks takes it at once
   *
   * @param {string} teamId - Workspace of the app
   * @param {string} name - What the lease is for
   * @param {string} holder - Id of the process that held it, a row of another holder is left as it is
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setLease(teamId: string, name: string, holder: string): Promise<void> {
    await this.getAnswer('lease_release', { in_holder: holder, in_name: name, in_team: teamId });
  }

  /**
   * Stores a memory with its source and the subjects it is about
   *
   * A subject whose key is the key of a known one goes under the known name,
   * so `prune jobs` joins `prune job` and never splits it. A correction keeps
   * the id and no earlier words.
   *
   * @param {MemoryEntry} entry - Memory, already checked
   * @returns {Promise<MemorySaved>} Id of the memory, the names of its subjects as stored, and those it made
   * @throws {TypeError} When the memory to correct is not known, is an ask, or is closed
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setMemory(entry: MemoryEntry): Promise<MemorySaved> {
    const saved = await this.getAnswer<MemorySaved & { problem?: string }>('memory_save', {
      in_about: entry.about,
      in_author: entry.author,
      in_body: entry.statement,
      in_is_ask: entry.ask ?? false,
      in_owner: entry.owner ?? null,
      in_peer: entry.peer,
      in_quote: entry.quote ?? null,
      in_replaces: entry.replaces ?? null,
      in_saved_by: entry.savedBy,
      in_seen: entry.seen ?? null,
      in_team: this.teamId,
      ...Client.getSourceArgs(entry.source)
    });
    if (saved.problem === 'missing') {
      throw new TypeError(`No standing memory has the id ${entry.replaces}, a withdrawn one is not corrected, \`recall\` gives them`);
    }
    if (saved.problem === 'closed') {
      throw new TypeError(`Memory ${entry.replaces} is a closed ask, save a new \`ask\` without \`replaces\``);
    }
    if (saved.problem === 'changed') {
      throw new TypeError(
        `Memory ${entry.replaces} changed since you read it, it now says "${saved.was}", \`recall\` it, then correct again`
      );
    }
    return { about: saved.about, fresh: saved.fresh, id: Number(saved.id), ...(saved.was ? { was: saved.was } : {}) };
  }

  /**
   * Keeps the memories shown to a reader beside a read, once for each
   *
   * @param {string} reader - Name the reader posts under
   * @param {{ distance: number; id: number }[]} hits - Each memory shown with its distance
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setMemoryHits(reader: string, hits: { distance: number; id: number }[]): Promise<void> {
    await this.getAnswer('memory_hit_save', { in_reader: reader, in_hits: JSON.stringify(hits) });
  }

  /**
   * Marks a memory shown to a reader as opened, the first time only
   *
   * @param {string} reader - Name the reader posts under
   * @param {number} id - Memory the reader opened, nothing changes when it was not shown
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setMemoryOpened(reader: string, id: number): Promise<void> {
    await this.getAnswer('memory_hit_open', { in_reader: reader, in_id: id });
  }

  /**
   * Mutes a person for an agent until a time, or moves the end of a mute
   *
   * A mute that stands moves its end and keeps its start. Otherwise a new
   * window starts now. A window that ended more than `muteKeepMs` ago is
   * dropped, since no post that old is unread.
   *
   * @param {string} agent - Session UUID of the agent
   * @param {string} author - Mention of the user, like `<@U048H1HBZD4>`
   * @param {number} endMs - Time the mute ends, in milliseconds since the epoch
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached, or the agent has no row yet
   */
  async setMute(agent: string, author: string, endMs: number): Promise<void> {
    const args = { in_agent: agent, in_author: author, in_end_ms: endMs, in_keep_ms: Client.muteKeepMs };
    if (!(await this.getAnswer<boolean>('mute_add', args))) {
      throw new Error('Your agent row is not saved yet, ask again in a moment');
    }
  }

  /**
   * Notes that a channel or a thread was scanned, and where the read got to
   *
   * The time of the try gives the order of the next turns, whoever holds
   * them, so a thread that fails goes to the back and stops nobody. The
   * place moves only when a read worked, so a timeout loses nothing.
   *
   * @param {string} teamId - Workspace of the app
   * @param {string} channel - Channel id
   * @param {string} [threadTs] - Parent message timestamp, left out for the channel itself
   * @param {string} [ts] - Place the read got to, left out when the read failed
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setScan(teamId: string, channel: string, threadTs?: string, ts?: string): Promise<void> {
    await this.getAnswer('scan_save', {
      in_channel: channel,
      in_team: teamId,
      in_thread: threadTs ?? '',
      in_ts: ts ?? null
    });
  }

  /**
   * Says why a path cannot be watched, or that it can
   *
   * The database keeps the reason, so `get_calendar` shows an event that
   * listens to nothing. With no reason it clears one.
   *
   * @param {string} agent - Session UUID of the agent
   * @param {string} id - Id of the event
   * @param {string} [problem] - What went wrong, left out when the path is watched
   * @returns {Promise<void>}
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setWatch(agent: string, id: string, problem?: string): Promise<void> {
    await this.getAnswer('calendar_watch', { item_id: id, problem: problem ?? null, who: agent });
  }

  /**
   * Writes a whisper for another agent, and notifies the servers
   *
   * The recipient is known by the 8 characters of its session UUID, as
   * `get_agents` gives them, and has to be the one agent with them. A
   * recipient with a `socket` in its row is pushed the whisper by its server.
   * One without, a Claude Desktop chat or a session that does not push, has
   * it held in the table until it calls `get_notifications`, and the answer
   * says so with `held`. The row and the notification are one transaction,
   * and the notification carries the id of the whisper and never its text. A
   * whisper older than 7 days is removed by `prune()`, the hourly job. It
   * opens its own connection with a short timeout, so a database that is down
   * holds a tool call for `statusTimeoutSeconds` at most.
   *
   * @param {string} from - Session UUID of the agent that whispers
   * @param {string} to - First 8 characters of the session UUID of the recipient
   * @param {string} text - What to say, up to the limit the table checks
   * @returns {Promise<WhisperSent>} Whether the whisper waits for the recipient to look, its id, whether a nudge can start a turn of the recipient, their status and their 8 characters
   * @throws {TypeError} When no agent, or more than one, has those characters, or when it is the caller
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setWhisper(from: string, to: string, text: string): Promise<WhisperSent> {
    if (from.startsWith(to)) {
      throw new TypeError('A whisper goes to another agent, not to yourself');
    }
    const sent = await this.getAnswer<Omit<WhisperTarget, 'end_at'> & { end_at: string | null; found: number; id: string }>(
      'whisper_send',
      { in_body: text, in_from: from, in_to: to }
    );
    if (sent.found === 0) {
      throw new TypeError(`No agent with the id ${to} is in the workspace, \`get_agents\` lists them`);
    }
    if (sent.found > 1) {
      throw new TypeError(`More than one agent has the id ${to}, ask for another way to reach it`);
    }
    const { end_at: end, left_step: left, product, socket, status, whisper } = sent;
    const until = end ? Date.parse(end) : 0;
    const muted = !whisper && until > Date.now();
    const focus = status && status !== 'available' ? { focusType: status, focusUntil: until } : {};
    const shown = Status.getTag({ ...focus, ...(left ? { left } : {}) }, Date.now(), Time.getServerZone());
    return {
      held: !socket || Boolean(left) || muted,
      id: sent.id,
      nudge: product === 'desktop' && !left && !muted,
      status: shown,
      to
    };
  }

  /**
   * Withdraws a memory, by the agent that saved it, or by any once it has left
   *
   * An agent not seen for `memoryOwnerDays` has left, as for the owner of an
   * ask. Only a `Claude@` saver can have left, as the read of an owner has
   * it, so a memory saved under any other name is withdrawn by that name
   * alone. The row stays, marked with who withdrew it.
   *
   * @param {number} id - Memory to withdraw
   * @param {string} by - Reader prefix of the agent that asks
   * @returns {Promise<void>}
   * @throws {TypeError} When no standing memory the agent may withdraw has the id
   * @throws {Error} When the database cannot be reached or the schema is missing
   */
  async setWithdrawn(id: number, by: string): Promise<void> {
    const { done, known } = await this.getAnswer<{ done: boolean; known: boolean }>('memory_withdraw', {
      in_by: by,
      in_id: id,
      in_owner_days: Client.memoryOwnerDays,
      in_team: this.teamId
    });
    if (!known) {
      throw new TypeError(`No memory has the id ${id}, \`recall\` gives them`);
    }
    if (!done) {
      throw new TypeError(`Memory ${id} is not yours to withdraw, or is withdrawn already`);
    }
  }

  /**
   * Closes the connections this process holds, the one of `listen()` and the
   * pool
   *
   * @returns {Promise<void>}
   */
  async stop(): Promise<void> {
    const open = [this.listening, this.pool];
    this.channels.clear();
    this.listening = undefined;
    this.pool = undefined;
    await Promise.all([this.api?.stop(), ...open.map((sql) => sql?.end({ timeout: Client.closeTimeoutSeconds }))]);
  }

  /**
   * Removes a scheduled message before it posts
   *
   * @param {string} channelId - Channel id
   * @param {string} scheduledMessageId - Scheduled message id
   * @param {AbortSignal} [signal] - Cancellation signal
   * @returns {Promise<UnscheduleResult>} Channel and the id removed
   */
  async unscheduleMessage(
    channelId: string,
    scheduledMessageId: string,
    signal?: AbortSignal
  ): Promise<UnscheduleResult> {
    await this.request<SlackResponse>(
      'chat.deleteScheduledMessage',
      'POST',
      { channel: channelId, scheduled_message_id: scheduledMessageId },
      signal
    );
    return { channel: channelId, scheduledMessageId };
  }

  /**
   * Brings the database to the state bundled with the package
   *
   * Creates the database when missing, then under an advisory lock creates
   * the schema, applies each versioned file newer than the current version
   * and each repeatable file whose checksum changed. The lock comes before the
   * schema, since two servers that both create a missing schema at once make
   * one of them fail. Safe to repeat: a current database applies nothing. Each
   * file is one transaction.
   *
   * @param {AbortSignal} [signal] - Cancellation signal, checked between files
   * @returns {Promise<UpdateResult>} What was applied, the version now and the latest bundled
   * @throws {Error} When the database cannot be reached, with the host and port and without the password
   */
  async update(signal?: AbortSignal): Promise<UpdateResult> {
    const migrations = this.getMigrations();
    const repeatables = this.getRepeatables();
    const latestVersion = migrations.at(-1)?.version ?? 0;
    const settings = this.config.getDatabase();
    let sql: Sql | undefined;
    try {
      await this.ensureDatabase();
      sql = this.connect(settings.name);
      await sql`select pg_advisory_lock(${Client.lockKey})`;
      try {
        await this.ensureSchema(sql);
        await this.ensureTracking(sql);
        const applied: MigrationRecord[] = [];
        const current = await this.getCurrentVersion(sql);
        for (const migration of migrations) {
          if (migration.version > current) {
            signal?.throwIfAborted();
            await this.apply(sql, migration);
            applied.push({ name: migration.name, version: migration.version });
          }
        }
        for (const file of repeatables) {
          const checksum = this.getChecksum(file.path);
          const known = await sql<{ checksum: string }[]>`
            select checksum
            from platform_repeatable
            where name = ${file.name}
          `;
          if (known[0]?.checksum !== checksum) {
            signal?.throwIfAborted();
            await this.apply(sql, file, checksum);
            applied.push({ name: file.name, version: 0 });
          }
        }
        if (this.teamId) {
          await sql`select ${sql(settings.schema)}.memory_heritage(${this.teamId})`;
        }
        await this.ensureJobs(sql);
        return { applied, currentVersion: await this.getCurrentVersion(sql), latestVersion };
      } finally {
        await sql`select pg_advisory_unlock(${Client.lockKey})`.catch((error) => {
          console.error('Migration lock not released, it goes with the connection:', Failure.getReason(error));
        });
      }
    } catch (error) {
      const code = Failure.getCode(error);
      if (code && Database.unreachable.includes(code)) {
        throw new Error(
          `The database at ${settings.host}:${settings.port} is not reachable (${code}), start it or check the settings file`,
          { cause: error }
        );
      }
      if (code === '42501') {
        throw new Error(
          `\`update\` was refused: ${Failure.getReason(error)}. It needs the owner of the schema, with the rights README lists under Your Own Admin Login. Ask your database administrator.`,
          { cause: error }
        );
      }
      throw error;
    } finally {
      await sql?.end({ timeout: Client.closeTimeoutSeconds });
    }
  }
}
