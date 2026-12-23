// Website history, blocking, usage and the work site test.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import tls from 'node:tls';
import { httpProxy, listen } from './fakes.mjs';
import { ADMIN_KEY, startServer } from './server.mjs';

const require = createRequire(import.meta.url);
const { createApi } = require('../desktop/src/api.js');
const { Controller } = require('../desktop/src/controller.js');
const { Forwarder } = require('../desktop/src/forwarder.js');
const { SiteLog, matchBlock, nameInHello, siteOf } = require('../desktop/src/sites.js');

const LOGIN = { username: 'team', password: 'secret-pass' };
const folder = mkdtempSync(join(tmpdir(), 'nc-sites-'));
const names = {};
const today = new Intl.DateTimeFormat('en-CA').format(new Date());
let server; let secure; let proxy; let ali; let sara; let sitePort;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check) {
  const end = Date.now() + 8000;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await wait(40);
  }
}
const state = () => server.admin('GET', 'state');
const history = (user = '', days = 1) => server.admin('GET', `websites?today=${today}&days=${days}&user=${user}`);
const siteLine = async (site, user) => (await history(user)).sites.find((s) => s.site === site);

// Opens a site the way Windows does with the whole laptop connected.
const open = (port, target, { hello } = {}) => new Promise((resolve) => {
  const socket = net.connect(port, '127.0.0.1', () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
  socket.on('error', () => resolve({ status: 0, socket }));
  socket.on('close', () => resolve({ status: 0, socket }));
  socket.once('data', (d) => {
    const status = Number(String(d).split(' ')[1]);
    if (status !== 200 || !hello) return resolve({ status, socket });
    const client = tls.connect({ socket, servername: hello, rejectUnauthorized: false }, () => resolve({ status: 200, socket: client }));
    client.on('error', () => resolve({ status: 0, socket: client }));
    return undefined;
  });
});

async function person(email, version = '1.5.0') {
  const values = {};
  const forwarder = new Forwarder({ internal: ['node-connect.test'] });
  const blocked = [];
  forwarder.onBlocked = (site) => blocked.push(site);
  const port = await forwarder.listen();
  const controller = new Controller({
    api: createApi(server.url), forwarder, deviceName: email.split('@')[0], version,
    store: { get: (k) => values[k], set: (p) => Object.assign(values, p) },
    times: { checkIn: 100, report: 200, waiting: 80, waitingSlow: 80, retry: 100, errorCheckGap: 0 },
  });
  let told = 0;
  controller.on('recorded', () => { told += 1; });
  await controller.register(email);
  const s = await state();
  await server.admin('POST', `requests/${s.devices.find((d) => d.email === email).id}/approve`, { name: email.split('@')[0], proxyId: s.proxies[0].id });
  await until('ready', () => controller.view.phase === 'ready');
  controller.connect();
  await until('connected', () => controller.view.phase === 'connected');
  return { controller, forwarder, port, blocked, told: () => told, id: (await state()).users.find((u) => u.email === email).id };
}

before(async () => {
  const run = (...args) => execFileSync('openssl', args, { cwd: folder, stdio: 'ignore' });
  run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=test authority', '-keyout', 'ca.key', '-out', 'ca.pem');
  run('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=shop.test', '-keyout', 'site.key', '-out', 'site.csr', '-addext', 'subjectAltName=DNS:*.test,DNS:shop.test,DNS:strict.test,DNS:seller.test');
  run('x509', '-req', '-in', 'site.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '30', '-copy_extensions', 'copy', '-out', 'site.pem');
  secure = https.createServer({ key: readFileSync(join(folder, 'site.key')), cert: readFileSync(join(folder, 'site.pem')) }, (req, res) => {
    res.writeHead(req.headers.host === 'strict.test' ? 403 : 200).end('hello');
  });
  sitePort = await listen(secure);
  for (const host of ['shop.test', 'strict.test', 'seller.test', 'news.shop.test', 'video.test', '203.0.113.7']) names[`${host}:443`] = sitePort;
  server = await startServer(undefined, { NODE_EXTRA_CA_CERTS: join(folder, 'ca.pem') });
  proxy = await httpProxy(LOGIN, names);
  await server.admin('POST', 'login', { key: ADMIN_KEY });
  await server.admin('POST', 'proxies', { items: [{ label: 'London 1', protocol: 'http', host: '127.0.0.1', port: proxy.port, ...LOGIN, country: 'GB', maxUsers: 5 }] });
  ali = await person('ali@team.com');
  sara = await person('sara@team.com');
});
after(async () => {
  for (const p of [ali, sara]) { p?.controller.close(); await p?.forwarder.close(); }
  await server?.stop();
  await proxy?.stop();
  secure?.closeAllConnections();
  secure?.close();
  rmSync(folder, { recursive: true, force: true });
});

test('addresses are grouped into the website people know', () => {
  const pairs = { 'www.facebook.com': 'facebook.com', 'news.bbc.co.uk': 'bbc.co.uk', 'a.b.daraz.com.pk': 'daraz.com.pk', 'ali.github.io': 'ali.github.io', 'x.co': 'x.co', '1.2.3.4': 'no-name', localhost: 'localhost' };
  for (const [host, site] of Object.entries(pairs)) assert.equal(siteOf(host), site);
  const blocks = new Set(['facebook.com', 'mail.google.com']);
  assert.equal(matchBlock(blocks, 'm.FACEBOOK.com'), 'facebook.com');
  assert.equal(matchBlock(blocks, 'notfacebook.com'), '');
  assert.equal(matchBlock(blocks, 'google.com'), '');
  assert.equal(matchBlock(blocks, 'mail.google.com.'), 'mail.google.com');
});

test('the name is found in the first bytes, in one piece or many, and junk is harmless', async () => {
  const hello = await new Promise((resolve) => {
    const trap = net.createServer((s) => s.once('data', (d) => { resolve(d); s.destroy(); trap.close(); }));
    trap.listen(0, '127.0.0.1', () => tls.connect({ port: trap.address().port, host: '127.0.0.1', servername: 'www.example.com' }).on('error', () => {}));
  });
  assert.equal(nameInHello(hello), 'www.example.com');
  assert.equal(nameInHello(hello.subarray(0, 60)), null);
  assert.equal(nameInHello(Buffer.from('GET / HTTP/1.1\r\n')), '');
  for (let i = 0; i < 300; i++) {
    const bad = Buffer.from(hello);
    for (let n = 0; n < 6; n++) bad[5 + Math.floor(Math.random() * (bad.length - 5))] = Math.floor(Math.random() * 256);
    assert.equal(typeof nameInHello(bad), 'string');
  }
});

test('counts that did not arrive are added to newer ones', () => {
  const log = new SiteLog(() => 5);
  log.add('a.com', 10, 1);
  const lost = log.take();
  log.add('a.com', 1, 1);
  log.add('b.com', 2, 1);
  log.restore(lost);
  assert.deepEqual(log.take(), { 'a.com': [2, 11, 5], 'b.com': [1, 2, 5] });
});

test('people are told that names are recorded, once', () => {
  assert.equal(ali.controller.view.recorded, true);
  assert.equal(ali.told(), 1);
  assert.equal(ali.controller.view.privacySeen, false);
  ali.controller.seePrivacy();
  assert.equal(ali.controller.view.privacySeen, true);
});

test('the panel lists the websites of each person, by name only', async () => {
  for (const host of ['shop.test', 'shop.test', 'news.shop.test']) (await open(ali.port, `${host}:443`, { hello: host })).socket.destroy();
  (await open(ali.port, 'node-connect.test:443')).socket.destroy();
  const line = await until('shop.test', async () => { const s = await siteLine('shop.test', ali.id); return s?.opens >= 3 && s; });
  assert.ok(line.bytes > 1000 && Date.now() - line.last < 20_000);
  assert.equal(await siteLine('shop.test', sara.id), undefined);
  assert.equal(await siteLine('node-connect.test', ali.id), undefined, 'our own server is not listed');
  assert.equal((await siteLine('shop.test')).people, 1);
});

test('programs that look names up themselves are listed and blocked by name too', async () => {
  const first = await open(ali.port, '203.0.113.7:443', { hello: 'video.test' });
  assert.equal(first.status, 200);
  first.socket.destroy();
  await until('video.test', () => siteLine('video.test', ali.id));
  await server.admin('POST', 'blocks', { site: 'video.test', userId: ali.id });
  await until('blocked', async () => { const r = await open(ali.port, '203.0.113.7:443', { hello: 'video.test' }); r.socket.destroy(); return r.status === 0; });
});

test('blocking one person closes what is open and leaves others alone', async () => {
  const held = await open(ali.port, 'news.shop.test:443', { hello: 'news.shop.test' });
  const closed = new Promise((r) => held.socket.once('close', r));
  const reply = await server.admin('POST', 'blocks', { site: 'https://www.shop.test/some/page', userId: ali.id });
  assert.equal(reply.site, 'shop.test');
  await closed;
  assert.equal((await open(ali.port, 'news.shop.test:443')).status, 403);
  assert.ok(ali.blocked.includes('shop.test'));
  assert.ok(ali.forwarder.failures().some((f) => f.site === 'news.shop.test' && f.reason === 'Blocked by your admin.'));
  const other = await open(sara.port, 'shop.test:443', { hello: 'shop.test' });
  assert.equal(other.status, 200);
  other.socket.destroy();
  assert.equal(ali.controller.view.phase, 'connected');
});

test('plain pages show why they are blocked', async () => {
  const page = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: ali.port, path: 'http://shop.test/', headers: { host: 'shop.test' } }, (res) => {
      let text = ''; res.on('data', (d) => { text += d; }); res.on('end', () => resolve({ status: res.statusCode, text }));
    });
  });
  assert.equal(page.status, 403);
  assert.match(page.text, /Your admin blocked this website/);
});

