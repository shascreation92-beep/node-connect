import { createSession, encrypt, sameSecret, sha256, validSession } from './crypto.js';
import { alertInfo } from './alerts.js';
import { assign, countryName, splitCodes } from './countries.js';
import { gatewayInfo } from './gateway.js';
import { HttpError, body, json, text, throttle, whole } from './http.js';
import { readOffer } from './offer.js';
import { listReports } from './reports.js';
import { getSettings, logEntry as log, setSetting } from './settings.js';

const SESSION_SECONDS = 12 * 3600;
const COOKIE = 'vc_admin';

const cookieHeader = (request, value, age) => {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${value}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}`;
};

export async function login(request, env) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  await throttle(env, `login:${await sha256(ip)}`, 10, 900);
  const { key } = await body(request);
  if (typeof key !== 'string' || !(await sameSecret(key.trim(), env.ADMIN_KEY))) {
    throw new HttpError(401, 'That admin key is not right. Check for missing characters.');
  }
  return json({ ok: true }, 200, { 'set-cookie': cookieHeader(request, await createSession(env, SESSION_SECONDS), SESSION_SECONDS) });
}

export const logout = (request) => json({ ok: true }, 200, { 'set-cookie': cookieHeader(request, '', 0) });

export async function requireAdmin(request, env) {
  const match = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|; )${COOKIE}=([^;]+)`));
  if (!(await validSession(env, match?.[1]))) throw new HttpError(401, 'Sign in again.', 'signed_out');
}

async function find(env, table, id, label) {
  const row = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first();
  if (!row) throw new HttpError(404, `That ${label} no longer exists.`);
  return row;
}

