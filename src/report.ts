// Prints the recorded runs as one table: node src/report.ts [runs folder]
// Wall time is in each JSON but not here: the two agents ran on different machines.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? join(import.meta.dirname, '..', 'runs'));
const runs = readdirSync(dir)
  .filter((f) => /^(claude|codex)-(full|brief)-[a-z]+-\d+\.json$/.test(f))
  .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
  .sort((a, b) => b.spec.localeCompare(a.spec) || a.agent.localeCompare(b.agent) || a.run - b.run);

// #region prices
/** API list prices per million tokens on 25 Dec 2026. The runs themselves were on subscriptions. */
const PRICES: Record<
  string,
  { input: number; cacheWrite: number; cachedInput: number; output: number }
> = {
  'claude-opus-5-5': { input: 4, cacheWrite: 8, cachedInput: 0.2, output: 20 },
  'gpt-6.1-sol': { input: 2, cacheWrite: 2.5, cachedInput: 0.1, output: 10 },
};
// #endregion prices
const cost = (model: string, t: Record<string, number>) => {
  const p = PRICES[model];
  if (!p) return 'n/a';
  const usd = Object.entries(p).reduce((sum, [kind, price]) => sum + (t[kind] * price) / 1e6, 0);
  return `$${usd.toFixed(2)}`;
};

const k = (n: number) => `${Math.round(n / 1000)}k`;
// #region table
console.log(
  'spec   agent   run  model            effort  cli      first try  final   fix rounds  input (cached)    output  list price',
);
for (const r of runs) {
  const t = r.tokens ?? { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 };
  const input = t.input + t.cachedInput + t.cacheWrite;
  console.log(
    [
      r.spec.padEnd(6),
      r.agent.padEnd(7),
      String(r.run).padEnd(4),
      (r.model.seen.join(',') || '?').padEnd(16),
      r.model.effort.flag.padEnd(7),
      r.cli.version.padEnd(8),
      `${r.firstTry.passed}/${r.firstTry.total}`.padEnd(10),
      `${r.final.passed}/${r.final.total}`.padEnd(7),
      String(r.fixRounds).padEnd(11),
      `${k(input)} (${k(t.cachedInput)})`.padEnd(17),
      k(t.output).padEnd(7),
      cost(r.model.seen[0], t),
    ].join(' '),
  );
}
// #endregion table
