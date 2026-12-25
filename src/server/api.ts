/**
 * Supabase Data API access
 *
 * Calls the SQL functions of the workspace over HTTPS, signed in as one login
 * whose role is a role of the workspace, so the grants decide what it may do.
 *
 * @module server/api
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { createClient } from '@supabase/supabase-js';
import type { ApiSettings } from './config.js';

/**
 * Data API of one workspace
 *
 * One sign-in serves every call of the process, made at the first call and
 * kept in memory. Nothing is written to disk.
 *
 * @class Api
 */
export class Api {
  private client: ReturnType<typeof Api.connect>;
  private session?: Promise<void>;
  private settings: ApiSettings;
  private timeoutMs: number;

  /**
   * Creates the access, no request is sent
   *
   * @param {ApiSettings} settings - Address, publishable key and login
   * @param {string} schema - Schema of the workspace, exposed by the Data API
   * @param {number} timeoutMs - Longest wait for one call
   */
  constructor(settings: ApiSettings, schema: string, timeoutMs: number) {
    this.client = Api.connect(settings, schema);
    this.settings = settings;
    this.timeoutMs = timeoutMs;
  }

  /**
   * Makes the Supabase client of one schema
   *
   * @private
   * @static
   * @param {ApiSettings} settings - Address and publishable key
   * @param {string} schema - Schema of the workspace
   * @returns {SupabaseClient} Client that keeps its session in memory
   */
  private static connect(settings: ApiSettings, schema: string) {
    return createClient(settings.url, settings.key, { auth: { persistSession: false }, db: { schema } });
  }

  /**
   * Signs in once, a failed sign-in is tried again at the next call
   *
   * @private
   * @returns {Promise<void>}
   * @throws {Error} When the login is refused or the address does not answer
   */
  private signIn(): Promise<void> {
    this.session ??= this.client.auth
      .signInWithPassword({ email: this.settings.email, password: this.settings.password })
      .then(({ error }) => {
        if (error) {
          throw new Error(`The Data API at ${this.settings.url} refused the sign-in: ${error.message}`);
        }
      })
      .catch((error: unknown) => {
        this.session = undefined;
        throw error;
      });
    return this.session;
  }

  /**
   * Calls a function of the workspace that returns rows
   *
   * @param {string} name - Function name
   * @param {Record<string, unknown>} args - Arguments by parameter name
   * @returns {Promise<T[]>} Rows, a timestamp as text
   * @throws {Error} When the sign-in or the call is refused
   */
  async call<T>(name: string, args: Record<string, unknown>): Promise<T[]> {
    await this.signIn();
    const { data, error } = await this.client.rpc(name, args).abortSignal(AbortSignal.timeout(this.timeoutMs));
    if (error) {
      throw Object.assign(new Error(`The Data API refused '${name}': ${error.message}`), { code: error.code });
    }
    return data as T[];
  }

  /**
   * Stops the timer that renews the session
   *
   * @returns {Promise<void>}
   */
  async stop(): Promise<void> {
    await this.client.auth.stopAutoRefresh();
  }
}
