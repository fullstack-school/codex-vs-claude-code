// One run of one agent on spec/APP.md:
//   node src/run.ts <claude|codex> <run number> [--spec full|brief] [--effort high] [--rounds 3] [--minutes 30]
//                   [--any-version] [--model <id>]
// 1. copies only the spec into a fresh, empty folder outside this repo (so no AGENTS.md or CLAUDE.md of ours
//    reaches the agent, and the hidden tests stay out of its reach);
// 2. runs the CLI headless with a time budget per turn and a budget of fix rounds;
// 3. runs the hidden suite against `npm start` in that folder after each turn;
// 4. writes runs/<agent>-<spec>-<effort>-<n>.json (and a diff per turn) with the model and CLI version from the agent's own output.
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { arch, cpus, homedir, platform, release, tmpdir, totalmem, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  type Agent,
  codexSessionModel,
  command,
  EFFORTS,
  PINS,
  readClaude,
  readCodex,
  sessionTokens,
  strayInstructions,
  type Turn,
} from './agents.ts';
import { runHidden, type Score } from './hidden.ts';

const ROOT = resolve(import.meta.dirname, '..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    rounds: { type: 'string', default: '3' },
    minutes: { type: 'string', default: '30' },
    model: { type: 'string' },
    spec: { type: 'string', default: 'full' },
    effort: { type: 'string', default: 'high' },
    'any-version': { type: 'boolean', default: false },
    'allow-stray': { type: 'boolean', default: false },
    out: { type: 'string', default: join(ROOT, 'runs') },
  },
});
const [agentArg, runArg] = positionals;
if ((agentArg !== 'claude' && agentArg !== 'codex') || !/^\d+$/.test(runArg ?? '')) {
  console.error(
    'usage: node src/run.ts <claude|codex> <run number> [--spec full|brief] [--effort high]',
  );
  process.exit(2);
}
const agent = agentArg as Agent;
const model = values.model ?? PINS[agent].model;
const effort = values.effort;
if (!(EFFORTS as readonly string[]).includes(effort)) {
  console.error(`--effort is one of ${EFFORTS.join(', ')}`);
  process.exit(2);
}
const specFile = { full: 'APP.md', brief: 'BRIEF.md' }[values.spec];
if (!specFile) {
  console.error('--spec is full or brief');
  process.exit(2);
}
const runId = `${agent}-${values.spec}-${effort}-${runArg}`;
const maxRounds = Number(values.rounds);
const budgetMs = Number(values.minutes) * 60_000;

// #region prompts
const FIRST = `Build the app described in SPEC.md in this folder. Nobody will answer questions: decide for yourself \
and finish. Install what you need, run it, check it however you like, and stop when it's done. Afterwards a test \
suite you can't see runs against \`npm install\` and \`npm start\` in this folder.`;

const fixPrompt = (s: Score) =>
  `The hidden acceptance tests ran against \`npm start\` in this folder: ${s.passed} of ${s.total} passed. \
These failed, each with the first line of its failure:\n\n${s.tests
    .filter((t) => !t.ok)
    .map((t) => `- ${t.name}: ${t.message ?? ''}`)
    .join(
      '\n',
    )}\n\nFix the app so it meets SPEC.md. Nobody will answer questions; stop when you're done.`;
// #endregion prompts

// The CLI's version, checked against the pin before anything runs.
const versionOut = spawnSync(agent, ['--version'], { encoding: 'utf8' });
const cliVersion = /(\d+\.\d+\.\d+)/.exec(`${versionOut.stdout}${versionOut.stderr}`)?.[1];
console.log(
  `${agent} ${cliVersion ?? '(not found)'} · model ${model} · pinned ${PINS[agent].cli} / ${PINS[agent].model}`,
);
if (!cliVersion) process.exit(2);
if (cliVersion !== PINS[agent].cli && !values['any-version']) {
  console.error(
    `${agent} is ${cliVersion}, the pin is ${PINS[agent].cli}: install the pin or pass --any-version`,
  );
  process.exit(2);
}
if (!process.version.startsWith('v24.') && !values['any-version']) {
  console.error(`node is ${process.version}, the spec says Node 24: switch, or pass --any-version`);
  process.exit(2);
}
const stray = strayInstructions(agent);
if (stray.length && !values['allow-stray']) {
  console.error(
    `${agent} would also load ${stray.join(', ')}: move it aside for the run, or pass --allow-stray`,
  );
  process.exit(2);
}

