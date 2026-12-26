const https = require('node:https');
const { providerName } = require('./provider');

const TIMEOUT = 15_000;

class ApiError extends Error {
  constructor(message, { status = 0, code } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const options = (data, token) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
  body: JSON.stringify(data),
});

async function direct(url, data, token) {
  const response = await fetch(url, { ...options(data, token), signal: AbortSignal.timeout(TIMEOUT) });
  return { status: response.status, text: await response.text() };
}

// The same request, delivered by the gateway. Its certificate is pinned.
function throughGateway(gateway, path, data, token) {
  const { method, headers, body } = options(data, token);
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: gateway.host, port: gateway.port, ca: gateway.cert, minVersion: 'TLSv1.3', checkServerIdentity: () => undefined,
      agent: false, path, method, headers: { ...headers, 'content-length': Buffer.byteLength(body) }, timeout: TIMEOUT,
    }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (part) => { text += part; });
      response.on('end', () => resolve({ status: response.statusCode, text }));
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', reject);
    request.end(body);
  });
}

// getGateway returns the backup way in, once this laptop has learned about one.
function createApi(baseUrl, getGateway = () => null) {
  async function post(path, data, token) {
    let answer;
    try {
      answer = await direct(baseUrl + path, data, token);
    } catch {
      const gateway = getGateway();
      try {
        answer = gateway && await throughGateway(gateway, path, data, token);
      } catch { /* both ways failed; reported below */ }
      if (!answer || answer.status === 502) throw new ApiError('Could not reach the server. Check your internet connection and try again.');
    }
    let reply = null;
    try { reply = JSON.parse(answer.text); } catch { /* reported below */ }
    if (answer.status < 200 || answer.status > 299 || !reply) {
      throw new ApiError(reply?.error || 'The server did not answer properly. Try again in a minute.', { status: answer.status, code: reply?.code });
    }
    return reply;
  }

  return {
    ipUrl: `${baseUrl}/api/ip`,
    speedUrl: `${baseUrl}/api/speed`,
    own: () => fetch(`${baseUrl}/api/ip`, { signal: AbortSignal.timeout(TIMEOUT) }).then((r) => r.json())
      .then((r) => ({ ip: String(r.ip || ''), provider: providerName(String(r.network || ''), r.networkNumber) })),
    offer: () => fetch(`${baseUrl}/api/offer`, { signal: AbortSignal.timeout(TIMEOUT) }).then((r) => (r.ok ? r.json() : null)),
    // Megabits per second on the normal internet.
    async testOwn() {
      const response = await fetch(`${baseUrl}/api/speed`, { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new ApiError('The speed test did not finish.');
      let first = 0;
      let size = 0;
      for await (const part of response.body) {
        if (first) size += part.length;
        else first = performance.now();
      }
      const seconds = (performance.now() - first) / 1000;
      if (!size || seconds <= 0) throw new ApiError('The speed test did not finish.');
      return (size * 8) / seconds / 1e6;
    },
    register: (data) => post('/api/device/register', data),
    checkIn: (token, data) => post('/api/device/check-in', data, token),
    country: (token, data) => post('/api/device/country', data, token),
    report: (token, data) => post('/api/device/report', data, token),
    forget: (token) => post('/api/device/forget', {}, token),
  };
}

module.exports = { ApiError, createApi };
