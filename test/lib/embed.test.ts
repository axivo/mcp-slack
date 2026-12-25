/**
 * Tests of adding the embedding function to a Supabase folder, and of finding
 * its address
 *
 * @module test/embed
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Embed } from '../../dist/lib/embed.js';

test('the function is declared once, in the config a folder has', () => {
  const jsonc = Embed.getConfig('{\n  "project_id": "demo",\n  "api": {}\n}\n', false);
  assert.match(jsonc, /"project_id": "demo",\n  "functions": \{ "embed": \{ "verify_jwt": false \} \},\n/);
  assert.equal(Embed.getConfig(jsonc, false), jsonc);
  const other = Embed.getConfig('{\n  "functions": {\n    "other": {}\n  }\n}\n', false);
  assert.equal(other.match(/"functions"/g)?.length, 1);
  assert.match(other, /"embed": \{ "verify_jwt": false \},/);
  const toml = Embed.getConfig('project_id = "demo"\n', true);
  assert.equal(Embed.getConfig(toml, true), toml);
  assert.match(toml, /\[functions\.embed\]\nverify_jwt = false/);
});

test('install copies the function, and asks for `supabase init` when there is no config', () => {
  const workdir = mkdtempSync(join(tmpdir(), 'embed-'));
  const source = join(workdir, 'source.ts');
  writeFileSync(source, "const database = '';\n");
  assert.throws(() => Embed.install(workdir, source, '4.3.0', 'mine'), /supabase init/);
  mkdirSync(join(workdir, 'supabase'));
  writeFileSync(join(workdir, 'supabase', 'config.jsonc'), '{\n  "project_id": "demo",\n}\n');
  const said = Embed.install(workdir, source, '4.3.0', 'mine');
  const folder = join(workdir, 'supabase');
  const next = 'Now run `supabase start`, or `supabase stop` and `supabase start` if it runs.';
  assert.equal(said, `Added \`embed\` to ${folder}, for the database 'mine'. ${next}`);
  assert.equal(readFileSync(join(workdir, 'supabase', 'functions', 'embed', 'index.ts'), 'utf8'), 'const database = "mine";\n');
  const deno = JSON.parse(readFileSync(join(folder, 'functions', 'embed', 'deno.json'), 'utf8'));
  assert.deepEqual(deno, { imports: { postgres: 'npm:postgres@4.3.0' } });
  writeFileSync(join(folder, 'functions', 'embed', 'deno.json'), '{"imports":{"other":"npm:other@1.0.0"},"lock":false}');
  Embed.install(workdir, source, '4.4.0', 'mine');
  const merged = JSON.parse(readFileSync(join(folder, 'functions', 'embed', 'deno.json'), 'utf8'));
  assert.deepEqual(merged, { imports: { other: 'npm:other@1.0.0', postgres: 'npm:postgres@4.4.0' }, lock: false });
});

test('the embedding function is found from the database', () => {
  assert.equal(Embed.getAddress('db.abc123.supabase.co', 'postgres'), 'https://abc123.supabase.co/functions/v1/embed');
  assert.equal(
    Embed.getAddress('aws-0-us-east-1.pooler.supabase.com', 'postgres.abc123'),
    'https://abc123.supabase.co/functions/v1/embed'
  );
  assert.equal(Embed.getAddress('127.0.0.1', 'postgres'), 'http://127.0.0.1:54321/functions/v1/embed');
  assert.equal(Embed.getAddress('perses.local', 'postgres'), 'http://perses.local:54321/functions/v1/embed');
  assert.equal(Embed.getAddress('db.example.com', 'postgres'), undefined);
});

test('the version of postgres comes from package.json, the one source, and the function names none', () => {
  assert.equal(Embed.getPostgres('{"dependencies":{"postgres":"^4.3.0"}}'), '4.3.0');
  assert.throws(() => Embed.getPostgres('{"dependencies":{}}'), /names no version of `postgres`/);
  const manifest = readFileSync(new URL('../../package.json', import.meta.url), 'utf8');
  assert.match(Embed.getPostgres(manifest), /^\d+\.\d+\.\d+$/);
  const embed = readFileSync(new URL('../../supabase/functions/embed/index.ts', import.meta.url), 'utf8');
  assert.match(embed, /^import postgres from 'postgres';$/m);
  assert.doesNotMatch(embed, /npm:postgres@/);
});
