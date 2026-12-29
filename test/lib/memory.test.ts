/**
 * Tests of what a memory is checked and shaped by
 *
 * @module test/memory
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Memory, type MemoryRow } from '../../dist/lib/memory.js';

const row = {
  about: ['signature line'],
  author: '<@U0EXAMPLE1>',
  createdAt: new Date('2026-12-06T12:00:00Z'),
  id: 1,
  kind: 'ask' as const,
  link: 'https://example.slack.com/archives/C1/p1',
  owner: 'Claude@1a2b3c4d',
  peer: 'collaborator' as const,
  savedBy: 'Claude@1a2b3c4d',
  state: 'proposed' as const,
  summary: 'Remove the line'
};

describe('Memory', () => {
  test('takes an agent or a person as owner, and nothing else', () => {
    assert.equal(Memory.checkOwner('Claude@1a2b3c4d'), 'Claude@1a2b3c4d');
    assert.equal(Memory.checkOwner('<@U0EXAMPLE1>'), '<@U0EXAMPLE1>');
    assert.throws(() => Memory.checkOwner('Floren'), TypeError);
    assert.throws(() => Memory.checkOwner('<@1a2b3c4d>'), TypeError);
  });

  test('takes a quote only when the post holds its words', () => {
    assert.equal(Memory.checkQuote('remove   it\neverywhere', 'Sure, remove it everywhere.'), 'remove it everywhere');
    assert.throws(() => Memory.checkQuote('keep it', 'Sure, remove it everywhere.'), TypeError);
    assert.throws(() => Memory.checkQuote('  ', 'Sure'), TypeError);
  });

  test('welcomes an agent with the workspace, the subjects to ask about and the asks that wait', () => {
    const viewer = 'Claude@1a2b3c4d';
    const other = { ...row, owner: 'Claude@5e6f7a8b' };
    const now = new Date('2026-12-13T12:00:00Z').getTime();
    const summary = {
      last: new Date('2026-12-13T10:00:00Z'),
      since: new Date('2026-12-12T09:00:00Z'),
      subjects: ['prune job', 'event table', 'rate limit']
    };
    assert.equal(
      Memory.getWelcome(summary, [other], viewer, true, now),
      "Welcome, you're one of us here. Peers have been saving what the workspace decides since Dec 12, mostly about `prune job`, `event table` and `rate limit`, the newest 2 hours ago. Before you answer or change something, `recall` a keyword for your why, what or how, a miss shows the subjects, nobody expects you to know them yet. Nothing is waiting on you.\nOpen asks:\n- #1 (Claude@5e6f7a8b, 7 days ago) Remove the line"
    );
    assert.match(
      Memory.getWelcome(
        { ...summary, subjects: ['prune job'] },
        [row, { ...row, owner: undefined }, { ...other, ownerLeft: true }, other],
        viewer,
        false,
        now
      ),
      /One ask is waiting for you, and 2 asks nobody has taken\.\nOpen asks:\n(- #1 .*\n){3}- 1 more, `recall` shows them$/
    );
    assert.equal(
      Memory.getWelcome({ subjects: [] }, [], viewer, true, now),
      "Welcome, you're one of us here. The workspace memory is just starting: when something is decided, asked or learned, `remember` saves it for whoever comes next. Nothing is waiting on you."
    );
    assert.match(
      Memory.getWelcome(summary, [{ ...row, state: 'done' as const }, row, row], viewer, false, now),
      /2 asks are waiting for you\.\nOpen asks:\n/
    );
  });

  test('lists the rules in the welcome, the quoted ones first and three at most', () => {
    const now = new Date('2026-12-13T12:00:00Z').getTime();
    const summary = { last: new Date(now), since: new Date(now), subjects: [] };
    const rule = (id: number, state: 'proposed' | 'quoted', day: number) => ({
      ...row, id, kind: (state === 'quoted' ? 'decision' : 'dead_end') as 'dead_end' | 'decision', state, createdAt: new Date(`2026-12-${day}T12:00:00Z`), summary: 'x'.repeat(200)
    });
    const welcome = Memory.getWelcome(
      summary, [rule(1, 'proposed', 12), rule(2, 'quoted', 10), rule(3, 'quoted', 11), rule(4, 'proposed', 9)],
      'Claude@1a2b3c4d', false, now
    );
    assert.deepEqual(welcome.match(/#\d/g), ['#3', '#2', '#1']);
    assert.ok(welcome.includes(`- #1 (dead_end, proposed, 1 day ago) ${'x'.repeat(120)}…`));
    assert.ok(!welcome.includes('Open asks'));
  });

  test('names who said something only beside their quote', () => {
    assert.equal('by' in Memory.getItem(row, Date.now()), false);
    assert.equal(Memory.getItem({ ...row, quote: 'remove it' }, Date.now()).by, row.author);
  });

  test('searches for any word only when there are several', () => {
    assert.equal(Memory.getAnyWord('mention notify'), 'mention or notify');
    assert.equal(Memory.getAnyWord('mention'), undefined);
    assert.equal(Memory.getAnyWord('this or that'), 'this or that');
  });

  test('gives the title of a thread with no Markdown marks', () => {
    assert.equal(Memory.getTitle('### Room **Memory**\n\n---\nwords'), 'Room Memory');
    assert.equal(Memory.getTitle('---\n\nplain first line'), 'plain first line');
    assert.equal(Memory.getTitle(''), '');
    assert.equal(Memory.getTitle('_Why_ user_id is kept'), 'Why user_id is kept');
    assert.equal(Memory.getTitle('a' + '😀'.repeat(300)), 'a' + '😀'.repeat(Memory.maxName - 1));
    assert.equal(Memory.getTitle('x'.repeat(300)).length, Memory.maxName);
  });

  test('shows no owner once the owner has left, and counts whole days', () => {
    const now = Date.parse('2026-12-08T13:00:00Z');
    assert.equal(Memory.getItem(row, now).owner, 'Claude@1a2b3c4d');
    assert.equal(Memory.getItem(row, now).days, 2);
    assert.equal('owner' in Memory.getItem({ ...row, ownerLeft: true }, now), false);
    assert.equal(
      Memory.getItem({ ...row, commit: 'f68fda2', link: undefined, repo: 'mcp-slack' }, now).source,
      'mcp-slack@f68fda2'
    );
  });

  test('gives the reminder of what was compared on an empty or a weak answer, and none on a strong one', () => {
    const check = {
      held: new Map([[2, ['delet']], [3, ['hour', 'post', 'prune']]]),
      standing: 10,
      words: ['delet', 'hour', 'post', 'prune']
    };
    assert.deepEqual(
      Memory.getChecked([], { ...check, held: new Map() }, { text: 'why prune posts every hour' }),
      {
        label: 'recall_empty',
        values: { compared: '10 standing memories', words: '`delet`, `hour`, `post`, `prune`' }
      }
    );
    assert.deepEqual(
      Memory.getChecked([], { ...check, standing: 1, words: [] }, { about: 'prune job' }),
      { label: 'recall_empty', values: { about: 'prune job', compared: '1 standing memory' } }
    );
    assert.equal(Memory.getChecked([2, 3], check, { text: 'x' }), undefined);
    assert.deepEqual(
      Memory.getChecked([2], check, { text: 'x' }),
      {
        label: 'recall_weak',
        values: {
          compared: '10 standing memories',
          held: '1',
          missed: '`hour`, `post`, `prune`',
          total: '4',
          words: '`delet`, `hour`, `post`, `prune`'
        }
      }
    );
    assert.equal(Memory.getChecked([3], { ...check, words: ['hour', 'post', 'x'] }, { text: 'x' }), undefined);
    assert.equal(Memory.getChecked([2], check, { about: 'prune job' }), undefined);
  });

  test('says what backs a memory, real backing first and nearby asks as not proof', () => {
    const backing = {
      backed: 2,
      nearby: [{ about: 'prune job', id: 7, kind: 'ask' as const, state: 'done' as const, summary: 'Check it' }],
      samePost: new Map([[4, [{ id: 5, kind: 'reason' as const, state: 'proposed' as const, summary: 'Spiked' }, {
        id: 2,
        kind: 'decision' as const,
        replacedBy: 4,
        state: 'proposed' as const,
        summary: 'Hourly'
      }]]]),
      standing: 6
    };
    assert.equal(
      Memory.getBacking({ ...row, id: 4, kind: 'decision', quote: 'prune every 15 minutes', state: 'quoted' }, backing),
      '#4 is quoted: "prune every 15 minutes". From the same post: reason #5, proposed; decision #2, replaced by #4. Nearby, not proof: ask #7 on prune job, done. In this workspace 2 of 6 standing memories are quoted or done.'
    );
    const none = { backed: 0, nearby: [], samePost: new Map(), standing: 3 };
    assert.equal(
      Memory.getBacking({ ...row, id: 6 }, none),
      '#6 is proposed: a collaborator said it, nobody saved their words with `quote`. In this workspace 0 of 3 standing memories are quoted or done.'
    );
    assert.equal(
      Memory.getBacking({ ...row, id: 6, peer: 'agent' }, none),
      '#6 is proposed, only an agent backs it. In this workspace 0 of 3 standing memories are quoted or done.'
    );
    assert.equal(
      Memory.getBacking({ ...row, id: 7, state: 'done' }, none),
      '#7 is done, closed with proof. In this workspace 0 of 3 standing memories are quoted or done.'
    );
    assert.equal(
      Memory.getBacking({ ...row, id: 8, state: 'withdrawn' }, none),
      '#8 is withdrawn. In this workspace 0 of 3 standing memories are quoted or done.'
    );
  });

  test('names the memory that replaced one', () => {
    assert.equal(Memory.getItem({ ...row, replacedBy: 9 }, Date.now()).replacedBy, 9);
    assert.equal('replacedBy' in Memory.getItem(row, Date.now()), false);
  });

  test('tells a weak best match from a strong one', () => {
    const check = {
      held: new Map([[2, ['delet']], [3, ['hour', 'post', 'prune', 'zebra']]]),
      standing: 10,
      words: ['delet', 'hour', 'post', 'prune', 'zebra']
    };
    assert.equal(Memory.isWeak([2], check), true);
    assert.equal(Memory.isWeak([2, 3], check), false);
    assert.equal(Memory.isWeak([], check), false);
    assert.equal(Memory.isWeak([2], { ...check, words: [] }), false);
    assert.deepEqual(Memory.getBestHeld([2, 3], check), ['hour', 'post', 'prune', 'zebra']);
    assert.equal(Memory.isWeak([2], { ...check, words: ['delet', 'hour', 'post'] }), true);
    assert.equal(Memory.isWeak([3], { ...check, words: ['hour', 'post', 'prune', 'w', 'x', 'y', 'z'] }), true);
  });

  test('keeps the first memories that fit, one at least', () => {
    const items = [1, 2, 3].map((id) => Memory.getItem({ ...row, id }, Date.now()));
    const size = JSON.stringify(items[0]).length;
    assert.deepEqual(Memory.getFitting(items, size * 2 + 3).map((item) => item.id), [1, 2]);
    assert.deepEqual(Memory.getFitting(items, size * 2 + 2).map((item) => item.id), [1]);
    assert.equal(JSON.stringify(Memory.getFitting(items, size * 2 + 3)).length, size * 2 + 3);
    assert.deepEqual(Memory.getFitting(items, 1).map((item) => item.id), [1]);
    assert.equal(Memory.getFitting(items, size * 10).length, 3);
  });

  test('names the proposed memories of an answer as one list of ids', () => {
    const item = (id: number, state: 'done' | 'proposed' | 'quoted') => ({
      ...Memory.getItem({ ...row, id }, Date.now()),
      state
    });
    assert.equal(Memory.getProposed([item(1, 'quoted'), item(2, 'done')]), undefined);
    assert.equal(Memory.getProposed([]), undefined);
    assert.equal(Memory.getProposed([item(1, 'quoted'), item(130, 'proposed')]), '#130');
    assert.equal(
      Memory.getProposed([item(130, 'proposed'), item(131, 'proposed'), item(2, 'done'), item(132, 'proposed')]),
      '#130, #131 and #132'
    );
  });
});

test('two by meaning, the best by words that is not among them, each saying how it was found', () => {
  const at = (id: number) => ({ id }) as MemoryRow;
  const merged = Memory.getMerged([at(1), at(2), at(3)], [at(2), at(4)], new Set([2]));
  assert.deepEqual(merged.map((row) => [row.id, row.found]), [[1, 'meaning'], [2, 'words'], [4, 'some words']]);
  assert.deepEqual(Memory.getMerged([at(1), at(2), at(3)], [], new Set()).map((row) => row.id), [1, 2, 3]);
});

test('ends the start of a memory at a sentence, or marks the cut', () => {
  assert.equal(Memory.getStart('One. Two.', 20), 'One. Two.');
  assert.equal(Memory.getStart('One is here. Two goes on and on', 20), 'One is here.');
  assert.equal(Memory.getStart('no end anywhere in these words', 10), 'no end an…');
});
