/**
 * @fileoverview The `embed` function run with stand-ins for Deno and the model,
 * against a server nothing listens on, so no database is needed.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

test('the embedding function answers a failed read like a wrong word, and takes no database from a caller', async (t) => {
  let answer: ((request: Request) => Promise<Response>) | undefined;
  const env: Record<string, string> = { SUPABASE_DB_URL: 'postgres://a:b@127.0.0.1:1/postgres' };
  Object.assign(globalThis, {
    Deno: { env: { get: (name: string) => env[name] }, serve: (handler: typeof answer) => { answer = handler; } },
    Supabase: { ai: { Session: class { async run(): Promise<number[]> { return [0]; } } } }
  });
  const logged = t.mock.method(console, 'error', () => {});
  await import(new URL('../../supabase/functions/embed/index.ts', import.meta.url).href);
  const body = JSON.stringify({ database: 'other', input: ['a'], schema: 'slack' });
  const request = new Request('http://x', { body, headers: { authorization: 'Bearer x' }, method: 'POST' });
  const reply = await (answer as (request: Request) => Promise<Response>)(request);
  assert.deepEqual([reply.status, await reply.text()], [401, '{"error":"Not allowed"}']);
  assert.match(String(logged.mock.calls[0]?.arguments[1]), /ECONNREFUSED/);
});
