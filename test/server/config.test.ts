/**
 * Checks where the settings file is found and that a bad schema name is refused
 *
 * Every test runs with `HOME` set to a new folder, so the settings file of the
 * computer is never read.
 *
 * @module test/server/config
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Config } from '../../dist/server/config.js';

const realHome = process.env.HOME;
let home = '';

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mcp-slack-config-'));
  process.env.HOME = home;
});

afterEach(() => {
  process.env.HOME = realHome;
  rmSync(home, { force: true, recursive: true });
});

test('with no path and no default file, the defaults apply', () => {
  assert.equal(Config.load().getDatabase().schema, 'slack');
  assert.equal(Config.load('  ').getDatabase().schema, 'slack');
});

test('with no path, the default file under ~/.claude/slack is read', () => {
  mkdirSync(join(home, '.claude', 'slack'), { recursive: true });
  const file = join(home, '.claude', 'slack', 'config.json');
  writeFileSync(file, JSON.stringify({ database: { schema: 'from_default' } }));
  assert.equal(Config.load().getDatabase().schema, 'from_default');
});

test('a path that starts with ~/ is read from the home folder', () => {
  writeFileSync(join(home, 'mine.json'), JSON.stringify({ database: { schema: 'from_tilde' } }));
  assert.equal(Config.load('~/mine.json').getDatabase().schema, 'from_tilde');
  assert.equal(Config.load(` ${join(home, 'mine.json')} `).getDatabase().schema, 'from_tilde');
});

test('a path given that does not exist is refused, even with a default file', () => {
  mkdirSync(join(home, '.claude', 'slack'), { recursive: true });
  writeFileSync(join(home, '.claude', 'slack', 'config.json'), '{}');
  assert.throws(() => Config.load('~/missing.json'), {
    message: `Settings file '${join(home, 'missing.json')}' of SLACK_CONFIG_PATH does not exist`
  });
});

test('a schema name that is not a lowercase name is refused', () => {
  assert.equal(Config.validate({ database: { schema: 'my_schema1' } }).getDatabase().schema, 'my_schema1');
  assert.throws(() => Config.validate({ database: { schema: 'Bad-Name' } }), {
    message: 'Invalid Slack settings: database.schema: a lowercase name with letters, digits and underscores'
  });
});

test('a file that is not JSON is refused without a piece of the file in the message', () => {
  writeFileSync(join(home, 'bad.json'), '{"database": {"password": hunter2secret}}');
  assert.throws(() => Config.load('~/bad.json'), (error: Error) => {
    assert.match(error.message, /is not valid JSON$/);
    assert.doesNotMatch(error.message, /hunter|secret/);
    return true;
  });
});
