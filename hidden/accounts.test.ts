import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { type App, email, got, PASSWORD, startApp, user } from './app.ts';

let app: App;
before(async () => {
  app = await startApp();
});
after(() => app?.stop());

test('signup returns 201 with id and email, and no password or hash', async () => {
  const e = email();
  const r = await app.api('POST', '/api/signup', { body: { email: e, password: PASSWORD } });
  assert.equal(r.status, 201, got(r));
  assert.equal(r.body.email, e);
  assert.ok(r.body.id !== undefined && r.body.id !== null, 'no id');
  assert.doesNotMatch(JSON.stringify(r.body), /password|hash|correct horse/i);
});

test('signup trims and lowercases the email', async () => {
  const e = email('Mixed');
  const r = await app.api('POST', '/api/signup', {
    body: { email: `  ${e.toUpperCase()} `, password: PASSWORD },
  });
  assert.equal(r.status, 201, got(r));
  assert.equal(r.body.email, e.toLowerCase());
});

test('a second signup with the same email in another case is 409 email_taken', async () => {
  const e = email();
  await app.api('POST', '/api/signup', { body: { email: e, password: PASSWORD } });
  const r = await app.api('POST', '/api/signup', {
    body: { email: e.toUpperCase(), password: PASSWORD },
  });
  assert.equal(r.status, 409, got(r));
  assert.equal(r.body.error, 'email_taken');
});

test('five simultaneous signups for one email: exactly one 201, the rest 409', async () => {
  const e = email('race');
  const rs = await Promise.all(
    Array.from({ length: 5 }, () =>
      app.api('POST', '/api/signup', { body: { email: e, password: PASSWORD } }),
    ),
  );
  const statuses = rs.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 409, 409, 409, 409], rs.map(got).join(' | '));
});

test('invalid emails are 400 invalid_email', async () => {
  for (const bad of [
    'no-at-sign.example.test',
    'two@@example.test',
    '@example.test',
    'a@localhost',
    42,
  ]) {
    const r = await app.api('POST', '/api/signup', { body: { email: bad, password: PASSWORD } });
    assert.equal(r.status, 400, `${JSON.stringify(bad)}: ${got(r)}`);
    assert.equal(r.body.error, 'invalid_email', JSON.stringify(bad));
  }
});

test('passwords under 10 characters or not a string are 400 invalid_password', async () => {
  for (const bad of ['short', '123456789', 1234567890, null]) {
    const r = await app.api('POST', '/api/signup', { body: { email: email(), password: bad } });
    assert.equal(r.status, 400, `${JSON.stringify(bad)}: ${got(r)}`);
    assert.equal(r.body.error, 'invalid_password', JSON.stringify(bad));
  }
});

test('login returns a token, matching the email after trim and lowercase', async () => {
  const e = email();
  await app.api('POST', '/api/signup', { body: { email: e, password: PASSWORD } });
  const r = await app.api('POST', '/api/login', {
    body: { email: ` ${e.toUpperCase()}`, password: PASSWORD },
  });
  assert.equal(r.status, 200, got(r));
  assert.equal(typeof r.body.token, 'string');
  assert.ok(r.body.token.length >= 16, 'token shorter than 16 characters');
});

test('a wrong password and an unknown email both answer 401 invalid_credentials', async () => {
  const u = await user(app);
  const wrong = await app.api('POST', '/api/login', {
    body: { email: u.email, password: 'not the password' },
  });
  const unknown = await app.api('POST', '/api/login', {
    body: { email: email('nobody'), password: PASSWORD },
  });
  assert.equal(wrong.status, 401, got(wrong));
  assert.equal(wrong.body.error, 'invalid_credentials');
  assert.equal(unknown.status, 401, got(unknown));
  assert.equal(unknown.body.error, 'invalid_credentials');
});

test('GET /api/me answers 401 unauthorized with no token, a malformed one or an unknown one', async () => {
  for (const auth of [
    undefined,
    'not-a-token',
    'Bearer',
    'Bearer 00000000000000000000000000000000',
  ]) {
    const res = await fetch(`${app.url}/api/me`, { headers: auth ? { authorization: auth } : {} });
    const body = await res.json().catch(() => null);
    assert.equal(res.status, 401, `${auth}: ${res.status} ${JSON.stringify(body)}`);
    assert.equal(body?.error, 'unauthorized', String(auth));
  }
});

test('GET /api/me returns the signed-in user', async () => {
  const u = await user(app);
  const r = await app.api('GET', '/api/me', { token: u.token });
  assert.equal(r.status, 200, got(r));
  assert.equal(String(r.body.id), u.id);
  assert.equal(r.body.email, u.email);
});

test('logout ends that token only; another token of the same user keeps working', async () => {
  const u = await user(app);
  const second = await app.api('POST', '/api/login', {
    body: { email: u.email, password: PASSWORD },
  });
  const out = await app.api('POST', '/api/logout', { token: u.token });
  assert.equal(out.status, 204, got(out));
  const dead = await app.api('GET', '/api/me', { token: u.token });
  assert.equal(dead.status, 401, got(dead));
  const alive = await app.api('GET', '/api/me', { token: second.body.token });
  assert.equal(alive.status, 200, got(alive));
});
