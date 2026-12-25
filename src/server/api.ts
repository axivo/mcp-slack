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
  private schema: string;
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
    this.schema = schema;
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
   * Signs in when needed and makes one request
   *
   * @private
   * @param {string} name - Function name
   * @param {Record<string, unknown>} args - Arguments by parameter name
   * @returns {Promise<PostgrestResponse>} Data, error and HTTP status
   * @throws {Error} When the sign-in is refused
   */
  private async send(name: string, args: Record<string, unknown>) {
    await this.signIn();
    return this.client.rpc(name, args).abortSignal(AbortSignal.timeout(this.timeoutMs));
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
   * Calls a function of the workspace
   *
   * A session that is lost, as when a renewal is refused, sends the call with
   * no login, which answers 401. The call then signs in again and is made once
   * more, so a long process needs no restart. A login that lacks a grant
   * answers 403, which is not tried again.
   *
   * @param {string} name - Function name
   * @param {Record<string, unknown>} args - Arguments by parameter name
   * @returns {Promise<T>} What the function returns, rows or one value, a timestamp as text
   * @throws {Error} When the sign-in or the call is refused
   */
  async call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    let answer = await this.send(name, args);
    if (answer.status === 401) {
      this.session = undefined;
      answer = await this.send(name, args);
    }
    const { data, error } = answer;
    if (error) {
      // Named and coded as over SQL, so a function the database lacks says the same: run `update`.
      const code = error.code === 'PGRST202' ? '42883' : error.code;
      const failure = new Error(`The Data API refused '${name}': ${error.message}`);
      throw Object.assign(failure, { code, name: 'PostgresError' });
    }
    return data as T;
  }

  /**
   * Hears the wake messages of one topic of the workspace, over Realtime
   *
   * The client joins the topic again by itself after the connection is lost,
   * and `onListen` is called each time, since what was sent meanwhile is gone.
   *
   * @param {string} name - Topic within the workspace, `event` or `rows`
   * @param {() => void} onMessage - Called at each message
   * @param {() => void} [onListen] - Called each time the topic is joined
   * @returns {Promise<void>} Settles when the topic is joined
   * @throws {Error} When the sign-in or the first join is refused
   */
  async listen(name: string, onMessage: () => void, onListen?: () => void): Promise<void> {
    await this.signIn();
    await this.client.realtime.setAuth();
    const topic = `${this.schema}:${name}`;
    const channel = this.client.channel(topic, { config: { private: true } });
    await new Promise<void>((resolve, reject) => {
      let joined = false;
      channel.on('broadcast', { event: 'wake' }, () => onMessage()).subscribe((status, error) => {
        if (status === 'SUBSCRIBED') {
          joined = true;
          onListen?.();
          resolve();
        } else if (!joined && status !== 'CLOSED') {
          void this.client.removeChannel(channel);
          reject(new Error(`Realtime refused the topic ${topic}: ${error?.message ?? status}`));
        }
      });
    });
  }

  /**
   * Leaves every topic and stops the timer that renews the session
   *
   * @returns {Promise<void>}
   */
  async stop(): Promise<void> {
    await this.client.removeAllChannels();
    await this.client.auth.stopAutoRefresh();
  }
}
