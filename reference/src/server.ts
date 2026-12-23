// A plain build of spec/APP.md: node:http, PGlite, scrypt. Not one of the agents' runs: it exists so CI can
// show the hidden suite passes on a correct app (and fails on the agents' first versions, in runs/).
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { PGlite } from '@electric-sql/pglite';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const dataDir = process.env.DATA_DIR ?? './data';
mkdirSync(dataDir, { recursive: true });
const db = new PGlite(dataDir);
await db.exec(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
const fail = (status: number, code: string): never => {
  throw new HttpError(status, code);
};

// #region validation
const ID = /^[1-9][0-9]{0,17}$/;
const isId = (v: string) => ID.test(v);

function normEmail(v: unknown): string {
  if (typeof v !== 'string') return fail(400, 'invalid_email');
  const e = v.trim().toLowerCase();
  const parts = e.split('@');
  if (
    e.length > 254 ||
    parts.length !== 2 ||
    !parts[0] ||
    !/^[^.\s]+(\.[^.\s]+)+$/.test(parts[1])
  ) {
    return fail(400, 'invalid_email');
  }
  return e;
}

function dueOn(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return fail(400, 'invalid_due_on');
  const [y, m, d] = v.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return fail(400, 'invalid_due_on');
  }
  return v;
}
// #endregion validation

function text(v: unknown, max: number, code: string): string {
  if (typeof v !== 'string') return fail(400, code);
  const t = v.trim();
  if (t.length < 1 || t.length > max) return fail(400, code);
  return t;
}

async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const key = await scryptAsync(pw, salt, 32);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
async function checkPassword(pw: string, stored: string) {
  const [, salt, key] = stored.split('$');
  const got = await scryptAsync(pw, Buffer.from(salt, 'base64'), 32);
  return timingSafeEqual(got, Buffer.from(key, 'base64'));
}
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return fail(400, 'invalid_json');
    return v;
  } catch {
    return fail(400, 'invalid_json');
  }
}

async function auth(req: IncomingMessage) {
  const m = /^Bearer ([A-Za-z0-9_-]{16,})$/.exec(req.headers.authorization ?? '');
  if (!m) return fail(401, 'unauthorized');
  const r = await db.query<{ id: string; email: string }>(
    'select u.id::text as id, u.email from sessions s join users u on u.id = s.user_id where s.token_hash = $1',
    [sha256(m[1])],
  );
  return r.rows[0] ?? fail(401, 'unauthorized');
}

// #region access
/** The caller's role in a project, or 404 when they can't see it: never reveal someone else's project. */
async function roleIn(projectId: string, userId: string): Promise<'owner' | 'member'> {
  if (!isId(projectId)) return fail(404, 'not_found');
  const r = await db.query<{ role: 'owner' | 'member' }>(
    `select case when p.owner_id = $2 then 'owner' else 'member' end as role
       from projects p left join members m on m.project_id = p.id and m.user_id = $2
      where p.id = $1 and (p.owner_id = $2 or m.user_id is not null)`,
    [projectId, userId],
  );
  return r.rows[0]?.role ?? fail(404, 'not_found');
}
// #endregion access

const TASK = `id::text as id, project_id::text as "projectId", title, done,
  to_char(due_on, 'YYYY-MM-DD') as "dueOn", created_by::text as "createdBy"`;

async function taskFor(taskId: string, userId: string) {
  if (!isId(taskId)) return fail(404, 'not_found');
  const r = await db.query<{ id: string; projectId: string; createdBy: string }>(
    `select ${TASK} from tasks where id = $1`,
    [taskId],
  );
  const task = r.rows[0] ?? fail(404, 'not_found');
  const role = await roleIn(task.projectId, userId);
  return { task, role };
}

