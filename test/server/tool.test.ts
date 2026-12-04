/**
 * Tests of the lines an agent reads, in the first steps and in the usage of each tool
 *
 * @module test/tool
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpTool } from '../../dist/server/tool.js';

type Case = { host: 'code' | 'desktop'; push: boolean; session: boolean };
type Config = { _meta?: { usage?: unknown } };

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
