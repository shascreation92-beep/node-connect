// The Help page, the health of the UK address before connecting, and names of internet companies.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { httpProxy } from './fakes.mjs';
import { ADMIN_KEY, startServer } from './server.mjs';

const require = createRequire(import.meta.url);
const { createApi } = require('../desktop/src/api.js');
const { Controller } = require('../desktop/src/controller.js');
const { Forwarder } = require('../desktop/src/forwarder.js');
const { describe } = require('../desktop/src/problem.js');
const { providerName } = require('../desktop/src/provider.js');

const LOGIN = { username: 'team', password: 'secret-pass' };
let server; let proxy; let controller; let forwarder;
const state = () => server.admin('GET', 'state');
async function until(what, check) {
  for (const end = Date.now() + 8000; ;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(controller.view)}`);
    await new Promise((r) => { setTimeout(r, 40); });
  }
}

before(async () => {
  server = await startServer();
  proxy = await httpProxy(LOGIN);
  await server.admin('POST', 'login', { key: ADMIN_KEY });
  await server.admin('POST', 'proxies', { items: [{ label: 'London 1', protocol: 'http', host: '127.0.0.1', port: proxy.port, ...LOGIN, country: 'GB', maxUsers: 5 }] });
  forwarder = new Forwarder();
  const values = {};
  controller = new Controller({
    api: createApi(server.url), forwarder, deviceName: 'PC-01', version: '1.6.2', relayPort: await forwarder.listen(),
    store: { get: (k) => values[k], set: (p) => Object.assign(values, p) },
    times: { checkIn: 100, waiting: 80, waitingSlow: 80, retry: 100 },
  });
  await controller.register('ali@team.com');
});
after(async () => {
  controller.close();
  await forwarder.close?.();
  await proxy.close?.();
  await server.stop();
  setTimeout(() => process.exit(), 200).unref();
});

test('internet companies are shown by the name people know', () => {
  assert.equal(providerName('DSLAM Infrastructure South', 17557), 'PTCL');
  assert.equal(providerName('DSLAM Infrastructure South'), 'PTCL');
  assert.equal(providerName('Something Technical', 45595), 'PTCL');
  assert.equal(providerName('Nayatel (Pvt) Ltd'), 'Nayatel');
  assert.equal(providerName('Acme Broadband, Inc.'), 'Acme Broadband');
  assert.equal(providerName(''), '');
});

test('a laptop that is not approved cannot send reports', async () => {
  await assert.rejects(controller.reportProblem('hello', []), /approve this laptop/);
  assert.deepEqual((await state()).reports, []);
});

test('the app learns whether the UK address works before anyone connects', async () => {
  const s = await state();
  await server.admin('POST', `requests/${s.devices[0].id}/approve`, { name: 'Ali Khan', proxyId: s.proxies[0].id });
  await until('ready', () => controller.view.phase === 'ready');
  assert.equal(controller.view.health, 'new');
  await server.runChecks();
  const { health } = (await state()).proxies[0];
  assert.notEqual(health, 'new');
  await until('health', () => controller.view.health === health);
});

test('a report arrives with what the person saw, and can be closed', async () => {
  const facts = describe({
    view: controller.view, version: '1.6.2', network: { online: true, kind: 'wifi', name: 'Khan Home' },
    failures: [{ site: 'vinted.co.uk', reason: 'The proxy seller refused it.' }],
  });
  await controller.reportProblem('Vinted <b>does not</b> open', facts);
  const [report] = (await state()).reports;
  assert.equal(report.note, 'Vinted <b>does not</b> open');
  assert.equal(report.device, 'PC-01');
  assert.deepEqual(JSON.parse(report.facts), facts);
  assert.ok(facts.some(([name]) => name === 'Did not open: vinted.co.uk'));
  assert.ok(!report.facts.includes('Khan Home'), 'the Wi-Fi name stays on the laptop');
  assert.equal((await server.admin('DELETE', `reports/${report.id}`)).ok, true);
  assert.deepEqual((await state()).reports, []);
});

test('unusable and endless reports are refused, and leave with the person', async () => {
  await assert.rejects(controller.reportProblem('x', 'no'), /could not be read/);
  await assert.rejects(controller.reportProblem('x', Array(21).fill(['a', 'b'])), /could not be read/);
  for (let i = 0; i < 4; i++) await controller.reportProblem(`again ${i}`, []);
  await assert.rejects(controller.reportProblem('too many', []), /Too many/);
  const s = await state();
  assert.equal(s.reports.length, 4);
  await server.admin('DELETE', `users/${s.users[0].id}`);
  assert.deepEqual((await state()).reports, []);
});

test('reports need the admin to read or close', async () => {
  assert.equal((await fetch(`${server.url}/api/admin/reports/abc`, { method: 'DELETE' })).status, 401);
  assert.equal((await fetch(`${server.url}/api/device/report`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
});
