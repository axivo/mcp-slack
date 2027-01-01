/**
 * @fileoverview Stands in for the Slack API of a server a test starts, so the
 * server runs whole and no workspace is touched. Load it with `--import`. Every
 * request to another host goes out as it was.
 *
 * @module test/database/slack-stub
 * @author AXIVO
 * @license BSD-3-Clause
 */

const real = globalThis.fetch;
let posts = 0;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== 'slack.com') {
    return real(input, init);
  }
  const method = url.pathname.split('/').pop();
  const answers = {
    'apps.connections.open': { error: 'invalid_auth', ok: false },
    'auth.test': { bot_id: 'B0TEST', ok: true, team: 'test', team_id: 'TTEST0001', user: 'claude', user_id: 'U0TEST' },
    'chat.postMessage': { channel: 'C0TEST', ok: true, ts: `${1800000000 + ++posts}.000100` }
  };
  const answer = answers[method] ?? { messages: [], ok: true };
  return new Response(JSON.stringify(answer), {
    headers: { 'content-type': 'application/json', 'x-oauth-scopes': 'chat:write,chat:write.customize' }
  });
};
