// Choosing a country: one lasting IP in each, limits, and moves that stay inside a country.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { httpProxy } from './fakes.mjs';
import { ADMIN_KEY, startServer } from './server.mjs';

const require = createRequire(import.meta.url);
const { createApi } = require('../desktop/src/api.js');
const { Controller } = require('../desktop/src/controller.js');
const { Forwarder } = require('../desktop/src/forwarder.js');

const LOGIN = { username: 'team', password: 'secret-pass' };
const people = [];
let server; let proxy; let dead;
const state = () => server.admin('GET', 'state');
async function until(what, check) {
  for (const end = Date.now() + 8000; ;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => { setTimeout(r, 40); });
  }
}
const ip = (label, country, extra = {}) => ({ label, protocol: 'http', host: '127.0.0.1', port: proxy.port, ...LOGIN, country, maxUsers: 5, ...extra });
const labelOf = async (person) => { const s = await state(); return s.proxies.find((p) => p.id === s.users.find((u) => u.email === person.email).proxyId)?.label; };
const idOf = async (label) => (await state()).proxies.find((p) => p.label === label).id;

async function join(name, label) {
  const email = `${name}@team.com`;
  const forwarder = new Forwarder();
  const values = {};
  const controller = new Controller({
    api: createApi(server.url), forwarder, deviceName: name, version: '1.7.0', relayPort: await forwarder.listen(),
    store: { get: (k) => values[k], set: (p) => Object.assign(values, p) }, times: { checkIn: 100, waiting: 80, waitingSlow: 80, retry: 100 },
  });
  const person = { email, controller, forwarder };
  people.push(person);
  await controller.register(email);
  const s = await state();
  await server.admin('POST', `requests/${s.devices.find((d) => d.email === email).id}/approve`, { name, proxyId: s.proxies.find((p) => p.label === label).id });
  await until('ready', () => controller.view.phase === 'ready');
  person.id = (await state()).users.find((u) => u.email === email).id;
  return person;
}

before(async () => {
  server = await startServer();
  proxy = await httpProxy(LOGIN);
  await server.admin('POST', 'login', { key: ADMIN_KEY });
  await server.admin('POST', 'proxies', { items: [ip('London 1', 'GB'), ip('London 2', 'GB')] });
});
after(async () => {
  for (const { controller } of people) controller.close();
  await server.stop();
  setTimeout(() => process.exit(), 200).unref();
});

let ali; let sara;
test('with one country there is nothing to choose', async () => {
  ali = await join('ali', 'London 2');
  assert.deepEqual(ali.controller.view.countries, ['GB']);
  await assert.rejects(ali.controller.chooseCountry('US'), /cannot use that country/);
});

test('a new country appears in the app, and choosing it gives an IP there', async () => {
  await server.admin('POST', 'proxies', { items: [ip('USA 1', 'US', { maxUsers: 1 }), ip('USA backup', 'US', { isBackup: true })] });
  await until('two countries', () => ali.controller.view.countries.length === 2);
  assert.deepEqual(ali.controller.view.countries, ['GB', 'US']);
  await ali.controller.chooseCountry('US');
  assert.equal(ali.controller.view.country, 'US');
  assert.equal(ali.controller.view.label, 'USA 1');
  assert.equal(ali.controller.view.phase, 'ready');
});

test('coming back gives the same IP as before, not just any', async () => {
  await ali.controller.chooseCountry('GB');
  assert.equal(await labelOf(ali), 'London 2');
  await ali.controller.chooseCountry('US');
  assert.equal(await labelOf(ali), 'USA 1');
});

test('a kept place counts, so an IP never gets more people than allowed', async () => {
  await ali.controller.chooseCountry('GB');
  sara = await join('sara', 'London 1');
  await assert.rejects(sara.controller.chooseCountry('US'), /No place is free in the USA/);
  assert.equal(await labelOf(sara), 'London 1');
  assert.equal((await server.admin('PATCH', `users/${sara.id}`, { proxyId: await idOf('USA 1') })).status, 409);
});

test('the admin can keep a country from someone', async () => {
  await server.admin('PATCH', `users/${ali.id}`, { blockedCountries: ['US'] });
  await until('one country', () => ali.controller.view.countries.length === 1);
  await assert.rejects(ali.controller.chooseCountry('US'), /cannot use that country/);
  await sara.controller.chooseCountry('US'); // his place is free again
  assert.equal(await labelOf(sara), 'USA 1');
  await server.admin('PATCH', `users/${ali.id}`, { blockedCountries: [] });
  await until('two countries', () => ali.controller.view.countries.length === 2);
});

test('nobody changes country while connected', async () => {
  ali.controller.connect();
  await until('connected', () => ali.controller.view.phase === 'connected');
  await assert.rejects(ali.controller.chooseCountry('US'), /Disconnect first/);
  await ali.controller.disconnect();
});

test('people only move inside their country', async () => {
  const [from, wrong, right] = [await idOf('USA 1'), await idOf('London 1'), await idOf('USA backup')];
  assert.equal((await server.admin('POST', `proxies/${from}/move`, { toId: wrong })).status, 400);
  assert.equal((await server.admin('POST', `proxies/${from}/move`, { toId: right })).moved, 1);
  assert.equal(await labelOf(sara), 'USA backup');
});

test('a failed IP is only replaced by a backup in the same country', async () => {
  dead = await httpProxy(LOGIN);
  const { port } = dead;
  await dead.stop();
  await server.admin('PATCH', `proxies/${await idOf('USA backup')}`, { port });
  await server.admin('POST', 'proxies', { items: [ip('London backup', 'GB', { isBackup: true })] });
  for (let i = 0; i < 3; i++) await server.runChecks();
  const s = await state();
  assert.equal(s.proxies.find((p) => p.label === 'USA backup').health, 'down');
  assert.equal(await labelOf(sara), 'USA backup', 'not moved to London');
  await assert.rejects(ali.controller.chooseCountry('XX'), /cannot use/);
});

test('deleting an IP someone keeps for later does not lock them in', async () => {
  await server.admin('PATCH', `proxies/${await idOf('USA 1')}`, { maxUsers: 5 });
  await ali.controller.chooseCountry('US');
  assert.equal(await labelOf(ali), 'USA 1');
  assert.equal((await server.admin('DELETE', `proxies/${await idOf('London 2')}`)).ok, true);
  await ali.controller.chooseCountry('GB');
  assert.equal(await labelOf(ali), 'London 1');
});
