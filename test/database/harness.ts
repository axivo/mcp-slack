/**
 * @fileoverview Makes a workspace of its own on a real database for one test,
 * and removes it after. The schema has a random name, so the database may be
 * one that other workspaces work in. A test is skipped unless the environment
 * names a database: `SLACK_TEST_CONFIG`, a settings file with no `api`, and
 * `SLACK_TEST_API_URL` with `SLACK_TEST_API_KEY`, the publishable key of the
 * same project.
 *
 * Run the files one at a time, `node --test --test-concurrency=1`: they share
 * the notification channel, and a small database runs out of connections.
 *
 * @module test/database/harness
 * @author AXIVO
 * @license BSD-3-Clause
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { TestContext } from 'node:test';
import postgres from 'postgres';
import { Client } from '../../dist/server/client.js';
import { Config } from '../../dist/server/config.js';

const path = process.env.SLACK_TEST_CONFIG;
const url = process.env.SLACK_TEST_API_URL;
const key = process.env.SLACK_TEST_API_KEY;

export const skip = path && url && key ? false : 'no test database named';

export interface Workspace {
  direct: Client;
  member: Client;
  outsider: Client;
  seed: (work: (tx: postgres.TransactionSql) => Promise<void>) => Promise<void>;
  settings: Record<string, unknown>;
  team: string;
}

/**
 * Makes a login, which is a member when its role is the role of the workspace
 *
 * @param {postgres.TransactionSql} tx - Transaction of the owner
 * @param {string} role - Role of the login in `auth.users`
 * @param {string} email - Address of the login
 * @param {string} password - Password of the login
 * @returns {Promise<void>}
 */
const addLogin = async (tx: postgres.TransactionSql, role: string, email: string, password: string): Promise<void> => {
  const [user] = await tx`
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token,
      email_change_token_new, email_change)
    values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', ${role},
      ${email}, extensions.crypt(${password}, extensions.gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '')
    returning id
  `;
  await tx`
    insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at)
    values (gen_random_uuid(), ${user.id}, ${user.id}, 'email',
      ${tx.json({ sub: user.id, email })}, now(), now())
  `;
};

/**
 * Removes all that `update` and the logins made for one schema
 *
 * The Data API is told to stop serving the schema, and every other schema it
 * serves is left as it was.
 *
 * @param {postgres.Sql} owner - Connection of the owner
 * @param {string} schema - Schema of the workspace of the test
 * @param {string[]} emails - Addresses of its logins
 * @returns {Promise<void>}
 */
const remove = async (owner: postgres.Sql, schema: string, emails: string[]): Promise<void> => {
  await owner`delete from auth.users where email in ${owner(emails)}`;
  const [cron] = await owner`select to_regclass('cron.job') is not null as found`;
  if (cron.found) {
    await owner`select cron.unschedule(jobname) from cron.job where jobname like ${`%${schema.replaceAll('_', '\\_')}-%`}`;
  }
  await owner`delete from vault.secrets where name like ${`${schema.replaceAll('_', '\\_')}.%`}`;
  await owner.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('pgrst.db_schemas'))`;
    const [served] = await tx`
      select split_part(setting, '=', 2) as schemas
      from pg_roles r, unnest(r.rolconfig) as setting
      where r.rolname = 'authenticator'
        and setting like 'pgrst.db_schemas=%'
    `;
    if (served) {
      const rest = (served.schemas as string).split(',').map((name) => name.trim()).filter((name) => name !== schema);
      await tx.unsafe(`alter role authenticator set pgrst.db_schemas = '${rest.join(', ')}'`);
      await tx`notify pgrst, 'reload config'`;
    }
  });
  await owner.unsafe(`drop schema if exists ${schema} cascade`);
  await owner.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('pgrst.db_schemas'))`;
    const [vector] = await tx`
      select n.nspname as home
      from pg_extension e
      join pg_namespace n on n.oid = e.extnamespace
      where e.extname = 'vector'
    `;
    if (vector) {
      await tx.unsafe(`revoke usage on schema ${vector.home} from ${schema}_user`);
    }
    const [realtime] = await tx`select to_regclass('realtime.messages') is not null as found`;
    if (realtime.found) {
      await tx.unsafe(`drop policy if exists ${schema}_wake on realtime.messages`);
      await tx.unsafe(`revoke select on realtime.messages from ${schema}_user`);
      await tx.unsafe(`revoke usage on schema realtime from ${schema}_user`);
    }
  });
  await owner.unsafe(`drop role if exists ${schema}_admin`);
  await owner.unsafe(`drop role if exists ${schema}_user`);
};

/**
 * Makes the workspace of one test: the schema, a member, an outsider and the
 * three ways to reach it
 *
 * It answers once the Data API serves the schema, and removes everything when
 * the test ends, passed or not.
 *
 * @param {TestContext} context - Context of the test
 * @returns {Promise<Workspace>} Clients over SQL and over the Data API, and a way to seed rows
 * @throws {Error} When the database or the Data API does not answer
 */
export const openWorkspace = async (context: TestContext): Promise<Workspace> => {
  const settings = JSON.parse(readFileSync(path as string, 'utf8')) as { database: Record<string, unknown> };
  const schema = `test_${randomBytes(4).toString('hex')}`;
  const file = { ...settings, database: { ...settings.database, schema } };
  const database = Config.validate(file).getDatabase();
  const team = 'TTEST0001';
  const owner = postgres({
    database: database.name,
    host: database.host,
    max: 1,
    onnotice: () => undefined,
    password: database.password,
    port: database.port,
    username: database.user
  });
  const logins = [`${schema}_user`, 'authenticated'].map((role) => ({
    email: `test-${randomUUID()}@example.test`,
    password: randomBytes(18).toString('base64url'),
    role
  }));
  const direct = new Client('xoxb-test', team, Config.validate(file));
  // A login has no way to the database itself, so no SQL path can pass for it.
  const [mine, refused] = logins.map((login) => ({
    database: { host: 'database.invalid', password: 'none', schema },
    api: { email: login.email, key, password: login.password, url }
  }));
  const [member, outsider] = [mine, refused].map((each) => new Client('xoxb-test', team, Config.validate(each)));
  const seed = async (work: (tx: postgres.TransactionSql) => Promise<void>): Promise<void> => {
    await owner.begin(async (tx) => {
      await tx.unsafe(`set local search_path = ${schema}`);
      await work(tx);
    });
  };
  context.after(async () => {
    await Promise.all([direct.stop(), member.stop(), outsider.stop()]);
    await remove(owner, schema, logins.map((login) => login.email)).finally(() => owner.end());
  });
  await direct.update();
  await seed(async (tx) => {
    for (const login of logins) {
      await addLogin(tx, login.role, login.email, login.password);
    }
  });
  const limit = Date.now() + 30_000;
  for (;;) {
    try {
      await member.getMemories({ viewer: 'Claude@00000000' });
      break;
    } catch (error) {
      if (Date.now() > limit) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  return { direct, member, outsider, seed, settings: mine, team };
};
