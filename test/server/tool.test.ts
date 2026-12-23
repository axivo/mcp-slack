/**
 * Tests of the lines an agent reads, in the first steps and the usage of a tool
 *
 * @module test/tool
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Mcp } from '../../dist/server/mcp.js';
import { McpTool } from '../../dist/server/tool.js';

type Case = { host: 'code' | 'desktop'; push: boolean; session: boolean };
type Config = { _meta?: { usage?: unknown } };
type Parsed = { success: boolean; error?: { issues: { message: string; path: string[] }[] } };
type Shaped = { inputSchema?: { shape?: Record<string, unknown> }; outputSchema?: { shape?: Record<string, unknown> } };
type Structured = {
  structured: (
    this: object,
    output: Record<string, unknown>,
    lines?: boolean
  ) => { content: { text: string }[]; structuredContent: Record<string, unknown> };
};

const desktop = { host: 'desktop', push: false };
const cases: Case[] = [];
const maxChars = 120;
const skipped = new Set(['constructor']);

for (const host of ['code', 'desktop'] as const) {
  for (const push of [false, true]) {
    for (const session of [false, true]) {
      cases.push({ host, push, session });
    }
  }
}

/**
 * Gets the usage lines of every tool for one case, by name of the tool
 *
 * A method that is not a tool, or one that needs an input, is left out.
 */
function getUsage(item: Case): Map<string, string[]> {
  const tool = new McpTool(item.host, item.push, item.session) as unknown as Record<string, () => Config>;
  const lines = new Map<string, string[]>();
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(tool))) {
    if (skipped.has(name) || /^(get|set)(For|FirstSteps|Instructions|UnlessPush|Uuid)/.test(name)) {
      continue;
    }
    try {
      const usage = tool[name]?.()._meta?.usage;
      if (Array.isArray(usage)) {
        lines.set(name, usage as string[]);
      }
    } catch {
      continue;
    }
  }
  return lines;
}

test('no first step passes 120 characters, for an agent and for a subagent', () => {
  for (const item of cases) {
    const tool = new McpTool(item.host, item.push, item.session);
    for (const line of [...tool.getFirstSteps(), ...tool.getFirstSteps(true)]) {
      assert.ok(line.length <= maxChars, `${line.length} characters: ${line}`);
    }
  }
});

test('no usage line passes 120 characters, in any host, push and session case', () => {
  for (const item of cases) {
    assert.ok(getUsage(item).size > 20, 'the usage of the tools was not read');
    for (const [name, usage] of getUsage(item)) {
      for (const line of usage) {
        assert.ok(line.length <= maxChars, `${name}, ${line.length} characters: ${line}`);
      }
    }
  }
});

test('the usage lines of each tool are in the order sort() gives', () => {
  for (const item of cases) {
    for (const [name, usage] of getUsage(item)) {
      assert.deepEqual(usage, [...usage].sort(), `${name} is out of order`);
    }
  }
});

test('no usage line starts with a backtick', () => {
  for (const item of cases) {
    for (const [name, usage] of getUsage(item)) {
      for (const line of usage) {
        assert.ok(!line.startsWith('`'), `${name}: ${line}`);
      }
    }
  }
});

test('the keys of every output schema are sorted by code point', () => {
  for (const item of cases) {
    const tool = new McpTool(item.host, item.push, item.session) as unknown as Record<string, () => Shaped>;
    for (const name of getUsage(item).keys()) {
      const keys = Object.keys(tool[name]().outputSchema?.shape ?? {});
      assert.deepEqual(keys, [...keys].sort(), `output keys of ${name}`);
    }
  }
});

test('a result leaves out habits for a Claude Code agent with push, and keeps it for any other', () => {
  const structured = (Mcp.prototype as unknown as Structured).structured;
  const keys = (host: string, push: boolean) =>
    Object.keys(structured.call({ host, push }, { habits: 'h', channel: 'C1' }).structuredContent);
  assert.deepEqual(keys('code', true), ['channel']);
  assert.deepEqual(keys('code', false), ['channel', 'habits']);
  assert.deepEqual(keys('desktop', false), ['channel', 'habits']);
  assert.deepEqual(keys('desktop', true), ['channel', 'habits']);
});

test('a result comes out with its keys sorted, the added ones included', () => {
  const structured = (Mcp.prototype as unknown as Structured).structured;
  const result = structured.call(desktop, {
    habits: 'h',
    names: {},
    channel: 'C1',
    messages: [{ ts: '1', text: 'x' }],
    context: 1
  });
  assert.deepEqual(Object.keys(result.structuredContent), ['channel', 'context', 'habits', 'messages', 'names']);
  assert.equal(result.content[0].text, JSON.stringify(result.structuredContent));
  assert.match(result.content[0].text, /"messages":\[\{"ts":"1","text":"x"\}\]/, 'a row inside keeps its order');
});

