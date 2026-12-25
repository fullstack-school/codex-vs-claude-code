import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { test } from 'node:test';

// test/fake-bin/claude stands in for the CLI: its first turn breaks the date check, its fix round doesn't.
test('the runner scores a first try, hands back the failure, and records the fix round', () => {
  const out = mkdtempSync(join(tmpdir(), 'runs-'));
  const r = spawnSync(
    process.execPath,
    ['src/run.ts', 'claude', '1', '--rounds', '2', '--out', out],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_TEST_CONTEXT: undefined,
        PATH: `${resolve('test/fake-bin')}${delimiter}${process.env.PATH}`,
      },
      timeout: 10 * 60_000,
    },
  );
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const run = JSON.parse(readFileSync(join(out, 'claude-full-high-1.json'), 'utf8'));
  assert.deepEqual(run.firstTry, { passed: 34, total: 35 });
  assert.deepEqual(run.final, { passed: 35, total: 35, green: true });
  assert.equal(run.fixRounds, 1);
  assert.equal(
    run.rounds[0].failed[0].name,
    'dueOn that is not a real calendar date is 400 invalid_due_on',
  );
  assert.deepEqual(run.model.seen, ['claude-opus-5-5']);
  const fix = readFileSync(join(out, 'claude-full-high-1', 'round-1.log'), 'utf8');
  assert.match(fix, /done/);
});
