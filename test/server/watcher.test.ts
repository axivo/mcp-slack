/**
 * Tests of the watcher of the paths an agent set events on
 *
 * A temporary folder and a short quiet time stand in for a real change, and a
 * made up store records the rings, so nothing needs a database.
 *
 * @module test/server/watcher
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { Watcher } from '../../dist/server/watcher.js';

const agent = '1a2b3c4d-0000-4000-8000-000000000001';
const quiet = 40;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function build(rows: { gap?: number; id: string; path: string }[], gapMs = 0, interval?: number) {
  const chimed: string[] = [];
  const seen: string[][] = [];
  const states: [string, string | undefined][] = [];
  const store = {
    getPushInterval: async () => interval,
    getWatches: async () => rows.map((row) => ({ gap: null, ...row })),
    chimeWatch: async (_agent: string, id: string, names: string[] = []) => (chimed.push(id), seen.push(names), true),
    setWatch: async (_agent: string, id: string, problem?: string) => void states.push([id, problem])
  };
  const options = { debounceMs: quiet, gapMs, settleMs: quiet * 4, syncMs: 60000 };
  return { chimed, seen, states, watcher: new Watcher(store, agent, options) };
}

test('a file that changed rings its event once for a burst, and one that did not change rings nothing', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'watch-'));
  const file = join(folder, 'notes.md');
  await writeFile(file, 'one');
  const { chimed, seen, watcher } = build([{ id: 'file', path: file }]);
  context.after(() => watcher.stop());
  await watcher.sync();
  await wait(quiet * 6);
  await writeFile(file, 'two two');
  await writeFile(file, 'three three three');
  await wait(quiet * 8);
  assert.deepEqual(chimed, ['file'], 'one ring for the burst');
  assert.ok(seen[0]?.every((entry) => /^(change|rename) notes\.md$/.test(entry)), 'a file names itself with the event');
  await chmod(file, 0o600);
  await wait(quiet * 8);
  assert.deepEqual(chimed, ['file'], 'an event that moved neither the size nor the time rings nothing');
  watcher.stop();
  await rm(folder, { force: true, recursive: true });
});

test('another file in the folder rings nothing, a new file in a watched folder rings', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'watch-'));
  const file = join(folder, 'notes.md');
  const sub = join(folder, 'sub');
  await writeFile(file, 'one');
  await mkdir(sub);
  await wait(quiet * 12);
  const { chimed, seen, watcher } = build([{ id: 'file', path: file }, { id: 'folder', path: sub }]);
  context.after(() => watcher.stop());
  await watcher.sync();
  await wait(quiet * 6);
  await writeFile(join(folder, 'other.md'), 'x');
  await wait(quiet * 8);
  assert.deepEqual(chimed, [], 'a file that is not the one watched rings nothing');
  await writeFile(join(sub, 'new.md'), 'x');
  await wait(quiet * 8);
  assert.deepEqual(chimed, ['folder']);
  assert.ok(seen[0]?.some((entry) => /^(change|rename) new\.md$/.test(entry)), 'a folder gives the event and the name');
  watcher.stop();
  await rm(folder, { force: true, recursive: true });
});

test('an event taken off the calendar is no longer watched, and a path with no folder is said once', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'watch-'));
  const file = join(folder, 'notes.md');
  await writeFile(file, 'one');
  const rows = [{ id: 'file', path: file }, { id: 'lost', path: join(folder, 'missing', 'deep', 'a.md') }];
  const logged = mock.method(console, 'error', () => undefined);
  const { chimed, states, watcher } = build(rows);
  context.after(() => watcher.stop());
  await watcher.sync();
  await watcher.sync();
  await wait(quiet * 6);
  assert.equal(logged.mock.calls.filter((call) => String(call.arguments[0]).includes('not watched')).length, 1);
  assert.equal(states.filter(([id]) => id === 'lost').length, 1, 'the reason is saved once, not at each read');
  assert.match(states.find(([id]) => id === 'lost')?.[1] ?? '', /cannot be watched/);
  assert.deepEqual(states.find(([id]) => id === 'file'), ['file', undefined], 'a path that works is saved as clear');
  rows.splice(0, rows.length);
  await watcher.sync();
  await writeFile(file, 'changed after it was removed');
  await wait(quiet * 8);
  assert.deepEqual(chimed, []);
  watcher.stop();
  mock.restoreAll();
  await rm(folder, { force: true, recursive: true });
});

test('a ring that fails is said and does not stop the watcher', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'watch-'));
  const file = join(folder, 'notes.md');
  await writeFile(file, 'one');
  const logged = mock.method(console, 'error', () => undefined);
  const watcher = new Watcher({
    getPushInterval: async () => undefined,
    getWatches: async () => [{ gap: null, id: 'file', path: file }],
    chimeWatch: async () => {
      throw new Error('the database is down');
    },
    setWatch: async () => undefined
  }, agent, { debounceMs: quiet, settleMs: quiet * 4 });
  context.after(() => watcher.stop());
  await watcher.sync();
  await wait(quiet * 6);
  await writeFile(file, 'two two');
  await wait(quiet * 8);
  assert.ok(logged.mock.calls.some((call) => String(call.arguments[1]).includes('the database is down')));
  watcher.stop();
  mock.restoreAll();
  await rm(folder, { force: true, recursive: true });
});

test('a ring that failed is tried again, so the change is told once the database is back', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'watch-'));
  const file = join(folder, 'notes.md');
  await writeFile(file, 'one');
  mock.method(console, 'error', () => undefined);
  let tries = 0;
  const told: string[][] = [];
  const watcher = new Watcher({
    getPushInterval: async () => undefined,
    getWatches: async () => [{ gap: null, id: 'file', path: file }],
    chimeWatch: async (_agent: string, _id: string, names?: string[]) => {
      tries += 1;
      if (tries === 1) {
        throw new Error('the database is down');
      }
      told.push(names ?? []);
      return true;
    },
    setWatch: async () => undefined
  }, agent, { debounceMs: quiet, settleMs: quiet * 4 });
  context.after(() => watcher.stop());
  await watcher.sync();
  await wait(quiet * 6);
  await writeFile(file, 'two two');
  await wait(quiet * 12);
  assert.equal(told.length, 1, 'the change is told after the failed try');
  watcher.stop();
  mock.restoreAll();
  await rm(folder, { force: true, recursive: true });
});

test('a change inside the gap of an event waits for its end and rings then, once', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'watch-'));
  const file = join(folder, 'notes.md');
  await writeFile(file, 'one');
  const { chimed, watcher } = build([{ id: 'file', path: file }], quiet * 20);
  context.after(() => watcher.stop());
  context.after(() => rm(folder, { force: true, recursive: true }));
  await watcher.sync();
  await wait(quiet * 6);
  await writeFile(file, 'two two');
  await wait(quiet * 4);
  assert.deepEqual(chimed, ['file'], 'the first change rings at once');
  await writeFile(file, 'three three three');
  await writeFile(file, 'four four four four');
  await wait(quiet * 6);
  assert.deepEqual(chimed, ['file'], 'a change in the gap rings nothing yet');
  await wait(quiet * 20);
  assert.deepEqual(chimed, ['file', 'file'], 'it rings once when the gap ends');
});

test('the gap an event names wins over the default of the watcher', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'watch-'));
  const file = join(folder, 'notes.md');
  await writeFile(file, 'one');
  const { chimed, watcher } = build([{ gap: quiet * 40, id: 'file', path: file }], 0);
  context.after(() => watcher.stop());
  context.after(() => rm(folder, { force: true, recursive: true }));
  await watcher.sync();
  await wait(quiet * 6);
  await writeFile(file, 'two two');
  await wait(quiet * 4);
  await writeFile(file, 'three three three');
  await wait(quiet * 6);
  assert.deepEqual(chimed, ['file'], 'the second change waits for the gap the event named, not the default of 0');
});

test('an event with no gap rings as often as its agent chose for its pushes', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'watch-'));
  const file = join(folder, 'notes.md');
  await writeFile(file, 'one');
  const { chimed, watcher } = build([{ id: 'file', path: file }], 0, quiet * 40);
  context.after(() => watcher.stop());
  context.after(() => rm(folder, { force: true, recursive: true }));
  await watcher.sync();
  await wait(quiet * 6);
  await writeFile(file, 'two two');
  await wait(quiet * 4);
  await writeFile(file, 'three three three');
  await wait(quiet * 6);
  assert.deepEqual(chimed, ['file'], 'the interval of the agent holds the second change back, the default is 0 here');
});

test('no event rings oftener than the interval of the server, whatever gap it names', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'watch-'));
  const file = join(folder, 'notes.md');
  await writeFile(file, 'one');
  const { chimed, watcher } = build([{ gap: 10000, id: 'file', path: file }], quiet * 40);
  context.after(() => watcher.stop());
  context.after(() => rm(folder, { force: true, recursive: true }));
  await watcher.sync();
  await wait(quiet * 6);
  await writeFile(file, 'two two');
  await wait(quiet * 4);
  await writeFile(file, 'three three three');
  await wait(quiet * 6);
  assert.deepEqual(chimed, ['file'], 'the gap of 10 seconds is raised to the interval of the server');
});
