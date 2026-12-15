/**
 * Tests of the rich text helpers
 *
 * @module test/richText
 * @author AXIVO
 * @license BSD-3-Clause
 */

import type { HeaderBlock, RichTextBlock, TableBlock } from '@slack/types';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RichText, type SlackBlock } from '../../dist/lib/richText.js';

const text = (value: string, style?: Record<string, boolean>): SlackBlock => ({
  text: value,
  type: 'text',
  ...(style ? { style } : {})
});
const section = (...elements: SlackBlock[]): SlackBlock => ({ elements, type: 'rich_text_section' });
const rich = (...elements: SlackBlock[]): SlackBlock[] => [{ elements, type: 'rich_text' }];

test('styles, code, links, mentions and emoji of a section', () => {
  const blocks = rich(section(
    text('Hello '),
    text('bold', { bold: true }),
    text(' and '),
    text('both', { bold: true, italic: true }),
    text(' x*y `z` '),
    text('code here', { code: true }),
    text(' '),
    { text: 'label', type: 'link', url: 'https://a.b/c' },
    text(' '),
    { type: 'user', user_id: 'U1' },
    { name: 'wave', type: 'emoji' },
    { channel_id: 'C1', type: 'channel' },
    { range: 'here', type: 'broadcast' }
  ));
  assert.equal(
    RichText.getRich(blocks),
    "Hello **bold** and ***both*** x\\*y \\`z\\` `code here` [label](https://a.b/c) <@U1>:wave:<#C1><!here>"
  );
});

test('lists keep their level and their count, a quote and a code block their shape', () => {
  const blocks = rich(
    { elements: [section(text('one')), section(text('two'))], indent: 0, style: 'ordered', type: 'rich_text_list' },
    {
      elements: [section(text('nested a')), section(text('nested b', { strike: true }))],
      indent: 1,
      style: 'bullet',
      type: 'rich_text_list'
    },
    { elements: [section(text('three'))], indent: 0, style: 'ordered', type: 'rich_text_list' },
    { elements: [text('quoted\nlines')], type: 'rich_text_quote' },
    { elements: [text('const a = `x`;\n```inner```')], language: 'ts', type: 'rich_text_preformatted' }
  );
  assert.equal(
    RichText.getRich(blocks),
    "1. one\n2. two\n   - nested a\n   - ~~nested b~~\n3. three\n\n> quoted\n> lines\n\n````ts\nconst a = `x`;\n```inner```\n````"
  );
});

test('a header, a divider, a context and a table', () => {
  const cell = (value: string): SlackBlock => ({ elements: [section(text(value))], type: 'rich_text' });
  const blocks: SlackBlock[] = [
    { level: 2, text: { text: 'Title' }, type: 'header' },
    { type: 'divider' },
    { elements: [{ text: 'Sent using <@U2>', type: 'mrkdwn' }], type: 'context' },
    { rows: [[cell('h1'), cell('h2')], [cell('a|b'), { text: 'c', type: 'raw_text' }]], type: 'table' }
  ];
  assert.equal(
    RichText.getRich(blocks),
    "## Title\n\n---\n\nSent using <@U2>\n\n| h1 | h2 |\n| --- | --- |\n| a\\|b | c |"
  );
});

test('a divider the composer makes, inside a rich text block, comes back as the --- that wrote it', () => {
  const blocks = rich(
    section(text('Title', { bold: true }), text('\n')),
    { type: 'rich_text_divider' },
    section(text('The sentence.'))
  );
  assert.equal(RichText.getRich(blocks), '**Title**\n\n---\n\nThe sentence.');
});

test('blocks typed by Slack are read, a raw cell of a table with its text', () => {
  const header: HeaderBlock = { text: { text: 'Totals', type: 'plain_text' }, type: 'header' };
  const cell = (value: string): RichTextBlock => ({
    elements: [{ elements: [{ text: value, type: 'text' }], type: 'rich_text_section' }],
    type: 'rich_text'
  });
  const table: TableBlock = {
    rows: [
      [cell('name'), { text: 'count', type: 'raw_text' }],
      [{ text: 'a*b|c', type: 'raw_text' }, { text: '42', type: 'raw_number', value: 42 }]
    ],
    type: 'table'
  };
  const blocks: SlackBlock[] = [header, table];
  assert.equal(RichText.getRich(blocks), '# Totals\n\n| name | count |\n| --- | --- |\n| a\\*b\\|c | 42 |');
  assert.equal(RichText.getRich([{ rows: [[{ type: 'unknown_cell' }]], type: 'table' }]), undefined);
});

test('a message with a block that is not known is not converted, so it is read from its text', () => {
  assert.equal(RichText.getRich([{ type: 'unknown_block' }]), undefined);
  assert.equal(RichText.getRich(rich(section(text('fine'))).concat({ type: 'unknown_block' })), undefined);
  assert.equal(RichText.getRich(undefined), undefined);
  assert.equal(RichText.getRich([]), undefined);
});

test('the text of Slack becomes Markdown, outside code', () => {
  const slack = "*bold* _it_ ~gone~ <https://x.y|label> and `*not*` here\n\u2022 one\n\u2022 two\n```\ncode *x*\n```\n> quote\n1. first\n   - nested\nplain &amp; &lt;tag&gt; <@U1> <#C1|general> <!here>";
  assert.equal(
    RichText.getText(slack),
    "**bold** *it* ~~gone~~ [label](https://x.y) and `*not*` here\n\n- one\n- two\n\n```\ncode *x*\n```\n\n> quote\n\n1. first\n   - nested\n\nplain & <tag> <@U1> <#C1|general> <!here>"
  );
});

test('a marker inside a word is left alone, and an empty text stays empty', () => {
  assert.equal(RichText.getText('a_b_c 2*3*4'), "a_b_c 2*3*4");
  assert.equal(RichText.getText(''), '');
});

test('an escaped <! that an older post carries inside code reads as typed', () => {
  const blocks = rich({ elements: [text('&lt;!-- note -->')], type: 'rich_text_preformatted' });
  assert.equal(RichText.getRich(blocks), '```\n<!-- note -->\n```');
});
