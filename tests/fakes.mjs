import http from 'node:http';
import net from 'node:net';

export const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

function trackSockets(server) {
  const open = new Set();
  server.on('connection', (s) => { open.add(s); s.on('close', () => open.delete(s)); s.on('error', () => {}); });
  server.stop = () => { for (const s of open) s.destroy(); return new Promise((r) => server.close(r)); };
  return server;
}

// Names ending in .test lead to this computer. names maps host:port to a local port.
const local = (host) => (host.endsWith('.test') ? '127.0.0.1' : host);

export async function httpProxy({ username, password }, names = {}) {
  const seen = [];
  const refuse = new Set();
  let expected = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  const server = trackSockets(http.createServer((req, res) => {
    if (req.headers['proxy-authorization'] !== expected) return res.writeHead(407).end();
    seen.push(req.url);
    const url = new URL(req.url);
    const { 'proxy-authorization': _, ...headers } = req.headers;
    const out = http.request({ host: local(url.hostname), port: url.port, path: url.pathname + url.search, method: req.method, headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    out.on('error', () => res.writeHead(502).end());
    req.pipe(out);
  }));
  server.on('connect', (req, socket) => {
    if (req.headers['proxy-authorization'] !== expected) return socket.end('HTTP/1.1 407 Auth\r\n\r\n');
    seen.push(req.url);
    if (refuse.has(req.url)) return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    const [host, port] = req.url.split(':');
    const out = net.connect(names[req.url] || port, names[req.url] ? '127.0.0.1' : local(host), () => { socket.write('HTTP/1.1 200 OK\r\n\r\n'); socket.pipe(out).pipe(socket); });
    out.on('error', () => socket.destroy());
    socket.on('close', () => out.destroy());
  });
  return { port: await listen(server), seen, refuse, stop: server.stop, setPassword: (p) => { expected = `Basic ${Buffer.from(`${username}:${p}`).toString('base64')}`; } };
}

export async function socksProxy({ username, password }) {
  const seen = [];
  const server = trackSockets(net.createServer(async (socket) => {
    let buffer = Buffer.alloc(0);
    const take = async (n) => {
      while (buffer.length < n) buffer = Buffer.concat([buffer, await new Promise((r) => socket.once('data', r))]);
      const out = buffer.subarray(0, n); buffer = buffer.subarray(n); return out;
    };
    const [, count] = await take(2); await take(count);
    socket.write(Buffer.from([5, 2]));
    const [, ul] = await take(2); const user = (await take(ul)).toString();
    const [pl] = await take(1); const pass = (await take(pl)).toString();
    if (user !== username || pass !== password) return socket.end(Buffer.from([1, 1]));
    socket.write(Buffer.from([1, 0]));
    const [, , , , nl] = await take(5); const host = (await take(nl)).toString(); const port = (await take(2)).readUInt16BE();
    seen.push(`${host}:${port}`);
    const out = net.connect(port, host, () => { socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); socket.pipe(out).pipe(socket); });
    out.on('error', () => socket.destroy());
    socket.on('close', () => out.destroy());
  }));
  return { port: await listen(server), seen, stop: server.stop };
}
