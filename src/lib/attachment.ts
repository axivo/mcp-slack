/**
 * Attachment helpers
 *
 * @module lib/attachment
 * @author AXIVO
 * @license BSD-3-Clause
 */

/**
 * How a file is shown to an agent
 */
export type AttachmentKind = 'image' | 'resource' | 'text';

/**
 * Attachment helpers
 *
 * What is decided about a file before it is fetched or sent, with no
 * request and no disk: whether a URL may receive the bot token, and how a
 * type of file is shown inline. Stateless static methods, no instance
 * required.
 *
 * @class Attachment
 */
export class Attachment {
  /**
   * Picks how a file of the given type is shown inline
   *
   * An image the hosts cannot display, like `image/svg+xml`, is a resource,
   * and a type that is not text is never read as text.
   *
   * @static
   * @param {string} mimetype - File type, e.g. `image/jpeg`
   * @returns {AttachmentKind} `image` for pictures the hosts can display, `text` for text types, `resource` otherwise
   */
  static getKind(mimetype: string): AttachmentKind {
    if (/^image\/(gif|jpeg|png|webp)$/.test(mimetype)) {
      return 'image';
    }
    if (/^text\//.test(mimetype) || /^application\/(csv|javascript|json|x-sh|x-yaml|xml|yaml)$/.test(mimetype)) {
      return 'text';
    }
    return 'resource';
  }

  /**
   * Tells whether a URL points to the file host over HTTPS
   *
   * The bot token goes to a URL that passes this and to no other, so the host
   * must match whole: a name that only starts or ends like it, or a host that
   * only appears in the credentials of the URL, does not pass, and nor does
   * the same host on a port other than the one of `https`.
   *
   * @static
   * @param {URL} target - URL about to receive the bot token
   * @param {string} host - The one host allowed, like `files.slack.com`
   * @returns {boolean} True for `https`, exactly that host and the port of `https`
   */
  static isHost(target: URL, host: string): boolean {
    return target.protocol === 'https:' && target.hostname === host && target.port === '';
  }
}
