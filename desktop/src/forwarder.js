// A small relay on this laptop. The work browser talks to it, and it talks to the UK proxy.
// It adds the proxy sign-in itself, so nobody ever sees a proxy password box.
const http = require('node:http');
const net = require('node:net');
const tls = require('node:tls');

const CONNECT_TIMEOUT = 20_000;
const MAX_REPLY_HEADER = 16_384;
const HOP_HEADERS = ['proxy-connection', 'proxy-authorization', 'connection', 'keep-alive', 'te', 'trailer', 'upgrade'];

class ProxyError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function splitTarget(authority) {
  const match = /^(?:\[([0-9a-f:.]+)\]|([^:\s/@]+)):(\d{1,5})$/i.exec(authority || '');
  const port = Number(match?.[3]);
  return match && port > 0 && port < 65536 ? { host: match[1] || match[2], port } : null;
}

// Reads exact amounts from a socket, then hands back anything left over.
function reader(socket) {
  let buffer = Buffer.alloc(0);
  let wake = null;
  let failure = null;
  const onData = (chunk) => { buffer = Buffer.concat([buffer, chunk]); wake?.(); };
  const onEnd = () => { failure ||= new ProxyError('unreachable', 'The proxy closed the connection.'); wake?.(); };
  const onError = () => { failure ||= new ProxyError('unreachable', 'The proxy could not be reached.'); wake?.(); };
  socket.on('data', onData).on('end', onEnd).on('close', onEnd).on('error', onError);

  async function until(find) {
    for (;;) {
      const size = find(buffer);
      if (size > 0) {
        const out = buffer.subarray(0, size);
        buffer = buffer.subarray(size);
        return out;
      }
      if (failure) throw failure;
      await new Promise((resolve) => { wake = resolve; });
    }
  }

  return {
    take: (size) => until((b) => (b.length >= size ? size : 0)),
    header: () => until((b) => {
      const end = b.indexOf('\r\n\r\n');
      if (end < 0 && b.length > MAX_REPLY_HEADER) throw new ProxyError('unreachable', 'The proxy sent an unexpected reply.');
      return end < 0 ? 0 : end + 4;
    }),
    release() {
      socket.pause();
      socket.off('data', onData).off('end', onEnd).off('close', onEnd).off('error', onError);
      if (buffer.length) socket.unshift(buffer);
    },
  };
}

const authHeader = (proxy) =>
  (proxy.username || proxy.password)
    ? `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}`
    : null;

async function httpHandshake(socket, read, proxy, host, port) {
  const authority = `${host.includes(':') ? `[${host}]` : host}:${port}`;
  const auth = authHeader(proxy);
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ''}\r\n`);
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec((await read.header()).toString('latin1'))?.[1]);
  if (status === 407) throw new ProxyError('auth', 'The proxy rejected its username or password.');
  if (!(status >= 200 && status < 300)) throw new ProxyError('refused', `The proxy refused this site (${status || 'no status'}).`);
}

async function socksHandshake(socket, read, proxy, host, port) {
  const signIn = Boolean(proxy.username || proxy.password);
  socket.write(Buffer.from([5, 1, signIn ? 2 : 0]));
  const [version, method] = await read.take(2);
  if (version !== 5) throw new ProxyError('unreachable', 'This is not a SOCKS5 proxy.');
  if (method === 0xff) throw new ProxyError('auth', 'The proxy rejected its username or password.');
  if (method === 2) {
    const user = Buffer.from(proxy.username);
    const pass = Buffer.from(proxy.password);
    socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
    if ((await read.take(2))[1] !== 0) throw new ProxyError('auth', 'The proxy rejected its username or password.');
  }
  // Names are sent as names, so the UK side looks them up and nothing leaks through local DNS.
  const name = Buffer.from(host);
  const portBytes = Buffer.from([port >> 8, port & 255]);
  socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, portBytes]));
  const head = await read.take(4);
  if (head[1] !== 0) throw new ProxyError('refused', `The proxy refused this site (SOCKS ${head[1]}).`);
  const addressSize = head[3] === 1 ? 4 : head[3] === 4 ? 16 : (await read.take(1))[0];
  await read.take(addressSize + 2);
}

async function openTunnel(proxy, host, port) {
  const socket = net.connect({ host: proxy.host, port: proxy.port });
  socket.setNoDelay(true);
  const timer = setTimeout(() => socket.destroy(new Error('timeout')), CONNECT_TIMEOUT);
  const read = reader(socket);
  try {
    const handshake = proxy.protocol === 'socks5' ? socksHandshake : httpHandshake;
    await handshake(socket, read, proxy, host, port);
    socket.on('error', () => socket.destroy());
    read.release();
    return socket;
  } catch (error) {
    socket.on('error', () => {});
    socket.destroy();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

const PAUSED_PAGE = `<!doctype html><meta charset="utf-8"><title>Not connected</title>
<style>body{font:17px/1.5 system-ui;margin:18vh auto;max-width:26rem;padding:0 1.5rem;color:#171528;background:#f5f3fa}h1{font-size:1.7rem;margin:0 0 .5rem}</style>
<h1>This browser is paused</h1><p>Open Node Connect and press Connect. Pages load again as soon as you are connected.</p>`;

class Forwarder {
  #server = null;
  #proxy = null;
  #sockets = new Set();
  #up = 0;
  #down = 0;
  #totalUp = 0;
  #totalDown = 0;

  constructor({ onProxyError = () => {} } = {}) {
    this.onProxyError = onProxyError;
  }

  // The relay stays on this port even when disconnected, and refuses everything.
  // That is what stops the work browser from falling back to the normal internet.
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

  // How long the proxy takes to answer, in milliseconds. Uses no server requests.
  ping() {
    const proxy = this.#proxy;
    if (!proxy) return Promise.resolve(null);
    return new Promise((resolve) => {
      const started = performance.now();
      const socket = net.connect({ host: proxy.host, port: proxy.port });
      const done = (ms) => { socket.destroy(); resolve(ms); };
      socket.setTimeout(5000, () => done(null));
      socket.once('connect', () => done(Math.max(1, Math.round(performance.now() - started))));
      socket.once('error', () => done(null));
    });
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
      const upstream = await openTunnel(proxy, target.host, target.port);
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
      if (this.#proxy === proxy) this.onProxyError(error);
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
      if (proxy.protocol === 'socks5') {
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
