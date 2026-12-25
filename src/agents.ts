// How each CLI is called and how its own output is read: model, version, tokens, cost.
// Pure functions over the CLIs' output, so test/agents.test.ts checks them on recorded samples.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// #region pins
/** The versions and models the recorded runs used. `--any-version` lets a reader run newer ones. */
export const PINS = {
  claude: { cli: '2.1.358', model: 'claude-opus-5-5' },
  codex: { cli: '0.160.1', model: 'gpt-6.1-sol' },
} as const;
// #endregion pins

export type Agent = keyof typeof PINS;
export const EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;

export type Tokens = {
  input: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
};
export const noTokens = (): Tokens => ({
  input: 0,
  cachedInput: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: 0,
});

// #region commands
/**
 * The command line for a first turn, or a fix round when there is a session to resume. Both CLIs skip the
 * user's own settings and MCP servers, so a run depends on the flags here and nothing else.
 */
export function command(
  agent: Agent,
  opts: { model: string; effort: string; prompt: string; session?: string; cacheDir?: string },
): string[] {
  const { model, effort, prompt, session, cacheDir } = opts;
  if (agent === 'claude') {
    const flags = `--model ${model} --effort ${effort} --output-format json`.split(' ');
    const clean = ['--setting-sources', 'project', '--strict-mcp-config'];
    const resume = session ? ['--resume', session] : [];
    return [
      'claude',
      '-p',
      prompt,
      ...flags,
      ...clean,
      '--permission-mode',
      'bypassPermissions',
      ...resume,
    ];
  }
  // codex-cli 0.160.1 rejects --full-auto. Network is on so the agent can npm install.
  const flags = ['--json', '--skip-git-repo-check', '--ignore-user-config', '-m', model];
  const config = [
    `model_reasoning_effort="${effort}"`,
    'approval_policy="never"',
    'sandbox_workspace_write.network_access=true',
  ].flatMap((c) => ['-c', c]);
  const dirs = cacheDir ? ['--add-dir', cacheDir] : [];
  const resume = session ? ['resume', session] : [];
  return [
    'codex',
    'exec',
    ...flags,
    '-s',
    'workspace-write',
    ...config,
    ...dirs,
    ...resume,
    prompt,
  ];
}
// #endregion commands

export type Turn = {
  session?: string;
  model?: string;
  error?: string;
  costUsd?: number;
  tokens?: Tokens;
};

/** Claude Code's `--output-format json` result: one JSON object. */
export function readClaude(stdout: string): Turn {
  let r: any;
  try {
    r = JSON.parse(stdout.trim().split('\n').at(-1) ?? '');
  } catch {
    return { error: `no JSON result: ${stdout.slice(-300)}` };
  }
  const models = Object.keys(r.modelUsage ?? {});
  return {
    session: r.session_id,
    model: models.join(','),
    error: r.is_error ? String(r.result).slice(0, 300) : undefined,
    costUsd: r.total_cost_usd,
  };
}

/** Codex's `exec --json`: JSON lines; the thread id comes first, a failed turn or error says so. */
export function readCodex(stdout: string): Turn {
  const t: Turn = {};
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{')) continue;
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type === 'thread.started') t.session = e.thread_id;
    if (e.type === 'turn.failed') t.error = JSON.stringify(e.error ?? e).slice(0, 300);
    if (e.type === 'error' && !String(e.message).startsWith('Reconnecting'))
      t.error = String(e.message).slice(0, 300);
    if (e.type === 'turn.completed') t.error = undefined;
  }
  return t;
}

function findFile(dir: string, name: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      const f = findFile(p, name);
      if (f) return f;
    } else if (entry.endsWith(name)) return p;
  }
  return undefined;
}

// #region tokens
/**
 * Tokens for a whole session, from the CLI's own transcript on disk, so fix rounds add up without double
 * counting. Claude Code: every assistant message's usage, once per message id. Codex: the last token_count
 * event's running total.
 */
export function sessionTokens(
  agent: Agent,
  session: string,
  home = homedir(),
): Tokens & { file?: string } {
  const t = noTokens();
  if (agent === 'claude') {
    const file = findFile(join(home, '.claude', 'projects'), `${session}.jsonl`);
    if (!file) return t;
    const seen = new Set<string>();
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      const e = JSON.parse(line);
      const u = e.message?.usage;
      if (e.type !== 'assistant' || !u || seen.has(e.message.id)) continue;
      seen.add(e.message.id);
      t.input += u.input_tokens ?? 0;
      t.cachedInput += u.cache_read_input_tokens ?? 0;
      t.cacheWrite += u.cache_creation_input_tokens ?? 0;
      t.output += u.output_tokens ?? 0;
    }
    return { ...t, file };
  }
  const file = findFile(
    join(process.env.CODEX_HOME ?? join(home, '.codex'), 'sessions'),
    `${session}.jsonl`,
  );
  if (!file) return t;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    const e = JSON.parse(line);
    const total = e.payload?.type === 'token_count' ? e.payload.info?.total_token_usage : undefined;
    if (!total) continue;
    // OpenAI counts cached input inside input_tokens, and reasoning inside output_tokens.
    t.input = (total.input_tokens ?? 0) - (total.cached_input_tokens ?? 0);
    t.cachedInput = total.cached_input_tokens ?? 0;
    t.output = total.output_tokens ?? 0;
    t.reasoning = total.reasoning_output_tokens ?? 0;
  }
  return { ...t, file };
}
// #endregion tokens

/** Codex writes the model and its settings in each turn_context of the session file. */
export function codexSessionModel(file: string): { model?: string; effort?: string; cli?: string } {
  const out: { model?: string; effort?: string; cli?: string } = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    const e = JSON.parse(line);
    if (e.type === 'session_meta') out.cli = e.payload?.cli_version;
    if (e.type === 'turn_context') {
      out.model = e.payload?.model;
      out.effort = e.payload?.effort ?? e.payload?.reasoning_effort ?? out.effort;
    }
  }
  return out;
}

/** Instruction files outside the work folder that each CLI loads on its own (they'd change what the agent was told). */
export function strayInstructions(agent: Agent, home = homedir()): string[] {
  const files =
    agent === 'claude'
      ? [join(home, '.claude', 'CLAUDE.md')]
      : [join(process.env.CODEX_HOME ?? join(home, '.codex'), 'AGENTS.md')];
  return files.filter((f) => existsSync(f) && readFileSync(f, 'utf8').trim() !== '');
}
