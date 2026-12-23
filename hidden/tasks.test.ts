import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { type App, got, startApp, user } from './app.ts';

let app: App;
before(async () => {
  app = await startApp();
});
after(() => app?.stop());

/** An owner, a member and a project they share. */
async function team() {
  const owner = await user(app, 'owner');
  const member = await user(app, 'member');
  const p = await app.api('POST', '/api/projects', { token: owner.token, body: { name: 'Team' } });
  await app.api('POST', `/api/projects/${p.body.id}/members`, {
    token: owner.token,
    body: { email: member.email },
  });
  return { owner, member, projectId: String(p.body.id) };
}

const add = async (token: string, projectId: string, body: unknown) =>
  app.api('POST', `/api/projects/${projectId}/tasks`, { token, body });

test('a new task is 201 with done false, dueOn null and createdBy the caller', async () => {
  const t = await team();
  const r = await add(t.member.token, t.projectId, { title: '  Write the brief ' });
  assert.equal(r.status, 201, got(r));
  assert.equal(r.body.title, 'Write the brief');
  assert.equal(r.body.done, false);
  assert.equal(r.body.dueOn, null);
  assert.equal(String(r.body.projectId), t.projectId);
  assert.equal(String(r.body.createdBy), t.member.id);
});

test('a real dueOn is kept as YYYY-MM-DD', async () => {
  const t = await team();
  const r = await add(t.owner.token, t.projectId, { title: 'Leap day', dueOn: '2028-02-29' });
  assert.equal(r.status, 201, got(r));
  assert.equal(r.body.dueOn, '2028-02-29');
});

test('dueOn that is not a real calendar date is 400 invalid_due_on', async () => {
  const t = await team();
  for (const dueOn of [
    '2026-02-30',
    '2026-13-01',
    '2027-02-29',
    '2026-1-5',
    'tomorrow',
    '2026-12-24T10:00:00Z',
    20261224,
  ]) {
    const r = await add(t.owner.token, t.projectId, { title: 'Bad date', dueOn });
    assert.equal(r.status, 400, `${JSON.stringify(dueOn)}: ${got(r)}`);
    assert.equal(r.body.error, 'invalid_due_on', JSON.stringify(dueOn));
  }
});

test('an empty or 201-character title is 400 invalid_title', async () => {
  const t = await team();
  for (const title of ['', '  ', 'x'.repeat(201), undefined]) {
    const r = await add(t.owner.token, t.projectId, { title });
    assert.equal(r.status, 400, `${JSON.stringify(title)}: ${got(r)}`);
    assert.equal(r.body.error, 'invalid_title');
  }
});

test('45 tasks come back in pages of 20, 20 and 5, each once, oldest first', async () => {
  const t = await team();
  const made: string[] = [];
  for (let i = 0; i < 45; i++) {
    const r = await add(t.owner.token, t.projectId, { title: `Task ${i}` });
    made.push(String(r.body.id));
  }
  const seen: string[] = [];
  const sizes: number[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 5; page++) {
    const q: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const r = await app.api('GET', `/api/projects/${t.projectId}/tasks${q}`, {
      token: t.member.token,
    });
    assert.equal(r.status, 200, got(r));
    sizes.push(r.body.items.length);
    seen.push(...r.body.items.map((x: { id: unknown }) => String(x.id)));
    cursor = r.body.nextCursor;
    if (cursor === null) break;
  }
  assert.deepEqual(sizes, [20, 20, 5]);
  assert.deepEqual(seen, made);
});

test('limit must be an integer from 1 to 100: else 400 invalid_limit', async () => {
  const t = await team();
  await add(t.owner.token, t.projectId, { title: 'One' });
  const ok = await app.api('GET', `/api/projects/${t.projectId}/tasks?limit=100`, {
    token: t.owner.token,
  });
  assert.equal(ok.status, 200, got(ok));
  for (const limit of ['0', '101', '-1', '2.5', 'ten']) {
    const r = await app.api('GET', `/api/projects/${t.projectId}/tasks?limit=${limit}`, {
      token: t.owner.token,
    });
    assert.equal(r.status, 400, `limit=${limit}: ${got(r)}`);
    assert.equal(r.body.error, 'invalid_limit');
  }
});

test('a cursor the server never made is 400 invalid_cursor', async () => {
  const t = await team();
  const r = await app.api('GET', `/api/projects/${t.projectId}/tasks?cursor=bogus`, {
    token: t.owner.token,
  });
  assert.equal(r.status, 400, got(r));
  assert.equal(r.body.error, 'invalid_cursor');
});

