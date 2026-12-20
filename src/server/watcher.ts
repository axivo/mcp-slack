/**
 * Watcher - rings the events of an agent that wait for a path to change
 *
 * @module server/watcher
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { type FSWatcher, watch } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { Failure } from '../lib/failure.js';
import type { Client } from './client.js';

type Options = {
  debounceMs?: number;
  gapMs?: number;
  settleMs?: number;
  syncMs?: number;
};

type Source = {
  armedAt: number;
  closed: boolean;
  directory: boolean;
  gapMs: number;
  id: string;
  names: Set<string>;
  path: string;
  lastRingAt: number;
  signature: string;
  timer?: NodeJS.Timeout;
  watcher?: FSWatcher;
};

type Store = Pick<Client, 'getPushInterval' | 'getWatches' | 'ringWatch' | 'setWatch'>;

/**
 * Listens to the paths an agent set events on, and rings the event of a
 * path that changed
 *
 * The server of a Claude Code session runs one, since it is the only process
 * that sees the files of that computer for that agent. A folder is watched
 * as it is, and a file through its parent folder, so an editor that saves by
 * writing a new file and renaming it is still seen. The kernel reports a burst
 * of events for one save, and the names it gives differ between systems, so a
 * change is taken once the burst has been quiet for a moment, and a file only
 * when its size or its modified time moved. A system may report what happened
 * just before the listening began, so the first moments are left out. The
 * database decides whether the agent hears it: an agent at work gets no chime
 * for what it changed itself. An event rings at most once in its gap, never under
 * the interval of the server, and a change inside the gap rings when it ends.
 *
 * @class Watcher
 */
export class Watcher {
  private readonly agent: string;
  private readonly debounceMs: number;
  private readonly gapMs: number;
  private readonly settleMs: number;
  private readonly sources = new Map<string, Source>();
  private readonly store: Store;
  private readonly syncMs: number;
  private timer?: NodeJS.Timeout;
  private readonly problems = new Map<string, string | undefined>();
  private readonly warned = new Set<string>();
  private static readonly defaultDebounceMs = 1500;
  private static readonly controlPattern = /[\u0000-\u001f]/g;
  private static readonly defaultGapMs = 60000;
  private static readonly defaultSettleMs = 500;
  private static readonly defaultSyncMs = 15000;
  private static readonly maxName = 100;
  private static readonly maxNames = 20;

  /**
   * Creates the watcher of one agent
   *
   * @param {Store} store - The reads and the ring of the events with a path
   * @param {string} agent - Session UUID of the agent
   * @param {Options} [options] - Quiet time before a change counts, time between two rings of one event, time to settle after a start, and between two reads
   */
  constructor(store: Store, agent: string, options: Options = {}) {
    this.agent = agent;
    this.debounceMs = options.debounceMs ?? Watcher.defaultDebounceMs;
    this.gapMs = options.gapMs ?? Watcher.defaultGapMs;
    this.settleMs = options.settleMs ?? Watcher.defaultSettleMs;
    this.store = store;
    this.syncMs = options.syncMs ?? Watcher.defaultSyncMs;
  }

  /**
   * Closes the listening of one path
   *
   * @private
   * @param {Source} source - The path to stop listening to
   */
  private close(source: Source): void {
    source.closed = true;
    clearTimeout(source.timer);
    source.watcher?.close();
    this.sources.delete(source.id);
  }

  /**
   * Gives the time between two rings of an event that names none
   *
   * It is the interval the agent chose between two pushes, else the one of
   * the server. With the database not answering the one of the server is used.
   * No event rings oftener than the one of the server, whatever it names.
   *
   * @private
   * @returns {Promise<number>} Milliseconds
   */
  private async getFallback(): Promise<number> {
    try {
      return (await this.store.getPushInterval(this.agent)) ?? this.gapMs;
    } catch (error) {
      console.error('Push interval not read, the one of the server is used:', Failure.getReason(error));
      return this.gapMs;
    }
  }

  /**
   * Cleans what the system reported of a file, to show it in a chime
   *
   * @private
   * @static
   * @param {string} name - The event and the name or path below the watched folder, like `change a.md`
   * @returns {string} The text with no control character, cut when long
   */
  private static getName(name: string): string {
    return name.replace(Watcher.controlPattern, ' ').slice(0, Watcher.maxName);
  }

  /**
   * Reads what a path is now, to tell later whether it changed
   *
   * @private
   * @param {string} path - File or folder
   * @returns {Promise<{ directory: boolean; signature: string }>} Its kind, and its size and modified time
   */
  private async getState(path: string): Promise<{ directory: boolean; signature: string }> {
    try {
      const found = await stat(path);
      return { directory: found.isDirectory(), signature: `${found.size}:${Math.floor(found.mtimeMs)}` };
    } catch {
      return { directory: false, signature: 'missing' };
    }
  }

