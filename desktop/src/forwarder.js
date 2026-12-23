// A small relay on this laptop. Windows sends the laptop's traffic to it, and it talks to the UK proxy.
// It adds the proxy sign-in itself, so nobody ever sees a proxy password box.
const http = require('node:http');
const net = require('node:net');
const tls = require('node:tls');
const { CONNECT_TIMEOUT, ProxyError, authHeader, openTunnel, splitTarget } = require('./tunnel');
const { SiteLog, matchBlock, nameInHello } = require('./sites');

const ACCEPTED = 'HTTP/1.1 200 Connection Established\r\n\r\n';
const HOP_HEADERS = ['proxy-connection', 'proxy-authorization', 'connection', 'keep-alive', 'te', 'trailer', 'upgrade'];

const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>body{font:17px/1.5 system-ui;margin:18vh auto;max-width:26rem;padding:0 1.5rem;color:#171528;background:#f5f3fa}h1{font-size:1.7rem;margin:0 0 .5rem}</style>
<h1>${title}</h1><p>${text}</p>`;
const PAUSED_PAGE = page('This laptop is paused', 'Open Node Connect and press Connect. Pages load again as soon as you are connected.');
const BLOCKED_PAGE = page('Your admin blocked this website', 'If you need it for work, ask your admin to allow it.');

class Forwarder {
  #server = null;
  #proxy = null;
  #sockets = new Set();
  #up = 0;
  #down = 0;
  #totalUp = 0;
  #totalDown = 0;
  #failed = new Map();
  #open = new Map(); // each open connection and its website
  #blocks = new Set();

  constructor({ onProxyError = () => {}, onBlocked = () => {}, internal = [], pingTarget = { host: 'one.one.one.one', port: 80 } } = {}) {
    this.onProxyError = onProxyError;
    this.onBlocked = onBlocked;
    this.pingTarget = pingTarget;
    this.internal = new Set(['1.1.1.1', ...internal]);
    this.sites = new SiteLog();
    this.recording = false; // only after the server says so, and then the app shows it
  }

  // The relay stays on this port even when disconnected, and refuses everything.
  // That is what stops the laptop from falling back to the normal internet.
  async listen(preferredPort = 0) {
    this.#server = http.createServer((req, res) => this.#page(req, res));
    this.#server.on('connect', (req, socket, head) => this.#tunnel(req, socket, head));
    this.#server.on('clientError', (_, socket) => socket.destroy());
    this.#server.on('connection', (socket) => this.#track(socket));
    const start = (port) => new Promise((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(port, '127.0.0.1', () => {
        this.#server.off('error', reject);
        resolve(this.#server.address().port);
      });
    });
    try {
      return await start(preferredPort);
    } catch (error) {
      if (!preferredPort) throw error;
      return start(0);
    }
  }

  use(proxy) {
    this.#proxy = proxy;
    this.#dropAll();
  }

  stop() {
    this.use(null);
  }

  close() {
    this.stop();
    return new Promise((resolve) => (this.#server ? this.#server.close(resolve) : resolve()));
  }

  usage() {
    return { up: this.#up, down: this.#down };
  }

  clearUsage({ up, down }) {
    this.#up -= up;
    this.#down -= down;
  }

  // Everything since the app started. Unlike usage(), check-ins never reset it.
  totals() {
    return { up: this.#totalUp, down: this.#totalDown };
  }

  #count(up, down) {
    this.#up += up;
    this.#down += down;
    this.#totalUp += up;
    this.#totalDown += down;
  }

  // How long a website takes to answer through the proxy, in milliseconds. Opening a connection is
  // not enough to measure: with Whole laptop on, Windows itself answers that part.
  async ping() {
    const proxy = this.#proxy;
    if (!proxy) return null;
    const { host, port } = this.pingTarget;
    try {
      const socket = await openTunnel(proxy, host, port);
      this.#track(socket);
      return await new Promise((resolve) => {
        const done = (ms) => { resolve(ms); socket.destroy(); };
        const started = performance.now();
        socket.setTimeout(5000, () => done(null));
        socket.once('data', () => done(Math.max(1, Math.round(performance.now() - started))));
        socket.once('close', () => done(null));
        socket.resume(); // handshakes leave the socket paused
        socket.write(`HEAD / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
      });
    } catch {
      return null;
    }
  }

  // The newest sites that would not open, with the reason. Kept on this laptop only, until it closes.
  failures() {
    return [...this.#failed].map(([site, reason]) => ({ site, reason })).reverse();
  }

  #noteFailure(site, error) {
    this.#failed.delete(site);
    this.#failed.set(site, error.message);
    if (this.#failed.size > 8) this.#failed.delete(this.#failed.keys().next().value);
  }

  // One more try when the proxy drops a new connection. A clear refusal is final.
  async #reach(proxy, host, port) {
    const started = performance.now();
    try {
      return await openTunnel(proxy, host, port);
    } catch (error) {
      if (error.code !== 'unreachable' || this.#proxy !== proxy || performance.now() - started > 5000) throw error;
      return openTunnel(proxy, host, port);
    }
  }

  // Asks our own server which address websites see, going through the proxy.
  async lookThrough(url, proxy = this.#proxy) {
    let text = '';
    await this.#download(url, proxy, 10_000, (part) => { text += part; });
    try {
      return JSON.parse(text);
    } catch {
      throw new ProxyError('unreachable', 'The UK connection did not answer.');
    }
  }

  // Megabits per second through the proxy.
  async testSpeed(url) {
    let first = 0;
    let size = 0;
    await this.#download(url, this.#proxy, 50_000_000, (part) => {
      if (first) size += part.length;
      else first = performance.now();
      this.#count(0, part.length);
    });
    const seconds = (performance.now() - first) / 1000;
    if (!first || !size || seconds <= 0) throw new ProxyError('unreachable', 'The speed test did not finish.');
    return (size * 8) / seconds / 1e6;
  }

  async #download(url, proxy, limit, onData) {
    if (!proxy) throw new ProxyError('unreachable', 'Not connected.');
    const target = new URL(url);
    const secure = target.protocol === 'https:';
    const tunnel = await openTunnel(proxy, target.hostname, Number(target.port) || (secure ? 443 : 80));
    this.#track(tunnel);
    try {
      await new Promise((resolve, reject) => {
        const fail = () => reject(new ProxyError('unreachable', 'The UK connection did not answer.'));
        const socket = secure ? tls.connect({ socket: tunnel, servername: target.hostname }) : tunnel;
        socket.on('error', fail);
        const req = http.request({
          createConnection: () => socket, host: target.hostname, path: target.pathname,
          headers: { host: target.host, connection: 'close' }, timeout: CONNECT_TIMEOUT,
        }, (res) => {
          if (res.statusCode !== 200) return req.destroy();
          let size = 0;
          res.on('data', (part) => {
            size += part.length;
            if (size > limit) req.destroy();
            else onData(part);
          });
          res.on('end', () => (res.complete ? resolve() : fail()));
          res.on('error', fail);
          return undefined;
        });
        req.on('socket', () => socket.resume()); // handshakes leave the socket paused
        req.on('error', fail);
        req.on('close', fail);
        req.on('timeout', () => req.destroy());
        req.end();
      });
    } finally {
      tunnel.destroy();
    }
  }

  #track(socket) {
    this.#sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => this.#sockets.delete(socket));
  }

  #dropAll() {
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
  }

  // ---- Websites ----

  setBlocks(sites) {
    this.#blocks = new Set(sites);
    for (const [client, host] of this.#open) if (this.#blockOf(host)) client.destroy();
  }

  // Our own server and the tunnel's own lookups are neither recorded nor blocked.
  #blockOf(host) {
    return this.internal.has(host) ? '' : matchBlock(this.#blocks, host);
  }

  #refuseBlocked(host) {
    const site = this.#blockOf(host);
    if (!site) return false;
    this.#noteFailure(host, new Error('Blocked by your admin.'));
    this.onBlocked(site);
    return true;
  }

  // Programs that look names up themselves only give an address. The first bytes hold the name.
  #readName(client, head) {
    return new Promise((resolve) => {
      let data = head;
      let timer = null;
      const finish = (name) => {
        clearTimeout(timer);
        client.off('data', more).off('close', gone);
        client.pause();
        resolve({ name, data });
      };
      const look = () => {
        const name = data.length ? nameInHello(data) : null;
        if (name !== null || data.length > 16_384) finish(name || '');
      };
      const more = (chunk) => { data = Buffer.concat([data, chunk]); look(); };
      const gone = () => finish('');
      timer = setTimeout(() => finish(''), 1000);
      client.on('data', more).on('close', gone);
      client.resume();
      look();
    });
  }

  async #tunnel(req, client, head) {
    const proxy = this.#proxy;
    const target = splitTarget(req.url);
    if (!proxy || !target) {
      client.end('HTTP/1.1 503 Paused\r\nConnection: close\r\n\r\n');
      return;
    }
    let host = target.host.toLowerCase();
    let first = head;
    let answered = false;
    if (net.isIP(host) && target.port === 443 && !this.internal.has(host)) {
      client.write(ACCEPTED);
      answered = true;
      const { name, data } = await this.#readName(client, head);
      first = data;
      if (name) host = name.toLowerCase();
    }
    if (this.#refuseBlocked(host)) {
      if (answered) client.destroy();
      else client.end('HTTP/1.1 403 Blocked\r\nConnection: close\r\n\r\n');
      return;
    }
    try {
      const upstream = await this.#reach(proxy, target.host, target.port);
      this.#failed.delete(host);
      if (this.#proxy !== proxy || client.destroyed || this.#blockOf(host)) {
        upstream.destroy();
        client.destroy();
        return;
      }
      this.#track(upstream);
      this.#open.set(client, host);
      const log = (bytes, opens) => { if (this.recording && !this.internal.has(host)) this.sites.add(host, bytes, opens); };
      log(0, 1);
      if (!answered) client.write(ACCEPTED);
      if (first.length) { this.#count(first.length, 0); log(first.length); upstream.write(first); }
      client.on('data', (chunk) => { this.#count(chunk.length, 0); log(chunk.length); });
      upstream.on('data', (chunk) => { this.#count(0, chunk.length); log(chunk.length); });
      client.pipe(upstream);
      upstream.pipe(client);
      client.on('close', () => { this.#open.delete(client); upstream.destroy(); });
      upstream.on('close', () => client.destroy());
    } catch (error) {
      if (this.#proxy === proxy) {
        this.#noteFailure(host, error);
        this.onProxyError(error);
      }
      if (answered) client.destroy();
      else if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    }
  }

  async #page(req, res) {
    const proxy = this.#proxy;
    if (!proxy) {
      res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
      res.end(PAUSED_PAGE);
      return;
    }
    let target;
    try { target = new URL(req.url); } catch { /* handled below */ }
    if (target?.protocol !== 'http:') {
      res.writeHead(400, { connection: 'close' }).end();
      return;
    }
    if (this.#refuseBlocked(target.hostname)) {
      res.writeHead(403, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
      res.end(BLOCKED_PAGE);
      return;
    }
    if (this.recording && !this.internal.has(target.hostname)) this.sites.add(target.hostname, 0, 1);
    const headers = { ...req.headers };
    for (const name of HOP_HEADERS) delete headers[name];
    headers.connection = 'close';

    try {
      const options = { method: req.method, headers };
      if (proxy.protocol !== 'http') {
        const tunnel = await openTunnel(proxy, target.hostname.replace(/^\[|\]$/g, ''), Number(target.port) || 80);
        this.#track(tunnel);
        Object.assign(options, { createConnection: () => tunnel, host: target.hostname, path: target.pathname + target.search });
      } else {
        const auth = authHeader(proxy);
        if (auth) headers['proxy-authorization'] = auth;
        Object.assign(options, { host: proxy.host, port: proxy.port, path: target.href, agent: false, timeout: 60_000 });
      }
      const upstream = http.request(options, (reply) => {
        if (reply.statusCode === 407) {
          reply.resume();
          this.onProxyError(new ProxyError('auth', 'The proxy rejected its username or password.'));
          res.writeHead(502, { connection: 'close' }).end();
          return;
        }
        const replyHeaders = { ...reply.headers };
        for (const name of HOP_HEADERS) delete replyHeaders[name];
        res.writeHead(reply.statusCode, replyHeaders);
        reply.on('data', (chunk) => { this.#count(0, chunk.length); });
        reply.pipe(res);
        reply.on('error', () => res.destroy());
      });
      upstream.on('socket', (socket) => {
        if (!this.#sockets.has(socket)) this.#track(socket);
        socket.resume();
      });
      upstream.on('timeout', () => upstream.destroy());
      upstream.on('error', () => {
        if (this.#proxy === proxy) this.onProxyError(new ProxyError('unreachable', 'The proxy could not be reached.'));
        if (res.headersSent) res.destroy();
        else res.writeHead(502, { connection: 'close' }).end();
      });
      req.on('data', (chunk) => { this.#count(chunk.length, 0); });
      req.pipe(upstream);
      res.on('close', () => upstream.destroy());
    } catch (error) {
      if (this.#proxy === proxy) this.onProxyError(error);
      if (!res.headersSent) res.writeHead(502, { connection: 'close' });
      res.end();
    }
  }
}

module.exports = { Forwarder, ProxyError };
