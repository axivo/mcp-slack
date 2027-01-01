/**
 * Tests for lib/session
 *
 * @module test/lib/session
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Session } from '../../dist/lib/session.js';

test('a session shows its kind and state, and a background job with no process is stopped', () => {
  const home = mkdtempSync(join(tmpdir(), 'session-'));
  const sessions = join(home, '.claude', 'sessions');
  const jobs = join(home, '.claude', 'jobs');
  mkdirSync(sessions, { recursive: true });
  mkdirSync(join(jobs, 'bbbbbbbb'), { recursive: true });
  mkdirSync(join(jobs, 'cccccccc'), { recursive: true });
  mkdirSync(join(jobs, 'dddddddd'), { recursive: true });
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)']);
  writeFileSync(
    join(sessions, `${process.pid}.json`),
    JSON.stringify({ kind: 'interactive', sessionId: 'aaaaaaaa-0000-4000-8000-000000000000', status: 'busy' })
  );
  writeFileSync(
    join(sessions, `${child.pid}.json`),
    JSON.stringify({ kind: 'bg', sessionId: 'bbbbbbbb-0000-4000-8000-000000000000', status: 'idle' })
  );
  writeFileSync(
    join(sessions, '999999999.json'),
    JSON.stringify({ sessionId: 'eeeeeeee-0000-4000-8000-000000000000' })
  );
  writeFileSync(join(jobs, 'bbbbbbbb', 'state.json'), JSON.stringify({ state: 'working', template: 'bg' }));
  writeFileSync(join(jobs, 'cccccccc', 'state.json'), JSON.stringify({ state: 'done', template: 'bg' }));
  writeFileSync(join(jobs, 'dddddddd', 'state.json'), JSON.stringify({ state: 'working', template: 'other' }));
  const before = process.env.HOME;
  process.env.HOME = home;
  try {
    assert.deepEqual(Session.getStates(), [
      { id: 'aaaaaaaa', kind: 'interactive', state: 'busy' },
      { id: 'bbbbbbbb', kind: 'bg', state: 'working' },
      { id: 'cccccccc', kind: 'bg', state: 'stopped' }
    ]);
  } finally {
    child.kill();
    process.env.HOME = before;
    rmSync(home, { force: true, recursive: true });
  }
});

test('a state that is not a word is unknown, and no folder gives no sessions', () => {
  const home = mkdtempSync(join(tmpdir(), 'session-'));
  const sessions = join(home, '.claude', 'sessions');
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, `${process.pid}.json`),
    JSON.stringify({ sessionId: 'aaaaaaaa-0000-4000-8000-000000000000', status: 'Not A Word!' })
  );
  const before = process.env.HOME;
  process.env.HOME = home;
  try {
    assert.deepEqual(Session.getStates(), [{ id: 'aaaaaaaa', kind: 'unknown', state: 'unknown' }]);
    rmSync(join(home, '.claude'), { force: true, recursive: true });
    assert.deepEqual(Session.getStates(), []);
  } finally {
    process.env.HOME = before;
    rmSync(home, { force: true, recursive: true });
  }
});

test('a file or a folder that cannot be read fails the call, and is not an empty list', () => {
  const home = mkdtempSync(join(tmpdir(), 'session-'));
  const sessions = join(home, '.claude', 'sessions');
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, `${process.pid}.json`), '{ half');
  const before = process.env.HOME;
  process.env.HOME = home;
  try {
    assert.throws(() => Session.getStates());
    rmSync(sessions, { force: true, recursive: true });
    writeFileSync(sessions, 'not a folder');
    assert.throws(() => Session.getStates());
  } finally {
    process.env.HOME = before;
    rmSync(home, { force: true, recursive: true });
  }
});

test('a kind is kept as Claude Code wrote it, and only bg is a background session', () => {
  assert.equal(Session.isBackground('bg'), true);
  assert.equal(Session.isBackground('interactive'), false);
  assert.equal(Session.isBackground('anything new'), false);
  assert.equal(Session.isBackground(undefined), false);
});

test('the list shows background for bg, and any other kind as it is', () => {
  assert.equal(Session.getName('bg'), 'background');
  assert.equal(Session.getName('interactive'), 'interactive');
  assert.equal(Session.getName('unknown'), 'unknown');
});
