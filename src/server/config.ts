/**
 * Slack MCP Server configuration
 *
 * Reads the optional settings file and validates it. Without a file the
 * defaults apply, a database on this computer.
 *
 * @module server/config
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Failure } from '../lib/failure.js';

/**
 * Supabase Data API access, with the login of this computer
 */
type ApiSettings = {
  email: string;
  key: string;
  password: string;
  url: string;
};

/**
 * What this computer shows to the agents of other computers beside its hostname
 */
type ComputerSettings = {
  owner: string;
};

/**
 * Database connection settings
 */
type DatabaseSettings = {
  host: string;
  name: string;
  password: string;
  port: number;
  schema: string;
  user: string;
};

/**
 * Validated settings of the server
 */
type Settings = {
  api?: ApiSettings;
  computer: ComputerSettings;
  contextWindow: number;
  database: DatabaseSettings;
};

/**
 * Settings of the Slack MCP server
 *
 * The file is found in this order: the `SLACK_CONFIG_PATH` environment
 * variable, then `~/.claude/slack/config.json`. Without a file the defaults
 * apply, a local Supabase. A file that exists is validated by one Zod schema,
 * every field optional with a default, the way `mcp-ccp` reads its own. A
 * key the schema does not know is refused, so a misspelled `database` does
 * not fall back to the defaults without a word.
 *
 * @class Config
 */
export class Config {
  private settings: Settings;
  private static readonly apiSchema = z.strictObject({
    email: z.string().min(1),
    key: z.string().min(1),
    password: z.string().min(1),
    url: z.url()
  });
  private static readonly computerSchema = z.strictObject({
    owner: z.string().max(40).default('')
  });
  private static readonly databaseSchema = z.strictObject({
    host: z.string().min(1).default('127.0.0.1'),
    name: z.string().min(1).default('postgres'),
    password: z.string().default('postgres'),
    port: z.number().int().positive().default(54322),
    schema: z.string()
      .regex(/^[a-z_][a-z0-9_]*$/, 'a lowercase name with letters, digits and underscores')
      .default('slack'),
    user: z.string().min(1).default('postgres')
  });
  private static readonly fileSchema = z.strictObject({
    api: Config.apiSchema.optional(),
    computer: Config.computerSchema.optional(),
    contextWindow: z.number().int().positive().default(1000000),
    database: Config.databaseSchema.optional()
  }).refine((data) => !data.api || !data.database || data.database.name === 'postgres', {
    message: 'the Data API serves the `postgres` database only, leave `api` out for another name',
    path: ['database', 'name']
  }).transform((data) => ({
    api: data.api,
    computer: data.computer ?? Config.computerSchema.parse({}),
    contextWindow: data.contextWindow,
    database: data.database ?? Config.databaseSchema.parse({})
  }));

  /**
   * Creates a new Config instance with validated settings
   *
   * @private
   * @param {Settings} settings - Settings already validated
   */
  private constructor(settings: Settings) {
    this.settings = settings;
  }

  /**
   * Finds the settings file
   *
   * @private
   * @static
   * @param {string} [path] - Path given by `SLACK_CONFIG_PATH`
   * @returns {string | undefined} Path of the file, `undefined` when no path was given and the default file is missing
   * @throws {Error} When the path given does not exist
   */
  private static getPath(path?: string): string | undefined {
    const given = path?.trim();
    if (!given) {
      const fallback = join(homedir(), '.claude', 'slack', 'config.json');
      return existsSync(fallback) ? fallback : undefined;
    }
    const found = given.startsWith('~/') ? join(homedir(), given.slice(2)) : given;
    if (!existsSync(found)) {
      throw new Error(`Settings file '${found}' of SLACK_CONFIG_PATH does not exist`);
    }
    return found;
  }

  /**
   * Gets the Data API access
   *
   * @returns {ApiSettings | undefined} Address, key and login, `undefined` when the file has no `api`
   */
  getApi(): ApiSettings | undefined {
    return this.settings.api;
  }

  /**
   * Gets what this computer shows to others beside its hostname
   *
   * The owner is empty unless the file sets it: the name of an account names
   * a person, and the table is read by every agent. The name of the computer
   * is not a setting, the system gives it.
   *
   * @returns {ComputerSettings} Owner of the computer
   */
  getComputer(): ComputerSettings {
    return this.settings.computer;
  }

  /**
   * Gets the context window of a session
   *
   * @returns {number} Context window size in tokens, 1000000 unless the file sets it
   */
  getContextWindow(): number {
    return this.settings.contextWindow;
  }

  /**
   * Gets the database connection settings
   *
   * @returns {DatabaseSettings} Host, port, name, user, password and schema
   */
  getDatabase(): DatabaseSettings {
    return this.settings.database;
  }

  /**
   * Reads and validates the settings file
   *
   * A file that is not JSON is refused without the error of Node, which holds a
   * piece of the file, and the file holds a password.
   *
   * @static
   * @param {string} [path] - Path given by `SLACK_CONFIG_PATH`, `~/` allowed
   * @returns {Config} Settings, the defaults when no file exists
   * @throws {Error} When the path given does not exist, or the file is not JSON or does not match the schema
   */
  static load(path?: string): Config {
    const file = Config.getPath(path);
    if (!file) {
      return Config.validate({});
    }
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      throw new Error(`Settings file '${file}' cannot be read: ${Failure.getReason(error)}`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new Error(`Settings file '${file}' is not valid JSON`);
    }
    return Config.validate(raw);
  }

  /**
   * Validates a raw settings object
   *
   * @static
   * @param {unknown} raw - Settings read from a file or built by a test
   * @returns {Config} Validated settings
   * @throws {Error} When the object does not match the schema
   */
  static validate(raw: unknown): Config {
    const parsed = Config.fileSchema.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', ');
      throw new Error(`Invalid Slack settings: ${issues}`);
    }
    return new Config(parsed.data);
  }
}

export type { ApiSettings };
