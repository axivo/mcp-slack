/**
 * Tests of the attachment helpers
 *
 * @module test/attachment
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Attachment } from '../../dist/lib/attachment.js';

const host = 'files.slack.com';

describe('Attachment.isHost', () => {
  test('the file host over https passes, with a path, a query and the port of https', () => {
    assert.equal(Attachment.isHost(new URL('https://files.slack.com/files-pri/T1-F2/image.png'), host), true);
    assert.equal(Attachment.isHost(new URL('https://files.slack.com/upload/v1/abc?x=1'), host), true);
    assert.equal(Attachment.isHost(new URL('https://files.slack.com:443/x'), host), true);
  });
  test('the same host on another port does not pass', () => {
    assert.equal(Attachment.isHost(new URL('https://files.slack.com:8443/x'), host), false);
    assert.equal(Attachment.isHost(new URL('https://files.slack.com:80/x'), host), false);
  });
  test('http does not pass, so the token never travels in clear', () => {
    assert.equal(Attachment.isHost(new URL('http://files.slack.com/x'), host), false);
  });
  test('a host that only looks like it does not pass', () => {
    assert.equal(Attachment.isHost(new URL('https://files.slack.com.evil.example/x'), host), false);
    assert.equal(Attachment.isHost(new URL('https://evilfiles.slack.com/x'), host), false);
    assert.equal(Attachment.isHost(new URL('https://slack.com/x'), host), false);
    assert.equal(Attachment.isHost(new URL('https://a.files.slack.com/x'), host), false);
  });
  test('the host in the credentials of a URL does not pass', () => {
    assert.equal(Attachment.isHost(new URL('https://files.slack.com@evil.example/x'), host), false);
    assert.equal(Attachment.isHost(new URL('https://files.slack.com:pw@evil.example/x'), host), false);
  });
  test('a name in capitals is the same host', () => {
    assert.equal(Attachment.isHost(new URL('https://FILES.SLACK.COM/x'), host), true);
  });
});

describe('Attachment.getKind', () => {
  test('a picture the hosts can display is an image', () => {
    for (const type of ['image/gif', 'image/jpeg', 'image/png', 'image/webp']) {
      assert.equal(Attachment.getKind(type), 'image', type);
    }
  });
  test('an image the hosts cannot display, and a lookalike, is a resource', () => {
    for (const type of ['image/svg+xml', 'image/tiff', 'image/png2', 'xmage/png']) {
      assert.equal(Attachment.getKind(type), 'resource', type);
    }
  });
  test('text types and the data types of text are text', () => {
    for (const type of [
      'text/plain',
      'text/html',
      'text/markdown',
      'application/json',
      'application/xml',
      'application/x-yaml',
      'application/csv'
    ]) {
      assert.equal(Attachment.getKind(type), 'text', type);
    }
  });
  test('anything else is a resource, a PDF and an empty type included', () => {
    for (const type of ['application/pdf', 'application/zip', 'application/octet-stream', '']) {
      assert.equal(Attachment.getKind(type), 'resource', JSON.stringify(type));
    }
  });
});
