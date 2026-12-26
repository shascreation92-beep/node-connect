// Opens a connection to a website through a proxy or through the company gateway.
// Used by both the Windows app and the gateway itself.
const net = require('node:net');
const tls = require('node:tls');

const CONNECT_TIMEOUT = 20_000;
const MAX_REPLY_HEADER = 16_384;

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

const authHeader = (proxy) => {
  if (proxy.protocol === 'gateway') return `Bearer ${proxy.token}`;
  if (!proxy.username && !proxy.password) return null;
  return `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}`;
};

async function httpHandshake(socket, read, proxy, host, port) {
  const authority = `${host.includes(':') ? `[${host}]` : host}:${port}`;
  const auth = authHeader(proxy);
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ''}\r\n`);
  const reply = (await read.header()).toString('latin1');
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(reply)?.[1]);
  // The gateway says what went wrong behind it.
  const reason = proxy.protocol === 'gateway' && /^x-reason: (auth|refused|unreachable)\r?$/im.exec(reply)?.[1];
  if (reason) throw new ProxyError(reason, 'The work address behind the gateway failed.');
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

// The gateway's own certificate is the only one accepted, so nobody can pose as it.
const openGateway = (proxy) => tls.connect({
  host: proxy.host, port: proxy.port, ca: proxy.cert, minVersion: 'TLSv1.3', checkServerIdentity: () => undefined,
});

async function openTunnel(proxy, host, port) {
  const socket = proxy.protocol === 'gateway' ? openGateway(proxy) : net.connect({ host: proxy.host, port: proxy.port });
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

module.exports = { CONNECT_TIMEOUT, ProxyError, authHeader, openTunnel, splitTarget };