test('a block for everyone reaches everyone, and allowing again works', async () => {
  await server.admin('POST', 'blocks', { site: 'strict.test', userId: '' });
  for (const p of [ali, sara]) await until('blocked', async () => (await open(p.port, 'strict.test:443')).status === 403);
  assert.equal((await server.admin('DELETE', 'blocks', { site: 'shop.test', userId: ali.id })).status, 200);
  await until('allowed', async () => { const r = await open(ali.port, 'shop.test:443', { hello: 'shop.test' }); r.socket.destroy(); return r.status === 200; });
  const { activity } = await server.admin('GET', 'activity');
  for (const line of ['Blocked shop.test for ali', 'Blocked strict.test for everyone', 'Allowed shop.test again for ali']) assert.ok(activity.some((a) => a.text === line), line);
});

test('nonsense and our own address cannot be blocked', async () => {
  for (const site of ['', 'hello', '10.0.0.1', 'a b.com']) assert.equal((await server.admin('POST', 'blocks', { site })).status, 400, site);
  assert.equal((await fetch(`${server.url}/api/admin/websites?today=${today}`)).status, 401);
});

test('usage is counted for each person', async () => {
  const { people } = await until('usage', async () => { const u = await server.admin('GET', `usage?today=${today}&days=7`); return u.people?.length === 2 && u; });
  for (const p of people) assert.ok(p.today > 0 && p.week >= p.today && p.peak >= 0);
});

