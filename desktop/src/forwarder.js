// A small relay on this laptop. Windows sends the laptop's traffic to it, and it talks to the UK proxy.
// It adds the proxy sign-in itself, so nobody ever sees a proxy password box.
const http = require('node:http');
const net = require('node:net');
const tls = require('node:tls');
const { CONNECT_TIMEOUT, ProxyError, authHeader, openTunnel, splitTarget } = require('./tunnel');

const HOP_HEADERS = ['proxy-connection', 'proxy-authorization', 'connection', 'keep-alive', 'te', 'trailer', 'upgrade'];

const PAUSED_PAGE = `<!doctype html><meta charset="utf-8"><title>Not connected</title>
<style>body{font:17px/1.5 system-ui;margin:18vh auto;max-width:26rem;padding:0 1.5rem;color:#171528;background:#f5f3fa}h1{font-size:1.7rem;margin:0 0 .5rem}</style>
<h1>This laptop is paused</h1><p>Open Node Connect and press Connect. Pages load again as soon as you are connected.</p>`;

class Forwarder {
  #server = null;
  #proxy = null;
  #sockets = new Set();
  #up = 0;
  #down = 0;
  #totalUp = 0;
  #totalDown = 0;
  #failed = new Map();

  constructor({ onProxyError = () => {}, pingTarget = { host: 'one.one.one.one', port: 80 } } = {}) {
    this.onProxyError = onProxyError;
    this.pingTarget = pingTarget;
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

  async #tunnel(req, client, head) {
    const proxy = this.#proxy;
    const target = splitTarget(req.url);
    if (!proxy || !target) {
      client.end('HTTP/1.1 503 Paused\r\nConnection: close\r\n\r\n');
      return;
    }
    try {
      const upstream = await this.#reach(proxy, target.host, target.port);
      this.#failed.delete(target.host);
      if (this.#proxy !== proxy || client.destroyed) {
        upstream.destroy();
        client.destroy();
        return;
      }
      this.#track(upstream);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) { this.#count(head.length, 0); upstream.write(head); }
      client.on('data', (chunk) => { this.#count(chunk.length, 0); });
      upstream.on('data', (chunk) => { this.#count(0, chunk.length); });
      client.pipe(upstream);
      upstream.pipe(client);
      client.on('close', () => upstream.destroy());
      upstream.on('close', () => client.destroy());
    } catch (error) {
      if (this.#proxy === proxy) {
        this.#noteFailure(target.host, error);
        this.onProxyError(error);
      }
      if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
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
