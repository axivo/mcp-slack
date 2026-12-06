/**
 * @fileoverview Guards the shape of the versioned migration, which the other
 * tests never run: a database that is already at this version skips the file,
 * so damage to it shows only on a fresh install.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const text = readFileSync(new URL('../migrations/0001_initial_schema.sql', import.meta.url), 'utf8');

test('the initial schema defines each table once', () => {
  const names = [...text.matchAll(/^create table (?:if not exists )?(\w+)/gm)].map((match) => match[1]);
  const repeated = names.filter((name, index) => names.indexOf(name) !== index);
  assert.deepEqual(repeated, []);
});

test('the initial schema ends by recording its version', () => {
  assert.match(text.trimEnd(), /insert into platform_migrations \(version, name\) values \(1, 'initial_schema'\);$/);
});

test('the initial schema closes every quoted string on its line', () => {
  const open = text.split('\n').filter((line) => !line.trimStart().startsWith('--') && line.includes('check (id ~ ') && !/'\^.*\$'/.test(line));
  assert.deepEqual(open, []);
});

test('every table is named in a grant of the server role, or left out on purpose', () => {
  const access = readFileSync(new URL('../migrations/R_005_setting.sql', import.meta.url), 'utf8');
  const tables = [...`${text}\n${access}`.matchAll(/^create table (?:if not exists )?(\w+)/gm)].map((match) => match[1]);
  const granted = [...access.matchAll(/grant [a-z ,()_]+ on ([a-z_, ]+) to %I/g)].flatMap((match) => match[1].split(', '));
  const onPurpose = ['setting'];
  assert.deepEqual([...new Set(tables)].filter((table) => !granted.includes(table) && !onPurpose.includes(table)), []);
});
