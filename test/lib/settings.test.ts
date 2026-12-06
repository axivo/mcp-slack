import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Settings } from '../../dist/lib/settings.js';

test('the environment wins over the database and over a kept value', () => {
  const row = Settings.resolve('SLACK_BOT_TOKEN', 'xoxb-env', { value: 'xoxb-db' }, 'xoxb-kept');
  assert.deepEqual(row, { source: 'environment', value: 'xoxb-env' });
});

test('a database value is used when the environment has none', () => {
  assert.deepEqual(Settings.resolve('SLACK_BOT_TOKEN', undefined, { value: 'xoxb-db' }), { source: 'database', value: 'xoxb-db' });
  assert.deepEqual(Settings.resolve('SLACK_CHANNEL_IDS', '', { value: 'C1,C2' }), { source: 'database', value: 'C1,C2' });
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

test('only the two tokens are secrets, and the list holds the shared names', () => {
  assert.deepEqual(Settings.getNames().filter((name) => Settings.isSecret(name)), ['SLACK_APP_TOKEN', 'SLACK_BOT_TOKEN']);
  assert.equal(Settings.getNames().includes('SLACK_FILES_DIR'), false);
  assert.equal(Settings.isSecret('constructor'), false);
});
