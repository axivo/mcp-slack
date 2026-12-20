/**
 * @fileoverview Guards the shape of the migrations, which the other tests never
 * run: a database already at a version skips its file, so damage to the first
 * one shows only on a fresh install. The rows of the repeatable ones are
 * checked for order and for what they point at.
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
  const open = text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--') && line.includes(' ~ ') && !/~ '\^[^']*\$'/.test(line));
  assert.deepEqual(open, []);
});

test('the initial schema creates pg_trgm and asks it only through node_similarity', () => {
  assert.match(
    text,
    /create extension if not exists pg_trgm with schema %I', case when exists \(select 1 from pg_namespace where nspname = 'extensions'\) then 'extensions' else 'public' end\)/
  );
  assert.match(text, /create function %I\.node_similarity\(a text, b text\).* set search_path = %I /);
  assert.match(text, /key +text generated always as \(node_key\(name\)\) stored/);
  const bare = text.split('\n').filter((line) => /\bsimilarity\(/.test(line) && !line.includes('node_similarity'));
  assert.deepEqual(bare, []);
});

test('every table is named in a grant of a role, or left out on purpose', () => {
  const tables = [...text.matchAll(/^create table (?:if not exists )?(\w+)/gm)].map((match) => match[1]);
  const grants = [...text.matchAll(/grant [a-z ,()_]+ on ([a-z_, ]+) to %I/g)];
  const granted = grants.flatMap((match) => match[1].split(', '));
  const onPurpose = ['setting'];
  assert.deepEqual([...new Set(tables)].filter((table) => !granted.includes(table) && !onPurpose.includes(table)), []);
});

test('the preamble rows of each procedure are in alphabetical order, as are reminder preambles', () => {
  const sql = readFileSync(new URL('../migrations/R_001_observation.sql', import.meta.url), 'utf8');
  const groups = new Map<string, string[]>();
  const firstRow = /^  \('(instruction|payload)', '(\w+)', (null|'\w+'), 0, '((?:[^']|'')*)'\)/gm;
  for (const [, type, parent, label, body] of sql.matchAll(firstRow)) {
    const key = `${type} ${parent} ${label}`;
    groups.set(key, [...(groups.get(key) ?? []), body]);
  }
  assert.ok(groups.size > 0);
  for (const [key, bodies] of groups) {
    assert.deepEqual(bodies, [...bodies].sort(), `preamble of ${key}`);
  }
});

test('no two steps of a procedure or reminder share a number', () => {
  const sql = readFileSync(new URL('../migrations/R_001_observation.sql', import.meta.url), 'utf8');
  const seen = new Set<string>();
  const row = /^  \('(instruction|payload)', '(\w+)', (null|'\w+'), ([1-9]\d*), '/gm;
  for (const [, type, parent, label, ord] of sql.matchAll(row)) {
    const key = `${type} ${parent} ${label} ${ord}`;
    assert.ok(!seen.has(key), `step ${key} is written twice`);
    seen.add(key);
  }
  assert.ok(seen.size > 0);
});

test('every row of a procedure or reminder starts with a marker', () => {
  const sql = readFileSync(new URL('../migrations/R_001_observation.sql', import.meta.url), 'utf8');
  const anyRow = /^  \('(?:instruction|payload)', '\w+', (?:null|'\w+'), \d+, '((?:[^']|'')*)'\)/gm;
  const bodies = [...sql.matchAll(anyRow)].map((match) => match[1]);
  assert.ok(bodies.length > 0);
  assert.deepEqual(bodies.filter((body) => !/^(?:\p{Extended_Pictographic}|[├└│ ])/u.test(body)), []);
});

test('the delete of a repeatable table keeps every name its insert writes, and only those', () => {
  for (const [name, column] of [['R_002_status', 'name'], ['R_003_reaction', 'name'], ['R_004_template', 'id']]) {
    const sql = readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8');
    const list = sql.match(new RegExp(`where ${column} not in \\(([^)]*)\\)`))?.[1] ?? '';
    const kept = [...list.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    const written = [...sql.matchAll(/^ {2}\('([^']+)', /gm)].map((match) => match[1]);
    assert.ok(written.length > 0, name);
    assert.deepEqual([...kept].sort(), [...written].sort(), name);
  }
});

test('the upsert of a repeatable table stamps a row only when one of its values changed', () => {
  for (const name of ['R_002_status', 'R_003_reaction', 'R_004_template']) {
    const sql = readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8');
    const upsert = sql.slice(sql.lastIndexOf('on conflict'));
    const [set, where = ''] = upsert.split(/\nwhere /);
    const assigned = [...set.matchAll(/(\w+) = excluded\.\1/g)].map((match) => match[1]);
    const compared = [...where.matchAll(/excluded\.(\w+)/g)].map((match) => match[1]);
    assert.match(set, /updated_at = now\(\)/, name);
    assert.match(where, /is distinct from/, name);
    assert.ok(assigned.length > 0, name);
    assert.deepEqual([...compared].sort(), [...assigned].sort(), name);
  }
});

test('calendar_due drops an event only for an unknown zone, any other error keeps it with a warning', () => {
  const sql = readFileSync(new URL('../migrations/0001_initial_schema.sql', import.meta.url), 'utf8');
  const body = sql.slice(sql.indexOf('create function calendar_due()'));
  assert.match(body, /when invalid_parameter_value then\s+delete from calendar/);
  assert.match(body, /when others then\s+raise warning/);
  assert.doesNotMatch(body, /exception when others then\s+delete from calendar/);
});

test('every list of rows is whole: each row ends with a comma, the last with a semicolon or its conflict clause', () => {
  for (const name of ['R_001_observation', 'R_003_reaction']) {
    const lines = readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8').split('\n');
    lines.forEach((line, index) => {
      if (!/^  \('/.test(line) || !/\)[,;]?$/.test(line)) {
        return;
      }
      const next = lines[index + 1] ?? '';
      const last = !/^  \(/.test(next);
      assert.ok(
        last ? line.endsWith(';') || next.startsWith('on conflict') : line.endsWith(','),
        `${name} line ${index + 1}`
      );
    });
  }
});

test('the words of the line of a chime that names what changed are a row, not part of the SQL', () => {
  const schema = readFileSync(new URL('../migrations/0001_initial_schema.sql', import.meta.url), 'utf8');
  const rows = readFileSync(new URL('../migrations/R_001_observation.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(schema, /Changed, as the disk/);
  assert.match(rows, /'chime_names', 0, '⭐️ Changed, as the disk names them: \{\{metric\.names\}\}'/);
});
