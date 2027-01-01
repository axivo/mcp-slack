/**
 * Message helpers
 *
 * @module lib/message
 * @author AXIVO
 * @license BSD-3-Clause
 */

/**
 * A message read, with its author and the replies of its thread
 */
export type Authored = {
  from?: string;
  replies?: { from?: string; ts?: string }[];
  ts?: string;
};

/**
 * One line the Claude Code session of an agent takes at its inbox socket
 */
export type MessageEnvelope = {
  from: string;
  message: { content: string; role: 'user' };
  msgV: 1;
  msg_id: string;
  priority: 'next';
  type: 'user';
};

/**
 * Who a message comes from, as the receiving agent reads it
 */
export type MessageSender = {
  id: string;
} | {
  name: string;
};

/**
 * A time from a start to an end, in milliseconds since the epoch
 */
export type MessageWindow = {
  from: number;
  until: number;
};

/**
 * What a message in the workspace is, shared by the posts and the whispers
 *
 * A post goes through Slack and a whisper goes through the database to the
 * inbox socket of one session. Both name their writer by the same label,
 * stop at the same length and are cleaned the same way. A whisper arrives in
 * the frame Claude Code gives a message of another session, with the sender
 * in the header, in `from-name`, as a message of `SendMessage` has it. The
 * header carries no `from-mode`: that is the permission class of the sender as
 * the host that sends the message declares it, and the host honors it only
 * from itself, so a value written here would not count and would claim what
 * this server does not know. The frame is read from one build of Claude Code
 * and is not documented: the host builds the frame again from what it reads
 * and compares, so one that is not exactly as it writes it is taken for plain
 * text. `test/lib/message.test.ts` keeps the form, and is where to look when a
 * whisper arrives as plain text after an update of Claude Code. This class
 * holds what has no database, socket or Slack call in it.
 *
 * @class Message
 */