async function seatsLeft(env, proxy, exceptUser = '') {
  const { n } = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM users WHERE proxy_id = ?1 AND id != ?2) + (SELECT COUNT(*) FROM saved_ips WHERE proxy_id = ?1 AND user_id != ?2) AS n`,
  ).bind(proxy.id, exceptUser).first();
  return proxy.max_users - n;
}

async function proxyWithSeat(env, id, exceptUser) {
  if (!id) return null;
  const proxy = await find(env, 'proxies', id, 'IP');
  if (proxy.is_backup) throw new HttpError(409, `${proxy.label} is kept as a backup. Choose another IP, or stop using it as a backup.`);
  if (await seatsLeft(env, proxy, exceptUser) < 1) {
    throw new HttpError(409, `${proxy.label} is full (${proxy.max_users} people). Choose another IP or raise its limit.`);
  }
  return proxy;
}

export async function state(request, env) {
  // Health checks and alerts need to know this server's own address.
  const { origin } = new URL(request.url);
  if ((await getSettings(env, 'public_url')).public_url !== origin) await setSetting(env, 'public_url', origin).run();

  const [users, devices, proxies, reports, saved] = await env.DB.batch([
    env.DB.prepare('SELECT id, email, name, enabled, proxy_id AS proxyId, device_limit AS deviceLimit, blocked_countries AS blockedCountries, created_at AS createdAt FROM users ORDER BY name COLLATE NOCASE'),
    env.DB.prepare(
      `SELECT id, user_id AS userId, email, name, code, status, app_version AS version, connected, exit_ip AS exitIp,
              exit_country AS exitCountry, problem, usage_month AS usageMonth, bytes_up AS up, bytes_down AS down,
              last_seen AS lastSeen, speed, created_at AS createdAt
         FROM devices WHERE status != 'rejected' ORDER BY created_at`,
    ),
    env.DB.prepare(
      `SELECT id, label, protocol, host, port, username, password_enc != '' AS hasPassword, country,
              max_users AS maxUsers, enabled, is_backup AS isBackup, health, latency, seen_country AS seenCountry, checked_at AS checkedAt, site_test AS siteTest, expires_on AS expiresOn, created_at AS createdAt
         FROM proxies ORDER BY created_at, label`,
    ),
    listReports(env),
    env.DB.prepare('SELECT user_id AS userId, proxy_id AS proxyId FROM saved_ips'),
  ]);
  return json({ now: Date.now(), users: users.results, devices: devices.results, proxies: proxies.results, reports: reports.results, saved: saved.results });
}

export async function extras(env) {
  const [alerts, gateway, offer] = await Promise.all([alertInfo(env), gatewayInfo(env), readOffer(env)]);
  return json({ now: Date.now(), alerts, gateway, offer });
}

export async function activity(env) {
  const { results } = await env.DB.prepare('SELECT id, at, text FROM activity ORDER BY id DESC LIMIT 200').all();
  return json({ activity: results });
}

export async function approve(request, env, id) {
  const input = await body(request);
  const device = await find(env, 'devices', id, 'request');
  if (device.status !== 'pending') throw new HttpError(409, 'That request was already handled.');

  const existing = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(device.email).first();
  const name = text(input.name, 'a name');
  const proxy = await proxyWithSeat(env, input.proxyId || null, existing?.id);
  const userId = existing?.id || crypto.randomUUID();
  const steps = [];

  if (existing) {
    const { n } = await env.DB.prepare(`SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND status = 'approved'`).bind(userId).first();
    if (n >= existing.device_limit) {
      if (input.replace !== true) {
        throw new HttpError(409, `${existing.name} already uses ${n} of ${existing.device_limit} allowed laptops.`, 'laptop_limit');
      }
      steps.push(env.DB.prepare(`DELETE FROM devices WHERE user_id = ? AND status = 'approved'`).bind(userId));
    }
    steps.push(env.DB.prepare('UPDATE users SET name = ?, enabled = 1 WHERE id = ?').bind(name, userId), ...await assign(env, existing, proxy));
  } else {
    steps.push(env.DB.prepare('INSERT INTO users (id, email, name, proxy_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(userId, device.email, name, proxy?.id ?? null, Date.now()));
  }
  steps.push(
    env.DB.prepare(`UPDATE devices SET status = 'approved', user_id = ? WHERE id = ?`).bind(userId, id),
    log(env, `Approved ${name} (${device.email}) on ${device.name}${proxy ? `, using ${proxy.label}` : ', with no IP yet'}`),
  );
  await env.DB.batch(steps);
  return json({ ok: true });
}

export async function reject(env, id) {
  const device = await find(env, 'devices', id, 'request');
  if (device.status !== 'pending') throw new HttpError(409, 'That request was already handled.');
  await env.DB.batch([
    env.DB.prepare(`UPDATE devices SET status = 'rejected' WHERE id = ?`).bind(id),
    log(env, `Declined ${device.email} on ${device.name}`),
  ]);
  return json({ ok: true });
}

export async function updateUser(request, env, id) {
  const input = await body(request);
  const user = await find(env, 'users', id, 'person');
  const next = { ...user };
  const notes = [];

  if ('name' in input) next.name = text(input.name, 'a name');
  if ('deviceLimit' in input) next.device_limit = whole(input.deviceLimit, 'the laptop limit', 1, 10);
  if ('enabled' in input) {
    next.enabled = input.enabled ? 1 : 0;
    if (next.enabled !== user.enabled) notes.push(`Turned ${next.enabled ? 'on' : 'off'} ${next.name}`);
  }
  let steps = [];
  if ('blockedCountries' in input) {
    const codes = Array.isArray(input.blockedCountries) ? input.blockedCountries : [];
    if (codes.length > 30 || codes.some((c) => !/^[A-Z]{2}$/.test(c))) throw new HttpError(400, 'Choose the countries again.');
    next.blocked_countries = [...new Set(codes)].sort().join();
    if (next.blocked_countries !== user.blocked_countries) {
      notes.push(codes.length ? `${next.name} cannot choose ${codes.map(countryName).join(', ')}` : `${next.name} can choose every country`);
      steps.push(...splitCodes(next.blocked_countries).map((c) => env.DB.prepare('DELETE FROM saved_ips WHERE user_id = ? AND country = ?').bind(id, c)));
    }
  }
  if ('proxyId' in input && (input.proxyId || null) !== user.proxy_id) {
    const proxy = await proxyWithSeat(env, input.proxyId || null, id);
    steps = [...await assign(env, user, proxy), ...steps];
    notes.push(proxy ? `Moved ${next.name} to ${proxy.label}` : `Removed the IP from ${next.name}`);
  }
  if (next.device_limit !== user.device_limit) notes.push(`Set ${next.name}'s laptop limit to ${next.device_limit}`);
  if (next.name !== user.name) notes.push(`Renamed ${user.name} to ${next.name}`);

  await env.DB.batch([
    env.DB.prepare('UPDATE users SET name = ?, enabled = ?, device_limit = ?, blocked_countries = ? WHERE id = ?')
      .bind(next.name, next.enabled, next.device_limit, next.blocked_countries, id),
    ...steps,
    ...notes.map((n) => log(env, n)),
  ]);
  return json({ ok: true });
}

