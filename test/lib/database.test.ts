/**
 * Tests of what a database error says to who called a tool
 *
 * @module test/database
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Database } from '../../dist/lib/database.js';

const at = { host: '127.0.0.1', port: 54322 };
const thrown = (code: string, message: string, name = 'Error') => Object.assign(new Error(message), { code, name });

describe('Database', () => {
  test('says the database is down, and that a write which never connected saved nothing', () => {
    const refused = thrown('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:54322');
    assert.match(Database.getProblem(refused, at, true) ?? '', /not reachable \(ECONNREFUSED\).*Nothing was saved/);
    assert.doesNotMatch(Database.getProblem(refused, at, false) ?? '', /saved/);
  });

  test('does not promise that a write cut off was lost', () => {
    const cut = thrown('CONNECTION_CLOSED', 'write CONNECTION_CLOSED 127.0.0.1:54322');
    assert.match(Database.getProblem(cut, at, true) ?? '', /may not have been saved/);
  });

  test('keeps the words of the database, and names update for a schema behind', () => {
    assert.match(Database.getProblem(thrown('P0001', 'This ask is closed already', 'PostgresError'), at, true) ?? '', /^The database said: This ask is closed already \(P0001\)\.$/);
    assert.match(Database.getProblem(thrown('42P01', 'relation "memory" does not exist', 'PostgresError'), at, false) ?? '', /Run `update`/);
  });

  test('leaves alone an error that is not of the database', () => {
    assert.equal(Database.getProblem(thrown('ECONNREFUSED', 'connect ECONNREFUSED 52.1.2.3:443'), at, true), undefined);
    assert.equal(Database.getProblem(thrown('rate_limited', 'Slack asks to wait'), at, true), undefined);
    assert.equal(Database.getProblem(new TypeError('Pass an `id`'), at, true), undefined);
    assert.equal(Database.getProblem(undefined, at, true), undefined);
  });
});
