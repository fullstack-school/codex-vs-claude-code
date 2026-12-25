// Runs the hidden suite (hidden/*.test.ts) against an app folder, from outside it: the tests are never copied
// into the agent's workspace, so a fix round can't read them.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const HIDDEN = join(ROOT, 'hidden');

export type TestResult = { name: string; file: string; ok: boolean; message?: string };
export type Score = { passed: number; total: number; tests: TestResult[] };

/** Every test name in the suite, read from the source, so a file that never loads still counts as failed. */
export function suiteNames(): { name: string; file: string }[] {
  const names: { name: string; file: string }[] = [];
  for (const file of readdirSync(HIDDEN)
    .filter((f) => f.endsWith('.test.ts'))
    .sort()) {
    const src = readFileSync(join(HIDDEN, file), 'utf8');
    for (const m of src.matchAll(/^test\(\s*(['"])(.*?)\1,/gm)) names.push({ name: m[2], file });
  }
  return names;
}

// #region score
export function runHidden(appDir: string): Score {
  const files = readdirSync(HIDDEN)
    .filter((f) => f.endsWith('.test.ts'))
    .sort()
    .map((f) => join(HIDDEN, f));
  const r = spawnSync(
    process.execPath,
    [
      '--test',
      '--test-concurrency=4',
      `--test-reporter=${join(ROOT, 'src', 'reporter.ts')}`,
      ...files,
    ],
    {
      cwd: ROOT,
      // NODE_TEST_CONTEXT would make the child talk node:test's internal protocol instead of the reporter.
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, APP_DIR: resolve(appDir) },
      encoding: 'utf8',
      timeout: 15 * 60_000,
    },
  );
  let reported: { name: string; file?: string; ok: boolean; message?: string }[] = [];
  try {
    reported = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '[]');
  } catch {}
  const tests = suiteNames().map(({ name, file }) => {
    const t = reported.find((x) => x.name === name && (!x.file || x.file.endsWith(file)));
    return t
      ? { name, file, ok: t.ok, message: t.message }
      : { name, file, ok: false, message: 'did not run (the test file failed before it)' };
  });
  return { passed: tests.filter((t) => t.ok).length, total: tests.length, tests };
}
// #endregion score
