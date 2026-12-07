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
  test('says nothing was sent only when no connection was made', () => {
    assert.match(Failure.getUnanswered('chat.postMessage', failed('ENOTFOUND'), true), /could not be reached.*\(ENOTFOUND\)\. Nothing was sent\./);
    assert.match(Failure.getUnanswered('chat.postMessage', failed('ECONNRESET'), true), /may have gone through, read before/);
    assert.match(Failure.getUnanswered('chat.postMessage', Object.assign(new Error('aborted'), { name: 'TimeoutError' }), true), /\(timeout\)\. It may have gone through/);
    assert.doesNotMatch(Failure.getUnanswered('conversations.history', failed('ECONNRESET'), false), /gone through|sent/);
  });

  test('warns that a write may have gone through when Slack failed on its side', () => {
    assert.match(Failure.getAnswered('chat.postMessage', 'internal_error', true) ?? '', /failed on its side.*may have gone through/);
    assert.match(Failure.getStatus('chat.postMessage', 503, true), /HTTP 503\. It may have gone through/);
    assert.equal(Failure.getStatus('chat.postMessage', 404, true), "Slack 'chat.postMessage' answered HTTP 404.");
  });

  test('explains a refused token, names the scope, and leaves other codes', () => {
    assert.match(Failure.getAnswered('chat.postMessage', 'missing_scope', true, 'chat:write') ?? '', /the scope is `chat:write`/);
    assert.match(Failure.getAnswered('auth.test', 'invalid_auth', false) ?? '', /did not accept the bot token.*invalid_auth/);
    assert.equal(Failure.getAnswered('chat.postMessage', 'is_archived', true), undefined);
  });
});
