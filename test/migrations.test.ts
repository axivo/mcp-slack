/**
 * @fileoverview Guards the shape of the migrations, which the other tests never
 * run: a database already at a version skips its file, so damage to the first
 * one shows only on a fresh install. The rows of the repeatable ones are
 * checked for order and for what they point at.
 *
 * @module test/migrations
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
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

/**
 * The tables of the initial schema, each with its columns in file order, the
 * lines of its body that are not columns left out
 */
function readTables(): { body: string; columns: { name: string; type: string }[]; name: string; start: number }[] {
  const keywords = ['check', 'constraint', 'foreign', 'primary', 'unique'];
  return [...text.matchAll(/^create table (?:if not exists )?(\w+) \(\n([\s\S]*?)\n\);/gm)].map((match) => ({
    body: match[2],
    columns: match[2]
      .split('\n')
      .map((line) => /^ {2}(\w+)\s+([\w[\]]+)/.exec(line))
      .filter((found): found is RegExpExecArray => found !== null && !keywords.includes(found[1]))
      .map((found) => ({ name: found[1], type: found[2].replace(/,$/, '') })),
    name: match[1],
    start: match.index
  }));
}

test('every table made at the start of a line is read by the checks, none is skipped', () => {
  const made = [...text.matchAll(/^create table (?:if not exists )?(\w+)/gm)].map((match) => match[1]);
  assert.deepEqual(readTables().map((table) => table.name), made);
});

test('the columns of a table end with its times, alphabetical, and every time has a zone', () => {
  for (const table of readTables()) {
    const times = table.columns.filter((column) => column.type === 'timestamptz').map((column) => column.name);
    const last = table.columns.slice(table.columns.length - times.length).map((column) => column.name);
    assert.deepEqual(last, times, table.name);
    assert.deepEqual(times, [...times].sort(), `times of ${table.name}`);
    assert.doesNotMatch(table.body, /\btimestamp\b(?!tz)/, `${table.name} holds a time with no zone`);
  }
});

test('a boolean column starts with is_', () => {
  const bad = readTables().flatMap((table) =>
    table.columns.filter((column) => column.type === 'boolean' && !column.name.startsWith('is_')).map((column) => `${table.name}.${column.name}`)
  );
  assert.deepEqual(bad, []);
});

test('every reference is written with a space and says its on delete', () => {
  const bad = readTables().flatMap((table) =>
    table.body
      .split('\n')
      .filter((line) => line.includes('references') && !/references \w+ \(\w+\) .*on delete (cascade|no action|set null)/.test(line))
      .map((line) => `${table.name}: ${line.trim()}`)
  );
  assert.deepEqual(bad, []);
});

test('a rule of a whole table is a named constraint, `<table>_<rule>`', () => {
  const bad = readTables().flatMap((table) => {
    const lines = table.body.split('\n');
    const loose = lines.filter((line) => /^ {2}check \(/.test(line)).map((line) => `${table.name}: ${line.trim()}`);
    const named = lines.flatMap((line) => /^ {2}constraint (\w+) /.exec(line)?.slice(1) ?? []);
    return [...loose, ...named.filter((name) => !name.startsWith(`${table.name}_`)).map((name) => `${table.name}: ${name}`)];
  });
  assert.deepEqual(bad, []);
});

test('the line above each table says who prunes it', () => {
  const lines = text.split('\n');
  const bad = readTables()
    .filter((table) => {
      const at = text.slice(0, table.start).split('\n').length - 1;
      return !/^-- (Never pruned|Pruned by|Goes with)/.test(lines[at - 1]);
    })
    .map((table) => table.name);
  assert.deepEqual(bad, []);
});

test('the values of an enum are alphabetical', () => {
  const bad = [...text.matchAll(/^create type (\w+) as enum \(([^)]*)\)/gm)]
    .map((match) => ({ name: match[1], values: [...match[2].matchAll(/'([^']*)'/g)].map((value) => value[1]) }))
    .filter((found) => found.values.join() !== [...found.values].sort().join())
    .map((found) => found.name);
  assert.deepEqual(bad, []);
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

test('every function of the server has a test on a real database that names it', () => {
  const sql = readFileSync(new URL('../migrations/R_005_function.sql', import.meta.url), 'utf8');
  const folder = new URL('database/', import.meta.url);
  const tests = readdirSync(folder)
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => readFileSync(new URL(name, folder), 'utf8'))
    .join('\n');
  const names = [...sql.matchAll(/^create or replace function (\w+)\(/gm)].map((match) => match[1]);
  assert.ok(names.length, 'R_005 makes no function the check reads');
  for (const name of names) {
    assert.ok(new RegExp(`\\b${name}\\b`).test(tests), name);
  }
});
