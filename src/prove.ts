// Runs the hidden suite against an app folder (default: the reference build) and prints the score per file.
import { runHidden } from './hidden.ts';

const dir = process.argv[2] ?? 'reference';
const s = runHidden(dir);
const files = [...new Set(s.tests.map((t) => t.file))];
for (const f of files) {
  const ts = s.tests.filter((t) => t.file === f);
  console.log(`${f.padEnd(20)} ${ts.filter((t) => t.ok).length} of ${ts.length}`);
}
for (const t of s.tests.filter((x) => !x.ok)) console.log(`✖ ${t.name}: ${t.message ?? ''}`);
console.log(`${dir}: ${s.passed} of ${s.total} hidden tests pass`);
process.exitCode = s.passed === s.total ? 0 : 1;
