/**
 * Session helpers
 *
 * @module lib/session
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * What the files of Claude Code say about one session of this computer
 */
export type SessionState = {
  id: string;
  kind: string;
  state: string;
};

/**
 * Reads the state of the Claude Code sessions of this computer
 *
 * @class Session
 */
export class Session {
  private static readonly backgroundKind = 'bg';
  private static readonly statePattern = /^[a-z][a-z-]{0,30}$/;

  /**
   * Reads the background jobs of this computer
   *
   * The background service keeps `~/.claude/jobs/<id>/state.json` for each
   * session it started, with a `template` of `bg` and a `state`, `working`,
   * `idle` or `done`. The file stays after the session stopped.
   *
   * @private
   * @static
   * @returns {Map<string, string | undefined>} State of each job, by its first 8 characters
   */
  private static getJobs(): Map<string, string | undefined> {
    const jobs = new Map<string, string | undefined>();
    const dir = join(homedir(), '.claude', 'jobs');
    let entries: string[] = [];
    try {
      entries = readdirSync(dir).filter((name) => /^[0-9a-f]{8}$/.test(name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    for (const entry of entries) {
      try {
        const record = JSON.parse(readFileSync(join(dir, entry, 'state.json'), 'utf8')) as Record<string, unknown>;
        if (record.template === 'bg') {
          jobs.set(entry, Session.getWord(record.state));
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }
      }
    }
    return jobs;
  }

  /**
   * Reads one word of a state, or nothing when it is not a word
   *
   * @private
   * @static
   * @param {unknown} value - Value read from a file
   * @returns {string | undefined} The word
   */
  private static getWord(value: unknown): string | undefined {
    return typeof value === 'string' && Session.statePattern.test(value) ? value : undefined;
  }

  /**
   * Gives the word an agent reads for a session kind
   *
   * Claude Code keeps `bg` in its file and shows `background` in its own
   * listing, so the row keeps the file's word and the list shows the word
   * Claude Code shows. Any other kind is shown as it is.
   *
   * @static
   * @param {string} kind - Kind of a session, as Claude Code wrote or the row kept it
   * @returns {string} The word to show
   */
  static getName(kind: string): string {
    return Session.isBackground(kind) ? 'background' : kind;
  }

  /**
   * Reads the sessions of this computer and what each is doing
   *
   * Claude Code keeps one file per running process in `~/.claude/sessions`
   * and deletes it on exit. A file whose process is gone, after a crash, is
   * skipped. A session of `kind` `bg` is a background one, and its state is
   * the one of its job. A background job with no running process is
   * `stopped`. A folder or a file that cannot be read fails the call, since a
   * short list would mark the sessions it misses as stopped. A folder that is
   * not there is no sessions.
   *
   * @static
   * @returns {SessionState[]} One entry for each session, running or stopped
   * @throws {Error} When a folder or a file of the sessions cannot be read
   */
  static getStates(): SessionState[] {
    const jobs = Session.getJobs();
    const found = new Map<string, SessionState>();
    const dir = join(homedir(), '.claude', 'sessions');
    let files: string[] = [];
    try {
      files = readdirSync(dir).filter((entry) => /^\d+\.json$/.test(entry));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    for (const file of files) {
      let record: Record<string, unknown>;
      try {
        record = JSON.parse(readFileSync(join(dir, file), 'utf8')) as Record<string, unknown>;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          continue;
        }
        throw error;
      }
      try {
        process.kill(Number(file.slice(0, -5)), 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EPERM') {
          continue;
        }
      }
      if (typeof record.sessionId !== 'string') {
        continue;
      }
      const id = record.sessionId.slice(0, 8);
      const kind = typeof record.kind === 'string' ? record.kind : 'unknown';
      const background = Session.isBackground(kind);
      const state = (background ? jobs.get(id) : undefined) ?? Session.getWord(record.status) ?? 'unknown';
      found.set(id, { id, kind, state });
    }
    for (const id of jobs.keys()) {
      if (!found.has(id)) {
        found.set(id, { id, kind: Session.backgroundKind, state: 'stopped' });
      }
    }
    return [...found.values()].sort((left, right) => left.id.localeCompare(right.id));
  }

  /**
   * Tells whether a session kind, as the files of Claude Code word it, is a
   * background one
   *
   * The one place that knows Claude Code's word for it, so a rename there is
   * a change here and nowhere else.
   *
   * @static
   * @param {string | undefined} kind - Kind of a session, as Claude Code wrote or the row kept it
   * @returns {boolean} True for a background session
   */
  static isBackground(kind: string | undefined): boolean {
    return kind === Session.backgroundKind;
  }
}
