/**
 * Rich text helpers
 *
 * @module lib/richText
 * @author AXIVO
 * @license BSD-3-Clause
 */

/**
 * Lists met so far in a message, the marker width and the next number of
 * each level
 */
interface ListState {
  counts: number[];
  widths: number[];
}

/**
 * Block of a message, or an element inside one, as sent by Slack
 */
export interface SlackBlock {
  channel_id?: string;
  elements?: SlackBlock[];
  indent?: number;
  language?: string;
  level?: number;
  name?: string;
  offset?: number;
  range?: string;
  rows?: SlackBlock[][];
  style?: object | string;
  text?: string | { text?: string };
  type: string;
  url?: string;
  user_id?: string;
  usergroup_id?: string;
}

/**
 * Rich text helpers
 *
 * Turns a Slack message into the Markdown an agent reads: from its
 * `blocks`, where Slack keeps what `text` loses, or from its `text` when a
 * block is not known. Stateless static methods, no instance required.
 *
 * @class RichText
 */
export class RichText {
  private static readonly blocks = [
    [/^```/, 'fence'],
    [/^[ \t]+(?:-|\d+\.) /, 'nested'],
    [/^- /, 'bullet'],
    [/^\d+\. /, 'number'],
    [/^>/, 'quote']
  ] as const;
  private static readonly markers = [
    ['*', '**'],
    ['_', '*'],
    ['~', '~~']
  ] as const;
  private static readonly styles = [
    ['bold', '**'],
    ['italic', '*'],
    ['strike', '~~']
  ] as const;

  /**
   * Puts back the blank lines Slack drops between blocks
   *
   * Slack stores a list, a quote or a code block right after the line before
   * it. Each line takes the kind of the first pattern of `RichText.blocks` it
   * matches, a nested item takes the kind of its list, an empty line is
   * `blank` and any other line is `text`. A blank line goes back wherever two
   * lines of different kinds meet, and between two code blocks. The lines
   * inside a code block are kept as they are, and only a bare fence line
   * closes it, as in CommonMark, so a fence quoted inside code stays code.
   *
   * @private
   * @static
   * @param {string} text - Text in Markdown
   * @returns {string} Text with a blank line between blocks
   */
  private static getBlocks(text: string): string {
    const lines: string[] = [];
    let inside = false;
    let list = 'bullet';
    let previous = 'blank';
    for (const line of text.split('\n')) {
      const found = RichText.blocks.find(([pattern]) => pattern.test(line))?.[1] ?? 'text';
      const kind = line === '' ? 'blank' : found === 'nested' ? list : found;
      const fence = kind === 'fence' && (!inside || /^```[ \t]*$/.test(line));
      const between = kind !== previous || fence;
      if (!inside && previous !== 'blank' && kind !== 'blank' && between) {
        lines.push('');
      }
      lines.push(line);
      if (fence) {
        inside = !inside;
      }
      if (!inside && (kind === 'bullet' || kind === 'number')) {
        list = kind;
      }
      previous = kind;
    }
    return lines.join('\n');
  }

  /**
   * Gives a code span back as Markdown
   *
   * Slack stores a code block with its fences on the code's own lines, and
   * wraps a URL inside code in angle brackets. The brackets are taken off,
   * a `<` typed in a message is stored as `&lt;`, so they are always Slack's.
   * A block that stands on its own lines gets its fences back on lines of
   * their own, and inline code is left as written.
   *
   * @private
   * @static
   * @param {string} code - Code span, with its backticks
   * @param {string} before - Text before the span
   * @param {string} after - Text after the span
   * @returns {string} Code span in Markdown
   */
  private static getCode(code: string, before: string, after: string): string {
    const plain = code.replace(/<((?:https?|mailto):[^|>\s]+)(?:\|\1)?>/g, '$1');
    const block = plain.startsWith('```') && /(^|\n)$/.test(before) && /^(\n|$)/.test(after);
    if (!block) {
      return plain;
    }
    return plain.replace(/^```(?!\n)/, '```\n').replace(/(?<!\n)```$/, '\n```');
  }

  /**
   * Converts Slack formatting to Markdown, outside code
   *
   * Links become `[label](url)`, bullets become `-`, a numbered item takes
   * one space, trailing spaces go, and each marker of `RichText.markers`
   * becomes its Markdown one. Mentions like `<@U048H1HBZD4>` stay as they
   * are.
   *
   * @private
   * @static
   * @param {string} text - Text outside code, as stored by Slack
   * @returns {string} Text in Markdown
   */
  private static getFormatting(text: string): string {
    let markdown = text
      .replace(/<((?:https?|mailto):[^|>\s]+)\|([^>]+)>/g, '[$2]($1)')
      .replace(/^([ \t]*)[•◦▪]\uFE0E?[ \t]+/gm, '$1- ')
      .replace(/^([ \t]*\d+\.)[ \t]+/gm, '$1 ')
      .replace(/[ \t]+(?=\n)/g, '');
    for (const [slack, replacement] of RichText.markers) {
      markdown = markdown.replace(RichText.getMarkerPattern(slack), `$1${replacement}$2${replacement}`);
    }
    return markdown;
  }

  /**
   * Builds the pattern of one Slack formatting marker
   *
   * A marker counts only at a word boundary and around text that does not
   * start or end with a space, so `2*3*4` and `snake_case_name` stay plain.
   *
   * @private
   * @static
   * @param {string} marker - Slack marker, `*`, `_` or `~`
   * @returns {RegExp} Pattern with the text before and the text inside as groups
   */
  private static getMarkerPattern(marker: string): RegExp {
    const mark = `\\${marker}`;
    const others = RichText.markers.map(([slack]) => `\\${slack}`).filter((value) => value !== mark).join('');
    const opening = `(^|[\\s(>${others}])${mark}(?=\\S)`;
    const content = `([^${mark}\\n]*?\\S)`;
    const closing = `${mark}(?=$|[\\s.,;:!?)'"${others}-])`;
    return new RegExp(opening + content + closing, 'gm');
  }

  /**
   * Builds the Markdown of one block of a message
   *
   * A list item is indented by the width of the markers above it, so a
   * nested item stays nested under `- ` and under `1. `. Slack splits a
   * list around a nested one and gives the rest no `offset`, so an ordered
   * list right after a deeper one carries on the count of its level.
   *
   * @private
   * @static
   * @param {SlackBlock} element - Context, divider, header, table, or element of a `rich_text` block
   * @param {ListState} lists - Lists met so far in the message
   * @returns {string | undefined} Block in Markdown, or `undefined` when it is unknown
   */
  private static getRichBlock(element: SlackBlock, lists: ListState): string | undefined {
    const inner = element.elements ?? [];
    switch (element.type) {
      case 'context': {
        const texts = inner.map((item) => {
          if (typeof item.text !== 'string' || (item.type !== 'mrkdwn' && item.type !== 'plain_text')) {
            return undefined;
          }
          return item.type === 'mrkdwn' ? RichText.getText(item.text) : item.text;
        });
        return texts.includes(undefined) ? undefined : texts.join(' ');
      }
      case 'divider':
      case 'rich_text_divider':
        return '---';
      case 'header':
        if (typeof element.text !== 'object' || element.text === null) {
          return undefined;
        }
        return `${'#'.repeat(element.level ?? 1)} ${element.text.text ?? ''}`;
      case 'rich_text_list': {
        const level = element.indent ?? 0;
        const ordered = element.style === 'ordered';
        const start = element.offset ?? (ordered ? lists.counts[level] ?? 0 : 0);
        const pad = ' '.repeat(lists.widths.slice(0, level).reduce((sum, width) => sum + width, 0));
        lists.counts.length = level + 1;
        lists.counts[level] = ordered ? start + inner.length : 0;
        const items = inner.map((item, index) => {
          const marker = ordered ? `${start + index + 1}. ` : '- ';
          lists.widths[level] = marker.length;
          const text = RichText.getRichInline(item.elements ?? []);
          const next = `\n${pad}${' '.repeat(marker.length)}`;
          return text === undefined ? undefined : `${pad}${marker}${text.replace(/\n/g, next)}`;
        });
        return items.includes(undefined) ? undefined : items.join('\n');
      }
      case 'rich_text_preformatted': {
        const code = RichText.getRichInline(inner, true);
        const longest = Math.max(2, ...(code?.match(/^`+/gm) ?? []).map((run) => run.length));
        const fence = '`'.repeat(longest + 1);
        return code === undefined ? undefined : `${fence}${element.language ?? ''}\n${code}\n${fence}`;
      }
      case 'rich_text_quote': {
        const quote = RichText.getRichInline(inner);
        const lines = quote?.trim().split('\n').map((line) => `> ${line}`.trimEnd());
        return lines?.join('\n');
      }
      case 'rich_text_section':
        return RichText.getRichInline(inner)?.replace(/^\n+|\n+$/g, '');
      case 'table': {
        const rows = (element.rows ?? []).map((row) => row.map((cell) => RichText.getRichCell(cell)));
        if (rows.length === 0 || rows.some((row) => row.includes(undefined))) {
          return undefined;
        }
        const lines = rows.map((row) => `| ${row.join(' | ')} |`);
        lines.splice(1, 0, `| ${rows[0].map(() => '---').join(' | ')} |`);
        return lines.join('\n');
      }
      default:
        return undefined;
    }
  }

  /**
   * Builds the Markdown of one table cell
   *
   * A cell is a small `rich_text` block, or a `raw_text` or `raw_number`
   * cell that holds its text alone, read as a text element. Its lines are
   * joined with a space and a pipe is escaped, so the cell stays on its row.
   * Any other cell is not known.
   *
   * @private
   * @static
   * @param {SlackBlock} cell - Cell of a `table` block
   * @returns {string | undefined} Cell in Markdown, or `undefined` when it is unknown
   */
  private static getRichCell(cell: SlackBlock): string | undefined {
    const raw = cell.type === 'raw_number' || cell.type === 'raw_text';
    if (!raw && cell.type !== 'rich_text') {
      return undefined;
    }
    const parts = raw
      ? [RichText.getRichPiece({ text: cell.text, type: 'text' }, false)]
      : (cell.elements ?? []).map((element) => RichText.getRichBlock(element, { counts: [], widths: [] }));
    if (parts.includes(undefined)) {
      return undefined;
    }
    return parts.join(' ').replace(/\n/g, ' ').replace(/\|/g, '\\|');
  }

  /**
   * Wraps text in a code span
   *
   * The span takes one backtick more than the longest run of backticks in
   * the text, and a space on each side when the text starts or ends with
   * one, as CommonMark asks.
   *
   * @private
   * @static
   * @param {string} text - Text of the code span
   * @returns {string} Code span in Markdown
   */
  private static getRichCode(text: string): string {
    const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    const ticks = '`'.repeat(longest + 1);
    const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
    return `${ticks}${pad}${text}${pad}${ticks}`;
  }

  /**
   * Builds the Markdown of the text elements of a block
   *
   * Neighbours with the same style are joined first, so a code span cut in
   * two by a link stays one span. Then bold, italic and strike open where
   * they start and close where they end, so bold around inline code stays
   * one bold span. A marker never sits next to a space on its inner side,
   * the spaces go outside it, where Markdown expects them.
   *
   * @private
   * @static
   * @param {SlackBlock[]} elements - Text, link, mention and emoji elements
   * @param {boolean} [code] - True inside a code block, where nothing is styled
   * @returns {string | undefined} Text in Markdown, or `undefined` when an element is unknown
   */
  private static getRichInline(elements: SlackBlock[], code = false): string | undefined {
    const runs: { flags: Record<string, boolean>; text: string }[] = [];
    for (const element of elements) {
      const flags = typeof element.style === 'object' && !code ? (element.style as Record<string, boolean>) : {};
      const text = RichText.getRichPiece(element, code || flags.code === true);
      if (text === undefined) {
        return undefined;
      }
      const last = runs[runs.length - 1];
      const names = ['code', ...RichText.styles.map(([name]) => name)];
      const same = names.every((name) => Boolean(last?.flags[name]) === Boolean(flags[name]));
      if (last && same) {
        last.text += text;
      } else {
        runs.push({ flags, text });
      }
    }
    let markdown = '';
    let open: string[] = [];
    const close = (keep: number): void => {
      const space = /\s*$/.exec(markdown)?.[0] ?? '';
      const markers = open.slice(keep).reverse().map((name) => RichText.getStyleMarker(name)).join('');
      markdown = `${markdown.slice(0, markdown.length - space.length)}${markers}${space}`;
      open = open.slice(0, keep);
    };
    for (const run of runs) {
      const wanted = RichText.styles.filter(([name]) => run.flags[name]).map(([name]) => name);
      let keep = 0;
      while (keep < open.length && open[keep] === wanted[keep]) {
        keep++;
      }
      close(keep);
      const space = run.flags.code ? '' : /^\s*/.exec(run.text)?.[0] ?? '';
      const markers = wanted.slice(keep).map((name) => RichText.getStyleMarker(name)).join('');
      const body = run.flags.code ? RichText.getRichCode(run.text) : run.text.slice(space.length);
      markdown += `${space}${markers}${body}`;
      open = wanted;
    }
    close(0);
    return markdown;
  }

  /**
   * Gives the text of one text, link, mention or emoji element
   *
   * Mentions keep the form Slack writes in `text`, like `<@U048H1HBZD4>`,
   * which is the form a reader writes back.
   *
   * @private
   * @static
   * @param {SlackBlock} element - Element of a section, a list item, a quote or a code block
   * @param {boolean} code - True inside code, where a link is its bare URL
   * @returns {string | undefined} Text of the element, or `undefined` when it is unknown
   */
  private static getRichPiece(element: SlackBlock, code: boolean): string | undefined {
    switch (element.type) {
      case 'broadcast':
        return `<!${element.range ?? 'here'}>`;
      case 'channel':
        return `<#${element.channel_id ?? ''}>`;
      case 'emoji':
        return `:${element.name ?? ''}:`;
      case 'link':
        if (code || typeof element.text !== 'string' || !element.text) {
          return element.url ?? '';
        }
        return `[${element.text}](${element.url ?? ''})`;
      case 'text':
        if (typeof element.text !== 'string') {
          return undefined;
        }
        return code ? element.text : element.text.replace(/[*`]/g, '\\$&');
      case 'user':
        return `<@${element.user_id ?? ''}>`;
      case 'usergroup':
        return `<!subteam^${element.usergroup_id ?? ''}>`;
      default:
        return undefined;
    }
  }

  /**
   * Gives the Markdown marker of a style
   *
   * @private
   * @static
   * @param {string} name - Style name, `bold`, `italic` or `strike`
   * @returns {string} Marker written on each side of the styled text
   */
  private static getStyleMarker(name: string): string {
    return RichText.styles.find(([style]) => style === name)?.[1] ?? '';
  }

  /**
   * Builds the Markdown of a message from its blocks
   *
   * Slack keeps a post as blocks, with what its `text` loses: the rule, the
   * language of a code block, the level of a nested list, a heading and a
   * table. Only `rich_text`, `context`, `divider`, `header` and `table` are
   * read. Any other block or element gives `undefined`, and the message is
   * read from its `text`, since a message half converted looks complete and
   * is not. No blank line goes after a rule, the one before it stays, or
   * Markdown makes a heading of the line above.
   *
   * @static
   * @param {SlackBlock[]} [blocks] - Blocks of the message
   * @returns {string | undefined} Message in Markdown, or `undefined` to read the `text`
   */
  static getRich(blocks?: SlackBlock[]): string | undefined {
    if (!blocks || blocks.length === 0) {
      return undefined;
    }
    const parts: string[] = [];
    const lists: ListState = { counts: [], widths: [] };
    let list = false;
    let rule = false;
    const elements = blocks.flatMap((block) => (block.type === 'rich_text' ? block.elements ?? [] : [block]));
    for (const element of elements) {
      const part = RichText.getRichBlock(element, lists);
      if (part === undefined) {
        return undefined;
      }
      if (element.type !== 'rich_text_list') {
        lists.counts = [];
      }
      if (part === '') {
        continue;
      }
      const joint = rule || (list && element.type === 'rich_text_list') ? '\n' : '\n\n';
      parts.push(parts.length > 0 ? joint : '', part);
      list = element.type === 'rich_text_list';
      rule = part === '---';
    }
    return parts.join('').replace(/\u200b/g, '').trimEnd();
  }

  /**
   * Converts message text from Slack formatting to Markdown for reading
   *
   * Agents write Markdown and Slack formats it, so a read gives Markdown back
   * and what an agent reads is what it can post. The zero-width spaces Slack
   * puts around formatting go first. Each code span is set aside behind a
   * placeholder, given back by `getCode()`, so `getFormatting()` converts the
   * rest in one piece, bold around inline code included, and the code comes
   * back as written. Slack escapes only `&`, `<` and `>`, so those three are
   * decoded next, `&amp;` last so an escaped entity stays literal, then
   * `getBlocks()` puts back the blank lines between blocks.
   *
   * @static
   * @param {string} text - Text as stored by Slack
   * @returns {string} Text in Markdown
   */
  static getText(text: string): string {
    const codes: string[] = [];
    const plain = text.replace(/\u200b/g, '');
    const masked = plain.replace(/```[\s\S]*?```|`[^`\n]*`/g, (code, offset: number, whole: string) => {
      codes.push(RichText.getCode(code, whole.slice(0, offset), whole.slice(offset + code.length)));
      return `\u0000${codes.length - 1}\u0000`;
    });
    const markdown = RichText.getFormatting(masked)
      .replace(/\u0000(\d+)\u0000/g, (_, index: string) => codes[Number(index)] ?? '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
    return RichText.getBlocks(markdown).trimEnd();
  }
}
