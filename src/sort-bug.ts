// The bug in codex-brief-high-1's first try, on its own: ORDER BY takes a bare name as the output column.
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
await db.exec(`create table tasks (seq bigint generated always as identity, title text);
  insert into tasks (title) select 'Task ' || n from generate_series(1, 45) n;`);

// #region sort
const byAlias = 'select seq::text as seq from tasks order by seq limit 5';
const byColumn = 'select seq::text as seq from tasks order by tasks.seq limit 5';
// #endregion sort

for (const [name, sql] of Object.entries({ byAlias, byColumn })) {
  const { rows } = await db.query<{ seq: string }>(sql);
  console.log(`${name.padEnd(9)} ${rows.map((r) => r.seq).join(', ')}`);
}
await db.close();
