import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { httpProxy, listen, socksProxy } from './fakes.mjs';
import { ADMIN_KEY, startServer } from './server.mjs';

const require = createRequire(import.meta.url);
const { createApi } = require('../desktop/src/api.js');
const { Controller } = require('../desktop/src/controller.js');
const { Forwarder } = require('../desktop/src/forwarder.js');

const LOGIN = { username: 'team', password: 'p:ss@word' };
let server; let site; let siteUrl; let proxyA; let proxyB;
const laptops = [];

before(async () => {
  server = await startServer();
  site = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; }); req.on('end', () => res.end(JSON.stringify({ hello: body || 'site', headers: req.headers })));
  });
  siteUrl = `http://127.0.0.1:${await listen(site)}/page`;
  proxyA = await httpProxy(LOGIN);
  proxyB = await socksProxy(LOGIN);
});
after(async () => {
  for (const l of laptops) { l.controller.close(); await l.forwarder.close(); }
  await Promise.all([server.stop(), proxyA.stop(), proxyB.stop()]);
  site.close();
});

async function laptop(name) {
  const values = {};
  const store = { get: (k) => values[k], set: (p) => Object.assign(values, p) };
  const forwarder = new Forwarder();
  const port = await forwarder.listen();
  const controller = new Controller({
    api: createApi(server.url), forwarder, store, deviceName: name, version: '1.0.0',
    times: { checkIn: 150, waiting: 100, waitingSlow: 100, retry: 100, offlineGrace: 600, errorCheckGap: 0 },
  });
  const it = { controller, forwarder, port, values };
  laptops.push(it);
  return it;
}

