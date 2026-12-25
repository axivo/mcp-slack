/**
 * @fileoverview Runs the memory functions on a real database, which the other
 * tests never do, over SQL and over the Data API. It is skipped unless the
 * environment names a database to use, never one the workspace works in:
 * `SLACK_TEST_CONFIG`, a settings file with no `api`, and `SLACK_TEST_API_URL`
 * with `SLACK_TEST_API_KEY`, the publishable key of the same project. It runs
 * `update`, makes two logins and a few memories of a made up team, and removes
 * the logins and the memories after.
 *
 * @module test/database/memory
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import postgres from 'postgres';
import { Client } from '../../dist/server/client.js';
import { Config } from '../../dist/server/config.js';

const path = process.env.SLACK_TEST_CONFIG;
const url = process.env.SLACK_TEST_API_URL;
const key = process.env.SLACK_TEST_API_KEY;
const skip = path && url && key ? false : 'no test database named';

test('the memories read over the Data API are those read over SQL, and only for a member', { skip }, async (context) => {
  const settings = JSON.parse(readFileSync(path as string, 'utf8')) as { database: Record<string, unknown> };
  const database = Config.validate(settings).getDatabase();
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
  const logins = [`${database.schema}_user`, 'authenticated'].map((role) => ({
    email: `test-${randomUUID()}@example.test`,
    password: randomBytes(18).toString('base64url'),
    role
  }));
  const viewer = 'Claude@00000000';
  const direct = new Client('xoxb-test', team, Config.validate(settings));
  const [member, outsider] = logins.map((login) => new Client('xoxb-test', team, Config.validate({
    ...settings,
    api: { email: login.email, key, password: login.password, url }
  })));
  const clean = async (): Promise<void> => {
    await owner.begin(async (tx) => {
      await tx.unsafe(`set local search_path = ${database.schema}`);
      await tx`delete from memory_node where memory_id in (select id from memory where team_id = ${team})`;
      await tx`delete from memory where team_id = ${team}`;
      await tx`delete from node where team_id = ${team}`;
      await tx`delete from source where team_id = ${team}`;
      await tx`delete from auth.users where email in ${tx(logins.map((login) => login.email))}`;
    });
  };
  context.after(async () => {
    await clean();
    await Promise.all([owner.end(), direct.stop(), member.stop(), outsider.stop()]);
  });
  await direct.update();
  await owner.begin(async (tx) => {
    await tx.unsafe(`set local search_path = ${database.schema}`);
    for (const login of logins) {
      const [user] = await tx`
        insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
          raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token,
          email_change_token_new, email_change)
        values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', ${login.role},
          ${login.email}, extensions.crypt(${login.password}, extensions.gen_salt('bf')), now(),
          '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '')
        returning id
      `;
      await tx`
        insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at)
        values (gen_random_uuid(), ${user.id}, ${user.id}, 'email',
          ${tx.json({ sub: user.id, email: login.email })}, now(), now())
      `;
    }
    const [source] = await tx`
      insert into source (team_id, channel_id, ts)
      values (${team}, 'CTEST', '1.000001')
      returning id
    `;
    const [node] = await tx`insert into node (team_id, name) values (${team}, 'data api') returning id`;
    for (const [kind, body] of [['dead_end', 'tabs were tried'], ['ask', 'who checks the logins']]) {
      const [memory] = await tx`
        insert into memory (source_id, team_id, kind, body, author, peer, saved_by)
        values (${source.id}, ${team}, ${kind}, ${body}, ${viewer}, 'agent', ${viewer})
        returning id
      `;
      await tx`insert into memory_node (memory_id, node_id) values (${memory.id}, ${node.id})`;
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 5000));
  for (const filter of [{}, { about: 'Data API' }, { text: 'logins' }, { kind: 'dead_end' as const }]) {
    const expected = await direct.getMemories({ ...filter, viewer });
    assert.ok(expected.length, JSON.stringify(filter));
    assert.deepEqual(await member.getMemories({ ...filter, viewer }), expected, JSON.stringify(filter));
  }
  await assert.rejects(outsider.getMemories({ viewer }), /permission denied/);
});
