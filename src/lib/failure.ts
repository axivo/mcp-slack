/**
 * Slack failure helpers, and the text of any thrown value
 *
 * @module lib/failure
 * @author AXIVO
 * @license BSD-3-Clause
 */

/**
 * The answer of the status page of Slack, as far as it is read
 */
export type FailureStatus = {
  active_incidents?: { date_created?: unknown; title?: unknown }[];
  status?: unknown;
};

/**
 * Says what a call to Slack that failed on the way, or in Slack, means
 *
 * @class Failure
 */
export class Failure {
  private static readonly hints: Record<string, string> = {
    account_inactive: 'The workspace or the app of the bot token is gone, your collaborator checks the app',
    invalid_auth: 'Slack did not accept the bot token, your collaborator checks it',
    missing_scope: 'The app lacks a scope for this, your collaborator adds it and installs the app again',
    token_expired: 'The bot token expired, your collaborator makes a new one',
    token_revoked: 'The bot token was revoked, your collaborator installs the app again'
  };
  private static readonly maxTitle = 120;
  private static readonly ownTrouble = ['fatal_error', 'internal_error', 'request_timeout', 'service_unavailable'];
  private static readonly unsent = [
    'EAI_AGAIN',
    'ECONNREFUSED',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ENOTFOUND',
    'UND_ERR_CONNECT_TIMEOUT'
  ];

  /**
   * Gets what to know after a call that may have reached Slack
   *
   * Slack says of its own errors that part of the operation may have
   * succeeded, so a write is read back before it is sent again.
   *
   * @private
   * @static
   * @param {boolean} writes - True for a call that changes something
   * @returns {string} The advice, with its leading space
   */
  private static getAdvice(writes: boolean): string {
    return writes ? ' It may have gone through, read before you try again.' : ' Try again in a minute.';
  }

