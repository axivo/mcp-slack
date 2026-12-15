/**
 * Checks that the README tool list names the inputs and returns of each tool
 *
 * @module test/readme
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { McpTool } from '../dist/server/tool.js';

type Config = { inputSchema?: { shape?: Record<string, unknown> }; outputSchema?: { shape?: Record<string, unknown> } };

/**
 * Gets the input and output keys of every tool, over both hosts, by tool name
 */
function getSchemas(): Map<string, { inputs: Set<string>; returns: Set<string> }> {
  const schemas = new Map<string, { inputs: Set<string>; returns: Set<string> }>();
  const hosts = [['code', false, true], ['code', true, true], ['desktop', false, false]] as const;
  for (const [host, push, session] of hosts) {
    const tool = new McpTool(host, push, session) as unknown as Record<string, () => Config>;
    for (const method of Object.getOwnPropertyNames(Object.getPrototypeOf(tool))) {
      let config: Config | undefined;
      try {
        config = tool[method]?.();
      } catch {
        continue;
      }
      if (!config?.outputSchema) {
        continue;
      }
      const name = method.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      const found = schemas.get(name) ?? { inputs: new Set<string>(), returns: new Set<string>() };
      Object.keys(config.inputSchema?.shape ?? {}).forEach((key) => found.inputs.add(key));
      Object.keys(config.outputSchema.shape ?? {}).forEach((key) => found.returns.add(key));
      schemas.set(name, found);
    }
  }
  return schemas;
}

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const entries = new Map(
  readme
    .slice(readme.indexOf('### MCP Tools'))
    .split(/^\d+\. (?=`)/m)
    .slice(1)
    .map((entry) => [entry.slice(1, entry.indexOf('`', 1)), entry])
);

test('the tool list holds every tool', () => {
  assert.deepEqual([...entries.keys()].sort(), [...getSchemas().keys()].sort());
});

test('each entry lists the inputs and the returns of its tool, in alphabetical order', () => {
  for (const [name, schema] of getSchemas()) {
    const entry = entries.get(name) ?? '';
    const inputs = [...entry.matchAll(/^ +- `(\w+)` \(/gm)].map((match) => match[1]);
    assert.deepEqual([...inputs].sort(), [...schema.inputs].sort(), `inputs of ${name}`);
    const returns = /Returns: `\{ ([\w, ]+) \}`/.exec(entry)?.[1].split(', ') ?? [];
    assert.deepEqual(returns, [...schema.returns].sort(), `returns of ${name}`);
  }
});