export async function deleteUser(env, id) {
  const user = await find(env, 'users', id, 'person');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM devices WHERE user_id = ?').bind(id),
    env.DB.prepare('DELETE FROM days WHERE user_id = ?').bind(id),
    env.DB.prepare('DELETE FROM blocks WHERE user_id = ?').bind(id),
    env.DB.prepare('DELETE FROM reports WHERE user_id = ?').bind(id),
    env.DB.prepare('DELETE FROM saved_ips WHERE user_id = ?').bind(id),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id),
    log(env, `Deleted ${user.name} (${user.email})`),
  ]);
  return json({ ok: true });
}

export async function deleteDevice(env, id) {
  const device = await find(env, 'devices', id, 'laptop');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(id),
    log(env, `Removed laptop ${device.name} (${device.email})`),
  ]);
  return json({ ok: true });
}

function proxyFields(input) {
  const host = text(input.host, 'the IP address or host', { max: 253 });
  if (!/^[a-z0-9.:-]+$/i.test(host)) throw new HttpError(400, `"${host}" is not a valid IP address or host.`);
  if (!['http', 'socks5'].includes(input.protocol)) throw new HttpError(400, 'Choose HTTP or SOCKS5.');
  const country = text(input.country, 'a country', { max: 2 }).toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) throw new HttpError(400, 'Choose a country.');
  const expiresOn = text(input.expiresOn, 'a renewal date', { max: 10, required: false }) || null;
  if (expiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) throw new HttpError(400, 'Enter a valid renewal date.');
  const username = text(input.username, 'the proxy username', { max: 255, required: false });
  if (username.includes(':')) throw new HttpError(400, 'A proxy username cannot contain a colon.');
  return {
    label: text(input.label, 'a label', { max: 40 }),
    protocol: input.protocol,
    host,
    port: whole(input.port, 'the port', 1, 65535),
    username,
    country,
    maxUsers: whole(input.maxUsers, 'the people limit', 1, 200),
    expiresOn,
    isBackup: input.isBackup ? 1 : 0,
  };
}

const password = (value) => text(value, 'the proxy password', { max: 255, required: false });