test('the keys of every input schema are sorted by code point', () => {
  for (const item of cases) {
    const tool = new McpTool(item.host, item.push, item.session) as unknown as Record<string, () => Shaped>;
    for (const name of getUsage(item).keys()) {
      const keys = Object.keys(tool[name]().inputSchema?.shape ?? {});
      assert.deepEqual(keys, [...keys].sort(), `input keys of ${name}`);
    }
  }
});

test('a result written in lines is the same JSON, a line for each item of a list', () => {
  const structured = (Mcp.prototype as unknown as Structured).structured;
  const result = structured.call(desktop, { b: [{ x: 1 }, { x: 2 }], a: { c: 2 }, gone: undefined }, true);
  assert.deepEqual(JSON.parse(result.content[0].text), { a: { c: 2 }, b: [{ x: 1 }, { x: 2 }] });
  assert.equal(result.content[0].text.split('\n').length, 7);
});

test('a session UUID is required in Claude Desktop only, with the words of the reminder', () => {
  type Schema = { inputSchema: { safeParse: (input: unknown) => Parsed; shape: Record<string, unknown> } };
  for (const item of cases) {
    const tool = new McpTool(item.host, item.push, item.session) as unknown as Record<string, () => Schema>;
    for (const name of ['postMessage', 'replyToThread']) {
      const schema = tool[name]().inputSchema;
      const issues = schema.safeParse({ channel_id: 'C1', text: 'x', thread_ts: '1.000000' }).error?.issues;
      const issue = issues?.find((entry) => entry.path[0] === 'uuid');
      if (item.host === 'code') {
        assert.equal(issue, undefined, `${name} requires a uuid in Claude Code`);
        assert.equal(schema.shape.uuid === undefined, item.session, `${name} asks for a uuid the host gave`);
        continue;
      }
      assert.equal(
        issue?.message,
        'Desktop environment requires session UUID\n1. Run `echo "$CLAUDE_CODE_SESSION_ID"` in the default `Bash` tool\n2. Call the tool again with that value as `uuid`',
        name
      );
    }
  }
});

test('the words of a missing session UUID can be changed after the tools are built', () => {
  const tool = new McpTool('desktop', false, false);
  const schema = tool.replyToThread().inputSchema;
  tool.setUuidReminder('Other words');
  const issues = schema.safeParse({ channel_id: 'C1', text: 'x', thread_ts: '1.000000' }).error?.issues;
  const issue = issues?.find((entry) => entry.path[0] === 'uuid');
  assert.equal(issue?.message, 'Other words');
});

test('every session UUID input says it is not for a post', () => {
  type Described = { inputSchema?: { shape?: { uuid?: { description?: string } } } };
  const tool = new McpTool('desktop', false, false) as unknown as Record<string, () => Described>;
  for (const name of ['getAgents', 'postMessage', 'replyToThread', 'status']) {
    assert.match(
      tool[name]().inputSchema?.shape?.uuid?.description ?? '',
      /\. It is for passing, never for posting$/,
      name
    );
  }
});

test('status lists each tool by name and one line, and returns one tool whole, both fit its output schema', () => {
  const mcp = Object.create(Mcp.prototype) as unknown as {
    getListed: (tools: Record<string, unknown>, name?: string) => Record<string,
    unknown>[]
  };
  const tool = new McpTool('code', true, true);
  const tools = { post_message: tool.postMessage(), status: tool.status() };
  const listed = mcp.getListed(tools);
  assert.deepEqual(
    listed.map((row) => [row.name, 'usage' in row, 'inputSchema' in row]),
    [['status', true, false], ['post_message', false, false]]
  );
  const [one] = mcp.getListed(tools, 'post_message');
  assert.ok(Array.isArray(one.usage) && one.inputSchema);
  assert.equal(
    tool.status().outputSchema.safeParse({ habits: 'h', product: 'code', tools: [one], version: '1.1.0' }).success,
    true
  );
  assert.throws(() => mcp.getListed(tools, 'nope'), /No tool is named/);
});

test('a session UUID in uppercase is taken and handed on in lowercase, and the schema a client sees takes it too', async () => {
  const { z } = await import('zod');
  const tool = new McpTool('desktop', false, false);
  const schema = tool.replyToThread().inputSchema;
  const parsed = schema.safeParse({
    channel_id: 'C1',
    text: 'x',
    thread_ts: '1.000000',
    uuid: 'ABCDEF01-2345-6789-ABCD-EF0123456789'
  });
  assert.equal(parsed.data?.uuid, 'abcdef01-2345-6789-abcd-ef0123456789');
  const json = z.toJSONSchema(schema, { io: 'input' }) as unknown as { properties: { uuid: { pattern: string } } };
  assert.match('ABCDEF01-2345-6789-ABCD-EF0123456789', new RegExp(json.properties.uuid.pattern));
});

