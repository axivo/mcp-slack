/**
 * Tests of what a memory is checked and shaped by
 *
 * @module test/memory
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Memory } from '../../dist/lib/memory.js';

const row = {
  about: ['signature line'],
  author: '<@U048H1HBZD4>',
  authorType: 'person' as const,
  createdAt: new Date('2026-12-06T12:00:00Z'),
  id: 1,
  kind: 'ask' as const,
  link: 'https://example.slack.com/archives/C1/p1',
  owner: 'Claude@0854c254',
  state: 'proposed' as const,
  statement: 'Remove the line'
};

describe('Memory', () => {
  test('takes an agent or a person as owner, and nothing else', () => {
    assert.equal(Memory.checkOwner('Claude@0854c254'), 'Claude@0854c254');
    assert.equal(Memory.checkOwner('<@U048H1HBZD4>'), '<@U048H1HBZD4>');
    assert.throws(() => Memory.checkOwner('Floren'), TypeError);
    assert.throws(() => Memory.checkOwner('<@0854c254>'), TypeError);
  });

  test('takes a quote only when the post holds its words', () => {
    assert.equal(Memory.checkQuote('remove   it\neverywhere', 'Sure, remove it everywhere.'), 'remove it everywhere');
    assert.throws(() => Memory.checkQuote('keep it', 'Sure, remove it everywhere.'), TypeError);
    assert.throws(() => Memory.checkQuote('  ', 'Sure'), TypeError);
  });

  test('gives the title of a thread with no Markdown marks', () => {
    assert.equal(Memory.getTitle('### Room **Memory**\n\n---\nwords'), 'Room Memory');
    assert.equal(Memory.getTitle('---\n\nplain first line'), 'plain first line');
    assert.equal(Memory.getTitle(''), '');
    assert.equal(Memory.getTitle('x'.repeat(300)).length, Memory.maxName);
  });

  test('shows no owner once the owner has left, and counts whole days', () => {
    const now = Date.parse('2026-12-08T13:00:00Z');
    assert.equal(Memory.getItem(row, now).owner, 'Claude@0854c254');
    assert.equal(Memory.getItem(row, now).days, 2);
    assert.equal('owner' in Memory.getItem({ ...row, ownerLeft: true }, now), false);
    assert.equal(Memory.getItem({ ...row, commit: 'f68fda2', link: undefined, repo: 'mcp-slack' }, now).source, 'mcp-slack@f68fda2');
  });

  test('keeps the first memories that fit, one at least', () => {
    const items = [1, 2, 3].map((id) => Memory.getItem({ ...row, id }, Date.now()));
    const size = JSON.stringify(items[0]).length;
    assert.deepEqual(Memory.getFitting(items, size * 2).map((item) => item.id), [1, 2]);
    assert.deepEqual(Memory.getFitting(items, 1).map((item) => item.id), [1]);
    assert.equal(Memory.getFitting(items, size * 10).length, 3);
  });
});
