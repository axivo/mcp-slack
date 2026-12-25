/**
 * @fileoverview Tests how the Data API access signs in, with a fake client in
 * place of Supabase.
 *
 * @module test/server/api
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mock, test } from 'node:test';
import { Database } from '../../dist/lib/database.js';
import { Api } from '../../dist/server/api.js';

/**
 * An access whose requests answer the given statuses in turn, with the count of
 * its sign-ins
 */
function fake(...statuses: number[]): { api: Api; signIns: () => number } {
  const api = new Api({ email: 'a@example.test', key: 'k', password: 'p', url: 'http://localhost:1' }, 'slack', 1000);
  let count = 0;
  Object.assign(api, {
    client: {
      auth: {
        signInWithPassword: async () => {
          count += 1;
          return { error: null };
        }
      },
      rpc: () => ({
        abortSignal: async () => {
          const status = statuses.shift() ?? 200;
          return { data: status === 200 ? [1] : null, error: status === 200 ? null : { message: 'refused' }, status };
        }
      })
    }
  });
  return { api, signIns: () => count };
}

test('a call with a lost session signs in again, once', async () => {
  const lost = fake(401);
  assert.deepEqual(await lost.api.call('memory_list', {}), [1]);
  assert.equal(lost.signIns(), 2);
  const refused = fake(401, 401);
  await assert.rejects(refused.api.call('memory_list', {}), /refused 'memory_list'/);
  assert.equal(refused.signIns(), 2);
});

test('a function the database lacks says to run update, as over SQL', async () => {
  const lacking = fake(404);
  Object.assign((lacking.api as unknown as { client: object }).client, {
    rpc: () => ({ abortSignal: async () => ({ data: null, error: { code: 'PGRST202', message: 'none' }, status: 404 }) })
  });
  await assert.rejects(lacking.api.call('memory_span', {}), (error) => {
    const at = { host: 'localhost', port: 54322 };
    return /Run `update`/.test(Database.getProblem(error, at) ?? '');
  });
});

test('a login that lacks a grant is not tried again', async () => {
  const member = fake(403);
  await assert.rejects(member.api.call('memory_list', {}), /refused/);
  assert.equal(member.signIns(), 1);
});

test('a topic Realtime closes is joined again, a stopped access joins nothing', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  mock.method(console, 'error', () => undefined);
  const told: ((status: string) => void)[] = [];
  let joins = 0;
  const { api } = fake();
  const client = (api as unknown as { client: Record<string, unknown> }).client;
  Object.assign(client, {
    channel: () => ({
      on() {
        return this;
      },
      subscribe: (callback: (status: string) => void) => {
        told.push(callback);
      }
    }),
    realtime: { setAuth: async () => undefined },
    removeAllChannels: async () => undefined,
    removeChannel: async () => 'ok'
  });
  Object.assign(client.auth as object, { stopAutoRefresh: async () => undefined });
  const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  const listening = api.listen('event', () => undefined, () => {
    joins += 1;
  });
  await turn();
  told[0]?.('SUBSCRIBED');
  await listening;
  told[0]?.('CLOSED');
  await turn();
  mock.timers.tick(5000);
  await turn();
  told[1]?.('CHANNEL_ERROR');
  await turn();
  mock.timers.tick(5000);
  await turn();
  told[2]?.('SUBSCRIBED');
  assert.equal(joins, 2, 'joined again after a refused try');
  await turn();
  await api.stop();
  told[2]?.('CLOSED');
  await turn();
  mock.timers.tick(5000);
  await turn();
  assert.equal(told.length, 3);
  mock.timers.reset();
  mock.restoreAll();
});

test('a sign-in to an address that never answers fails within the time of a call', async (context) => {
  const silent = createServer(() => undefined);
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  context.after(() => {
    silent.closeAllConnections();
    silent.close();
  });
  const { port } = silent.address() as AddressInfo;
  const api = new Api({ email: 'a@example.test', key: 'k', password: 'p', url: `http://127.0.0.1:${port}` }, 'slack', 500);
  const started = Date.now();
  await assert.rejects(api.call('memory_list', {}), /refused the sign-in/);
  assert.ok(Date.now() - started < 5000);
  await api.stop();
});