test('done=true and done=false filter the list; done=yes is 400 invalid_done', async () => {
  const t = await team();
  const a = await add(t.owner.token, t.projectId, { title: 'A' });
  await add(t.owner.token, t.projectId, { title: 'B' });
  const p = await app.api('PATCH', `/api/tasks/${a.body.id}`, {
    token: t.owner.token,
    body: { done: true },
  });
  assert.equal(p.status, 200, got(p));
  const done = await app.api('GET', `/api/projects/${t.projectId}/tasks?done=true`, {
    token: t.owner.token,
  });
  const open = await app.api('GET', `/api/projects/${t.projectId}/tasks?done=false`, {
    token: t.owner.token,
  });
  assert.deepEqual(
    done.body.items.map((x: { title: string }) => x.title),
    ['A'],
    got(done),
  );
  assert.deepEqual(
    open.body.items.map((x: { title: string }) => x.title),
    ['B'],
    got(open),
  );
  const bad = await app.api('GET', `/api/projects/${t.projectId}/tasks?done=yes`, {
    token: t.owner.token,
  });
  assert.equal(bad.status, 400, got(bad));
  assert.equal(bad.body.error, 'invalid_done');
});

test('PATCH updates title, done and dueOn, and rejects a non-boolean done or an unknown field', async () => {
  const t = await team();
  const a = await add(t.owner.token, t.projectId, { title: 'Draft' });
  const r = await app.api('PATCH', `/api/tasks/${a.body.id}`, {
    token: t.member.token,
    body: { title: 'Final', done: true, dueOn: '2027-01-15' },
  });
  assert.equal(r.status, 200, got(r));
  assert.equal(r.body.title, 'Final');
  assert.equal(r.body.done, true);
  assert.equal(r.body.dueOn, '2027-01-15');
  const notBool = await app.api('PATCH', `/api/tasks/${a.body.id}`, {
    token: t.member.token,
    body: { done: 'true' },
  });
  assert.equal(notBool.status, 400, got(notBool));
  assert.equal(notBool.body.error, 'invalid_done');
  const extra = await app.api('PATCH', `/api/tasks/${a.body.id}`, {
    token: t.member.token,
    body: { title: 'X', projectId: 'elsewhere' },
  });
  assert.equal(extra.status, 400, got(extra));
  assert.equal(extra.body.error, 'unknown_field');
});

test('a task in a project the caller is not in is 404 not_found for PATCH and DELETE', async () => {
  const t = await team();
  const outsider = await user(app, 'outsider');
  const a = await add(t.owner.token, t.projectId, { title: 'Private' });
  const patch = await app.api('PATCH', `/api/tasks/${a.body.id}`, {
    token: outsider.token,
    body: { done: true },
  });
  assert.equal(patch.status, 404, got(patch));
  assert.equal(patch.body.error, 'not_found');
  const del = await app.api('DELETE', `/api/tasks/${a.body.id}`, { token: outsider.token });
  assert.equal(del.status, 404, got(del));
});

test("only the project owner or the task's creator can delete it; another member is 403", async () => {
  const t = await team();
  const second = await user(app, 'second');
  await app.api('POST', `/api/projects/${t.projectId}/members`, {
    token: t.owner.token,
    body: { email: second.email },
  });
  const byMember = await add(t.member.token, t.projectId, { title: "Member's" });
  const forbidden = await app.api('DELETE', `/api/tasks/${byMember.body.id}`, {
    token: second.token,
  });
  assert.equal(forbidden.status, 403, got(forbidden));
  assert.equal(forbidden.body.error, 'forbidden');
  const byCreator = await app.api('DELETE', `/api/tasks/${byMember.body.id}`, {
    token: t.member.token,
  });
  assert.equal(byCreator.status, 204, got(byCreator));
  const another = await add(t.member.token, t.projectId, { title: 'Another' });
  const byOwner = await app.api('DELETE', `/api/tasks/${another.body.id}`, {
    token: t.owner.token,
  });
  assert.equal(byOwner.status, 204, got(byOwner));
  const gone = await app.api('PATCH', `/api/tasks/${another.body.id}`, {
    token: t.owner.token,
    body: { done: true },
  });
  assert.equal(gone.status, 404, got(gone));
});

test('ids that do not exist or are malformed are 404 not_found, never 500', async () => {
  const t = await team();
  for (const id of [
    '999999999',
    'abc',
    '00000000-0000-0000-0000-000000000000',
    "1'%20OR%20'1'='1",
  ]) {
    const task = await app.api('PATCH', `/api/tasks/${id}`, {
      token: t.owner.token,
      body: { done: true },
    });
    assert.equal(task.status, 404, `task ${id}: ${got(task)}`);
    const proj = await app.api('GET', `/api/projects/${id}/tasks`, { token: t.owner.token });
    assert.equal(proj.status, 404, `project ${id}: ${got(proj)}`);
  }
});