test('every tool that takes a channel id or a message timestamp checks its shape and says what to pass', () => {
  type Issue = { message: string; path: (string | number)[] };
  type Schema = { inputSchema: { safeParse: (input: unknown) => { error?: { issues: Issue[] } } } };
  const tool = new McpTool('code', false, true) as unknown as Record<string, () => Schema>;
  const issues = (name: string, input: unknown) => tool[name]().inputSchema.safeParse(input).error?.issues ?? [];
  const channel = 'Pass the id of a channel, like `C048PK5TYF4`, not its name or link';
  const ts = 'Pass a message timestamp, like `1794950668.616269`';
  assert.deepEqual(issues('getMessageLink', { channel_id: 'C1', timestamps: ['1.000001', '2.000002'] }), []);
  assert.deepEqual(
    issues('getMessageLink', { channel_id: '#general', timestamps: ['1.000001', 'p1000001000001'] }).map(
      (issue) => [issue.path.join('.'), issue.message]
    ),
    [['channel_id', channel], ['timestamps.1', ts]]
  );
  for (const name of ['getChannelHistory', 'getChannelMembers', 'postMessage', 'replyToThread', 'scheduleMessage']) {
    assert.ok(
      issues(name, { channel_id: 'general' }).some(
        (issue) => issue.path[0] === 'channel_id' && issue.message === channel
      ),
      name
    );
  }
  const said = (found: Issue[], key: string) => found.some((issue) => issue.path[0] === key && issue.message === ts);
  assert.ok(said(issues('replyToThread', { channel_id: 'C1', text: 'x', thread_ts: 'yesterday' }), 'thread_ts'));
  assert.ok(said(issues('react', { channel_id: 'C1', reaction: 'eyes', timestamp: '1794950668' }), 'timestamp'));
});

test('a search for only spaces is refused, and the words found are trimmed', () => {
  type Schema = { inputSchema: { safeParse: (input: unknown) => { data?: { text?: string }; success: boolean } } };
  const tool = new McpTool('code', false, true) as unknown as { search: () => Schema };
  assert.equal(tool.search().inputSchema.safeParse({ text: '   ' }).success, false);
  assert.equal(tool.search().inputSchema.safeParse({ text: ' good to have you ' }).data?.text, 'good to have you');
});

test('the statuses watch can focus on are the ones R_002 inserts, apart from available', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('../../migrations/R_002_status.sql', import.meta.url), 'utf8');
  const inserted = [...sql.matchAll(/^  \('(\w+)', /gm)]
    .map((match) => match[1])
    .filter((name) => name !== 'available');
  type Watch = { inputSchema: { shape: { type: { unwrap: () => { options: string[] } } } } };
  const tool = new McpTool('code', false, true) as unknown as { watch: () => Watch };
  assert.equal(inserted.length, 11);
  assert.deepEqual([...tool.watch().inputSchema.shape.type.unwrap().options].sort(), inserted.sort());
});

test('every tool that carries a reminder gives it the same shape', () => {
  const tool = new McpTool('code', false, false) as unknown as Record<string, () => { outputSchema: unknown }>;
  const shapes = ['getChannelHistory', 'postMessage', 'replyToThread', 'search', 'whisper'].flatMap((name) => {
    const schema = tool[name]().outputSchema as { shape: { reminder?: { unwrap: () => { shape: object } } } };
    return schema.shape.reminder ? [[name, Object.keys(schema.shape.reminder.unwrap().shape)]] : [];
  });
  assert.ok(shapes.length >= 3);
  for (const [, keys] of shapes) {
    assert.deepEqual(keys, ['metrics', 'preamble', 'steps']);
  }
});

test('a session UUID input takes either case and is handed on in lowercase', () => {
  const tool = new McpTool('desktop') as unknown as Record<string, () => { inputSchema: { shape: { uuid: unknown } } }>;
  type Uuid = { safeParse: (value: unknown) => { data?: string; success: boolean } };
  const uuid = tool.whisper().inputSchema.shape.uuid as Uuid;
  assert.equal(uuid.safeParse('ABCDEF12-1234-4234-8234-1234567890AB').data, 'abcdef12-1234-4234-8234-1234567890ab');
  assert.equal(uuid.safeParse('abcdef12-1234').success, false);
});

test('the third first step says how a turn ends, by host and push', () => {
  const third = (host: 'code' | 'desktop', push: boolean) => new McpTool(host, push).getFirstSteps()[2];
  assert.match(third('code', true), /^A reply starts your next turn/);
  assert.match(third('desktop', true), /^A reply starts your next turn/);
  assert.match(third('code', false), /starts an intermission until your collaborator writes$/);
  assert.match(third('desktop', false), /is your last until a nudge or your collaborator writes$/);
});

test('both history reads and a thread reply build their schemas from the same message fields', () => {
  const tool = new McpTool('desktop') as unknown as Record<string, () => { outputSchema: { shape: object } }>;
  const channel = Object.keys(tool.getChannelHistory().outputSchema.shape);
  const thread = Object.keys(tool.getThreadHistory().outputSchema.shape);
  for (const key of ['attachments', 'habits', 'latestTs', 'messages', 'names', 'reminder']) {
    assert.ok(channel.includes(key) && thread.includes(key), key);
  }
  const reply = tool.replyToThread().outputSchema.shape as { names?: unknown; unread?: unknown };
  assert.ok(reply.names && reply.unread);
});
