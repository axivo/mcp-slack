/**
 * Tests of what a failed call to Slack says
 *
 * @module test/failure
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Failure } from '../../dist/lib/failure.js';

const failed = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });

describe('Failure', () => {
  test('reads the code of an error, and nothing from a value without one', () => {
    assert.equal(Failure.getCode(Object.assign(new Error('x'), { code: 'rate_limited' })), 'rate_limited');
    assert.equal(Failure.getCode(new Error('x')), undefined);
    assert.equal(Failure.getCode(null), undefined);
  });

  test('reads the message of an error, and any other thrown value as text', () => {
    assert.equal(Failure.getReason(new Error('gone')), 'gone');
    assert.equal(Failure.getReason('plain'), 'plain');
    assert.equal(Failure.getReason(new SyntaxError('.."password": hunter2.. is not valid JSON')), 'the text is not valid JSON');
    assert.equal(Failure.getReason(new SyntaxError('Invalid regular expression')), 'Invalid regular expression');
    assert.equal(Failure.getReason(undefined), 'undefined');
  });

  test('says nothing was sent only when no connection was made', () => {
    assert.match(
      Failure.getUnanswered('chat.postMessage', failed('ENOTFOUND'), true),
      /could not be reached.*\(ENOTFOUND\)\. Nothing was sent\./
    );
    assert.match(
      Failure.getUnanswered('chat.postMessage', failed('ECONNRESET'), true),
      /may have gone through, read before/
    );
    assert.match(
      Failure.getUnanswered('chat.postMessage', Object.assign(new Error('aborted'), { name: 'TimeoutError' }), true),
      /\(timeout\)\. It may have gone through/
    );
    assert.doesNotMatch(
      Failure.getUnanswered('conversations.history', failed('ECONNRESET'), false),
      /gone through|sent/
    );
  });

  test('warns that a write may have gone through when Slack failed on its side', () => {
    assert.match(
      Failure.getAnswered('chat.postMessage', 'internal_error', true) ?? '',
      /failed on its side.*may have gone through/
    );
    assert.match(Failure.getStatus('chat.postMessage', 503, true), /HTTP 503\. It may have gone through/);
    assert.equal(Failure.getStatus('chat.postMessage', 404, true), "Slack 'chat.postMessage' answered HTTP 404.");
  });

  test('warns that a write may have gone through when its answer cannot be read', () => {
    assert.match(Failure.getUnreadable('chat.postMessage', true), /could not be read\. It may have gone through/);
    assert.doesNotMatch(Failure.getUnreadable('conversations.history', false), /gone through/);
  });

  test('explains a refused token, names the scope, and leaves other codes', () => {
    assert.match(
      Failure.getAnswered('chat.postMessage', 'missing_scope', true, 'chat:write') ?? '',
      /the scope is `chat:write`/
    );
    assert.match(
      Failure.getAnswered('auth.test', 'invalid_auth', false) ?? '',
      /did not accept the bot token.*invalid_auth/
    );
    assert.equal(Failure.getAnswered('chat.postMessage', 'is_archived', true), undefined);
  });

  test('says what the status page says, on one line, and nothing when it is not a status', () => {
    const time = () => '11:40';
    assert.equal(
      Failure.getIncident({ status: 'ok', active_incidents: [] }, time),
      ' The status page of Slack shows no incident.'
    );
    assert.equal(
      Failure.getIncident(
        { status: 'active', active_incidents: [{ date_created: 'x', title: 'Trouble\nsending  messages' }] },
        time
      ),
      ' Slack reports an incident since 11:40: Trouble sending messages.'
    );
    assert.equal(Failure.getIncident('<html>', time), '');
    assert.equal(Failure.isOutage('http', 503), true);
    assert.equal(Failure.isOutage('http', 404), false);
    assert.equal(Failure.isOutage('channel_not_found'), false);
  });

  // On purpose since f70c961: a thrown value that is not an Error, a plain
  // object with an EPIPE code included, is a crash, so the handlers of
  // index.ts log "Fatal error" and exit 1. Before, a string or null made the
  // handler throw and exit 7 with no line, and the plain object exited 0.
  test('a closed pipe is only an Error with the code or the message, any other value is a crash', () => {
    assert.equal(Failure.isPipeClosed(Object.assign(new Error('write failed'), { code: 'EPIPE' })), true);
    assert.equal(Failure.isPipeClosed(new Error('write EPIPE')), true);
    assert.equal(Failure.isPipeClosed(new Error('socket hang up')), false);
    assert.equal(Failure.isPipeClosed('EPIPE'), false);
    assert.equal(Failure.isPipeClosed(undefined), false);
    assert.equal(Failure.isPipeClosed(null), false);
    assert.equal(Failure.isPipeClosed({ code: 'EPIPE' }), false);
  });
});
