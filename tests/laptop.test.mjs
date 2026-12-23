// Switching the whole laptop, with a stand-in for the Windows service.
// tests/windows/whole-laptop.mjs tests the real one.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { httpProxy } from './fakes.mjs';
import { ADMIN_KEY, startServer } from './server.mjs';

const require = createRequire(import.meta.url);
const { createApi } = require('../desktop/src/api.js');
const { Controller } = require('../desktop/src/controller.js');
const { Forwarder } = require('../desktop/src/forwarder.js');
const { ENGINE, Laptop } = require('../desktop/src/laptop.js');

const LOGIN = { username: 'team', password: 'secret-pass' };
const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\nc-test-${process.pid}` : join(tmpdir(), `nc-test-${process.pid}.sock`);
let server; let proxy; let engine; let forwarder; let controller; let laptop; let user;
let seen = { ip: '127.0.0.1', country: '' }; // what an ordinary program would see
let permission = false;
let asked = 0;

function fakeEngine(version = ENGINE) {
  const plans = [];
  const open = new Set();
  const service = net.createServer((socket) => {
    open.add(socket);
    socket.on('close', () => open.delete(socket)).on('error', () => {});
    socket.write(`${JSON.stringify({ engine: version, state: 'idle' })}\n`);
    socket.on('data', (data) => {
      plans.push(JSON.parse(data).start);
      socket.write('{"state":"starting"}\n{"state":"on"}\n');
    });
  });
  return {
    plans, open,
    start: () => new Promise((r) => { if (existsSync(pipe)) rmSync(pipe); service.listen(pipe, r); }),
    stop: () => new Promise((r) => { for (const s of open) s.destroy(); service.close(r); }),
    say: (update) => { for (const s of open) s.write(`${JSON.stringify(update)}\n`); },
  };
}

const state = () => server.admin('GET', 'state');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check) {
  const end = Date.now() + 8000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(controller.view)}`);
    await wait(25);
  }
}
const view = () => controller.view;

before(async () => {
  server = await startServer();
  proxy = await httpProxy(LOGIN);
  await server.admin('POST', 'login', { key: ADMIN_KEY });
  await server.admin('POST', 'proxies', { items: [{ label: 'London 1', protocol: 'http', host: '127.0.0.1', port: proxy.port, ...LOGIN, country: 'GB', maxUsers: 2 }] });
  forwarder = new Forwarder();
  const relayPort = await forwarder.listen();
  const values = {};
  const api = createApi(server.url);
  laptop = new Laptop({
    pipe, checkUrl: api.ipUrl, isInstalled: () => Boolean(engine), times: { connect: 300, boot: 4000, start: 1000, retry: 50 },
    run: (program, args, options, done) => {
      if (args[0] === 'check') return done(seen ? null : new Error('no answer'), JSON.stringify(seen));
      asked += 1;
      if (!permission) return done(Object.assign(new Error('declined'), { code: 77 }), '');
      engine = fakeEngine();
      return engine.start().then(() => done(null, ''));
    },
  });
  controller = new Controller({
    api, forwarder, laptop, relayPort, deviceName: 'PC', version: '1.3.0',
    store: { get: (k) => values[k], set: (p) => Object.assign(values, p) },
    times: { checkIn: 100, waiting: 100, waitingSlow: 100, retry: 100, errorCheckGap: 0 },
  });
  await controller.register('ali@team.com');
  const { devices, proxies } = await state();
  await server.admin('POST', `requests/${devices[0].id}/approve`, { name: 'Ali', proxyId: proxies[0].id });
  user = (await state()).users[0].id;
  await until('ready', () => view().phase === 'ready');
});
after(async () => {
  controller.close();
  await forwarder.close();
  await engine?.stop();
  await Promise.all([server.stop(), proxy.stop()]);
});

test('the app and the service agree on their version', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'engine', 'main.go'), 'utf8');
  assert.equal(Number(/const engineVersion = (\d+)/.exec(source)[1]), ENGINE);
});

const connected = () => view().phase === 'connected' && view().laptopState === 'on';

