import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { httpProxy, listen, socksProxy } from './fakes.mjs';
import { ADMIN_KEY, startServer } from './server.mjs';

const require = createRequire(import.meta.url);
const { createApi } = require('../desktop/src/api.js');
const { Controller } = require('../desktop/src/controller.js');
const { Forwarder } = require('../desktop/src/forwarder.js');
const { createGateway } = require('../gateway/gateway.js');

const LOGIN = { username: 'team', password: 'secret-pass' };
const folder = mkdtempSync(join(tmpdir(), 'vc-cert-'));
let server; let site; let siteUrl; let main; let spare; let gateway;
const laptops = [];

before(async () => {
  server = await startServer();
  site = http.createServer((req, res) => res.end('page'));
  siteUrl = `http://127.0.0.1:${await listen(site)}/page`;
  main = await httpProxy(LOGIN);
  spare = await socksProxy(LOGIN);
  await server.admin('POST', 'login', { key: ADMIN_KEY });
  await server.admin('GET', 'state'); // tells the server its own address
});
after(async () => {
  for (const l of laptops) { l.controller.close(); await l.forwarder.close(); }
  await gateway?.close();
  await Promise.all([server.stop(), main.stop(), spare.stop()]);
  site.close();
  rmSync(folder, { recursive: true, force: true });
});

