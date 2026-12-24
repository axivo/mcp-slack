/**
 * @fileoverview The `embed` function run with stand-ins for Deno and the model,
 * against a server nothing listens on, so no database is needed.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

test('the embedding function answers one way to a database not listed, a failed read and a wrong word', async (t) => {
  let answer: ((request: Request) => Promise<Response>) | undefined;
  const env: Record<string, string> = { SLACK_EMBED_DATABASES: 'listed', SUPABASE_DB_URL: 'postgres://a:b@127.0.0.1:1/postgres' };
  Object.assign(globalThis, {
    Deno: { env: { get: (name: string) => env[name] }, serve: (handler: typeof answer) => { answer = handler; } },
    Supabase: { ai: { Session: class { async run(): Promise<number[]> { return [0]; } } } }
  });
  const logged = t.mock.method(console, 'error', () => {});
  await import(new URL('../../supabase/functions/embed/index.ts', import.meta.url).href);
  const ask = async (database: unknown): Promise<[number, string]> => {
    const body = JSON.stringify({ database, input: ['a'], schema: 'slack' });
    const reply = await (answer as (request: Request) => Promise<Response>)(new Request('http://x', { body, headers: { authorization: 'Bearer x' }, method: 'POST' }));
    return [reply.status, await reply.text()];
  };
  const refused = [401, '{"error":"Not allowed"}'];
  assert.deepEqual(await ask('other'), refused);
  assert.deepEqual(await ask(7), refused);
  assert.equal(logged.mock.callCount(), 0);
  assert.deepEqual(await ask('listed'), refused);
  assert.deepEqual(await ask('postgres'), refused);
  assert.equal(logged.mock.callCount(), 2);
});
