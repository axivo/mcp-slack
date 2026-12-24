/**
 * Tests of the settings the workspace shares: where a value comes from, what an
 * import writes and which forms are refused
 *
 * @module test/settings
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Settings } from '../../dist/lib/settings.js';

test('a token of the database wins over one of the environment', () => {
  assert.deepEqual(
    Settings.resolve('SLACK_BOT_TOKEN', 'xoxb-old', { value: 'xoxb-db' }),
    { source: 'database', value: 'xoxb-db' }
  );
  assert.deepEqual(
    Settings.resolve('SLACK_BOT_TOKEN', 'xoxb-env', { value: null }),
    { source: 'environment', value: 'xoxb-env' }
  );
  assert.equal(Settings.resolve('SLACK_BOT_TOKEN', 'xoxb-env', { failed: '57014' }, 'xoxb-kept').value, 'xoxb-kept');
  assert.equal(Settings.resolve('SLACK_BOT_TOKEN', 'xoxb-env', { failed: '57014' }).value, 'xoxb-env');
});

test('any other setting of the environment wins over the database', () => {
  assert.deepEqual(
    Settings.resolve('SLACK_CHANNEL_IDS', 'C9', { value: 'C1' }),
    { source: 'environment', value: 'C9' }
  );
});

test('a database value is used when the environment has none', () => {
  assert.deepEqual(
    Settings.resolve('SLACK_BOT_TOKEN', undefined, { value: 'xoxb-db' }),
    { source: 'database', value: 'xoxb-db' }
  );
  assert.deepEqual(
    Settings.resolve('SLACK_CHANNEL_IDS', '', { value: 'C1,C2' }),
    { source: 'database', value: 'C1,C2' }
  );
});

test('a setting that is not set gives nothing and no warning, even with a kept value', () => {
  assert.deepEqual(Settings.resolve('SLACK_APP_TOKEN', undefined, { value: null }, 'xapp-kept'), {});
  assert.deepEqual(Settings.resolve('SLACK_APP_TOKEN'), {});
});

test('a failed read uses the value that last worked and says so', () => {
  const row = Settings.resolve('SLACK_APP_TOKEN', undefined, { failed: '57014' }, 'xapp-kept');
  assert.equal(row.value, 'xapp-kept');
  assert.equal(row.source, 'kept');
  assert.match(row.warning ?? '', /57014.*last worked/);
  assert.doesNotMatch(row.warning ?? '', /xapp-/);
});

test('a failed read with nothing kept gives only the warning', () => {
  const row = Settings.resolve('SLACK_BOT_TOKEN', undefined, { failed: 'no connection' });
  assert.equal(row.value, undefined);
  assert.match(row.warning ?? '', /could not be read/);
});

test('a database value that is not a token is refused and never printed', () => {
  const row = Settings.resolve('SLACK_BOT_TOKEN', undefined, { value: 'xapp-wrong-kind-secret' });
  assert.equal(row.value, undefined);
  assert.match(row.warning ?? '', /not a token for SLACK_BOT_TOKEN/);
  assert.doesNotMatch(row.warning ?? '', /wrong-kind-secret/);
  assert.equal(Settings.resolve('SLACK_BOT_TOKEN', undefined, { value: 'junk' }, 'xoxb-kept').value, 'xoxb-kept');
});

test('the tokens and the embedding key are secrets, and the list holds the shared names', () => {
  assert.deepEqual(
    Settings.getNames().filter((name) => Settings.isSecret(name)),
    ['SLACK_APP_TOKEN', 'SLACK_BOT_TOKEN', 'SLACK_EMBED_KEY']
  );
  assert.equal(Settings.getNames().includes('SLACK_PUSH_NOTIFICATIONS'), true);
  assert.equal(Settings.getNames().includes('SLACK_CONFIG_PATH'), false);
  assert.equal(Settings.getNames().includes('SLACK_FILES_DIR'), false);
  assert.equal(Settings.getNames().includes('SLACK_DB_OPTIONS'), false);
  assert.equal(Settings.isSecret('constructor'), false);
});

test('an import writes a token only when the database has none, and never prints one', () => {
  assert.deepEqual(
    Settings.getImport('SLACK_BOT_TOKEN', 'xoxb-new', { value: null }),
    { line: 'SLACK_BOT_TOKEN: saved', write: true }
  );
  const kept = Settings.getImport('SLACK_BOT_TOKEN', 'xoxb-new', { value: 'xoxb-old' });
  assert.equal(kept.write, false);
  assert.doesNotMatch(kept.line, /xox/);
});

test('an import keeps any other setting that differs and says both values', () => {
  const kept = Settings.getImport('SLACK_NOTIFY_FROM', 'U2', { value: 'U1' });
  assert.deepEqual(kept, { line: 'SLACK_NOTIFY_FROM: kept, the database has U1 and yours is U2', write: false });
  assert.equal(Settings.getImport('SLACK_NOTIFY_FROM', 'U2', { value: null }).write, true);
  assert.equal(Settings.getImport('SLACK_TEAM_ID', 'T1', { value: 'T1' }).write, false);
  assert.equal(Settings.getImport('SLACK_TEAM_ID', 'T1', { failed: 'no connection' }).write, false);
});

test('Slack is unset without a bot token or a team id, and the message names what is missing', () => {
  assert.equal(Settings.getUnset({ SLACK_BOT_TOKEN: { value: 'xoxb-1' }, SLACK_TEAM_ID: { value: 'T1' } }), undefined);
  const message = Settings.getUnset({ SLACK_BOT_TOKEN: { value: 'xoxb-1' }, SLACK_TEAM_ID: {} }) ?? '';
  assert.match(message, /no SLACK_TEAM_ID\..*administrator.*restart.*Nothing you did caused this/);
  assert.doesNotMatch(message, /xoxb|could not be read/);
  const unread = Settings.getUnset({ SLACK_BOT_TOKEN: { warning: 'x' }, SLACK_TEAM_ID: {} }) ?? '';
  assert.match(unread, /could not be read.*next call asks again/);
  assert.doesNotMatch(unread, /administrator/);
});

test('only a refusal of the token is worth reading it again', () => {
  assert.equal(Settings.isRefused('invalid_auth'), true);
  assert.equal(Settings.isRefused('token_revoked'), true);
  assert.equal(Settings.isRefused('missing_scope'), false);
  assert.equal(Settings.isRefused('channel_not_found'), false);
});

test('a folder written with ~/ is in the home of whoever runs the server, any other is as written', () => {
  assert.equal(Settings.getFolder('~/slack-files'), join(homedir(), 'slack-files'));
  assert.equal(Settings.getFolder(' /mnt/slack '), '/mnt/slack');
  assert.equal(Settings.getFolder('~other/x'), '~other/x');
  assert.equal(Settings.getFolder('  '), undefined);
});

test('a value with a set form is checked, and a wrong one is neither saved nor used from the database', () => {
  for (const wrong of ['TRUE', '1', 'yes']) {
    assert.match(
      Settings.getImport('SLACK_PUSH_NOTIFICATIONS', wrong, { value: null }).line,
      /not saved.*`true` or `false`/
    );
  }
  for (const wrong of ['0', '-5', '1.5', 'x']) {
    assert.equal(Settings.getImport('SLACK_PUSH_NOTIFICATIONS_INTERVAL', wrong, { value: null }).write, false);
  }
  assert.equal(Settings.getImport('SLACK_PUSH_NOTIFICATIONS_INTERVAL', '60000', { value: null }).write, true);
  const row = Settings.resolve('SLACK_PUSH_NOTIFICATIONS', undefined, { value: 'TRUE' });
  assert.equal(row.value, undefined);
  assert.match(row.warning ?? '', /ignored/);
  assert.match(Settings.resolve('SLACK_PUSH_NOTIFICATIONS', 'TRUE').warning ?? '', /not understood/);
});

test('an expired or missing token is also worth reading again', () => {
  assert.equal(Settings.isRefused('token_expired'), true);
  assert.equal(Settings.isRefused('not_authed'), true);
});

test('a wrong number in the environment is dropped with a warning, so the default is used', () => {
  for (const [name, value] of [
    ['SLACK_POOL_STATEMENT_TIMEOUT', 'abc'],
    ['SLACK_POOL_STATEMENT_TIMEOUT', '0'],
    ['SLACK_POST_NUDGE', 'abc'],
    ['SLACK_POST_NUDGE', '0'],
    ['SLACK_PUSH_NOTIFICATIONS_INTERVAL', '-5'],
    ['SLACK_PUSH_NOTIFICATIONS_INTERVAL', 'Infinity']
  ]) {
    const row = Settings.resolve(name, value);
    assert.equal(row.value, undefined, `${name} ${value}`);
    assert.match(row.warning ?? '', /not understood/);
  }
  assert.deepEqual(Settings.resolve('SLACK_POST_NUDGE', '300'), { source: 'environment', value: '300' });
});

test('a time past the largest delay a timer and Postgres take is refused, the largest itself is taken', () => {
  for (const name of ['SLACK_POOL_STATEMENT_TIMEOUT', 'SLACK_PUSH_NOTIFICATIONS_INTERVAL']) {
    assert.match(Settings.getInvalid(name, '3000000000') ?? '', /from 1 to 2147483647/);
    assert.equal(Settings.getInvalid(name, '2147483647'), undefined);
    assert.equal(Settings.resolve(name, undefined, { value: '99999999999' }).value, undefined);
  }
});

test('a token without its prefix is not saved by an import, one with it is', () => {
  assert.match(Settings.getInvalid('SLACK_BOT_TOKEN', 'xoxp-x') ?? '', /start with `xoxb-`/);
  assert.match(Settings.getInvalid('SLACK_APP_TOKEN', 'xoxb-x') ?? '', /start with `xapp-`/);
  assert.equal(Settings.getInvalid('SLACK_BOT_TOKEN', 'xoxb-x'), undefined);
  assert.equal(Settings.getInvalid('SLACK_EMBED_KEY', 'anything'), undefined);
  assert.equal(Settings.getImport('SLACK_BOT_TOKEN', 'xoxp-x', { value: null }).write, false);
});

test('an environment value that is not understood leaves the database value to be used, with the warning', () => {
  const row = Settings.resolve('SLACK_POOL_STATEMENT_TIMEOUT', 'soon', { value: '5000' });
  assert.equal(row.value, '5000');
  assert.equal(row.source, 'database');
  assert.match(row.warning ?? '', /not understood.*the value of the database is used/);
});