test('turning history off stops it, tells the app, and history can be deleted', async () => {
  await server.admin('PATCH', 'websites', { on: false });
  await until('app knows', () => !ali.controller.view.recorded);
  await server.admin('DELETE', 'websites');
  (await open(ali.port, 'shop.test:443', { hello: 'shop.test' })).socket.destroy();
  await wait(700);
  assert.deepEqual((await history()).sites, []);
  await server.admin('PATCH', 'websites', { on: true });
  await until('app knows', () => ali.controller.view.recorded);
  assert.equal(ali.told(), 2);
  assert.equal(ali.controller.view.privacySeen, false, 'the privacy page opens again');
});

test('the last websites arrive when the app quits', async () => {
  sara.controller.times.report = 1e9;
  await wait(400);
  (await open(sara.port, 'seller.test:443', { hello: 'seller.test' })).socket.destroy();
  await wait(150);
  await sara.controller.leave();
  assert.ok(await siteLine('seller.test', sara.id));
});

test('the work site test tells apart open, turned away, refused by the seller and silent', async () => {
  const [ip] = (await state()).proxies;
  assert.equal((await server.admin('POST', `proxies/${ip.id}/test`, {})).status, 400);
  proxy.refuse.add('seller.test:443');
  assert.equal((await server.admin('PUT', 'work-sites', { sites: ['shop.test', 'https://strict.test/', 'seller.test', 'gone.test'] })).status, 200);
  const { results } = await server.admin('POST', `proxies/${ip.id}/test`, {});
  assert.deepEqual(Object.fromEntries(results.map((r) => [r.site, r.result])), { 'shop.test': 'open', 'strict.test': 'turned-away', 'seller.test': 'seller', 'gone.test': 'silent' });
  assert.equal(JSON.parse((await state()).proxies[0].siteTest).results.length, 4);
});

test('deleting a person deletes their history and blocks', async () => {
  await server.admin('POST', 'blocks', { site: 'video.test', userId: sara.id });
  await server.admin('DELETE', `users/${sara.id}`);
  const all = await history();
  assert.ok(!all.blocks.some((b) => b.userId === sara.id));
  assert.equal((await history(sara.id)).sites.length, 0);
});
