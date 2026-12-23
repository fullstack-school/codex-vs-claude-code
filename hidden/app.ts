// Starts the app under test with `npm start` in APP_DIR, on a free port and its own DATA_DIR.
// The agents never see this folder: the runner copies only spec/APP.md into their workspace.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const APP_DIR = resolve(process.env.APP_DIR ?? 'reference');

export type Reply = { status: number; body: any; type: string };

export type App = {
  url: string;
  dataDir: string;
  api: (
    method: string,
    path: string,
    opts?: { token?: string; body?: unknown; raw?: string },
  ) => Promise<Reply>;
  stop: () => Promise<void>;
  restart: () => Promise<void>;
};

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => ok(port));
    });
  });
}

async function waitUp(url: string, child: ChildProcess, log: string[], ms: number) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (child.exitCode !== null) {
      throw new Error(`npm start exited with ${child.exitCode}: ${log.join('').slice(-600)}`);
    }
    try {
      await fetch(`${url}/api/me`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error(
    `the app didn't answer on ${url} within ${ms / 1000} s: ${log.join('').slice(-600)}`,
  );
}

export async function startApp(): Promise<App> {
  const dataDir = mkdtempSync(join(tmpdir(), 'hidden-data-'));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;

  const boot = async () => {
    const log: string[] = [];
    child = spawn('npm', ['start', '--silent'], {
      cwd: APP_DIR,
      env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production' },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d) => log.push(String(d)));
    child.stderr?.on('data', (d) => log.push(String(d)));
    await waitUp(url, child, log, 60_000);
  };

  const stop = async () => {
    const c = child;
    if (!c || c.exitCode !== null || c.signalCode !== null || c.pid === undefined) return;
    const exited = new Promise((r) => c.once('exit', r));
    try {
      process.kill(-c.pid, 'SIGTERM');
    } catch {}
    const timer = setTimeout(() => {
      try {
        process.kill(-(c.pid as number), 'SIGKILL');
      } catch {}
    }, 5_000);
    await exited;
    clearTimeout(timer);
    // Give PGlite's files a moment after the process group is gone.
    await new Promise((r) => setTimeout(r, 200));
  };

  const api: App['api'] = async (method, path, opts = {}) => {
    const headers: Record<string, string> = {};
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    let body: string | undefined;
    if (opts.raw !== undefined) body = opts.raw;
    else if (opts.body !== undefined) body = JSON.stringify(opts.body);
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(url + path, { method, headers, body });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, body: parsed, type: res.headers.get('content-type') ?? '' };
  };

  await boot();
  return {
    url,
    dataDir,
    api,
    stop,
    restart: async () => {
      await stop();
      await boot();
    },
  };
}

let n = 0;
/** A fresh, valid email for each call, so tests don't depend on each other. */
export const email = (tag = 'user') => `${tag}.${process.pid}.${Date.now()}.${n++}@example.test`;
export const PASSWORD = 'correct horse battery';

/** Signs up and logs in; returns the user id, email and a token. */
export async function user(app: App, tag = 'user') {
  const e = email(tag);
  const s = await app.api('POST', '/api/signup', { body: { email: e, password: PASSWORD } });
  if (s.status !== 201) throw new Error(`signup answered ${s.status} ${JSON.stringify(s.body)}`);
  const l = await app.api('POST', '/api/login', { body: { email: e, password: PASSWORD } });
  if (l.status !== 200) throw new Error(`login answered ${l.status} ${JSON.stringify(l.body)}`);
  return { id: String(s.body.id), email: e, token: String(l.body.token) };
}

/** Shows status and body together, so a failure message says what came back. */
export const got = (r: Reply) => `${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`;