  /**
   * Tells the database why a path is not listened to, or that it is
   *
   * It writes once for each state, the first time and when it changes, so a
   * path that stays broken costs no query at each read, and a reason left by
   * an earlier run is cleared.
   *
   * @private
   * @param {string} id - Id of the event
   * @param {string} [problem] - What went wrong, left out when the path is listened to
   * @returns {Promise<void>}
   */
  private async report(id: string, problem?: string): Promise<void> {
    if (this.problems.has(id) && this.problems.get(id) === problem) {
      return;
    }
    try {
      await this.store.setWatch(this.agent, id, problem);
      this.problems.set(id, problem);
    } catch (error) {
      console.error('Watch state not saved:', Failure.getReason(error));
    }
  }

  /**
   * Rings an event after the burst of changes of its path was quiet
   *
   * An event rings at most once in `gapMs`. A change in the gap waits for its
   * end and rings then, so a busy folder wakes the agent now and then, and
   * what changed last is not lost.
   *
   * @private
   * @param {Source} source - The path that changed
   * @returns {Promise<void>}
   */
  private async ring(source: Source): Promise<void> {
    if (source.closed) {
      return;
    }
    const wait = source.lastRingAt + source.gapMs - Date.now();
    if (wait > 0) {
      source.timer = setTimeout(() => void this.ring(source), wait);
      return;
    }
    try {
      if (!source.directory) {
        const now = (await this.getState(source.path)).signature;
        if (now === source.signature) {
          return;
        }
        source.signature = now;
      }
      source.lastRingAt = Date.now();
      const names = [...source.names];
      source.names.clear();
      await this.store.ringWatch(this.agent, source.id, names);
    } catch (error) {
      console.error(`Change of ${source.path} not rung:`, Failure.getReason(error));
    }
  }

  /**
   * Starts to listen to one path
   *
   * A file is listened to through its folder, a folder with what is below
   * it. A path whose folder is not there yet is tried again at the next read.
   *
   * @private
   * @param {string} id - Id of the event
   * @param {string} path - File or folder
   * @param {number} gap - Time between two rings of the event, in milliseconds
   * @returns {Promise<void>}
   */
  private async open(id: string, path: string, gap: number): Promise<void> {
    const state = await this.getState(path);
    const armedAt = Date.now() + this.settleMs;
    const source: Source = {
      armedAt,
      closed: false,
      directory: state.directory,
      gapMs: gap,
      id,
      names: new Set<string>(),
      path,
      lastRingAt: 0,
      signature: state.signature
    };
    const folder = state.directory ? path : dirname(path);
    const name = state.directory ? undefined : basename(path);
    try {
      source.watcher = watch(folder, { recursive: state.directory }, (event, changed) => {
        const other = name !== undefined && changed !== null && changed !== name;
        if (source.closed || Date.now() < source.armedAt || other) {
          return;
        }
        const named = state.directory ? changed : name;
        if (typeof named === 'string' && source.names.size < Watcher.maxNames) {
          source.names.add(Watcher.getName(`${event} ${named}`));
        }
        clearTimeout(source.timer);
        source.timer = setTimeout(() => void this.ring(source), this.debounceMs);
      });
    } catch (error) {
      if (!this.warned.has(id)) {
        this.warned.add(id);
        console.error(`${path} is not watched, tried again each time:`, Failure.getReason(error));
      }
      await this.report(id, `${path} cannot be listened to: ${Failure.getReason(error)}`);
      return;
    }
    source.watcher.on('error', (error) => {
      console.error(`Watch of ${path} stopped, tried again soon:`, Failure.getReason(error));
      this.close(source);
      void this.report(id, `listening to ${path} stopped: ${Failure.getReason(error)}`);
    });
    this.sources.set(id, source);
    await this.report(id);
  }

  /**
   * Starts to listen, and reads the events again each minute
   *
   * @returns {void}
   */
  start(): void {
    void this.sync();
    this.timer = setInterval(() => void this.sync(), this.syncMs);
    this.timer.unref();
  }

  /**
   * Stops all listening
   *
   * @returns {void}
   */
  stop(): void {
    clearInterval(this.timer);
    for (const source of [...this.sources.values()]) {
      this.close(source);
    }
  }

  /**
   * Reads the events with a path and starts or stops the listening to match
   *
   * @returns {Promise<void>}
   */
  async sync(): Promise<void> {
    let rows: { gap: number | null; id: string; path: string }[];
    try {
      rows = await this.store.getWatches(this.agent);
    } catch (error) {
      console.error('Events with a path not read:', Failure.getReason(error));
      return;
    }
    const wanted = new Map(rows.map((row) => [row.id, row]));
    const fallback = await this.getFallback();
    const gap = (row: { gap: number | null }) => Math.max(row.gap ?? fallback, this.gapMs);
    for (const source of [...this.sources.values()]) {
      const row = wanted.get(source.id);
      if (row?.path === source.path) {
        source.gapMs = gap(row);
      } else {
        this.close(source);
      }
    }
    for (const [id, row] of wanted) {
      if (!this.sources.has(id)) {
        await this.open(id, row.path, gap(row));
      }
    }
  }
}
