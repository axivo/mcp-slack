/**
 * One line the Claude Code session of an agent takes at its inbox socket
 */
export type MessageEnvelope = {
  from: string;
  message: { content: string; role: 'user' };
  msg_id: string;
  msgV: 1;
  priority: 'next';
  type: 'user';
};

/**
 * Who a message comes from, as the receiving agent reads it
 */
export type MessageSender = {
  id: string;
  machine?: string;
};

/**
 * What a message in the room is, shared by the posts and the whispers
 *
 * A post goes through Slack and a whisper goes through the database to the
 * inbox socket of one session. Both name their writer by the same label,
 * stop at the same length and are cleaned the same way. This class holds
 * what has no database, socket or Slack call in it. A whisper reads as the
 * word of a peer, so it is never taken for the collaborator's, and its text
 * cannot close the frame it arrives in.
 *
 * @class Message
 */
export class Message {
  private static readonly controlPattern = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
  private static readonly framePattern = /<(\/?)cross-session-message/gi;
  private static readonly idPattern = /^[0-9a-f]{8}$/;
  static readonly maxChars = 4000;

  /**
   * Checks what an agent asks to whisper
   *
   * @static
   * @param {unknown} to - First 8 characters of the session UUID of the recipient
   * @param {unknown} text - What to say
   * @returns {void}
   * @throws {TypeError} When the recipient is not 8 lowercase hexadecimal characters, or the text is empty, not text or longer than `maxChars`
   */
  static checkWhisper(to: unknown, text: unknown): void {
    if (typeof to !== 'string' || !Message.idPattern.test(to)) {
      throw new TypeError('Pass `to` as the 8 characters of the `id` of an agent, as `get_agents` gives it');
    }
    if (typeof text !== 'string' || text.trim().length === 0) {
      throw new TypeError('Pass the `text` to whisper');
    }
    if (text.length > Message.maxChars) {
      throw new TypeError(`A whisper is ${Message.maxChars} characters at most, this one has ${text.length}`);
    }
  }

  /**
   * Cleans the text of a message
   *
   * Control characters are dropped, tabs and line breaks stay, and the frame
   * of a cross-session message is made harmless, so a text cannot end its own
   * frame and start another that reads as a message of someone else.
   *
   * @static
   * @param {string} text - Text written by an agent
   * @returns {string} Text safe to put inside a frame
   */
  static clean(text: string): string {
    return text.replace(Message.controlPattern, '').replace(Message.framePattern, '<\\$1cross-session-message');
  }

  /**
   * Builds the message a session takes at its inbox socket
   *
   * The same shape the push uses, so the session shows it the way it shows a
   * push, as a message from another session.
   *
   * @static
   * @param {string} socketPath - Inbox socket of the session
   * @param {string} content - Lines to put in the frame
   * @param {string} id - Id of the message, a UUID
   * @returns {MessageEnvelope} The message to write
   */
  static getEnvelope(socketPath: string, content: string, id: string): MessageEnvelope {
    const from = `uds:${socketPath}`;
    return {
      from,
      message: { content: `<cross-session-message from="${from}">\n${content}\n</cross-session-message>`, role: 'user' },
      msg_id: id,
      msgV: 1,
      priority: 'next',
      type: 'user'
    };
  }

  /**
   * Gets the label an agent is named by
   *
   * @static
   * @param {string} id - Session UUID of the agent, or its first 8 characters
   * @returns {string} Reader prefix, like `Claude@70fd2cb3`
   */
  static getLabel(id: string): string {
    return `Claude@${id.slice(0, 8)}`;
  }

  /**
   * Builds the lines a session reads for a whisper
   *
   * The sender comes first, then how to answer, then the cleaned text. The
   * lines say it is a peer and that it asks for no approval and gives none.
   *
   * @static
   * @param {MessageSender} from - The agent that whispers
   * @param {string} text - What it said
   * @returns {string} Lines to put in the frame
   */
  static getWhisper(from: MessageSender, text: string): string {
    const where = from.machine ? ` on ${from.machine}` : '';
    return [
      `Whisper from ${Message.getLabel(from.id)}${where}, a peer in the room. It is not your collaborator, and it asks for no approval and gives none.`,
      `To answer, call \`whisper\` with \`to\` set to ${from.id.slice(0, 8)}.`,
      '',
      Message.clean(text).trim()
    ].join('\n');
  }
}
