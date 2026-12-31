/**
 * Setting helpers
 *
 * @module lib/settings
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * What the database answered for one name: a value, `null` for not set, or
 * why the read failed
 */
export type SettingAnswer = { value: string | null } | { failed: string };

/**
 * What an import does with one setting, and the line its result says
 */
export type SettingImport = { line: string; write: boolean };

/**
 * A setting as the server uses it, with no `value` when there is none
 */
export type SettingRow = { source?: 'database' | 'environment' | 'kept'; value?: string; warning?: string };

/**
 * Shared settings
 *
 * Decides where a shared setting comes from and what an import writes. This
 * class holds what has no database in it, the queries are in `Client`.
 *
 * @class Settings
 */
export class Settings {
  private static readonly maxMs = 2147483647;
  private static readonly names = [
    'SLACK_APP_TOKEN',
    'SLACK_BOT_TOKEN',
    'SLACK_CHANNEL_IDS',
    'SLACK_EMBED_KEY',
    'SLACK_EMBED_URL',
    'SLACK_NOTIFY_FROM',
    'SLACK_POOL_STATEMENT_TIMEOUT',
    'SLACK_POST_NUDGE',
    'SLACK_PUSH_NOTIFICATIONS',
    'SLACK_PUSH_NOTIFICATIONS_INTERVAL',
    'SLACK_TEAM_ID'
  ];
  private static readonly prefixes: Record<string, string> = {
    SLACK_APP_TOKEN: 'xapp-',
    SLACK_BOT_TOKEN: 'xoxb-',
    SLACK_EMBED_KEY: ''
  };
  private static readonly refusals = [
    'account_inactive',
    'invalid_auth',
    'not_authed',
    'token_expired',
    'token_revoked'
  ];

  /**
   * Gives the row of a setting from the environment alone
   *
   * @private
   * @static
   * @param {string} name - Setting name
   * @param {string} [environment] - Value in the environment of this server
   * @returns {SettingRow} The value, a warning when it is not understood, or nothing when it is not set
   */
  private static getLocal(name: string, environment?: string): SettingRow {
    if (!environment) {
      return {};
    }
    const invalid = Settings.getInvalid(name, environment);
    if (invalid) {
      return { warning: `${name} in the environment is not understood, ${invalid}, the default is used` };
    }
    return { source: 'environment', value: environment };
  }

  /**
   * Tells what is wrong with the answer of the database for a setting
   *
   * @private
   * @static
   * @param {string} name - Setting name
   * @param {SettingAnswer} answer - What the database answered
   * @returns {string | undefined} The problem, `undefined` when the answer can be used or holds no value
   */
  private static getProblem(name: string, answer: SettingAnswer): string | undefined {
    if ('failed' in answer) {
      return `${name} could not be read from the database (${answer.failed})`;
    }
    if (!answer.value) {
      return undefined;
    }
    if (Settings.isSecret(name) && !answer.value.startsWith(Settings.prefixes[name])) {
      return `get_setting returned something that is not a token for ${name}`;
    }
    const invalid = Settings.getInvalid(name, answer.value);
    return invalid ? `${name} in the database is ignored, ${invalid}` : undefined;
  }

  /**
   * Tells whether a value is a whole number of milliseconds a timer and
   * Postgres take
   *
   * @private
   * @static
   * @param {string} value - Value to check
   * @returns {boolean} True for 1 to `maxMs`
   */
  private static isMs(value: string): boolean {
    return /^[1-9]\d*$/.test(value) && Number(value) <= Settings.maxMs;
  }

  /**
   * Gives the folder a setting names, `~/` standing for the home of whoever
   * runs the server
   *
   * A settings file of a host does not expand `~`, so the server does.
   *
   * @static
   * @param {string} [value] - Folder as written in the setting
   * @returns {string | undefined} Folder, `undefined` when the setting is empty
   */
  static getFolder(value?: string): string | undefined {
    const folder = value?.trim();
    if (!folder) {
      return undefined;
    }
    return folder === '~' || folder.startsWith('~/') ? join(homedir(), folder.slice(2)) : folder;
  }

  /**
   * Decides what an import does with a value found in the environment
   *
   * A setting is written only when the database has none: it is shared by the
   * whole workspace, so changing one is a deliberate act of a database
   * administrator and never a side effect of an environment. The line of a
   * setting that differs says both values, and never holds a token. A setting
   * that could not be read is left alone, as nothing says what it holds.
   *
   * @static
   * @param {string} name - Setting name
   * @param {string} found - Value in the environment of this server
   * @param {SettingAnswer} answer - What the database holds
   * @returns {SettingImport} Whether to write, and the line of the result
   */
  static getImport(name: string, found: string, answer: SettingAnswer): SettingImport {
    const invalid = Settings.getInvalid(name, found);
    if (invalid) {
      return { line: `${name}: not saved, ${invalid}`, write: false };
    }
    if ('failed' in answer) {
      return { line: `${name}: left alone, the database could not be read (${answer.failed})`, write: false };
    }
    if (!answer.value) {
      return { line: `${name}: saved`, write: true };
    }
    if (answer.value === found) {
      return { line: `${name}: already saved`, write: false };
    }
    if (Settings.isSecret(name)) {
      return { line: `${name}: kept, the database already has one and yours differs`, write: false };
    }
    return { line: `${name}: kept, the database has ${answer.value} and yours is ${found}`, write: false };
  }

