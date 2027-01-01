/**
 * Tests of the procedure helpers
 *
 * @module test/procedure
 * @author AXIVO
 * @license BSD-3-Clause
 */

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { Procedure, type ProcedureRow } from '../../dist/lib/procedure.js';

const rows: ProcedureRow[] = [
  { body: 'Second step', ord: 2, parent: 'handoff' },
  { body: 'First step', ord: 1, parent: 'handoff' },
  { body: 'What is true', ord: 0, parent: 'handoff' },
  { body: 'Desktop step', label: 'desktop', ord: 1, parent: 'handoff' },
  { body: 'Code only', label: 'code', ord: 1, parent: 'wait' },
  { body: 'Read it whole', ord: 1, parent: 'inspect' }
];

test('a procedure has its preamble and its steps in order', () => {
  const [handoff] = Procedure.get('code', rows, 'handoff');
  assert.deepEqual(
    handoff,
    { name: 'handoff', preamble: ['What is true'], steps: { '1': 'First step', '2': 'Second step' } }
  );
});

test('the procedure written for a host comes before the one written for both', () => {
  const [handoff] = Procedure.get('desktop', rows, 'handoff');
  assert.deepEqual(handoff, { name: 'handoff', product: 'desktop', steps: { '1': 'Desktop step' } });
});

test('a host gets no procedure written for the other one', () => {
  assert.deepEqual(Procedure.get('code', rows).map((entry) => entry.name), ['handoff', 'inspect', 'wait']);
  assert.deepEqual(Procedure.get('desktop', rows).map((entry) => entry.name), ['handoff', 'inspect']);
});

test('steps are numbered by their place, whatever their order', () => {
  const gaps = [
    { body: 'Last', ord: 10, parent: 'gaps' },
    { body: 'First', ord: 1, parent: 'gaps' },
    { body: 'Middle', ord: 3, parent: 'gaps' }
  ];
  assert.deepEqual(Procedure.get('code', gaps)[0].steps, { '1': 'First', '2': 'Middle', '3': 'Last' });
});

test('a name that no procedure has gives nothing', () => {
  assert.deepEqual(Procedure.get('code', rows, 'nope'), []);
  assert.deepEqual(Procedure.get('code', []), []);
});

test('a row that cannot be used is left out', () => {
  const bad = [
    { body: 'x', ord: 1, parent: 'Bad Name' },
    { body: '', ord: 1, parent: 'empty' },
    { body: 'x', ord: -1, parent: 'negative' },
    { body: 'x', ord: 1.5, parent: 'half' },
    { body: 'x'.repeat(1001), ord: 1, parent: 'long' },
    { body: 'x', label: 'phone', ord: 1, parent: 'host' }
  ];
  assert.deepEqual(Procedure.get('code', bad as ProcedureRow[]), []);
});

test('a row that cannot be used is left out and said, since the steps after it are numbered again', () => {
  const logged = mock.method(console, 'error', () => undefined);
  const [entry] = Procedure.get('code', [
    { body: 'One', ord: 1, parent: 'wait' },
    { body: '', ord: 2, parent: 'wait' },
    { body: 'Three', ord: 3, parent: 'wait' }
  ]);
  assert.deepEqual(entry.steps, { '1': 'One', '2': 'Three' });
  assert.equal(logged.mock.calls.length, 1);
  assert.match(String(logged.mock.calls[0].arguments[0]), /procedure wait was left out/);
  mock.restoreAll();
});
