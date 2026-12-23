// Starts the real server on this computer with a throwaway database.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listen } from './fakes.mjs';

const root = join(import.meta.dirname, '..', 'server');
const bin = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
export const ADMIN_KEY = 'test-admin-key-for-this-run';

export async function startServer(fixedPort, extraEnv = {}) {
  const data = mkdtempSync(join(tmpdir(), 'vc-test-'));
  const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', ...extraEnv };
  const migrate = spawnSync(process.execPath, [bin, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', data], { cwd: root, env, encoding: 'utf8' });
  if (migrate.status) throw new Error(migrate.stdout + migrate.stderr);
  const probe = createServer();
  const port = fixedPort || await listen(probe);
  if (!fixedPort) await new Promise((r) => probe.close(r));
  const child = spawn(process.execPath, [bin, 'dev', '--port', port, '--inspector-port', '0', '--persist-to', data, '--var', `ADMIN_KEY:${ADMIN_KEY}`, '--var', 'APP_SECRET:test-secret'], { cwd: root, env, detached: true });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (await fetch(`${url}/api/ip`).then((r) => r.ok, () => false)) break;
    if (i > 120) throw new Error(`Server did not start:\n${output}`);
    await new Promise((r) => setTimeout(r, 250));
  }

  let cookie = '';
  async function admin(method, path, body) {
    const response = await fetch(`${url}/api/admin/${path}`, { method, headers: { cookie, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) });
    if (path === 'login' && response.ok) cookie = response.headers.get('set-cookie').split(';')[0];
    return { status: response.status, ...(await response.json()) };
  }
  // Runs the scheduled health check now.
  const runChecks = () => fetch(`${url}/cdn-cgi/handler/scheduled`).then((r) => r.text());
  return { url, admin, runChecks, log: () => output, async stop() {
    const ended = new Promise((r) => child.once('exit', r));
    process.kill(-child.pid, 'SIGTERM');
    await ended;
    rmSync(data, { recursive: true, force: true });
  } };
}