test('declining the Windows permission leaves the laptop as it was, and says why', async () => {
  assert.equal(view().firstTime, true);
  await controller.connect();
  assert.deepEqual([view().phase, view().laptopProblem, controller.wanted], ['ready', 'declined', false]);
  await wait(250);
  assert.equal(view().phase, 'ready');
});

test('cancelling while Windows asks does not connect later', async () => {
  permission = true;
  const connecting = controller.connect();
  await controller.disconnect();
  await connecting;
  await wait(250);
  assert.deepEqual([view().phase, controller.wanted, engine?.open.size || 0], ['ready', false, 0]);
  await engine?.stop();
  engine = null;
});

test('Connect switches the whole laptop, and says so only once a program is seen at the UK address', async () => {
  const phases = [];
  const watch = (v) => phases.push([v.phase, v.laptopState].join());
  controller.on('change', watch);
  controller.connect();
  await until('connected', connected);
  controller.off('change', watch);
  assert.ok(phases.includes('connecting,permission') && phases.includes('connecting,starting'), phases.join(' '));
  assert.ok(!phases.some((p) => p.startsWith('connected') && p !== 'connected,on'), phases.join(' '));
  assert.deepEqual(engine.plans, [{ port: controller.relayPort, direct: [] }]);
  await until('the panel knows', async () => (await state()).devices[0].connected !== false);
});

test('it stays closed while the UK connection is down', async () => {
  proxy.setPassword('changed');
  await controller.connect();
  await until('problem', () => view().phase === 'problem');
  await wait(400);
  assert.equal(engine.open.size, 1);
  assert.equal(view().laptopState, 'on');
  proxy.setPassword(LOGIN.password);
  await until('connected again', connected);
  assert.equal(engine.plans.length, 1);
});

test('it stays closed when the tunnel restarts while the UK connection is slow', async () => {
  const good = seen;
  seen = null;
  engine.say({ state: 'retrying' });
  engine.say({ state: 'on' });
  await wait(300);
  assert.equal(view().laptopState, 'retrying');
  assert.equal(engine.open.size, 1);
  seen = good;
  await until('on again', connected);
});

test('it comes back after the service restarts', async () => {
  await engine.stop();
  await until('retrying', () => view().laptopState === 'retrying');
  engine = fakeEngine();
  await engine.start();
  await until('on again', connected);
});

test('Disconnect gives the normal internet back, and Connect does not ask for permission again', async () => {
  const before = asked;
  await controller.disconnect();
  await until('released', () => engine.open.size === 0);
  assert.equal(view().laptopState, 'off');
  controller.connect();
  await until('on again', connected);
  assert.equal(asked, before);
});

test('a service that Windows starts late does not bring the permission window back', async () => {
  const before = asked;
  controller.disconnect();
  await engine.stop();
  controller.connect();
  await wait(1200); // well past the normal wait
  assert.equal(asked, before);
  await engine.start();
  await until('connected', () => view().phase === 'connected');
  assert.equal(asked, before);
});

test('turning a person off releases the laptop, turning them on brings it back', async () => {
  await server.admin('PATCH', `users/${user}`, { enabled: false });
  await until('released', () => view().phase === 'off' && engine.open.size === 0);
  await server.admin('PATCH', `users/${user}`, { enabled: true });
  await until('on again', connected);
});

test('a wrong address is never shown as connected, and it tries again', async () => {
  await controller.disconnect();
  await until('released', () => engine.open.size === 0);
  seen = { ip: '198.51.100.7', country: 'PK' };
  const phases = [];
  const watch = (v) => phases.push(v.phase);
  controller.on('change', watch);
  controller.connect();
  await until('problem', () => view().problem === 'laptop');
  await until('released', () => engine.open.size === 0);
  await wait(300);
  controller.off('change', watch);
  assert.ok(!phases.includes('connected'));
  seen = { ip: '127.0.0.1', country: '' };
  await until('connected', connected);
});

test('an older service asks for permission again', async () => {
  await controller.disconnect();
  await engine.stop();
  const old = fakeEngine(ENGINE - 1);
  await old.start();
  assert.equal(await laptop.ready(), false);
  await old.stop();
});
