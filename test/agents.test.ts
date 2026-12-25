import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { codexSessionModel, command, readClaude, readCodex, sessionTokens } from '../src/agents.ts';

test('codex runs sandboxed with no prompts, network on, its user config ignored and the effort set', () => {
  const opts = { model: 'gpt-6.1-sol', effort: 'high', prompt: 'build it' };
  const first = command('codex', opts);
  assert.deepEqual(first.slice(0, 3), ['codex', 'exec', '--json']);
  for (const flag of [
    '--ignore-user-config',
    'model_reasoning_effort="high"',
    'approval_policy="never"',
    'sandbox_workspace_write.network_access=true',
  ]) {
    assert.ok(first.includes(flag), flag);
  }
  const fix = command('codex', { ...opts, prompt: 'fix it', session: 'thread-1' });
  assert.deepEqual(fix.slice(-3), ['resume', 'thread-1', 'fix it']);
});

test('claude runs headless on the pinned model and effort, without user settings, and resumes its session', () => {
  const fix = command('claude', {
    model: 'claude-opus-5-5',
    effort: 'high',
    prompt: 'fix it',
    session: 'session-1',
  });
  assert.deepEqual(fix.slice(0, 7), [
    'claude',
    '-p',
    'fix it',
    '--model',
    'claude-opus-5-5',
    '--effort',
    'high',
  ]);
  assert.ok(fix.includes('--strict-mcp-config'));
  assert.deepEqual(fix.slice(-2), ['--resume', 'session-1']);
});

test("the model comes from Claude Code's modelUsage, not the flag", () => {
  const t = readClaude(
    JSON.stringify({
      is_error: false,
      session_id: 's',
      total_cost_usd: 1.25,
      modelUsage: { 'claude-opus-5-5': {} },
    }),
  );
  assert.equal(t.model, 'claude-opus-5-5');
  assert.equal(t.costUsd, 1.25);
  const side = readClaude(
    JSON.stringify({ modelUsage: { 'claude-opus-5-5': {}, 'claude-haiku-4-5': {} } }),
  );
  assert.equal(side.model, 'claude-opus-5-5,claude-haiku-4-5');
  assert.match(readClaude('Not logged in').error ?? '', /no JSON/);
});

test("codex's JSON lines give the thread id, and a failed turn is an error", () => {
  const ok = readCodex(
    [
      '{"type":"thread.started","thread_id":"t-1"}',
      '{"type":"turn.started"}',
      '{"type":"turn.completed","usage":{}}',
    ].join('\n'),
  );
  assert.deepEqual(ok, { session: 't-1', error: undefined });
  const failed = readCodex(
    '{"type":"thread.started","thread_id":"t-2"}\n{"type":"turn.failed","error":{"message":"401"}}',
  );
  assert.match(failed.error ?? '', /401/);
});

test('session tokens: Claude counts each message once; Codex takes the running total', () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'));
  mkdirSync(join(home, '.claude', 'projects', 'x'), { recursive: true });
  const msg = (id: string, out: number) =>
    JSON.stringify({
      type: 'assistant',
      message: {
        id,
        usage: {
          input_tokens: 10,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 5,
          output_tokens: out,
        },
      },
    });
  writeFileSync(
    join(home, '.claude', 'projects', 'x', 's-1.jsonl'),
    [msg('a', 7), msg('a', 7), msg('b', 3)].join('\n'),
  );
  const c = sessionTokens('claude', 's-1', home);
  assert.deepEqual([c.input, c.cachedInput, c.cacheWrite, c.output], [20, 200, 10, 10]);

  const dir = join(home, '.codex', 'sessions', '2026', '12', '23');
  mkdirSync(dir, { recursive: true });
  const count = (i: number, cached: number, o: number, r: number) =>
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: i,
            cached_input_tokens: cached,
            output_tokens: o,
            reasoning_output_tokens: r,
          },
        },
      },
    });
  const file = join(dir, 'rollout-2026-12-23T00-00-00-t-1.jsonl');
  writeFileSync(
    file,
    [
      JSON.stringify({ type: 'session_meta', payload: { cli_version: '0.160.1' } }),
      JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.1-sol', effort: 'medium' } }),
      count(1000, 600, 50, 20),
      count(3000, 2000, 120, 70),
    ].join('\n'),
  );
  const x = sessionTokens('codex', 't-1', home);
  assert.deepEqual([x.input, x.cachedInput, x.output, x.reasoning], [1000, 2000, 120, 70]);
  assert.deepEqual(codexSessionModel(file), {
    cli: '0.160.1',
    model: 'gpt-6.1-sol',
    effort: 'medium',
  });
});
