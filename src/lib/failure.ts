/**
 * Slack failure helpers
 *
 * @module lib/failure
 * @author AXIVO
 * @license BSD-3-Clause
 */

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
  private static readonly ownTrouble = ['fatal_error', 'internal_error', 'request_timeout', 'service_unavailable'];
  private static readonly unsent = ['EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'UND_ERR_CONNECT_TIMEOUT'];

  /**
   * Gets what to know after a call that may have reached Slack
   *
   * Slack says of its own errors that part of the operation may have
   * succeeded, so a write is read back before it is sent again.
   *
   * @private
   * @param {boolean} writes - True for a call that changes something
   * @returns {string} The advice, with its leading space
   */
  private static getAdvice(writes: boolean): string {
    return writes ? ' It may have gone through, read before you try again.' : ' Try again in a minute.';
  }

  /**
   * Gets the message for an error code Slack answered with
   *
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
   * Gets the message for an HTTP status that is not a success
   *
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
   * @param {string} endpoint - Slack Web API method
   * @param {unknown} error - What the request threw
   * @param {boolean} writes - True for a call that changes something
   * @returns {string} Message
   */
  static getUnanswered(endpoint: string, error: unknown, writes: boolean): string {
    const { cause, name } = (error ?? {}) as { cause?: { code?: string }; name?: string };
    const code = cause?.code ?? (name === 'TimeoutError' ? 'timeout' : 'no answer');
    const unsent = Failure.unsent.includes(code);
    return `Slack could not be reached for '${endpoint}' (${code}).${unsent ? `${writes ? ' Nothing was sent.' : ''} Try again in a minute.` : Failure.getAdvice(writes)}`;
  }
}
