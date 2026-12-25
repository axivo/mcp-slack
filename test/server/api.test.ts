/**
 * @fileoverview Tests how the Data API access signs in, with a fake client in
 * place of Supabase.
 *
 * @module test/server/api
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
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

test('a login that lacks a grant is not tried again', async () => {
  const member = fake(403);
  await assert.rejects(member.api.call('memory_list', {}), /refused/);
  assert.equal(member.signIns(), 1);
});
