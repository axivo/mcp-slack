/**
 * @fileoverview Decides where a shared setting comes from, with no database:
 * the environment first, then what the database answered, then the value that
 * last worked. The query is in `Client`.
 */

/** What the database answered for one name: a value, `null` for not set, or why the read failed */
export type SettingAnswer = { value: string | null } | { failed: string };

/** A setting as the server uses it, with no `value` when there is none */
export type SettingRow = { source?: 'database' | 'environment' | 'kept'; value?: string; warning?: string };

export class Settings {
  private static readonly names = ['SLACK_APP_TOKEN', 'SLACK_BOT_TOKEN', 'SLACK_CHANNEL_IDS', 'SLACK_NOTIFY_FROM', 'SLACK_TEAM_ID'];
  private static readonly prefixes: Record<string, string> = { SLACK_APP_TOKEN: 'xapp-', SLACK_BOT_TOKEN: 'xoxb-' };

  /**
   * Lists the settings the room shares, the ones a database holds
   *
   * Every other setting belongs to one computer and stays in its environment.
   *
   * @static
   * @returns {string[]} Names, as environment variables
   */
  static getNames(): string[] {
    return [...Settings.names];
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
   * The environment wins and is taken as written. A database value of a token
   * has to look like one. When the read fails, or gives something that is not
   * a token, the value that last worked is used and the warning says so. A
   * database that says the setting is not set is believed, so a value an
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
    if (environment) {
      return { source: 'environment', value: environment };
    }
    if (!answer) {
      return {};
    }
    let problem: string | undefined;
    if ('failed' in answer) {
      problem = `${name} could not be read from the database (${answer.failed})`;
    } else if (!answer.value) {
      return {};
    } else if (Settings.isSecret(name) && !answer.value.startsWith(Settings.prefixes[name])) {
      problem = `get_setting returned something that is not a token for ${name}`;
    } else {
      return { source: 'database', value: answer.value };
    }
    return kept ? { source: 'kept', value: kept, warning: `${problem}, the value that last worked is used` } : { warning: problem };
  }
}
