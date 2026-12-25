// Rebuilds the app a recorded run left behind, from its diff, and scores it again. No agent, no sign-in:
//   node src/replay.ts codex-brief-high-1 0
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runHidden } from './hidden.ts';

const [run, round = '0'] = process.argv.slice(2);
const diff = resolve(import.meta.dirname, '..', 'runs', run ?? '', `round-${round}.diff`);
if (!run || !existsSync(diff)) {
  console.error(
    'usage: node src/replay.ts <run, e.g. codex-brief-high-1> [turn: 0 is the first try]',
  );
  process.exit(2);
}
const app = mkdtempSync(join(tmpdir(), 'replay-'));
const sh = (cmd: string, ...args: string[]) => {
  const r = spawnSync(cmd, args, { cwd: app, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
};
try {
  sh('git', 'apply', diff);
  sh('npm', 'install', '--no-audit', '--no-fund', '--silent');
  const s = runHidden(app);
  for (const t of s.tests.filter((x) => !x.ok)) console.log(`✖ ${t.name}`);
  console.log(`${run}, turn ${round}: ${s.passed} of ${s.total} hidden tests pass`);
} finally {
  rmSync(app, { recursive: true, force: true });
}
