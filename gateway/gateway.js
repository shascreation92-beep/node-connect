// Runs on the company's own server. Laptops connect here instead of to the proxies, so proxy
// passwords stay on servers. It also passes check-ins on when a laptop cannot reach the main server.
const { createHash } = require('node:crypto');
const https = require('node:https');
const { openTunnel, splitTarget } = require('../desktop/src/tunnel');

const SYNC_EVERY = 10_000;
const TRUST_LIST_FOR = 30 * 60_000; // if the main server goes quiet, stop after this long
const MAX_PER_LAPTOP = 400;
const MAX_BODY = 20_000;
const FORWARDED = new Set(['/api/device/register', '/api/device/check-in', '/api/device/forget', '/api/device/report', '/api/device/country']);

function createGateway({ panelUrl, key, publicHost, cert, privateKey, syncEvery = SYNC_EVERY, trustListFor = TRUST_LIST_FOR, log = console.log }) {
  let version = '';
  let proxies = new Map();
  let laptops = new Map(); // hash of a laptop's token -> proxy id
  let lastSync = 0;
  let timer = null;
  let stopped = false;
  let port = 0;
  const open = new Map(); // hash -> connections in use

  const lookup = (header) => {
    const token = /^Bearer ([\w-]{20,100})$/.exec(header || '')?.[1];
    if (!token) return null;
    const hash = createHash('sha256').update(token).digest('base64url');
    const proxy = proxies.get(laptops.get(hash));
    return proxy && { hash, proxy };
  };

  function closeAll(hash) {
    for (const socket of open.get(hash) || []) socket.destroy();
    open.delete(hash);
  }

  function apply(list) {
    const nextProxies = new Map(list.proxies.map((p) => [p.id, p]));
    const nextLaptops = new Map(list.devices.map((d) => [d.hash, d.proxy]));
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    // Turned off, removed, or moved to another IP: cut what is open right now.
    for (const hash of open.keys()) {
      const [before, after] = [laptops.get(hash), nextLaptops.get(hash)];
      if (before !== after || !same(proxies.get(before), nextProxies.get(after))) closeAll(hash);
    }
    proxies = nextProxies;
    laptops = nextLaptops;
    version = list.version;
  }

  async function sync() {
    try {
      const response = await fetch(`${panelUrl}/api/gateway/sync`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ version, host: publicHost, port, cert, people: open.size }),
        signal: AbortSignal.timeout(15_000),
      });
      const reply = await response.json();
      if (!response.ok) throw new Error(reply.error || `status ${response.status}`);
      if (!reply.same) {
        apply(reply);
        log(`List updated: ${laptops.size} laptops, ${proxies.size} IPs`);
      }
      lastSync = Date.now();
    } catch (error) {
      log(`Could not update the list: ${error.message}`);
      // A replaced key, or a long silence, means nobody here is known to be allowed any more.
      if (/key is not valid/.test(error.message) || (lastSync && Date.now() - lastSync > trustListFor)) apply({ version: '', proxies: [], devices: [] });
    }
    if (!stopped) timer = setTimeout(sync, syncEvery);
  }

  const refuse = (socket, status, reason) => {
    socket.end(`HTTP/1.1 ${status}\r\n${reason ? `X-Reason: ${reason}\r\n` : ''}Connection: close\r\n\r\n`);
  };

  const server = https.createServer({ cert, key: privateKey, minVersion: 'TLSv1.3', headersTimeout: 15_000, requestTimeout: 30_000 });

  server.on('connect', async (request, client, head) => {
    client.on('error', () => client.destroy());
    const laptop = lookup(request.headers['proxy-authorization']);
    if (!laptop) return refuse(client, '407 Not allowed');
    const target = splitTarget(request.url);
    if (!target) return refuse(client, '400 Bad request');
    const mine = open.get(laptop.hash) || new Set();
    if (mine.size >= MAX_PER_LAPTOP) return refuse(client, '429 Too many connections', 'refused');
    open.set(laptop.hash, mine.add(client));

    let upstream = null;
    client.on('close', () => {
      upstream?.destroy();
      mine.delete(client);
      if (!mine.size && open.get(laptop.hash) === mine) open.delete(laptop.hash);
    });
    try {
      upstream = await openTunnel(laptop.proxy, target.host, target.port);
    } catch (error) {
      return refuse(client, '502 Bad gateway', error.code || 'unreachable');
    }
    if (client.destroyed) return upstream.destroy();
    client.setNoDelay(true);
    client.write('HTTP/1.1 200 Connected\r\n\r\n');
    if (head.length) upstream.write(head);
    client.pipe(upstream);
    upstream.pipe(client);
    upstream.on('close', () => client.destroy());
    return undefined;
  });

  // The backup way in: only the three calls the app makes, passed on unchanged.
  server.on('request', async (request, response) => {
    if (request.method !== 'POST' || !FORWARDED.has(request.url)) return response.writeHead(404).end();
    let text = '';
    try {
      for await (const part of request) {
        text += part;
        if (text.length > MAX_BODY) return response.writeHead(413).end();
      }
      const answer = await fetch(panelUrl + request.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(request.headers.authorization && { authorization: request.headers.authorization }) },
        body: text,
        signal: AbortSignal.timeout(12_000),
      });
      response.writeHead(answer.status, { 'content-type': 'application/json' }).end(await answer.text());
    } catch {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    }
    return undefined;
  });

  return {
    async listen(wanted, address) {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(wanted, address, resolve);
      });
      port = server.address().port;
      await sync();
      return port;
    },
    close() {
      stopped = true;
      clearTimeout(timer);
      for (const hash of [...open.keys()]) closeAll(hash);
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { createGateway };

if (require.main === module) {
  const fs = require('node:fs');
  const { PANEL_URL, GATEWAY_KEY, PUBLIC_HOST, PORT = '443', CERT_FILE, KEY_FILE } = process.env;
  const gateway = createGateway({
    panelUrl: PANEL_URL, key: GATEWAY_KEY, publicHost: PUBLIC_HOST, cert: fs.readFileSync(CERT_FILE, 'utf8').trim(), privateKey: fs.readFileSync(KEY_FILE, 'utf8'),
  });
  gateway.listen(Number(PORT)).then((port) => console.log(`Gateway is running on port ${port}`), (error) => {
    console.error(`Gateway could not start: ${error.message}`);
    process.exit(1);
  });
  process.on('SIGTERM', () => gateway.close().then(() => process.exit(0)));
}