async function until(l, phase, extra = () => true) {
  const end = Date.now() + 8000;
  while (!(l.controller.view.phase === phase && extra(l.controller.view))) {
    if (Date.now() > end) throw new Error(`Expected ${phase}, still ${JSON.stringify(l.controller.view)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const browse = (port, { method = 'GET', body, url = siteUrl } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: { host: new URL(url).host } }, (res) => {
    let data = ''; res.on('data', (d) => { data += d; }); res.on('end', () => resolve({ status: res.statusCode, data }));
  });
  req.on('error', reject); req.end(body);
});

const tunnel = (port) => new Promise((resolve, reject) => {
  const target = new URL(siteUrl).host;
  const socket = net.connect(port, '127.0.0.1', () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
  socket.once('data', (d) => resolve({ socket, reply: d.toString() })); socket.once('error', reject);
});

const state = () => server.admin('GET', 'state');
const ip = (label, port, protocol, extra = {}) => ({ label, protocol, host: '127.0.0.1', port, ...LOGIN, country: 'GB', maxUsers: 2, ...extra });
let ali; let sara;

test('admin pages are locked until the right key is used', async () => {
  assert.equal((await state()).status, 401);
  assert.equal((await server.admin('POST', 'login', { key: 'wrong' })).status, 401);
  assert.equal((await server.admin('POST', 'login', { key: ADMIN_KEY })).status, 200);
  assert.equal((await state()).status, 200);
  const forged = await fetch(`${server.url}/api/admin/state`, { headers: { cookie: 'vc_admin=9999999999.fake' } });
  assert.equal(forged.status, 401);
  const crossSite = await fetch(`${server.url}/api/admin/login`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(crossSite.status, 403);
});

test('IPs can be added, and passwords are never sent back to the panel', async () => {
  const added = await server.admin('POST', 'proxies', { items: [ip('London 1', proxyA.port, 'http'), ip('London 2', proxyB.port, 'socks5')] });
  assert.equal(added.status, 201, added.error);
  const text = JSON.stringify(await state());
  assert.ok(!text.includes(LOGIN.password) && !text.includes('password_enc'));
  assert.equal((await server.admin('POST', 'proxies', { items: [ip('Bad', 70000, 'http')] })).status, 400);
});

test('a new laptop waits, gets approved, connects and browses through the proxy', async () => {
  ali = await laptop('ALI-DELL');
  assert.equal((await browse(ali.port)).status, 503);
  await ali.controller.register('Ali@Company.com');
  await until(ali, 'waiting');
  const s = await state();
  const request = s.devices.find((d) => d.email === 'ali@company.com');
  assert.equal(request.code, ali.controller.view.code);
  const ok = await server.admin('POST', `requests/${request.id}/approve`, { name: 'Ali Khan', proxyId: s.proxies[0].id });
  assert.equal(ok.status, 200, ok.error);
  await until(ali, 'ready');
  assert.equal((await browse(ali.port)).status, 503, 'nothing loads before Connect');
  ali.controller.connect();
  await until(ali, 'connected');
  const page = await browse(ali.port, { method: 'POST', body: 'hi' });
  assert.equal(page.status, 200);
  const got = JSON.parse(page.data);
  assert.equal(got.hello, 'hi');
  assert.ok(!('proxy-authorization' in got.headers), 'the site never sees the proxy sign-in');
  assert.ok(proxyA.seen.includes(siteUrl));
  const t = await tunnel(ali.port);
  assert.match(t.reply, /^HTTP\/1.1 200/);
  t.socket.destroy();
});

test('the panel sees who is connected and how much data they used', async () => {
  await new Promise((r) => setTimeout(r, 500));
  const d = (await state()).devices.find((x) => x.email === 'ali@company.com');
  assert.equal(d.connected, 1);
  assert.ok(d.down > 0 && d.up > 0);
});

test('Off cuts open connections, and On brings the person back', async () => {
  const user = (await state()).users[0];
  const { socket } = await tunnel(ali.port);
  const cut = new Promise((r) => socket.once('close', r));
  await server.admin('PATCH', `users/${user.id}`, { enabled: false });
  await until(ali, 'off');
  await cut;
  assert.equal((await browse(ali.port)).status, 503);
  await server.admin('PATCH', `users/${user.id}`, { enabled: true });
  await until(ali, 'connected');
});

test('moving everyone switches the laptop to the new IP by itself', async () => {
  const { proxies } = await state();
  const moved = await server.admin('POST', `proxies/${proxies[0].id}/move`, { toId: proxies[1].id });
  assert.equal(moved.moved, 1);
  await until(ali, 'connected', (v) => v.label === 'London 2');
  await new Promise((r) => setTimeout(r, 300));
  const before = proxyB.seen.length;
  assert.equal((await browse(ali.port)).status, 200);
  assert.ok(proxyB.seen.length > before);
  await server.admin('POST', `proxies/${proxies[1].id}/move`, { toId: proxies[0].id });
  await until(ali, 'connected', (v) => v.label === 'London 1');
});

test('a changed proxy password pauses browsing until the panel has the new one', async () => {
  proxyA.setPassword('new-one');
  await new Promise((r) => setTimeout(r, 300));
  await browse(ali.port);
  await until(ali, 'problem', (v) => v.problem === 'auth');
  assert.equal((await browse(ali.port)).status, 503);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await state()).devices.find((d) => d.userId).problem, 'auth');
  const { proxies } = await state();
  await server.admin('PATCH', `proxies/${proxies[0].id}`, { password: 'new-one' });
  await until(ali, 'connected');
});

test('a second laptop needs a clear choice to replace the first', async () => {
  const second = await laptop('ALI-HP');
  await second.controller.register('ali@company.com');
  const s = await state();
  const request = s.devices.find((d) => d.name === 'ALI-HP');
  const input = { name: 'Ali Khan', proxyId: s.proxies[0].id };
  const refused = await server.admin('POST', `requests/${request.id}/approve`, input);
  assert.equal(refused.code, 'laptop_limit');
  assert.equal((await server.admin('POST', `requests/${request.id}/approve`, { ...input, replace: true })).status, 200);
  await until(ali, 'welcome', (v) => v.problem === 'removed');
  await until(second, 'ready');
  ali = second;
});

test('people limits, declines and deletes are respected', async () => {
  const { proxies } = await state();
  sara = await laptop('SARA');
  await sara.controller.register('sara@company.com');
  let request = (await state()).devices.find((d) => d.name === 'SARA');
  await server.admin('PATCH', `proxies/${proxies[0].id}`, { maxUsers: 1 });
  assert.equal((await server.admin('POST', `requests/${request.id}/approve`, { name: 'Sara', proxyId: proxies[0].id })).status, 409);
  await server.admin('POST', `requests/${request.id}/reject`, {});
  await until(sara, 'declined');
  await sara.controller.signOut();
  await sara.controller.register('sara@company.com');
  request = (await state()).devices.find((d) => d.name === 'SARA');
  await server.admin('POST', `requests/${request.id}/approve`, { name: 'Sara', proxyId: '' });
  await until(sara, 'no_ip');
  assert.equal((await server.admin('DELETE', `proxies/${proxies[0].id}`)).status, 409);
  const user = (await state()).users.find((u) => u.name === 'Sara');
  assert.equal((await server.admin('DELETE', `users/${user.id}`)).status, 200);
  await until(sara, 'welcome');
});

test('one email cannot flood the request list', async () => {
  const send = () => fetch(`${server.url}/api/device/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'x@y.com', deviceName: 'PC' }) });
  for (let i = 0; i < 3; i++) assert.equal((await send()).status, 201);
  assert.equal((await send()).status, 429);
});

test('a long server outage disconnects, so Off cannot be dodged by blocking it', async () => {
  ali.controller.connect();
  await until(ali, 'connected');
  const real = ali.controller.api.checkIn;
  ali.controller.api.checkIn = async () => { throw new Error('blocked'); };
  await until(ali, 'connected', (v) => v.offline);
  assert.equal((await browse(ali.port)).status, 200, 'short outages do not interrupt work');
  await until(ali, 'problem', (v) => v.problem === 'server');
  assert.equal((await browse(ali.port)).status, 503);
  ali.controller.api.checkIn = real;
  await until(ali, 'connected');
});
