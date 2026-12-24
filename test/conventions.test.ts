/**
 * @fileoverview Guards the order of the members of each class and of the types
 * of each file, which the compiler never checks: private methods first, then
 * public ones, each group alphabetical. A method counts when its JSDoc closes
 * on the line above it.
 *
 * @module test/conventions
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const signature = /^ {2}((?:public |private |protected |static |async |readonly )*)(\*?)([A-Za-z_]\w*)(?:<[^(]*>)?\(/;

/**
 * Reads the documented methods of a source file, in file order
 *
 * @param {string} path - Path of the file, from the folder of this test
 * @returns {{ name: string; priv: boolean }[]} The methods, constructor left out
 */
function readMethods(path: string): { name: string; priv: boolean }[] {
  const lines = readFileSync(new URL(path, import.meta.url), 'utf8').split('\n');
  return lines.flatMap((line, index) => {
    const found = index > 0 && lines[index - 1].startsWith('   */') ? signature.exec(line) : null;
    return found && found[3] !== 'constructor' ? [{ name: found[3], priv: found[1].includes('private') }] : [];
  });
}

const files = [
  ...readdirSync(new URL('../src/lib', import.meta.url)).map((name) => `../src/lib/${name}`),
  ...readdirSync(new URL('../src/server', import.meta.url)).map((name) => `../src/server/${name}`)
];

test('the methods of each class are private first, then public, each group alphabetical', () => {
  let seen = 0;
  const bad: string[] = [];
  for (const file of files) {
    const methods = readMethods(file);
    seen += methods.length;
    const firstPublic = methods.findIndex((method) => !method.priv);
    if (firstPublic >= 0 && methods.slice(firstPublic).some((method) => method.priv)) {
      bad.push(`${file}: a private method comes after a public one`);
    }
    for (const priv of [true, false]) {
      const names = methods.filter((method) => method.priv === priv).map((method) => method.name);
      const sorted = [...names].sort();
      const at = names.findIndex((name, index) => name !== sorted[index]);
      if (at >= 0) {
        bad.push(`${file}: ${priv ? 'private' : 'public'} ${names[at]} where ${sorted[at]} comes`);
      }
    }
  }
  assert.ok(seen > 300, `only ${seen} methods were read`);
  assert.deepEqual(bad, []);
});

test('the types at the top of each file are alphabetical', () => {
  const bad: string[] = [];
  let seen = 0;
  for (const file of files) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    const names = [...text.matchAll(/^(?:export )?(?:type|interface) (\w+)/gm)].map((match) => match[1]);
    seen += names.length;
    const sorted = [...names].sort();
    const at = names.findIndex((name, index) => name !== sorted[index]);
    if (at >= 0) {
      bad.push(`${file}: ${names[at]} where ${sorted[at]} comes`);
    }
  }
  assert.ok(seen > 50, `only ${seen} types were read`);
  assert.deepEqual(bad, []);
});
