/**
 * @fileoverview Supabase Edge Function behind search by meaning: turns each
 * text of `input` into numbers with the model Supabase runs itself, so no
 * outside service. It answers only who sends the word the database holds.
 * Deployed by whoever runs the database, with `--no-verify-jwt`. The `postgres`
 * it imports is the version of `package.json`, which `mcp-slack embed` writes
 * into a `deno.json` beside this file.
 */

import postgres from 'postgres';

type Embedder = {
  run(text: string, options: { mean_pool: boolean; normalize: boolean }): Promise<number[]>;
};

declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};
declare const Supabase: { ai: { Session: new (model: string) => Embedder } };

const name = 'gte-small';
const model = new Supabase.ai.Session(name);
const url = Deno.env.get('SUPABASE_DB_URL') ?? '';
const sql = postgres(url, { max: 1, prepare: false });
const own = url ? decodeURIComponent(new URL(url).pathname.slice(1)) : '';
const listed = (Deno.env.get('SLACK_EMBED_DATABASES') ?? '').split(',').map((item) => item.trim()).filter(Boolean);
const connections = new Map<string, typeof sql>();

/**
 * Tells if two texts are the same, in the same time whatever they hold
 *
 * @param {string} left - First text
 * @param {string} right - Second text
 * @returns {boolean} True when both are the same
 */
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

/**
 * Gives the connection of a database the function may read
 *
 * The database of `SUPABASE_DB_URL` is always one. Any other has to be named
 * in `SLACK_EMBED_DATABASES`, so whoever calls picks no database the
 * administrator did not.
 *
 * @param {unknown} database - Name the request sent, the one of `SUPABASE_DB_URL` when absent
 * @returns {typeof sql | undefined} Its connection, `undefined` when the name is not listed
 */
const getConnection = (database: unknown): typeof sql | undefined => {
  if (database === undefined || database === own) {
    return sql;
  }
  if (typeof database !== 'string' || !listed.includes(database)) {
    return undefined;
  }
  const connection = connections.get(database) ?? postgres(url, { database, max: 1, prepare: false });
  connections.set(database, connection);
  return connection;
};

/**
 * Answers one request with the numbers of its texts
 *
 * A request with no `Bearer` header is refused before any query. A database
 * that is not listed, a word that cannot be read and a wrong word get the
 * same answer, so a caller learns nothing about what the server holds.
 *
 * @param {Request} request - Request with `input`, a list of texts, `schema` and `database`
 * @returns {Promise<Response>} The numbers of each text, or why it was refused
 */
const answer = async (request: Request): Promise<Response> => {
  const body = (await request.json().catch(() => ({}))) as { database?: unknown; input?: unknown; schema?: unknown };
  const { database, input, schema } = body;
  const valid = Array.isArray(input) && input.every((text) => typeof text === 'string');
  if (!valid || typeof schema !== 'string' || !/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) {
    return Response.json({ error: 'Send `input`, a list of texts, and `schema`' }, { status: 400 });
  }
  const sent = request.headers.get('authorization') ?? '';
  if (!sent.startsWith('Bearer ')) {
    return Response.json({ error: 'Not allowed' }, { status: 401 });
  }
  const connection = getConnection(database);
  let held: { key?: string } | undefined;
  try {
    [held] = connection ? await connection`select ${connection(`${schema}.get_setting`)}('SLACK_EMBED_KEY') as key` : [];
  } catch (error) {
    console.error('The key was not read:', error instanceof Error ? error.message : error);
  }
  if (!held?.key || !same(sent, `Bearer ${held.key}`)) {
    return Response.json({ error: 'Not allowed' }, { status: 401 });
  }
  const embeddings: number[][] = [];
  for (const text of input as string[]) {
    embeddings.push(await model.run(text, { mean_pool: true, normalize: true }));
  }
  return Response.json({ embeddings, model: name });
};

Deno.serve(answer);