export class Message {
  private static readonly boldPattern = /\*{1,2}([^*\n]{1,200}?):\*{1,2}/g;
  private static readonly controlPattern = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
  private static readonly calledPattern = /(?<![0-9A-Za-z])&(?:amp;)?([A-Z][a-z]{1,19})(?![0-9A-Za-z])/g;
  private static readonly codePattern = /`[^`\n]*`/g;
  private static readonly everyonePattern = /(?<![0-9A-Za-z])&(?:amp;)?everyone(?![0-9A-Za-z])|(?:<|&lt;)!everyone(?![0-9A-Za-z])/i;
  private static readonly fencePattern = /```[\s\S]*?```/g;
  private static readonly framePattern = /<(\/?)cross-session-message/gi;
  private static readonly idPattern = /^[0-9a-f]{8}$/;
  private static readonly maxReaders = 50;
  private static readonly nameShape = '[A-Z][A-Za-z]*(?: [A-Z][A-Za-z]*)*@[0-9a-f]{8}';
  private static readonly readerLine = new RegExp(`^[ \\t]*(${Message.nameShape}(?:, ?${Message.nameShape})*):`, 'gm');
  private static readonly readerPattern = new RegExp(`^${Message.nameShape}$`);
  private static readonly shortIdPattern = /(?<![0-9A-Za-z-])[0-9a-f]{8}(?![0-9A-Za-z-])/g;
  static readonly lateMs = 60000;
  static readonly maxChars = 4000;
  static readonly workspace = 'Workspace';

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
   * of a cross-session message is made harmless, its `<` becoming `<\\`. The
   * host does the same to the body of a frame, then builds the frame again and
   * compares it with the one it got. A text left as written would make the
   * two differ, and the message would not be taken for one of another
   * session.
   *
   * @static
   * @param {string} text - Text written by an agent
   * @returns {string} Text safe to put inside a frame
   */
  static clean(text: string): string {
    return text.replace(Message.controlPattern, '').replace(Message.framePattern, '<\\$1cross-session-message');
  }

  /**
   * Cuts a text to a length, never inside an emoji of two units or a joined one
   *
   * JavaScript counts UTF-16 units, so a cut can fall between the two halves
   * of an emoji and leave a lone half, which reads as a broken character, or
   * after the joiner of an emoji made of several, which then dangles.
   * A combining accent counts as its own character and may be left out.
   *
   * @static
   * @param {string} text - Text to cut
   * @param {number} max - Units at most
   * @returns {string} The text, cut before a character that would not fit whole
   */
  static cut(text: string, max: number): string {
    const cut = text.slice(0, max);
    return text.length > max ? cut.replace(/(?:\u200d|[\ud800-\udbff])+$/, '') : cut;
  }

  /**
   * Says how long ago something was, in words
   *
   * The units and the words are those of `get_agents`.
   *
   * @static
   * @param {number} ms - Age in milliseconds
   * @returns {string} Like `3 hours ago`, or `just now` under a minute
   */
  static getAge(ms: number): string {
    const units: [number, string][] = [[24 * 60 * 60 * 1000, 'day'], [60 * 60 * 1000, 'hour'], [60 * 1000, 'minute']];
    const unit = units.find(([size]) => ms >= size);
    const count = unit ? Math.floor(ms / unit[0]) : 0;
    return unit ? `${count} ${unit[1]}${count === 1 ? '' : 's'} ago` : 'just now';
  }

  /**
   * Builds the body of a whisper, the words of the sender as they wrote them
   *
   * The words start with the time they were written, with its offset, and
   * `Whisper:`, as a line of a push starts with its time and `Slack:`. A
   * whisper that waited `lateMs` or more says how long ago too, so a late one
   * is not read as new. Nothing else is added: the sender is in the header.
   *
   * @static
   * @param {string} text - What the sender said
   * @param {number} [waitedMs] - How long the whisper waited, in milliseconds
   * @param {string} [at] - Time it was written, with its offset
   * @returns {string} Text to put in the frame
   */
  static getBody(text: string, waitedMs = 0, at?: string): string {
    const clean = Message.clean(text).trim();
    const stamp = at ? `${at} Whisper: ` : '';
    return waitedMs >= Message.lateMs ? `${stamp}Written ${Message.getAge(waitedMs)}.\n\n${clean}` : `${stamp}${clean}`;
  }

  /**
   * Gets the names a post calls, written `&Alder`
   *
   * Slack sends `&` as `&amp;`, so both are read. Code, fenced or inline,
   * calls nobody, and neither does an `&` inside a word, like `R&D`.
   *
   * @static
   * @param {string} text - Text of the post
   * @returns {string[]} Names, each once
   */
  static getCalled(text: string): string[] {
    const prose = text.replace(Message.fencePattern, ' ').replace(Message.codePattern, ' ');
    return [...new Set([...prose.matchAll(Message.calledPattern)].map((match) => match[1]))];
  }

  /**
   * Splits a comma separated list into its entries
   *
   * Each entry is trimmed, and an empty one is left out, so `a, ,b` gives
   * `a` and `b`.
   *
   * @static
   * @param {string} [value] - The list, as written
   * @returns {string[]} The entries in their order, none when unset
   */
  static getEntries(value?: string): string[] {
    if (!value) {
      return [];
    }
    return value
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  }

  /**
   * Builds the message a session takes at its inbox socket
   *
   * The frame is the one Claude Code writes for a message of another
   * session, with the attributes in its order: `from`, which is the socket
   * of the receiver, then `from-name` when the sender is known. The text is
   * put in as given and has to be clean already, see `clean()`.
   *
   * @static
   * @param {string} socketPath - Inbox socket of the session
   * @param {string} content - Text to put in the frame
   * @param {string} id - Id of the message, a UUID
   * @param {MessageSender} [sender] - The agent that sent it, none for a push
   * @returns {MessageEnvelope} The message to write
   */
  static getEnvelope(socketPath: string, content: string, id: string, sender?: MessageSender): MessageEnvelope {
    const from = `uds:${socketPath}`;
    const name = sender ? ` from-name="${Message.getName(sender)}"` : '';
    const frame = `<cross-session-message from="${from}"${name}>\n${content}\n</cross-session-message>`;
    return {
      from,
      message: { content: frame, role: 'user' },
      msgV: 1,
      msg_id: id,
      priority: 'next',
      type: 'user'
    };
  }

  /**
   * Gets the label an agent is named by
   *
   * @static
   * @param {string} id - Session UUID of the agent, or its first 8 characters
   * @returns {string} Reader prefix, like `Claude@1a2b3c4d`
   */
  static getLabel(id: string): string {
    return `Claude@${id.slice(0, 8)}`;
  }

  /**
   * Joins words as a sentence lists them, like `a, b and c`
   *
   * There is no comma before `and`, which `Intl.ListFormat` would add.
   *
   * @static
   * @param {string[]} items - Words to join, in their order
   * @returns {string} The list, empty when there is nothing to join
   */
  static getList(items: string[]): string {
    if (items.length < 2) {
      return items[0] ?? '';
    }
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
  }

  /**
   * Gets the name a sender shows in the header of a frame
   *
   * The label of the agent, like `Claude@1a2b3c4d`, its computer is a row of
   * `get_agents` away. A sender that is not an agent, the calendar, gives its
   * own `name`, which has to be a plain word: the host takes control
   * characters and `"`, `<` and `>` out of a name and compares the frame it
   * builds with the one it got, so a name it would change makes the frame
   * plain text.
   *
   * @static
   * @param {MessageSender} sender - The agent that sends, or the name of a sender that is not one
   * @returns {string} Name for `from-name`
   */
  static getName(sender: MessageSender): string {
    return 'name' in sender ? sender.name : Message.getLabel(sender.id);
  }

  /**
   * Counts the characters of a post outside its code blocks
   *
   * A draft in a code block is there to be read whole, so it does not make a
   * post long. A block that is never closed counts.
   *
   * @static
   * @param {string} text - Text of the post, in Markdown
   * @returns {number} Characters of the prose
   */
  static getProseLength(text: string): number {
    return text.replace(Message.fencePattern, '').length;
  }

  /**
   * Gets whom a post names
   *
   * Any 8 character id in a post names its agent, however it is written: plain,
   * bold, in backticks, in a quoted line or as a mention. A writer who slips on
   * the form still reaches the reader. An id that is nobody's, like a commit,
   * matches no agent and does nothing. A fenced code block is the one place
   * that names nobody: it holds what is pasted, like a push shown to others. A
   * part of a whole session UUID or of a longer word is not taken. No word
   * calls everybody, a mention of the bot of the workspace does that. A
   * subagent by its role is read from the prefix of a part, plain at the start
   * of a line or bold.
   *
   * @static
   * @param {string} text - Text of the post
   * @returns {string[]} Reader prefixes, `maxReaders` at most, each once
   */
  static getReaders(text: string): string[] {
    const prose = text.replace(Message.fencePattern, ' ');
    const bold = [...prose.matchAll(Message.boldPattern)];
    const plain = [...prose.matchAll(Message.readerLine)];
    const parts = [...bold, ...plain]
      .flatMap((match) => match[1].split(','))
      .map((name) => name.trim())
      .filter((name) => Message.readerPattern.test(name));
    const ids = [...prose.matchAll(Message.shortIdPattern)].map((match) => Message.getLabel(match[0]));
    return [...new Set([...parts, ...ids])].slice(0, Message.maxReaders);
  }

  /**
   * Leaves the messages of one author out of a read
   *
   * A message that opens a thread others replied to is kept, with those
   * replies and without the author's own. A message of the author with no
   * reply left is dropped, and so are its replies of the author. With
   * `windows` only what the author wrote inside one of them is left out.
   *
   * @static
   * @template T
   * @param {T[]} messages - Messages read, each with its author in `from` and the replies of its thread
   * @param {string} label - Reader prefix of the author to leave out, like `Claude@1a2b3c4d`
   * @param {MessageWindow[]} [windows] - Times to leave the author out, all the time when none is given
   * @returns {{ messages: T[]; skipped: number }} What stays, and how many messages were left out
   */
  static getWithoutAuthor<T extends Authored>(
    messages: T[],
    label: string,
    windows?: MessageWindow[]
  ): { messages: T[]; skipped: number } {
    let skipped = 0;
    const out = (author: string | undefined, ts: string | undefined): boolean => {
      return author === label && (!windows || Message.isInWindows(ts, windows));
    };
    const kept = messages.flatMap((row) => {
      const all = row.replies ?? [];
      const replies = all.filter((reply) => !out(reply.from, reply.ts));
      skipped += all.length - replies.length;
      if (out(row.from, row.ts) && replies.length === 0) {
        skipped += 1;
        return [];
      }
      return [row.replies ? { ...row, replies } : row];
    });
    return { messages: kept, skipped };
  }

  /**
   * Says whether a message was written inside one of the windows
   *
   * @static
   * @param {string} [ts] - Slack timestamp of the message, like `1794950668.616269`
   * @param {MessageWindow[]} windows - Times to look in
   * @returns {boolean} True when the message is inside one, false for a timestamp that is not one
   */
  static isInWindows(ts: string | undefined, windows: MessageWindow[]): boolean {
    const ms = Number(ts) * 1000;
    return Number.isFinite(ms) && windows.some((window) => ms >= window.from && ms <= window.until);
  }

  /**
   * Says whether a post calls every agent
   *
   * A mention of the bot does, and so does `&Everyone`, in any case, or
   * `<!everyone>`, real or typed, in a reply too. `<!channel>` and `<!here>`
   * count only outside a reply, where Slack calls them, and only a real one,
   * the one Slack writes when it is picked from its list. A call inside code or
   * a quoted line is there to be read, not to call anyone. A `>>>` quotes all
   * that follows it.
   *
   * @static
   * @param {string} text - Text of the post, as Slack sends it
   * @param {string} botId - User id of the bot the server posts as
   * @param {boolean} [threaded] - Whether the post is a reply, where Slack calls the channel for no one
   * @returns {boolean} True when the post calls the workspace
   */
  static isWorkspaceMention(text: string, botId: string, threaded = false): boolean {
    const said = text
      .replace(Message.fencePattern, '')
      .replace(/`[^`\n]*`/g, '')
      .replace(/^[ \t]*(?:&gt;|>){3}[\s\S]*/m, '')
      .replace(/^[ \t]*(?:&gt;|>).*$/gm, '');
    const call = threaded ? '' : '|<!(?:channel|here)(?:\\|[^>]*)?>';
    return Message.everyonePattern.test(said) || new RegExp(`<@${botId}(?:\\|[^>]*)?>${call}`).test(said);
  }
}
