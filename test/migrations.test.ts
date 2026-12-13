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
  const open = text.split('\n').filter((line) => !line.trimStart().startsWith('--') && line.includes(' ~ ') && !/~ '\^[^']*\$'/.test(line));
  assert.deepEqual(open, []);
});

test('the initial schema creates pg_trgm and asks it only through node_near', () => {
  assert.match(text, /create extension if not exists pg_trgm with schema %I', case when exists \(select 1 from pg_namespace where nspname = 'extensions'\) then 'extensions' else 'public' end\)/);
  assert.match(text, /create function %I\.node_near\(a text, b text\).* set search_path = %I /);
  assert.match(text, /key +text generated always as \(node_key\(name\)\) stored/);
  assert.deepEqual(text.split('\n').filter((line) => /\bsimilarity\(/.test(line) && !line.includes('node_near')), []);
});

test('every table is named in a grant of a role, or left out on purpose', () => {
  const tables = [...text.matchAll(/^create table (?:if not exists )?(\w+)/gm)].map((match) => match[1]);
  const granted = [...text.matchAll(/grant [a-z ,()_]+ on ([a-z_, ]+) to %I/g)].flatMap((match) => match[1].split(', '));
  const onPurpose = ['setting'];
  assert.deepEqual([...new Set(tables)].filter((table) => !granted.includes(table) && !onPurpose.includes(table)), []);
});

test('the preamble rows of each procedure are in alphabetical order, as are reminder preambles', () => {
  const sql = readFileSync(new URL('../migrations/R_001_observation.sql', import.meta.url), 'utf8');
  const groups = new Map<string, string[]>();
  for (const [, type, parent, label, body] of sql.matchAll(/^  \('(instruction|payload)', '(\w+)', (null|'\w+'), 0, '((?:[^']|'')*)'\)/gm)) {
    const key = `${type} ${parent} ${label}`;
    groups.set(key, [...(groups.get(key) ?? []), body]);
  }
  assert.ok(groups.size > 0);
  for (const [key, bodies] of groups) {
    assert.deepEqual(bodies, [...bodies].sort(), `preamble of ${key}`);
  }
});

test('every row of a procedure or reminder starts with a marker', () => {
  const sql = readFileSync(new URL('../migrations/R_001_observation.sql', import.meta.url), 'utf8');
  const bodies = [...sql.matchAll(/^  \('(?:instruction|payload)', '\w+', (?:null|'\w+'), \d+, '((?:[^']|'')*)'\)/gm)].map((match) => match[1]);
  assert.ok(bodies.length > 0);
  assert.deepEqual(bodies.filter((body) => !/^(?:\p{Extended_Pictographic}|[├└│ ])/u.test(body)), []);
});

test('each welcome memory points at what ships, and the delete keeps every name inserted', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const welcome = read('migrations/R_005_welcome.sql');
  const names = [...welcome.matchAll(/^  \('(\w+)', array\[/gm)].map((match) => match[1]);
  const kept = [...(welcome.match(/where name not in \(([^)]*)\)/)?.[1] ?? '').matchAll(/'(\w+)'/g)].map((match) => match[1]);
  assert.ok(names.length > 0);
  assert.deepEqual(kept, names);
  const loads = [...welcome.matchAll(/`load\(''(\w+)'', ''(\w+)''\)`/g)];
  assert.ok(loads.length > 0);
  for (const [, type, name] of loads) {
    const source = type === 'template' ? read('migrations/R_004_template.sql') : read('migrations/R_001_observation.sql');
    assert.ok(source.includes(type === 'template' ? `('${name}', $` : `('instruction', '${name}', `), `${type} ${name}`);
  }
  assert.doesNotMatch(welcome, /mcp__/, 'the name a team gives the server is not known');
  const tools = read('src/server/mcp.ts');
  for (const [, tool] of welcome.matchAll(/Use `(\w+)/g)) {
    assert.ok(tools.includes(`tools.${tool} = server.registerTool('${tool}'`), tool);
  }
});

test('the delete of a repeatable table keeps every name its insert writes, and only those', () => {
  for (const [name, column] of [['R_002_status', 'name'], ['R_003_reaction', 'name'], ['R_004_template', 'id']]) {
    const sql = readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8');
    const kept = [...(sql.match(new RegExp(`where ${column} not in \\(([^)]*)\\)`))?.[1] ?? '').matchAll(/'([^']+)'/g)].map((match) => match[1]);
    const written = [...sql.matchAll(/^ {2}\('([^']+)', /gm)].map((match) => match[1]);
    assert.ok(written.length > 0, name);
    assert.deepEqual([...kept].sort(), [...written].sort(), name);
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
      assert.ok(last ? line.endsWith(';') || next.startsWith('on conflict') : line.endsWith(','), `${name} line ${index + 1}`);
    });
  }
});
