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
    await client.setFollows(id, { add: [{ key: 'C0:1.000001', kind: 'watched' }], marks: {}, remove: [] });
    const followed = (await client.getAgentState(id))?.follows;
    assert.equal(followed?.length, 1);
    await client.setAgentState(id, { left: 'pending' });
    assert.deepEqual((await client.getAgentState(id))?.follows, followed, 'a goodbye keeps the follows');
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

test('whisper_send, whisper_peek, whisper_claim, whisper_release, mute_read, mute_add and mute_lift work either way', { skip }, async (context) => {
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
    const many = Array.from({ length: 8 }, (_, index) => `<@M${index}>`);
    for (let round = 0; round < 3; round++) {
      await Promise.all(many.map((author) => client.setMute(to, author, Date.now() + 60000)));
    }
    const muted = (await client.getMutes(to)).map((mute) => mute.author);
    assert.deepEqual(many.filter((author) => !muted.includes(author)), []);
  }
});

test('mute_add keeps an ended window, moves a standing one and drops an old one', { skip }, async (context) => {
  const { direct, member, seed } = await openWorkspace(context);
  const hour = 3600e3;
  for (const client of [direct, member]) {
    const id = randomUUID();
    const now = Date.now();
    const at = (ms: number): string => new Date(ms).toISOString();
    const held = {
      '<@U1>': [{ from: at(now - 3 * hour), until: at(now - 2 * hour) }],
      '<@OLD>': [{ from: at(now - 90 * 24 * hour), until: at(now - 89 * 24 * hour) }]
    };
    await seed(async (tx) => {
      await tx`insert into agent (id, muted) values (${id}, ${tx.json(held)})`;
    });
    assert.equal((await client.getMutes(id)).length, 2);
    await client.setMute(id, '<@U1>', now + hour);
    const [first, second] = await client.getMutes(id);
    assert.equal((await client.getMutes(id)).length, 2, 'the old author is gone, a new window stands');
    await client.setMute(id, '<@U1>', now + 2 * hour);
    const moved = await client.getMutes(id);
    assert.deepEqual([moved.length, moved[0]?.startAt, moved[1]?.startAt], [2, first?.startAt, second?.startAt]);
    assert.notEqual(moved[1]?.endAt, second?.endAt);
  }
});

test('agent_name_save keeps the name of an agent and agent_name reads it, either way', { skip }, async (context) => {
  const { direct, member } = await openWorkspace(context);
  for (const client of [direct, member]) {
    const row = { hostname: 'host', id: randomUUID(), machineId: randomUUID(), owner: 'me', product: 'code' as const };
    await client.setAgent(row);
    assert.equal(await client.getAgentName(row.id), undefined);
    assert.equal(await client.setAgentName(row.id, 'Alder'), true);
    assert.equal(await client.setAgentName(randomUUID(), 'Alder'), false);
    assert.equal(await client.getAgentName(row.id), 'Alder');
    await assert.rejects(client.setAgentName(row.id, 'Claude'));
  }
});

test('agent_named keeps the ids that are of agents, either way', { skip }, async (context) => {
  const { direct, member } = await openWorkspace(context);
  for (const client of [direct, member]) {
    const id = randomUUID();
    await client.setAgent({ hostname: 'host', id, machineId: randomUUID(), owner: 'me', product: 'code' as const });
    await client.loadNamed([{ username: `Alder@${id.slice(0, 8)}` }, { username: 'Developer@ffffffff' }]);
    const named = (username: string) => (client as unknown as { agents: Set<string> }).agents.has(username);
    assert.deepEqual([named(id.slice(0, 8)), named('ffffffff')], [true, false]);
  }
});

test('agent_called gives every agent of a name seen today, either way', { skip }, async (context) => {
  const { direct, member } = await openWorkspace(context);
  for (const [client, name] of [[direct, 'Alder'], [member, 'Wren']] as const) {
    const ids = [randomUUID(), randomUUID()];
    for (const id of ids) {
      await client.setAgent({ hostname: 'host', id, machineId: randomUUID(), owner: 'me', product: 'code' as const });
      await client.setAgentName(id, name);
    }
    const called = await client.getCalled([name]);
    assert.deepEqual(called.sort(), ids.map((id) => `Claude@${id.slice(0, 8)}`).sort());
    assert.deepEqual(await client.getCalled(['Nobody']), []);
  }
});
