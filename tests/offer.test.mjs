// The price and reasons people see before they ask for access.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { ADMIN_KEY, startServer } from './server.mjs';

const require = createRequire(import.meta.url);
const { createApi } = require('../desktop/src/api.js');
const { Controller } = require('../desktop/src/controller.js');
const { Forwarder } = require('../desktop/src/forwarder.js');
let server; let controller;
const offer = () => fetch(`${server.url}/api/offer`).then((r) => r.json());

before(async () => {
  server = await startServer();
  await server.admin('POST', 'login', { key: ADMIN_KEY });
});
after(async () => { controller?.close(); await server.stop(); setTimeout(() => process.exit(), 200).unref(); });

test('the price starts at 20 and says nothing the admin did not choose', async () => {
  assert.deepEqual(await offer(), { price: 20, period: '', pay: '', countries: [], recorded: true });
});

test('the app gets it before anyone signs up', async () => {
  controller = new Controller({ api: createApi(server.url), forwarder: new Forwarder(), deviceName: 'PC', version: '1.8.0', relayPort: 1, store: { get: () => undefined, set() {} } });
  controller.start();
  for (let i = 0; i < 100 && !controller.view.offer; i++) await new Promise((r) => { setTimeout(r, 30); });
  assert.equal(controller.view.offer.price, 20);
});

test('only the admin can change it, and mistakes are refused', async () => {
  assert.equal((await fetch(`${server.url}/api/admin/offer`, { method: 'PUT', body: '{}' })).status, 401);
  for (const wrong of [{ price: -1, period: '' }, { price: 'x', period: '' }, { price: 5, period: 'day' }]) assert.equal((await server.admin('PUT', 'offer', wrong)).status, 400);
  assert.equal((await server.admin('PUT', 'offer', { price: 24.999, period: 'month', pay: 'Message Ali' })).ok, true);
  await server.admin('POST', 'proxies', { items: ['US', 'GB'].map((country) => ({ label: country, protocol: 'http', host: '203.0.113.9', port: 80, country, maxUsers: 5 })) });
  assert.deepEqual(await offer(), { price: 25, period: 'month', pay: 'Message Ali', countries: ['GB', 'US'], recorded: true });
});