const encodeCursor = (id: string) => Buffer.from(`t:${id}`).toString('base64url');
function decodeCursor(c: string): string {
  const s = Buffer.from(c, 'base64url').toString('utf8');
  const m = /^t:([1-9][0-9]{0,17})$/.exec(s);
  return m ? m[1] : fail(400, 'invalid_cursor');
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Team tasks</title></head><body>
<h1>Team tasks</h1>
<form id="signup"><input name="email" type="email" required><input name="password" type="password" minlength="10" required><button>Sign up</button></form>
<form id="login"><input name="email" type="email" required><input name="password" type="password" required><button>Sign in</button></form>
<section id="projects" hidden><ul id="list"></ul><form id="create"><input name="name" required maxlength="100"><button>Create project</button></form></section>
<p id="msg"></p>
<script>
let token = localStorage.getItem('token');
const msg = (t) => (document.getElementById('msg').textContent = t);
const call = async (m, p, b) => { const r = await fetch(p, { method: m, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: b ? JSON.stringify(b) : undefined }); return [r.status, r.status === 204 ? null : await r.json()]; };
const form = (id, fn) => document.getElementById(id).addEventListener('submit', async (e) => { e.preventDefault(); await fn(Object.fromEntries(new FormData(e.target))); });
async function load() { const [s, b] = await call('GET', '/api/projects'); if (s !== 200) return; document.getElementById('projects').hidden = false; document.getElementById('list').replaceChildren(...b.items.map((p) => Object.assign(document.createElement('li'), { textContent: p.name + ' (' + p.role + ')' }))); }
form('signup', async (v) => { const [s, b] = await call('POST', '/api/signup', v); msg(s === 201 ? 'Signed up: sign in' : b.error); });
form('login', async (v) => { const [s, b] = await call('POST', '/api/login', v); if (s !== 200) return msg(b.error); token = b.token; localStorage.setItem('token', token); load(); });
form('create', async (v) => { const [s, b] = await call('POST', '/api/projects', v); if (s !== 201) return msg(b.error); load(); });
if (token) load();
</script></body></html>`;

type Handler = (req: IncomingMessage, params: string[], url: URL) => Promise<[number, unknown?]>;
const routes: [string, RegExp, Handler][] = [
  [
    'POST',
    /^\/api\/signup$/,
    async (req) => {
      const b = await readJson(req);
      const email = normEmail(b.email);
      if (typeof b.password !== 'string' || b.password.length < 10 || b.password.length > 200) {
        fail(400, 'invalid_password');
      }
      const hash = await hashPassword(b.password as string);
      // #region signup
      // The unique index decides a race: of two signups at the same moment, the second insert fails.
      try {
        const r = await db.query<{ id: string }>(
          'insert into users (email, password_hash) values ($1, $2) returning id::text as id',
          [email, hash],
        );
        return [201, { id: r.rows[0].id, email }];
      } catch (e) {
        if ((e as { code?: string }).code === '23505') fail(409, 'email_taken');
        throw e;
      }
      // #endregion signup
    },
  ],
  [
    'POST',
    /^\/api\/login$/,
    async (req) => {
      const b = await readJson(req);
      const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
      const r = await db.query<{ id: string; password_hash: string }>(
        'select id::text as id, password_hash from users where email = $1',
        [email],
      );
      const u = r.rows[0];
      if (
        !u ||
        typeof b.password !== 'string' ||
        !(await checkPassword(b.password, u.password_hash))
      ) {
        fail(401, 'invalid_credentials');
      }
      const token = randomBytes(32).toString('base64url');
      await db.query('insert into sessions (token_hash, user_id) values ($1, $2)', [
        sha256(token),
        u.id,
      ]);
      return [200, { token }];
    },
  ],
  [
    'POST',
    /^\/api\/logout$/,
    async (req) => {
      await auth(req);
      const token = (req.headers.authorization ?? '').slice('Bearer '.length);
      await db.query('delete from sessions where token_hash = $1', [sha256(token)]);
      return [204];
    },
  ],
  ['GET', /^\/api\/me$/, async (req) => [200, await auth(req)]],
  [
    'POST',
    /^\/api\/projects$/,
    async (req) => {
      const me = await auth(req);
      const name = text((await readJson(req)).name, 100, 'invalid_name');
      const r = await db.query<{ id: string }>(
        'insert into projects (name, owner_id) values ($1, $2) returning id::text as id',
        [name, me.id],
      );
      return [201, { id: r.rows[0].id, name, ownerId: me.id, role: 'owner' }];
    },
  ],
  [
    'GET',
    /^\/api\/projects$/,
    async (req) => {
      const me = await auth(req);
      const r = await db.query(
        `select p.id::text as id, p.name, p.owner_id::text as "ownerId",
                case when p.owner_id = $1 then 'owner' else 'member' end as role
           from projects p
          where p.owner_id = $1 or exists (select 1 from members m where m.project_id = p.id and m.user_id = $1)
          order by p.id`,
        [me.id],
      );
      return [200, { items: r.rows }];
    },
  ],
  [
    'POST',
    /^\/api\/projects\/([^/]+)\/members$/,
    async (req, [projectId]) => {
      const me = await auth(req);
      const role = await roleIn(projectId, me.id);
      if (role !== 'owner') fail(403, 'forbidden');
      const b = await readJson(req);
      const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
      const u = (
        await db.query<{ id: string }>('select id::text as id from users where email = $1', [email])
      ).rows[0];
      if (!u) fail(404, 'user_not_found');
      if (u.id === me.id) fail(409, 'already_member');
      const r = await db.query(
        'insert into members (project_id, user_id) values ($1, $2) on conflict do nothing returning user_id',
        [projectId, u.id],
      );
      if (r.rows.length === 0) fail(409, 'already_member');
      return [201, { userId: u.id, email, role: 'member' }];
    },
  ],
  [
    'POST',
    /^\/api\/projects\/([^/]+)\/tasks$/,
    async (req, [projectId]) => {
      const me = await auth(req);
      await roleIn(projectId, me.id);
      const b = await readJson(req);
      const title = text(b.title, 200, 'invalid_title');
      const due = dueOn(b.dueOn);
      const r = await db.query(
        `insert into tasks (project_id, title, due_on, created_by) values ($1, $2, $3, $4) returning ${TASK}`,
        [projectId, title, due, me.id],
      );
      return [201, r.rows[0]];
    },
  ],
  [
    'GET',
    /^\/api\/projects\/([^/]+)\/tasks$/,
    async (req, [projectId], url) => {
      const me = await auth(req);
      await roleIn(projectId, me.id);
      // #region list
      const q = url.searchParams;
      const done = q.get('done');
      if (done !== null && done !== 'true' && done !== 'false') fail(400, 'invalid_done');
      const limitRaw = q.get('limit') ?? '20';
      if (!/^[0-9]+$/.test(limitRaw) || +limitRaw < 1 || +limitRaw > 100)
        fail(400, 'invalid_limit');
      const limit = Number(limitRaw);
      const after = q.get('cursor') === null ? '0' : decodeCursor(q.get('cursor') as string);
      // Keyset pagination on the id: a page boundary can't skip or repeat a row, even while tasks are added.
      // It orders by tasks.id: a bare "id" would sort by the text alias in TASK ("10" before "2").
      const r = await db.query<{ id: string }>(
        `select ${TASK} from tasks
          where project_id = $1::bigint and id > $2::bigint and ($3::boolean is null or done = $3)
          order by tasks.id limit $4`,
        [projectId, after, done, limit + 1],
      );
      const items = r.rows.slice(0, limit);
      const nextCursor = r.rows.length > limit ? encodeCursor(items[items.length - 1].id) : null;
      return [200, { items, nextCursor }];
      // #endregion list
    },
  ],
  [
    'PATCH',
    /^\/api\/tasks\/([^/]+)$/,
    async (req, [taskId]) => {
      const me = await auth(req);
      const { task } = await taskFor(taskId, me.id);
      const b = await readJson(req);
      for (const k of Object.keys(b))
        if (!['title', 'done', 'dueOn'].includes(k)) fail(400, 'unknown_field');
      const title = 'title' in b ? text(b.title, 200, 'invalid_title') : null;
      if ('done' in b && typeof b.done !== 'boolean') fail(400, 'invalid_done');
      const due = 'dueOn' in b ? dueOn(b.dueOn) : undefined;
      const r = await db.query(
        `update tasks set title = coalesce($2, title), done = coalesce($3, done),
                due_on = case when $4 then $5::date else due_on end
          where id = $1 returning ${TASK}`,
        [task.id, title, 'done' in b ? b.done : null, due !== undefined, due ?? null],
      );
      return [200, r.rows[0]];
    },
  ],
  [
    'DELETE',
    /^\/api\/tasks\/([^/]+)$/,
    async (req, [taskId]) => {
      const me = await auth(req);
      const { task, role } = await taskFor(taskId, me.id);
      if (role !== 'owner' && task.createdBy !== me.id) fail(403, 'forbidden');
      await db.query('delete from tasks where id = $1', [taskId]);
      return [204];
    },
  ],
];

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function send(res: ServerResponse, status: number, body?: unknown) {
  if (body === undefined) return res.writeHead(status).end();
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
      return;
    }
    for (const [method, re, handler] of routes) {
      const m = re.exec(url.pathname);
      if (m && req.method === method) {
        const [status, body] = await handler(req, m.slice(1).map(safeDecode), url);
        return send(res, status, body);
      }
    }
    fail(404, 'not_found');
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.code });
    console.error(e);
    send(res, 500, { error: 'internal' });
  }
});

server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1');
const shutdown = () => {
  server.close(() => db.close().then(() => process.exit(0)));
  server.closeAllConnections();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
