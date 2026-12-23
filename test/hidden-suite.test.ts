import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runHidden, suiteNames } from '../src/hidden.ts';

// #region proof
test('the hidden suite passes on the reference build: 35 of 35', () => {
  const s = runHidden('reference');
  assert.equal(s.total, suiteNames().length);
  assert.deepEqual(
    s.tests.filter((t) => !t.ok),
    [],
  );
  assert.equal(s.passed, 35);
});
// #endregion proof
