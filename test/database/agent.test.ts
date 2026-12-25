/**
 * @fileoverview Runs the functions of agents, whispers and mutes on a real
 * database, over SQL and over the Data API. It is skipped unless the
 * environment names a database, see `harness.ts`.
 *
 * @module test/database/agent
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openWorkspace, skip } from './harness.ts';

test('agent_save, agent_watch, agent_state, agent_list, agent_of, agent_leave, agent_session, agent_task, ' +
  'agent_interval, agent_role and agent_newcomer keep one row either way', { skip }, async (context) => {
  const { direct, member, outsider } = await openWorkspace(context);
  for (const client of [direct, member]) {
    const id = randomUUID();
    const short = id.slice(0, 8);
    const row = { hostname: 'host', id, machineId: randomUUID(), owner: 'me', product: 'code' as const };
    await client.setAgent(row);
    await client.setAgent({ ...row, id: randomUUID(), parent: id, role: 'Developer' });
    await client.setAgentState(id, { interval: 60000, status: 'author', until: '2031-01-05T09:00:00Z', whisper: false });
    await client.setAgentState(id, { statusQuo: 'review' });
    const state = await client.getAgentState(id);
    assert.deepEqual(state, await direct.getAgentState(id));
    assert.deepEqual([state?.status, state?.statusQuo, state?.interval, state?.whisper, state?.until],
      ['author', 'review', 60000, false, '2031-01-05T09:00:00.000Z']);
    await client.setAgentState(id, { status: null, until: null });
    assert.equal((await client.getAgentState(id))?.status, undefined);
    await client.setAgentState(id, { left: 'pending' });
    await client.setAgentLeave(id);
    assert.equal((await client.getAgentState(id))?.left, 'said');
    await client.setAgentSession(id, 'session', 'working');
    await client.setAgentTask(id, 15);
    const listed = (await client.getAgents()).find((agent) => agent.id === id);
    assert.deepEqual([listed?.session, listed?.state, listed?.taskMinutes], ['session', 'working', 15]);
    assert.equal(await client.getAgentId(short), id);
    assert.equal(await client.getPushInterval(id), 60000);
    assert.equal(await client.getRole(id, (await subagent(client, id))), 'Developer');
    assert.equal(await client.isNewcomer(id), true);
    assert.equal(await client.getAgentState(randomUUID()), undefined);
  }
  assert.deepEqual(await member.getAgents(), await direct.getAgents());
  await assert.rejects(outsider.getAgents(), /permission denied/);

  async function subagent(client: typeof direct, parent: string): Promise<string> {
    const id = randomUUID();
    await client.setAgent({ hostname: 'host', id, machineId: randomUUID(), owner: 'me', parent, product: 'code', role: 'Developer' });
    return id.slice(0, 8);
  }
});

test('whisper_send, whisper_peek, whisper_claim, whisper_release, mute_read and mute_write work either way', { skip }, async (context) => {
  const { direct, member } = await openWorkspace(context);
  for (const client of [direct, member]) {
    const from = randomUUID();
    const to = randomUUID();
    await client.setAgent({ hostname: 'host', id: to, machineId: randomUUID(), owner: 'me', product: 'desktop' });
    const sent = await client.setWhisper(from, to.slice(0, 8), 'hello');
    assert.deepEqual([sent.held, sent.nudge], [true, true]);
    await assert.rejects(client.setWhisper(from, 'ffffffff', 'hello'), /No agent with the id/);
    assert.equal((await client.peekWhispers(to, 10)).length, 1);
    const [whisper] = await client.claimWhispers(to, 10);
    assert.deepEqual([whisper?.body, whisper?.from], ['hello', from.slice(0, 8)]);
    assert.deepEqual(await client.claimWhispers(to, 10), []);
    await client.releaseWhispers([whisper?.id ?? '']);
    assert.equal((await client.claimWhispers(to, 10)).length, 1);
    await assert.rejects(client.setMute(randomUUID(), '<@U1>', Date.now() + 60000), /not saved yet/);
    await Promise.all([client.setMute(to, '<@U1>', Date.now() + 60000), client.setMute(to, '<@U2>', Date.now() + 60000)]);
    assert.deepEqual((await client.getMutes(to)).map((mute) => mute.author), ['<@U1>', '<@U2>']);
    assert.equal(await client.deleteMute(to, '<@U1>'), true);
    assert.equal(await client.deleteMute(to, '<@U1>'), false);
  }
});