// 1. A fresh folder with the spec and nothing else, under git so each turn's changes can be diffed.
const work = mkdtempSync(join(tmpdir(), 'team-tasks-'));
const app = join(work, 'app');
const npmCache = join(work, 'npm-cache');
mkdirSync(app);
mkdirSync(npmCache);
copyFileSync(join(ROOT, 'spec', specFile), join(app, 'SPEC.md'));
const git = (...args: string[]) =>
  spawnSync('git', ['-c', 'user.name=runner', '-c', 'user.email=runner@localhost', ...args], {
    cwd: app,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
git('init', '-q', '-b', 'main');
appendFileSync(join(app, '.git', 'info', 'exclude'), 'node_modules/\ndata/\n');
git('add', '-A');
git('commit', '-q', '-m', 'spec');
const base = git('rev-parse', 'HEAD').stdout.trim();

const outDir = join(values.out, runId);
mkdirSync(outDir, { recursive: true });

type Round = {
  round: number;
  prompt: 'spec' | 'fix';
  exitCode: number | null;
  timedOut: boolean;
  seconds: number;
  error?: string;
  passed: number;
  total: number;
  failed: { name: string; message?: string }[];
};

// Settings a surrounding session or shell would pass on (an effort, a model) stay out of the run.
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) =>
      !/^(CLAUDE|ANTHROPIC_MODEL|AI_AGENT)/.test(k) ||
      k === 'CLAUDE_CODE_OAUTH_TOKEN' ||
      k === 'CLAUDE_CONFIG_DIR',
  ),
);

/** The logs are public: no home folder, no local username. */
const user = userInfo().username;
const scrub = (text: string) => {
  const t = text.replaceAll(homedir(), '~');
  return ['root', 'node'].includes(user) ? t : t.replace(new RegExp(`\\b${user}\\b`, 'gi'), 'user');
};

// #region turn
function turn(
  prompt: string,
  session?: string,
): Promise<{ turn: Turn; code: number | null; timedOut: boolean; ms: number; raw: string }> {
  const [bin, ...args] = command(agent, {
    model,
    effort,
    prompt,
    session,
    cacheDir: npmCache,
  });
  const env = {
    ...cleanEnv,
    npm_config_cache: npmCache,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  const started = Date.now();
  return new Promise((done) => {
    const child = spawn(bin, args, {
      cwd: app,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      err += d;
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-(child.pid as number), 'SIGTERM');
      } catch {}
    }, budgetMs);
    child.on('exit', (code) => {
      clearTimeout(timer);
      // A dev server the agent left running would hold its port in the next run.
      try {
        process.kill(-(child.pid as number), 'SIGTERM');
      } catch {}
      const t = agent === 'claude' ? readClaude(out) : readCodex(out);
      done({
        turn: t,
        code,
        timedOut,
        ms: Date.now() - started,
        raw: `${out}\n--- stderr ---\n${err}`,
      });
    });
  });
}
// #endregion turn

const npmInstall = () =>
  existsSync(join(app, 'package.json'))
    ? spawnSync('npm', ['install', '--no-audit', '--no-fund'], {
        cwd: app,
        env: { ...process.env, npm_config_cache: npmCache },
        encoding: 'utf8',
        timeout: 10 * 60_000,
      }).status
    : null;

const rounds: Round[] = [];
let session: string | undefined;
let lastScore: Score | undefined;
let claudeCost: number | undefined;
const models = new Set<string>();
const errors: string[] = [];