export async function addProxies(request, env) {
  const { items } = await body(request);
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Add at least one IP.');
  if (items.length > 50) throw new HttpError(400, 'Add up to 50 IPs at a time.');

  const now = Date.now();
  const steps = [];
  for (const item of items) {
    const p = proxyFields(item);
    steps.push(env.DB.prepare(
      `INSERT INTO proxies (id, label, protocol, host, port, username, password_enc, country, max_users, expires_on, is_backup, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(crypto.randomUUID(), p.label, p.protocol, p.host, p.port, p.username,
      await encrypt(env.APP_SECRET, password(item.password)), p.country, p.maxUsers, p.expiresOn, p.isBackup, now));
  }
  steps.push(log(env, items.length === 1 ? `Added ${items[0].label}` : `Added ${items.length} IPs`));
  await env.DB.batch(steps);
  return json({ ok: true, added: items.length }, 201);
}

export async function updateProxy(request, env, id) {
  const input = await body(request);
  const old = await find(env, 'proxies', id, 'IP');
  const p = proxyFields({
    label: old.label, protocol: old.protocol, host: old.host, port: old.port, username: old.username,
    country: old.country, maxUsers: old.max_users, expiresOn: old.expires_on, isBackup: old.is_backup, ...input,
  });
  const assigned = old.max_users - await seatsLeft(env, old);
  if (p.maxUsers < assigned) {
    throw new HttpError(409, `${assigned} people use this IP. Move some of them before lowering the limit.`);
  }
  if (p.isBackup && !old.is_backup && assigned) throw new HttpError(409, 'Move everyone off this IP before keeping it as a backup.');
  // A blank password means "keep the current one".
  const secret = password(input.password);
  const passwordEnc = secret ? await encrypt(env.APP_SECRET, secret) : old.password_enc;
  const enabled = 'enabled' in input ? (input.enabled ? 1 : 0) : old.enabled;
  // Laptops only reconnect when the connection itself changed, not for a new label or limit.
  const reconnect = Boolean(secret) || ['protocol', 'host', 'port', 'username'].some((k) => p[k] !== old[k]);

  // An IP that moves to another country is no longer anyone's IP for the old one.
  const moved = p.country !== old.country ? [
    env.DB.prepare('DELETE FROM saved_ips WHERE proxy_id = ?').bind(id),
    env.DB.prepare('DELETE FROM saved_ips WHERE country = ? AND user_id IN (SELECT id FROM users WHERE proxy_id = ?)').bind(p.country, id),
  ] : [];

  await env.DB.batch([
    ...moved,
    env.DB.prepare(
      `UPDATE proxies SET label = ?, protocol = ?, host = ?, port = ?, username = ?, password_enc = ?, country = ?,
         max_users = ?, expires_on = ?, is_backup = ?, enabled = ?, rev = rev + ?,
         fails = CASE WHEN ? THEN 0 ELSE fails END, health = CASE WHEN ? THEN 'new' ELSE health END, checked_at = CASE WHEN ? THEN 0 ELSE checked_at END,
         site_test = CASE WHEN ? THEN NULL ELSE site_test END
       WHERE id = ?`,
    ).bind(p.label, p.protocol, p.host, p.port, p.username, passwordEnc, p.country, p.maxUsers, p.expiresOn, p.isBackup, enabled, ...Array(5).fill(reconnect ? 1 : 0), id),
    log(env, enabled !== old.enabled ? `Turned ${enabled ? 'on' : 'off'} ${p.label}` : `Updated ${p.label}${secret ? ' with a new password' : ''}`),
  ]);
  return json({ ok: true });
}

export async function moveEveryone(request, env, id) {
  const { toId } = await body(request);
  const from = await find(env, 'proxies', id, 'IP');
  if (toId === id) throw new HttpError(400, 'Choose a different IP.');
  const to = await find(env, 'proxies', toId, 'IP');
  if (to.country !== from.country) throw new HttpError(400, `Choose another IP in ${countryName(from.country)}.`);
  const moving = from.max_users - await seatsLeft(env, from);
  const free = await seatsLeft(env, to);
  if (moving > free) throw new HttpError(409, `${to.label} has room for ${free}, but ${moving} people need to move.`);
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET proxy_id = ? WHERE proxy_id = ?').bind(toId, id),
    env.DB.prepare('UPDATE saved_ips SET proxy_id = ? WHERE proxy_id = ?').bind(toId, id),
    env.DB.prepare('UPDATE proxies SET is_backup = 0 WHERE id = ?').bind(toId),
    log(env, `Moved everyone (${moving}) from ${from.label} to ${to.label}`),
  ]);
  return json({ ok: true, moved: moving });
}

export async function deleteProxy(env, id) {
  const proxy = await find(env, 'proxies', id, 'IP');
  if (await env.DB.prepare('SELECT 1 FROM users WHERE proxy_id = ?').bind(id).first()) {
    throw new HttpError(409, 'People still use this IP. Move them to another IP first.');
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM proxies WHERE id = ?').bind(id),
    env.DB.prepare('DELETE FROM saved_ips WHERE proxy_id = ?').bind(id), // they get another one when they come back
    log(env, `Deleted ${proxy.label}`),
  ]);
  return json({ ok: true });
}