  /**
   * Gets the message for an error code Slack answered with
   *
   * @static
   * @param {string} endpoint - Slack Web API method
   * @param {string} code - Error code of Slack
   * @param {boolean} writes - True for a call that changes something
   * @param {string} [needed] - Scope Slack says is needed
   * @returns {string | undefined} Message, `undefined` for a code with nothing more to say
   */
  static getAnswered(endpoint: string, code: string, writes: boolean, needed?: string): string | undefined {
    if (Failure.ownTrouble.includes(code)) {
      return `Slack failed on its side for '${endpoint}' (${code}).${Failure.getAdvice(writes)}`;
    }
    if (!Object.hasOwn(Failure.hints, code)) {
      return undefined;
    }
    return `${Failure.hints[code]}${needed ? `, the scope is \`${needed}\`` : ''} (Slack '${endpoint}': ${code})`;
  }

  /**
   * Gets the code an error carries, as Slack, Node and Postgres set it
   *
   * @static
   * @param {unknown} error - What was thrown
   * @returns {string | undefined} The `code` of the error, `undefined` when it has none
   */
  static getCode(error: unknown): string | undefined {
    const code = (error as { code?: unknown } | null | undefined)?.code;
    return typeof code === 'string' ? code : undefined;
  }

  /**
   * Gets what the status page of Slack says, for the error of a failed call
   *
   * The title is text from outside, kept to one line of `maxTitle` characters
   * with no control characters.
   *
   * @static
   * @param {unknown} answer - Body of the current status of Slack
   * @param {(date: string) => string | undefined} time - Writes a time of that body for the reader
   * @returns {string} A sentence with its leading space, empty when the body is not a status
   */
  static getIncident(answer: unknown, time: (date: string) => string | undefined): string {
    const { active_incidents: incidents, status } = (answer ?? {}) as FailureStatus;
    if (status === 'ok') {
      return ' The status page of Slack shows no incident.';
    }
    const first = Array.isArray(incidents) ? incidents[0] : undefined;
    if (!first || typeof first.title !== 'string') {
      return '';
    }
    const title = first.title.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, Failure.maxTitle);
    const since = typeof first.date_created === 'string' ? time(first.date_created) : undefined;
    return ` Slack reports an incident${since ? ` since ${since}` : ''}: ${title}.`;
  }

  /**
   * Gets the text of anything a `catch` holds
   *
   * A thrown value is not always an `Error`, so its `message` is read when
   * it has one, and anything else is turned into text. A `SyntaxError` of
   * `JSON.parse` holds a piece of the text it read, which may be a secret, so
   * it says only that the text is not valid JSON.
   *
   * @static
   * @param {unknown} error - What was thrown
   * @returns {string} Message of the error, or the value as text
   */
  static getReason(error: unknown): string {
    if (error instanceof SyntaxError && /\bJSON\b/.test(error.message)) {
      return 'the text is not valid JSON';
    }
    return error instanceof Error ? error.message : String(error);
  }

  /**
   * Gets the message for an HTTP status that is not a success
   *
   * @static
   * @param {string} endpoint - Slack Web API method
   * @param {number} status - HTTP status
   * @param {boolean} writes - True for a call that changes something
   * @returns {string} Message
   */
  static getStatus(endpoint: string, status: number, writes: boolean): string {
    return `Slack '${endpoint}' answered HTTP ${status}.${status >= 500 ? Failure.getAdvice(writes) : ''}`;
  }

  /**
   * Gets the message for a call that got no answer
   *
   * A connection that was never made sent nothing. One lost on the way, or
   * that ran out of time, may have reached Slack.
   *
   * @static
   * @param {string} endpoint - Slack Web API method
   * @param {unknown} error - What the request threw
   * @param {boolean} writes - True for a call that changes something
   * @returns {string} Message
   */
  static getUnanswered(endpoint: string, error: unknown, writes: boolean): string {
    const { cause, name } = (error ?? {}) as { cause?: { code?: string }; name?: string };
    const code = cause?.code ?? (name === 'TimeoutError' ? 'timeout' : 'no answer');
    const unsent = Failure.unsent.includes(code);
    const advice = unsent
      ? `${writes ? ' Nothing was sent.' : ''}${Failure.getAdvice(false)}`
      : Failure.getAdvice(writes);
    return `Slack could not be reached for '${endpoint}' (${code}).${advice}`;
  }

  /**
   * Gets the message for an answer that could not be read
   *
   * The answer is not JSON, or the time ran out while it arrived. Slack took
   * the request either way.
   *
   * @static
   * @param {string} endpoint - Slack Web API method
   * @param {boolean} writes - True for a call that changes something
   * @returns {string} Message
   */
  static getUnreadable(endpoint: string, writes: boolean): string {
    return `The answer of Slack '${endpoint}' could not be read.${Failure.getAdvice(writes)}`;
  }

  /**
   * Gets whether a failure is one the status page of Slack may explain
   *
   * @static
   * @param {string} code - `unreachable`, `http`, or an error code of Slack
   * @param {number} [status] - HTTP status of an `http` failure
   * @returns {boolean} True for no answer, a server error, or a failure Slack calls its own
   */
  static isOutage(code: string, status?: number): boolean {
    return code === 'unreachable' || (code === 'http' && (status ?? 0) >= 500) || Failure.ownTrouble.includes(code);
  }

  /**
   * Gets whether a failure is the pipe to the client that closed
   *
   * The client went away, so the server has nobody left to answer. Any value
   * that is not an Error, a plain object with the code included, is not a
   * closed pipe, so the crash handlers log it, and an uncaught error exits 1.
   *
   * @static
   * @param {unknown} error - What was thrown or rejected
   * @returns {boolean} True for an error with the code or the message `EPIPE`
   */
  static isPipeClosed(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }
    return (error as NodeJS.ErrnoException).code === 'EPIPE' || error.message.includes('EPIPE');
  }
}
