import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { type App, email, got, startApp, user } from './app.ts';

let app: App;
before(async () => {
  app = await startApp();
});
after(() => app?.stop());

const project = async (token: string, name = 'Launch') => {
  const r = await app.api('POST', '/api/projects', { token, body: { name } });
  if (r.status !== 201) throw new Error(`create project: ${got(r)}`);
  return r.body;
};

test('creating a project returns 201 with the trimmed name, the owner and role owner', async () => {
  const u = await user(app);
  const r = await app.api('POST', '/api/projects', {
    token: u.token,
    body: { name: '  Launch plan  ' },
  });
  assert.equal(r.status, 201, got(r));
  assert.equal(r.body.name, 'Launch plan');
  assert.equal(String(r.body.ownerId), u.id);
  assert.equal(r.body.role, 'owner');
});

test('an empty, blank or 101-character project name is 400 invalid_name', async () => {
  const u = await user(app);
  for (const name of ['', '   ', 'x'.repeat(101), 7]) {
    const r = await app.api('POST', '/api/projects', { token: u.token, body: { name } });
    assert.equal(r.status, 400, `${JSON.stringify(name)}: ${got(r)}`);
    assert.equal(r.body.error, 'invalid_name');
  }
});

test("the project list holds the caller's projects only, oldest first", async () => {
  const a = await user(app, 'a');
  const b = await user(app, 'b');
  const first = await project(a.token, 'First');
  const second = await project(a.token, 'Second');
  await project(b.token, 'Not yours');
  const r = await app.api('GET', '/api/projects', { token: a.token });
  assert.equal(r.status, 200, got(r));
  assert.deepEqual(
    r.body.items.map((p: { id: unknown }) => String(p.id)),
    [String(first.id), String(second.id)],
  );
});

test("someone else's project is 404 not_found, not 403", async () => {
  const a = await user(app, 'a');
  const b = await user(app, 'b');
  const p = await project(a.token);
  const tasks = await app.api('GET', `/api/projects/${p.id}/tasks`, { token: b.token });
  assert.equal(tasks.status, 404, got(tasks));
  assert.equal(tasks.body.error, 'not_found');
  const members = await app.api('POST', `/api/projects/${p.id}/members`, {
    token: b.token,
    body: { email: b.email },
  });
  assert.equal(members.status, 404, got(members));
  assert.equal(members.body.error, 'not_found');
});

test('the owner adds a member, who then sees the project with role member', async () => {
  const owner = await user(app, 'owner');
  const m = await user(app, 'member');
  const p = await project(owner.token);
  const r = await app.api('POST', `/api/projects/${p.id}/members`, {
    token: owner.token,
    body: { email: ` ${m.email.toUpperCase()} ` },
  });
  assert.equal(r.status, 201, got(r));
  assert.equal(String(r.body.userId), m.id);
  assert.equal(r.body.role, 'member');
  const list = await app.api('GET', '/api/projects', { token: m.token });
  const seen = list.body.items.find((x: { id: unknown }) => String(x.id) === String(p.id));
  assert.ok(seen, `member's list: ${got(list)}`);
  assert.equal(seen.role, 'member');
});

test('a member who is not the owner cannot add members: 403 forbidden', async () => {
  const owner = await user(app, 'owner');
  const m = await user(app, 'member');
  const other = await user(app, 'other');
  const p = await project(owner.token);
  await app.api('POST', `/api/projects/${p.id}/members`, {
    token: owner.token,
    body: { email: m.email },
  });
  const r = await app.api('POST', `/api/projects/${p.id}/members`, {
    token: m.token,
    body: { email: other.email },
  });
  assert.equal(r.status, 403, got(r));
  assert.equal(r.body.error, 'forbidden');
});

test('adding an unknown email is 404 user_not_found; adding a member twice or the owner is 409', async () => {
  const owner = await user(app, 'owner');
  const m = await user(app, 'member');
  const p = await project(owner.token);
  const unknown = await app.api('POST', `/api/projects/${p.id}/members`, {
    token: owner.token,
    body: { email: email('ghost') },
  });
  assert.equal(unknown.status, 404, got(unknown));
  assert.equal(unknown.body.error, 'user_not_found');
  await app.api('POST', `/api/projects/${p.id}/members`, {
    token: owner.token,
    body: { email: m.email },
  });
  const twice = await app.api('POST', `/api/projects/${p.id}/members`, {
    token: owner.token,
    body: { email: m.email },
  });
  assert.equal(twice.status, 409, got(twice));
  assert.equal(twice.body.error, 'already_member');
  const self = await app.api('POST', `/api/projects/${p.id}/members`, {
    token: owner.token,
    body: { email: owner.email },
  });
  assert.equal(self.status, 409, got(self));
  assert.equal(self.body.error, 'already_member');
});
