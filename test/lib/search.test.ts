/**
 * Tests of the search helpers
 *
 * @module test/search
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Search } from '../../dist/lib/search.js';

test('a text is matched as whole words', () => {
  const match = Search.getMatch('back');
  assert.equal(match('come back soon'), 5);
  assert.equal(match('background'), -1);
  assert.equal(match('feedback'), -1);
});

test('case and accents are folded', () => {
  assert.equal(Search.getMatch('resume')('My Résumé is here'), 3);
  assert.equal(Search.getMatch('RÉSUMÉ')('a resume'), 2);
});

test('the place is counted in the text as written, past emoji and letters that fold into several', () => {
  for (const before of ['\u2764\uFE0F'.repeat(300), '한'.repeat(300), 'é'.repeat(300)]) {
    const text = `${before} needle ${'x'.repeat(300)}`;
    const index = Search.getMatch('needle')(text);
    assert.equal(index, text.indexOf('needle'));
    assert.ok(Search.getSnippet({ text }, index).text.includes('needle'));
  }
});

test('the two small forms of the Greek sigma are one letter', () => {
  assert.equal(Search.getMatch('ΟΔΟΣ')('η ΟΔΟΣ'), 2);
  assert.equal(Search.getMatch('ΟΔΟΣ')('η οδος'), 2);
  assert.equal(Search.getMatch('οδος')('η ΟΔΟΣ'), 2);
});

test('several words are matched as that phrase', () => {
  const match = Search.getMatch('good to have you');
  assert.equal(match('It is good to have you here'), 6);
  assert.equal(match('good you have to'), -1);
});

test('a text with pattern characters is matched as written', () => {
  assert.equal(Search.getMatch('a.b (c)')('see a.b (c) now'), 4);
  assert.equal(Search.getMatch('a.b')('see axb'), -1);
});

test('the cursor of a search over several channels names each channel and its timestamp', () => {
  assert.deepEqual([...Search.getSearchPoints('C1:1.2,C02AB:3.400000')], [['C1', '1.2'], ['C02AB', '3.400000']]);
  assert.equal(Search.getSearchPoints().size, 0);
  assert.equal(Search.getSearchPoints('').size, 0);
});

test('a cursor of another kind is refused', () => {
  assert.throws(() => Search.getSearchPoints('1796291487.433649'), TypeError);
  assert.throws(() => Search.getSearchPoints('C1:abc'), TypeError);
  assert.throws(() => Search.getSearchPoints('c1:1.2'), TypeError);
});

test('a message found is cut to the text around the match', () => {
  const message = { text: `${'a'.repeat(300)} hit ${'b'.repeat(300)}`, ts: '1.1' };
  const cut = Search.getSnippet(message, 301);
  assert.equal(cut.ts, '1.1');
  assert.equal(cut.text.length, 246);
  assert.ok(cut.text.startsWith('...') && cut.text.endsWith('...') && cut.text.includes(' hit '));
});

test('a short message, or one with no match, is returned whole', () => {
  const message = { text: 'a short one' };
  assert.equal(Search.getSnippet(message, 2), message);
  const long = { text: 'x'.repeat(500) };
  assert.equal(Search.getSnippet(long, -1), long);
  assert.equal(Search.getSnippet(long, 0).text, `${'x'.repeat(120)}...`);
});

test('a phrase matches across a line break and a run of spaces', () => {
  const match = Search.getMatch('hello world');
  assert.equal(match('say hello\nworld now'), 4);
  assert.equal(match('say hello   world now'), 4);
  assert.equal(match('say helloworld now'), -1);
});

test('signs in the text are matched as they are written, and a phrase across any spaces', () => {
  const match = Search.getMatch('v1.5 (beta)');
  assert.equal(match('ship v1.5   (beta) today'), 5);
  assert.equal(match('ship v1x5 (beta) today'), -1);
  assert.equal(Search.getMatch('a+b')('is a+b here'), 3);
});
