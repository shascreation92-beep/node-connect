// The gateway is a small program on the company's own server. Laptops connect to it, and only the
// gateway knows the proxy passwords. It asks here every few seconds who is allowed.
import { decrypt, randomToken, sameSecret, sha256 } from './crypto.js';
import { HttpError, body, json, text, whole } from './http.js';
import { bumpVersion, getSettings, logEntry, removeSettings, setSetting } from './settings.js';

const KEYS = ['gateway_key', 'gateway_on', 'gateway_seen', 'gateway_host', 'gateway_port', 'gateway_cert', 'gateway_people', 'gateway_silent'];

export async function gatewayInfo(env) {
  const g = await getSettings(env, ...KEYS);
  return {
    created: Boolean(g.gateway_key), on: g.gateway_on === '1', host: g.gateway_host || '', seen: Number(g.gateway_seen) || 0, people: Number(g.gateway_people) || 0,
  };
}

// What a laptop needs to reach the gateway. The certificate is pinned, so nobody can pose as it.
export async function gatewayFor(env) {
  const g = await getSettings(env, 'gateway_on', 'gateway_host', 'gateway_port', 'gateway_cert');
  if (!g.gateway_cert || !g.gateway_host) return null;
  return { on: g.gateway_on === '1', host: g.gateway_host, port: Number(g.gateway_port), cert: g.gateway_cert };
}

export async function createGateway(env) {
  const key = randomToken();
  await env.DB.batch([
    removeSettings(env, ...KEYS),
    setSetting(env, 'gateway_key', await sha256(key)),
    bumpVersion(env),
    logEntry(env, 'Created a gateway key'),
  ]);
  return json({ key }, 201);
}

export async function switchGateway(request, env) {
  const { on } = await body(request);
  const g = await getSettings(env, 'gateway_seen', 'gateway_cert');
  if (on && (!g.gateway_cert || Date.now() - Number(g.gateway_seen) > 60_000)) {
    throw new HttpError(409, 'The gateway has not reported in during the last minute. Check that it is running first.');
  }
  await env.DB.batch([
    setSetting(env, 'gateway_on', on ? '1' : '0'), setSetting(env, 'gateway_silent', '0'), bumpVersion(env),
    logEntry(env, on ? 'Turned the gateway on. Proxy passwords no longer go to laptops' : 'Turned the gateway off'),
  ]);
  return json({ ok: true });
}

export async function removeGateway(env) {
  await env.DB.batch([removeSettings(env, ...KEYS), bumpVersion(env), logEntry(env, 'Removed the gateway')]);
  return json({ ok: true });
}

export async function sync(request, env) {
  const given = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
  const saved = await getSettings(env, 'gateway_key', 'gateway_host', 'gateway_port', 'gateway_cert', 'gateway_seen', 'gateway_people', 'list_version');
  if (!saved.gateway_key || !given || !await sameSecret(await sha256(given), saved.gateway_key)) throw new HttpError(401, 'This gateway key is not valid.');

  const input = await body(request);
  const people = whole(input.people ?? 0, 'people', 0, 100_000);
  const host = text(input.host, 'the gateway address', { max: 253 });
  const port = whole(input.port, 'the port', 1, 65535);
  const cert = typeof input.cert === 'string' ? input.cert.trim() : '';
  if (!/^[a-z0-9.:-]+$/i.test(host) || cert.length > 8000 || !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----$/.test(cert)) {
    throw new HttpError(400, 'The gateway sent incomplete details.');
  }

  const writes = [];
  if (host !== saved.gateway_host || String(port) !== saved.gateway_port || cert !== saved.gateway_cert) {
    writes.push(setSetting(env, 'gateway_host', host), setSetting(env, 'gateway_port', port), setSetting(env, 'gateway_cert', cert), logEntry(env, `The gateway connected from ${host}`));
  }
  // Saved once a minute, not every few seconds, to stay inside the free plan.
  if (Date.now() - Number(saved.gateway_seen || 0) > 45_000) {
    writes.push(setSetting(env, 'gateway_seen', Date.now()), setSetting(env, 'gateway_people', people));
  }
  if (writes.length) await env.DB.batch(writes);

  const version = saved.list_version || '0';
  if (input.version === version) return json({ version, same: true });

  const [proxies, devices] = await env.DB.batch([
    env.DB.prepare('SELECT id, protocol, host, port, username, password_enc FROM proxies WHERE enabled = 1'),
    env.DB.prepare(
      `SELECT d.token_hash AS hash, u.proxy_id AS proxy FROM devices d JOIN users u ON u.id = d.user_id
        JOIN proxies p ON p.id = u.proxy_id WHERE d.status = 'approved' AND u.enabled = 1 AND p.enabled = 1`,
    ),
  ]);
  return json({
    version,
    devices: devices.results,
    proxies: await Promise.all(proxies.results.map(async ({ password_enc: sealed, ...p }) => ({ ...p, password: await decrypt(env.APP_SECRET, sealed) }))),
  });
}
