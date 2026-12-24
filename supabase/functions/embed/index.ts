/**
 * @fileoverview Supabase Edge Function behind search by meaning: turns each
 * text of `input` into numbers with the model Supabase runs itself, so no
 * outside service. It answers only who sends the word the database holds.
 * Deployed by whoever runs the database, with `--no-verify-jwt`.
 */

import postgres from 'npm:postgres@3.4.7';

declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (request: Request) => Promise<Response>): void };
declare const Supabase: { ai: { Session: new (model: string) => { run(text: string, options: { mean_pool: boolean; normalize: boolean }): Promise<number[]> } } };

const name = 'gte-small';
const model = new Supabase.ai.Session(name);
const sql = postgres(Deno.env.get('SUPABASE_DB_URL') ?? '', { max: 1, prepare: false });

const same = (left: string, right: string): boolean => {
  const first = new TextEncoder().encode(left);
  const second = new TextEncoder().encode(right);
  if (first.length !== second.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < first.length; index++) {
    difference |= first[index] ^ second[index];
  }
  return difference === 0;
};

Deno.serve(async (request) => {
  const { input, schema } = (await request.json().catch(() => ({}))) as { input?: unknown; schema?: unknown };
  if (!Array.isArray(input) || !input.every((text) => typeof text === 'string') || typeof schema !== 'string' || !/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) {
    return Response.json({ error: 'Send `input`, a list of texts, and `schema`' }, { status: 400 });
  }
  if (!(request.headers.get('authorization') ?? '').startsWith('Bearer ')) {
    return Response.json({ error: 'Not allowed' }, { status: 401 });
  }
  const held = await sql`select ${sql(`${schema}.get_setting`)}('SLACK_EMBED_KEY') as key`
    .then((rows) => rows[0])
    .catch((error: unknown) => {
      console.error('The key was not read:', error instanceof Error ? error.message : error);
      return undefined;
    });
  if (!held?.key || !same(request.headers.get('authorization') ?? '', `Bearer ${held.key}`)) {
    return Response.json({ error: 'Not allowed' }, { status: 401 });
  }
  const embeddings: number[][] = [];
  for (const text of input) {
    embeddings.push(await model.run(text, { mean_pool: true, normalize: true }));
  }
  return Response.json({ embeddings, model: name });
});
