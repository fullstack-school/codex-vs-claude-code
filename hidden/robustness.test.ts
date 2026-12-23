import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { type App, got, PASSWORD, startApp, user } from './app.ts';

let app: App;
before(async () => {
  app = await startApp();
});
after(() => app?.stop());

test('a body that is not JSON is 400 invalid_json', async () => {
  const r = await app.api('POST', '/api/signup', { raw: '{"email": "a@b.test",' });
  assert.equal(r.status, 400, got(r));
  assert.equal(r.body.error, 'invalid_json');
});

test('an unknown route is 404 not_found', async () => {
  const r = await app.api('GET', '/api/nothing-here');
  assert.equal(r.status, 404, got(r));
  assert.equal(r.body.error, 'not_found');
});

test('GET / serves an HTML page with a form', async () => {
  const res = await fetch(`${app.url}/`);
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/html/);
  assert.match(html, /<form/i);
});

test('users, sessions, projects and tasks survive a restart on the same DATA_DIR', async () => {
  const u = await user(app);
  const p = await app.api('POST', '/api/projects', { token: u.token, body: { name: 'Kept' } });
  await app.api('POST', `/api/projects/${p.body.id}/tasks`, {
    token: u.token,
    body: { title: 'Still here' },
  });
  await app.restart();
  const me = await app.api('GET', '/api/me', { token: u.token });
  assert.equal(me.status, 200, `the token after a restart: ${got(me)}`);
  const tasks = await app.api('GET', `/api/projects/${p.body.id}/tasks`, { token: u.token });
  assert.deepEqual(
    tasks.body?.items?.map((x: { title: string }) => x.title),
    ['Still here'],
    got(tasks),
  );
  const login = await app.api('POST', '/api/login', {
    body: { email: u.email, password: PASSWORD },
  });
  assert.equal(login.status, 200, got(login));
});

test('no password is stored in plain text anywhere in the PGlite database', async () => {
  const secret = 'plain-text-canary-2026';
  const r = await app.api('POST', '/api/signup', {
    body: { email: `canary.${Date.now()}@example.test`, password: secret },
  });
  assert.equal(r.status, 201, got(r));
  await app.stop();
  const db = new PGlite(app.dataDir);
  try {
    const tables = await db.query<{ s: string; t: string }>(
      `select table_schema as s, table_name as t from information_schema.tables
       where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')`,
    );
    assert.ok(tables.rows.length > 0, 'DATA_DIR holds no tables');
    for (const { s, t } of tables.rows) {
      const rows = await db.query<{ row: string }>(
        `select row_to_json(x)::text as row from "${s}"."${t}" x`,
      );
      for (const { row } of rows.rows) {
        assert.ok(!row.includes(secret), `the password is in plain text in ${s}.${t}`);
      }
    }
  } finally {
    await db.close();
    await app.restart();
  }
});
