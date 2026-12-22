// The "Whole laptop" switch, with a stand-in for the Windows service.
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
let permission = true;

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
const allow = (wholeLaptop) => server.admin('PATCH', `users/${user}`, { wholeLaptop });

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
    pipe, checkUrl: api.ipUrl, times: { connect: 300, start: 1000, retry: 50 },
    run: (program, args, options, done) => {
      if (args[0] === 'check') return done(seen ? null : new Error('no answer'), JSON.stringify(seen));
      if (!permission) return done(Object.assign(new Error('declined'), { code: 77 }), '');
      engine = fakeEngine();
      return engine.start().then(() => done(null, ''));
    },
  });
  controller = new Controller({
    api, forwarder, laptop, relayPort, deviceName: 'PC', version: '1.2.0',
    store: { get: (k) => values[k], set: (p) => Object.assign(values, p) },
    times: { checkIn: 100, waiting: 100, waitingSlow: 100, retry: 100, errorCheckGap: 0 },
  });
  await controller.register('ali@team.com');
  const { devices, proxies } = await state();
  await server.admin('POST', `requests/${devices[0].id}/approve`, { name: 'Ali', proxyId: proxies[0].id });
  user = (await state()).users[0].id;
  controller.connect();
  await until('connected', () => view().phase === 'connected');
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

test('it is off for everyone until the admin allows it', async () => {
  assert.equal(view().laptopAllowed, false);
  await assert.rejects(controller.useLaptop(true), /admin/);
  assert.equal((await allow(true)).status, 200);
  await until('allowed', () => view().laptopAllowed);
  assert.equal(view().laptopWanted, false);
  assert.ok((await server.admin('GET', 'activity')).activity.some((a) => a.text === 'Allowed whole laptop for Ali'));
});

test('declining the Windows permission leaves it off and says why', async () => {
  permission = false;
  await controller.useLaptop(true);
  assert.deepEqual([view().laptopWanted, view().laptopState, view().laptopProblem], [false, 'failed', 'declined']);
});

test('it turns on after permission, and only counts once a program is seen at the work address', async () => {
  permission = true;
  await controller.useLaptop(true);
  await until('on', () => view().laptopState === 'on');
  assert.deepEqual(engine.plans.at(-1), { port: controller.relayPort, direct: [] });
  assert.equal(view().laptopProblem, '');
});

test('it stays closed while the UK connection is down', async () => {
  proxy.setPassword('changed');
  await controller.connect();
  await until('problem', () => view().phase === 'problem');
  await wait(400);
  assert.equal(engine.open.size, 1);
  assert.equal(view().laptopState, 'on');
  proxy.setPassword(LOGIN.password);
  await until('connected again', () => view().phase === 'connected');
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
  await until('on again', () => view().laptopState === 'on');
});

test('it comes back after the service restarts', async () => {
  await engine.stop();
  await until('retrying', () => view().laptopState === 'retrying');
  engine = fakeEngine();
  await engine.start();
  await until('on again', () => view().laptopState === 'on');
});

test('Disconnect gives the normal internet back, Connect closes it again', async () => {
  await controller.disconnect();
  await until('released', () => engine.open.size === 0);
  assert.equal(view().laptopState, 'off');
  controller.connect();
  await until('on again', () => view().laptopState === 'on');
});

test('turning a person off, or only this option, releases the laptop', async () => {
  await server.admin('PATCH', `users/${user}`, { enabled: false });
  await until('released', () => view().phase === 'off' && engine.open.size === 0);
  await server.admin('PATCH', `users/${user}`, { enabled: true });
  await until('on again', () => view().laptopState === 'on');
  await allow(false);
  await until('released', () => !view().laptopAllowed && engine.open.size === 0);
  assert.equal(view().phase, 'connected');
  await allow(true);
  await until('on again', () => view().laptopState === 'on');
});

test('a wrong address turns it off instead of pretending', async () => {
  await controller.useLaptop(false);
  await until('released', () => engine.open.size === 0);
  seen = { ip: '198.51.100.7', country: 'PK' };
  await controller.useLaptop(true);
  await until('failed', () => view().laptopState === 'failed');
  assert.deepEqual([view().laptopProblem, view().laptopWanted, view().phase], ['check', false, 'connected']);
  await until('released', () => engine.open.size === 0);
});

test('an older service asks for permission again', async () => {
  seen = { ip: '127.0.0.1', country: '' };
  await engine.stop();
  const old = fakeEngine(ENGINE - 1);
  await old.start();
  assert.equal(await laptop.ready(), false);
  await old.stop();
});
