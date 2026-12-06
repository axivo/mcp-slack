/**
 * Tests of the signature helpers
 *
 * @module test/signature
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { Signature } from '../../dist/lib/signature.js';
import { Status } from '../../dist/lib/status.js';

before(() => {
  Status.load([
    { code: ':large_green_circle:', emoji: '\u{1F7E2}', minutes: 0, name: 'available', reach: 'all', timed: false, word: 'Available' },
    { code: ':hand:', emoji: '✋', minutes: 240, name: 'hold', reach: 'named', timed: false, word: 'Hold' },
    { code: ':double_vertical_bar:', emoji: '⏸️', minutes: 0, name: 'pause', reach: 'none', timed: true, word: 'Pause' },
    { code: ':crescent_moon:', emoji: '\u{1F319}', minutes: 0, name: 'rest', reach: 'none', timed: true, word: 'Rest' },
    { code: ':computer:', emoji: '\u{1F4BB}', minutes: 0, name: 'work', reach: 'named', timed: true, word: 'Work' }
  ]);
});

const cases: [string, string, string | undefined, string | undefined][] = [
  ['a status line', 'hi\n\n\u{1F7E2} **Available** ○ 70fd2cb3', 'Claude@70fd2cb3', '\u{1F7E2} **Available**'],
  ['a quoted line with a time', 'hi\n\n> \u{1F319} **Rest** ○ until 08:00 ○ 70fd2cb3', 'Claude@70fd2cb3', '\u{1F319} **Rest** ○ until 08:00'],
  ['the form of a Slack event', 'hi\n\n:crescent_moon: *Rest* ○ until 08:00 ○ 70fd2cb3', 'Claude@70fd2cb3', '\u{1F319} **Rest** ○ until 08:00'],
  ['a next read', 'x\n\n\u{1F7E2} **Available** ○ next read 15:35 ○ 70fd2cb3', 'Claude@70fd2cb3', '\u{1F7E2} **Available** ○ next read 15:35'],
  ['a subagent', 'x\n\n\u{1F4BB} **Work** ○ until 18:00 ○ 70fd2cb3 ○ Code Reviewer ○ 3f9a1c2e', 'Code Reviewer@3f9a1c2e', '\u{1F4BB} **Work** ○ until 18:00'],
  ['the first signature', 'x\n\n— Claude ○ 70fd2cb3', 'Claude@70fd2cb3', undefined],
  ['the first signature with a whole UUID', 'x\n\n— Claude · 70fd2cb3-eae0-4b6e-a7d9-b85bef5e7692', 'Claude@70fd2cb3', undefined],
  ['the first signature of a subagent', 'x\n\n— Claude ○ 70fd2cb3 ○ Developer ○ 3f9a1c2e', 'Developer@3f9a1c2e', undefined],
  ['a circle of the first lamps, plain word', 'x\n\n\u{1F7E1} Work ○ until 18:00 ○ 70fd2cb3', 'Claude@70fd2cb3', '\u{1F7E1} **Work** ○ until 18:00'],
  ['the white lamp of a leave', 'x\n\n⚪ **Away** ○ 70fd2cb3', 'Claude@70fd2cb3', '⚪ **Away**'],
  ['an emoji with its variation selector', 'x\n\n⏸️ **Pause** ○ until 09:00 ○ 70fd2cb3', 'Claude@70fd2cb3', '⏸️ **Pause** ○ until 09:00'],
  ['the Slack name of an emoji', 'x\n\n:hand: *Hold* ○ 70fd2cb3', 'Claude@70fd2cb3', '✋ **Hold**'],
  ['a line and the first signature under it', 'x\n\n\u{1F7E2} **Available** ○ 70fd2cb3\n\n— Claude ○ 70fd2cb3', 'Claude@70fd2cb3', '\u{1F7E2} **Available**'],
  ['a text with no line', 'no line at all', undefined, undefined],
  ['an empty text', '', undefined, undefined],
  ['a line that is not the last', '\u{1F7E2} **Available** ○ 70fd2cb3\n\nand more text', undefined, undefined],
  ['an id that is not 8 hex characters', 'x\n\n\u{1F7E2} **Available** ○ 70fd2cbz', undefined, undefined]
];

for (const [name, text, signature, status] of cases) {
  test(`${name} is read`, () => {
    assert.equal(Signature.getSignature(text), signature);
    assert.equal(Signature.getStatusLine(text), status);
  });
}

test('the line is taken off a text that ends with one', () => {
  assert.equal(Signature.getUnsigned('hello\n\n\u{1F7E2} **Available** ○ 70fd2cb3'), 'hello');
  assert.equal(Signature.getUnsigned('hello'), undefined);
});

test('a signature counts only in a post of this app', () => {
  const text = 'x\n\n— Claude ○ 70fd2cb3';
  assert.equal(Signature.getSigned(text, 'B0OWN', 'B0OWN'), 'Claude@70fd2cb3');
  assert.equal(Signature.getSigned(text, undefined, 'B0OWN'), undefined, 'a person typed it');
  assert.equal(Signature.getSigned(text, 'B0OTHER', 'B0OWN'), undefined, 'another app wrote it');
  assert.equal(Signature.getSigned(text, 'B0OWN', undefined), undefined, 'the id of this app is not known yet');
  assert.equal(Signature.getSigned(text, undefined, undefined), undefined, 'no bot id on either side');
  assert.equal(Signature.getSigned('no line at all', 'B0OWN', 'B0OWN'), undefined, 'a post of this app with no signature');
});