const state = () => server.admin('GET', 'state');
const proxyNamed = async (label) => (await state()).proxies.find((p) => p.label === label);
const events = async () => (await server.admin('GET', 'activity')).activity.map((a) => a.text);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, check) {
  const end = Date.now() + 10_000;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}`);
    await wait(40);
  }
}

async function laptop(name, proxyId) {
  const values = {};
  const store = { get: (k) => values[k], set: (p) => Object.assign(values, p) };
  const forwarder = new Forwarder();
  const port = await forwarder.listen();
  const controller = new Controller({
    api: createApi(server.url, () => store.get('gateway')), forwarder, store, deviceName: name, version: '1.1.0',
    times: { checkIn: 150, waiting: 100, waitingSlow: 100, retry: 100, offlineGrace: 5000, errorCheckGap: 0 },
  });
  const it = { controller, forwarder, port, values };
  laptops.push(it);
  await controller.register(`${name}@team.com`);
  const request = (await state()).devices.find((d) => d.name === name);
  const ok = await server.admin('POST', `requests/${request.id}/approve`, { name, proxyId });
  assert.equal(ok.status, 200, ok.error);
  controller.connect();
  await until(`${name} connects`, () => controller.view.phase === 'connected');
  return it;
}

const browse = (port) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: siteUrl, headers: { host: new URL(siteUrl).host } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
});

let ali;

test('health checks measure each IP, both kinds of proxy', async () => {
  const ip = (label, port, protocol, extra) => ({ label, protocol, host: '127.0.0.1', port, ...LOGIN, country: 'GB', maxUsers: 3, ...extra });
  const added = await server.admin('POST', 'proxies', { items: [ip('Main', main.port, 'http'), ip('Spare', spare.port, 'socks5', { isBackup: true })] });
  assert.equal(added.status, 201, added.error);
  await server.runChecks();
  for (const label of ['Main', 'Spare']) {
    const p = await proxyNamed(label);
    assert.ok(['ok', 'country'].includes(p.health), `${label}: ${p.health}`);
    assert.ok(p.latency > 0 && p.checkedAt > 0);
  }
});

test('nobody can be seated on a backup by hand', async () => {
  ali = await laptop('ali', (await proxyNamed('Main')).id);
  const user = (await state()).users[0];
  const refused = await server.admin('PATCH', `users/${user.id}`, { proxyId: (await proxyNamed('Spare')).id });
  assert.equal(refused.status, 409);
  assert.equal((await server.admin('PATCH', `proxies/${(await proxyNamed('Main')).id}`, { isBackup: true })).status, 409);
});

test('one failed check changes nothing, the second moves everyone to the backup', async () => {
  main.setPassword('changed-by-seller');
  await server.runChecks();
  assert.notEqual((await proxyNamed('Main')).health, 'down');
  await server.runChecks();
  assert.equal((await proxyNamed('Main')).health, 'down');
  const s = await state();
  assert.equal(s.users[0].proxyId, s.proxies.find((p) => p.label === 'Spare').id);
  assert.equal(s.proxies.find((p) => p.label === 'Spare').isBackup, 0);
  await until('ali works through the backup', () => ali.controller.view.phase === 'connected' && ali.controller.activeProxy?.protocol === 'socks5');
  assert.equal(await browse(ali.port), 200);
  assert.ok((await events()).some((e) => /Main stopped working \(sign-in refused\)\. Moved 1 person to Spare/.test(e)));
});

test('the repaired IP becomes the new backup', async () => {
  main.setPassword(LOGIN.password);
  await server.runChecks();
  const p = await proxyNamed('Main');
  assert.notEqual(p.health, 'down');
  assert.equal(p.isBackup, 1);
  assert.ok((await events()).some((e) => /Main is working again. It is now a backup/.test(e)));
});

test('with no backup left, it says so once and moves people as soon as one is ready', async () => {
  await server.admin('PATCH', `proxies/${(await proxyNamed('Main')).id}`, { enabled: false });
  await spare.stop();
  for (let i = 0; i < 4; i++) await server.runChecks();
  assert.equal((await events()).filter((e) => /No backup is free/.test(e)).length, 1);
  await server.admin('PATCH', `proxies/${(await proxyNamed('Main')).id}`, { enabled: true });
  await server.runChecks();
  await server.runChecks();
  assert.equal((await state()).users[0].proxyId, (await proxyNamed('Main')).id);
  await until('ali is back', () => ali.controller.view.phase === 'connected' && ali.controller.view.label === 'Main');
});

test('alerts are encrypted so that only the phone can read them', async () => {
  const { alerts } = await server.admin('GET', 'extras');
  const phone = createECDH('prime256v1');
  phone.generateKeys();
  const auth = randomBytes(16);
  const keys = { p256dh: phone.getPublicKey('base64url'), auth: auth.toString('base64url') };
  const evil = await server.admin('POST', 'phones', { ...keys, endpoint: 'https://evil.example/x', name: 'Phone' });
  assert.equal(evil.status, 400);
  const good = await server.admin('POST', 'phones', { ...keys, endpoint: 'https://fcm.googleapis.com/fcm/send/test', name: 'Phone' });
  assert.equal(good.status, 201, good.error);
  const { phones } = (await server.admin('GET', 'extras')).alerts;
  assert.equal(phones.length, 1);
  assert.equal((await server.admin('DELETE', `phones/${phones[0].id}`)).status, 200);
  assert.equal(Buffer.from(alerts.publicKey, 'base64url').length, 65);

  const { sealMessage } = await import('../server/src/alerts.js');
  const sealed = Buffer.from(await sealMessage('{"title":"Hi"}', keys.p256dh, keys.auth));
  const [salt, theirKey, data] = [sealed.subarray(0, 16), sealed.subarray(21, 86), sealed.subarray(86)];
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), phone.getPublicKey(), theirKey]);
  const secret = Buffer.from(hkdfSync('sha256', phone.computeSecret(theirKey), auth, info, 32));
  const key = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: nonce\0', 12));
  const open = createDecipheriv('aes-128-gcm', key, nonce).setAuthTag(data.subarray(-16));
  const text = Buffer.concat([open.update(data.subarray(0, -16)), open.final()]);
  assert.equal(text.toString('utf8', 0, text.length - 1), '{"title":"Hi"}');
  assert.equal(text.at(-1), 2);
});

test('the gateway only accepts its own key', async () => {
  const bad = await fetch(`${server.url}/api/gateway/sync`, { method: 'POST', headers: { authorization: 'Bearer nope', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(bad.status, 401);
  const early = await server.admin('PATCH', 'gateway', { on: true });
  assert.equal(early.status, 409);
});

test('through the gateway, laptops browse without ever receiving the proxy password', async () => {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '30', '-subj', '/CN=node-connect-gateway', '-keyout', join(folder, 'key.pem'), '-out', join(folder, 'cert.pem')], { stdio: 'ignore' });
  const { key } = await server.admin('POST', 'gateway', {});
  gateway = createGateway({
    panelUrl: server.url, key, publicHost: '127.0.0.1', cert: readFileSync(join(folder, 'cert.pem'), 'utf8').trim(), privateKey: readFileSync(join(folder, 'key.pem'), 'utf8'), syncEvery: 150, log: () => {},
  });
  await gateway.listen(0, '127.0.0.1');
  assert.equal((await server.admin('PATCH', 'gateway', { on: true })).status, 200);

  const seen = [];
  const real = ali.controller.api.checkIn;
  ali.controller.api.checkIn = async (...args) => { const reply = await real(...args); seen.push(reply); return reply; };
  await until('ali switches to the gateway', () => ali.controller.activeProxy?.protocol === 'gateway' && ali.controller.view.phase === 'connected');
  const before = main.seen.length;
  assert.equal(await browse(ali.port), 200);
  assert.ok(main.seen.length > before, 'traffic still leaves through the UK IP');
  await until('the next check-in', () => seen.length > 0); // the switch itself can come from one that was already on its way
  assert.ok(!JSON.stringify(seen).includes(LOGIN.password));
});

test('off cuts a gateway connection quickly, even if the app does not cooperate', async () => {
  const user = (await state()).users[0];
  const proxy = ali.controller.activeProxy;
  const { openTunnel } = require('../desktop/src/tunnel.js');
  const target = new URL(siteUrl);
  const tunnel = await openTunnel(proxy, target.hostname, Number(target.port));
  const cut = new Promise((r) => tunnel.once('close', r));
  tunnel.resume();
  await server.admin('PATCH', `users/${user.id}`, { enabled: false });
  await cut;
  await assert.rejects(openTunnel(proxy, target.hostname, Number(target.port)), { code: 'auth' });
  await server.admin('PATCH', `users/${user.id}`, { enabled: true });
  await until('ali is back', () => ali.controller.view.phase === 'connected');
});

test('a gateway with a different certificate is refused', async () => {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '30', '-subj', '/CN=node-connect-gateway', '-keyout', join(folder, 'k2.pem'), '-out', join(folder, 'c2.pem')], { stdio: 'ignore' });
  const { openTunnel } = require('../desktop/src/tunnel.js');
  await assert.rejects(openTunnel({ ...ali.controller.activeProxy, cert: readFileSync(join(folder, 'c2.pem'), 'utf8') }, '127.0.0.1', 80));
});

test('when the main address is unreachable, check-ins arrive through the gateway', async () => {
  const token = ali.values.token;
  const backup = createApi('http://127.0.0.1:9', () => ali.values.gateway);
  assert.equal((await backup.checkIn(token, { connected: true })).status, 'on');
  const none = createApi('http://127.0.0.1:9', () => null);
  await assert.rejects(none.checkIn(token, {}), /Could not reach the server/);
  await assert.rejects(backup.checkIn('wrong-token-wrong-token', {}), { status: 401 });
});

test('removing the gateway sends laptops back to the proxy directly', async () => {
  await server.admin('DELETE', 'gateway');
  await until('ali connects directly', () => ali.controller.activeProxy?.protocol === 'http' && ali.controller.view.phase === 'connected');
  assert.equal(await browse(ali.port), 200);
});

test('sites that fail are listed with the reason, and response time is a real answer', async () => {
  const proxy = await httpProxy(LOGIN);
  const relay = new Forwarder({ pingTarget: { host: '127.0.0.1', port: Number(new URL(siteUrl).port) } });
  const port = await relay.listen();
  assert.equal(await relay.ping(), null);
  relay.use({ protocol: 'http', host: '127.0.0.1', port: proxy.port, ...LOGIN });
  assert.ok(await relay.ping() > 0);
  const refusing = http.createServer().on('connect', (req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
  relay.use({ protocol: 'http', host: '127.0.0.1', port: await listen(refusing), ...LOGIN });
  await new Promise((resolve) => {
    http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: 'blocked.example:443' }).on('connect', (res, socket) => { assert.equal(res.statusCode, 502); socket.destroy(); resolve(); }).end();
  });
  assert.deepEqual(relay.failures(), [{ site: 'blocked.example', reason: 'The proxy refused this site (403).' }]);
  await relay.close();
  await proxy.stop();
  refusing.close();
});