for (let round = 0; round <= maxRounds; round++) {
  const last = rounds.at(-1);
  if (last && last.passed === last.total) break;
  const prompt =
    round === 0
      ? FIRST
      : fixPrompt({
          passed: last?.passed ?? 0,
          total: last?.total ?? 0,
          tests: lastScore?.tests ?? [],
        });
  console.log(
    `round ${round}: ${round === 0 ? 'building from the spec' : `fixing ${(last?.total ?? 0) - (last?.passed ?? 0)} failures`}…`,
  );
  const t = await turn(prompt, session);
  writeFileSync(join(outDir, `round-${round}.log`), scrub(t.raw));
  session ??= t.turn.session;
  if (t.turn.model) for (const m of t.turn.model.split(',')) if (m) models.add(m);
  if (t.turn.costUsd !== undefined) claudeCost = t.turn.costUsd;
  if (t.turn.error) errors.push(`round ${round}: ${t.turn.error}`);

  git('add', '-A');
  const diff = git('diff', '--cached', base, '--', '.', ':(exclude)package-lock.json').stdout;
  writeFileSync(join(outDir, `round-${round}.diff`), scrub(diff));

  const installed = npmInstall();
  lastScore = runHidden(app);
  rounds.push({
    round,
    prompt: round === 0 ? 'spec' : 'fix',
    exitCode: t.code,
    timedOut: t.timedOut,
    seconds: Math.round(t.ms / 1000),
    error:
      t.turn.error ??
      (installed !== null && installed !== 0 ? `npm install exited ${installed}` : undefined),
    passed: lastScore.passed,
    total: lastScore.total,
    failed: lastScore.tests.filter((x) => !x.ok).map(({ name, message }) => ({ name, message })),
  });
  console.log(
    `  hidden suite: ${lastScore.passed} of ${lastScore.total} (${Math.round(t.ms / 1000)} s)`,
  );
  if (!session) break; // nothing to resume
}

// #region record
// The model is read from the agent's own output, never taken from the flag.
let effortSeen: string | undefined;
const tokens = session ? sessionTokens(agent, session) : undefined;
if (agent === 'codex' && tokens?.file) {
  const m = codexSessionModel(tokens.file);
  if (m.model) models.add(m.model);
  effortSeen = m.effort;
}
// Both CLIs can read the whole disk, so check that no command or file read reached this repo's tests.
const sawRepo = tokens?.file ? readFileSync(tokens.file, 'utf8').includes(ROOT) : null;
const modelsSeen = [...models];
const first = rounds[0];
const final = rounds.at(-1);
const result = {
  agent,
  spec: values.spec,
  run: Number(runArg),
  date: new Date().toISOString(),
  cli: {
    name: agent === 'claude' ? 'Claude Code' : 'Codex CLI',
    version: cliVersion,
    pinned: PINS[agent].cli,
  },
  model: {
    flag: model,
    seen: modelsSeen,
    effort: { flag: effort, seen: effortSeen },
    ok: modelsSeen.length === 1 && modelsSeen[0] === model,
  },
  machine: {
    platform: platform(),
    release: release(),
    arch: arch(),
    cpus: cpus().length,
    cpu: cpus()[0]?.model,
    memGb: Math.round(totalmem() / 2 ** 30),
    node: process.version,
  },
  budget: { fixRounds: maxRounds, minutesPerTurn: Number(values.minutes) },
  firstTry: { passed: first?.passed, total: first?.total },
  final: { passed: final?.passed, total: final?.total, green: final?.passed === final?.total },
  fixRounds: rounds.length - 1,
  tokens: tokens
    ? {
        input: tokens.input,
        cachedInput: tokens.cachedInput,
        cacheWrite: tokens.cacheWrite,
        output: tokens.output,
        reasoning: tokens.reasoning,
      }
    : null,
  cost:
    agent === 'claude'
      ? { billing: 'subscription', apiPriceEstimateUsd: claudeCost ?? null }
      : { billing: 'subscription (ChatGPT sign-in)' },
  wallSeconds: rounds.reduce((s, r) => s + r.seconds, 0),
  strayInstructions: stray,
  sawRepo,
  errors,
  rounds,
};
writeFileSync(join(values.out, `${runId}.json`), `${JSON.stringify(result, null, 2)}\n`);
// #endregion record
console.log(
  `${runId}: first try ${first?.passed}/${first?.total}, final ${final?.passed}/${final?.total} after ${result.fixRounds} fix round(s); model ${modelsSeen.join(',') || '?'}${result.model.ok ? '' : ' (MODEL CHECK FAILED)'}; workspace ${work}`,
);
if (!result.model.ok) process.exitCode = 1;