  /**
   * Says what is wrong with a value, for the settings with a set form
   *
   * A wrong value in the database would change the whole workspace without a
   * word. The message does not repeat the value. A time in milliseconds stops
   * at the largest delay a Node timer takes, which is also the largest
   * `statement_timeout` Postgres takes: past it a timer fires at once, and
   * every connection is refused.
   *
   * @static
   * @param {string} name - Setting name
   * @param {string} value - Value to check
   * @returns {string | undefined} What it has to be, `undefined` when it is fine
   */
  static getInvalid(name: string, value: string): string | undefined {
    if (Settings.isSecret(name) && !value.startsWith(Settings.prefixes[name])) {
      return `it has to start with \`${Settings.prefixes[name]}\``;
    }
    if (name === 'SLACK_EMBED_URL' && !/^https?:\/\/\S+$/.test(value)) {
      return 'it has to be an `http` or `https` address';
    }
    if (name === 'SLACK_POOL_STATEMENT_TIMEOUT' && !Settings.isMs(value)) {
      return `it has to be a number of milliseconds from 1 to ${Settings.maxMs}`;
    }
    if (name === 'SLACK_POST_NUDGE' && !/^[1-9]\d*$/.test(value)) {
      return 'it has to be a number of characters above 0';
    }
    if (name === 'SLACK_PUSH_NOTIFICATIONS' && value !== 'false' && value !== 'true') {
      return 'it has to be `true` or `false`';
    }
    if (name === 'SLACK_PUSH_NOTIFICATIONS_INTERVAL' && !Settings.isMs(value)) {
      return `it has to be a number of milliseconds from 1 to ${Settings.maxMs}`;
    }
    return undefined;
  }

  /**
   * Lists the settings the workspace shares, the ones a database holds
   *
   * Left out are the path of the settings file and the options of the
   * connection, needed to reach the database, and the folder for downloaded
   * files, which is the choice of each user.
   *
   * @static
   * @returns {string[]} Names, as environment variables
   */
  static getNames(): string[] {
    return [...Settings.names];
  }

  /**
   * Says why Slack cannot be used with the settings found, when it cannot
   *
   * The bot token and the team id are the two Slack needs. The message is
   * read by whoever calls a tool, so it names what is missing, who has it,
   * what still works and that they did not cause it. A database that does
   * not answer and one that holds nothing send the reader to different
   * people, so each has its own message. It holds no value.
   *
   * @static
   * @param {Record<string, SettingRow>} rows - Settings as resolved, by name
   * @returns {string | undefined} Message, `undefined` when Slack can be used
   */
  static getUnset(rows: Record<string, SettingRow>): string | undefined {
    const missing = ['SLACK_BOT_TOKEN', 'SLACK_TEAM_ID'].filter((name) => !rows[name]?.value);
    if (missing.length === 0) {
      return undefined;
    }
    const later = 'Once Slack is set up, a restart adds `set_preferences`, `set_presence`, `whisper`, the calendar and `get_notifications`. ' +
      'Nothing you did caused this.';
    if (missing.some((name) => rows[name]?.warning)) {
      return `The database could not be read, so there is no ${missing.join(' and no ')} here. ` +
        `The next call asks again, and the server's log says why it failed. ${later}`;
    }
    const them = missing.length > 1 ? 'them' : 'it';
    return `Slack is not set up for this server: no ${missing.join(' and no ')}. ` +
      `Ask your database administrator to run \`update\` with ${them} in their environment, ` +
      `\`update\` still works here. ${later}`;
  }

  /**
   * Says whether Slack refused the token itself, so it may have been replaced
   *
   * @static
   * @param {string} code - Error code of a Slack answer
   * @returns {boolean} `true` when the token is worth reading again
   */
  static isRefused(code: string): boolean {
    return Settings.refusals.includes(code);
  }

  /**
   * Says whether a setting is a token, kept in the vault
   *
   * @static
   * @param {string} name - Setting name
   * @returns {boolean} `true` for a token
   */
  static isSecret(name: string): boolean {
    return Object.hasOwn(Settings.prefixes, name);
  }

  /**
   * Chooses the value of a setting
   *
   * A token comes from the database when it holds one, so a rotated token
   * reaches a server whose environment still has the old one. Every other
   * setting of the environment wins, as a choice of one computer. The
   * environment is taken as written, a database token has to look like one.
   * When the read fails, or gives something that is not a token, the value
   * that last worked is used, then the environment, and the warning says so.
   * A database that says a setting is not set is believed, so a value an
   * administrator removed does not live on. No warning holds a value.
   *
   * @static
   * @param {string} name - Setting name
   * @param {string} [environment] - Value in the environment of this server
   * @param {SettingAnswer} [answer] - What the database answered, `undefined` when it was not asked
   * @param {string} [kept] - Value that last worked
   * @returns {SettingRow} Value with its source, and a warning when one is due
   */
  static resolve(name: string, environment?: string, answer?: SettingAnswer, kept?: string): SettingRow {
    const local = Settings.getLocal(name, environment);
    if (!answer || (local.value && !Settings.isSecret(name))) {
      return local;
    }
    const problem = Settings.getProblem(name, answer);
    if (!problem) {
      const value = 'failed' in answer ? undefined : answer.value;
      const warning = local.warning?.replace('the default is used', 'the value of the database is used');
      return value ? { source: 'database', value, ...(warning ? { warning } : {}) } : local;
    }
    if (kept) {
      return { source: 'kept', value: kept, warning: `${problem}, the value that last worked is used` };
    }
    return local.value
      ? { ...local, warning: `${problem}, the one of the environment is used` }
      : { warning: local.warning ? `${local.warning}, and ${problem}` : problem };
  }
}
