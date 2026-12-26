import { alertPhones } from './alerts.js';
import { choices, chooseCountry } from './countries.js';
import { decrypt, matchCode, randomToken, sha256 } from './crypto.js';
import { HttpError, body, email, json, text, throttle } from './http.js';
import { gatewayFor } from './gateway.js';
import { saveReport as saveProblem } from './reports.js';
import { bumpVersion } from './settings.js';
import { blocksFor, saveReport } from './websites.js';

const MAX_WAITING_PER_EMAIL = 3;
const MAX_WAITING_TOTAL = 300;
const HEALTH_FRESH = 30 * 60_000; // an older check says nothing about now
const MAX_BYTES_PER_CHECK = 50 * 1024 ** 3;

export async function register(request, env, id, ctx) {
  const input = await body(request);
  const address = email(input.email);
  const name = text(input.deviceName, 'a laptop name', { max: 60 });
  const version = text(input.version, 'a version', { max: 20, required: false });

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  // Generous on purpose: a whole office can share one internet address.
  await throttle(env, `register:${await sha256(ip)}`, 60, 3600);

  const waiting = await env.DB.prepare(
    `SELECT COUNT(*) AS total, COALESCE(SUM(email = ?), 0) AS mine FROM devices WHERE status = 'pending'`,
  ).bind(address).first();
  if (waiting.mine >= MAX_WAITING_PER_EMAIL || waiting.total >= MAX_WAITING_TOTAL) {
    throw new HttpError(429, 'This email already has requests waiting. Ask your admin to review them.');
  }

  const token = randomToken();
  const code = matchCode();
  await env.DB.prepare(
    `INSERT INTO devices (id, token_hash, email, name, code, status, app_version, last_seen, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, ?7, ?7)`,
  ).bind(crypto.randomUUID(), await sha256(token), address, name, code, version, Date.now()).run();
  ctx.waitUntil(alertPhones(env, 'Someone asks for access', `${address} on ${name}, code ${code}`));
  return json({ token, code }, 201);
}

const bytes = (v) => (Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), MAX_BYTES_PER_CHECK) : 0);

async function findDevice(request, env) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
  const row = token && await env.DB.prepare(
    `SELECT d.id, d.user_id, d.name, d.status, d.code, d.last_seen, u.enabled AS user_enabled, u.name AS user_name, u.blocked_countries,
            p.id AS proxy_id, p.enabled AS proxy_enabled, p.rev, p.label, p.country, p.health, p.checked_at,
            p.protocol, p.host, p.port, p.username, p.password_enc,
            (SELECT value FROM settings WHERE key = 'block_version') AS block_version,
            (SELECT value FROM settings WHERE key = 'record_sites') AS record_sites,
            (SELECT value FROM settings WHERE key = 'countries') AS countries
       FROM devices d
       LEFT JOIN users u ON u.id = d.user_id
       LEFT JOIN proxies p ON p.id = u.proxy_id
      WHERE d.token_hash = ?`,
  ).bind(await sha256(token)).first();
  if (!row) throw new HttpError(401, 'This laptop is not registered.', 'unknown_device');
  return row;
}

export async function checkIn(request, env) {
  const device = await findDevice(request, env);
  const input = await body(request);
  const month = new Date().toISOString().slice(0, 7);
  const [up, down] = [bytes(input.up), bytes(input.down)];
  const seconds = Math.max(10, (Date.now() - (device.last_seen || 0)) / 1000);

  await env.DB.prepare(
    `UPDATE devices SET last_seen = ?1, connected = ?2, app_version = ?3, exit_ip = ?4, exit_country = ?5, problem = ?6,
       bytes_up = CASE WHEN usage_month = ?7 THEN bytes_up ELSE 0 END + ?8,
       bytes_down = CASE WHEN usage_month = ?7 THEN bytes_down ELSE 0 END + ?9,
       usage_month = ?7, speed = ?11
     WHERE id = ?10`,
  ).bind(
    Date.now(),
    input.connected === true ? 1 : 0,
    text(input.version, 'a version', { max: 20, required: false }),
    text(input.exitIp, 'an IP', { max: 45, required: false }) || null,
    text(input.exitCountry, 'a country', { max: 2, required: false }) || null,
    text(input.problem, 'a problem', { max: 30, required: false }) || null,
    month, up, down, device.id, Math.round(((up + down) * 8) / seconds),
  ).run();

  // A laptop in trouble moves its IP to the front of the next health check.
  if (['auth', 'refused', 'unreachable'].includes(input.problem) && device.proxy_id) {
    await env.DB.prepare(`UPDATE proxies SET checked_at = 0 WHERE id = ? AND health != 'down' AND checked_at < ?`)
      .bind(device.proxy_id, Date.now() - 60_000).run();
  }

  const record = device.record_sites !== '0';
  if (device.status === 'approved' && device.user_id) await saveReport(env, device, input.report, record);

  if (device.status !== 'approved') return json({ status: device.status, code: device.code });
  if (!device.user_enabled) return json({ status: 'off', name: device.user_name });
  if (!device.proxy_id || !device.proxy_enabled) return json({ status: 'no_ip', name: device.user_name });

  const gateway = await gatewayFor(env);
  const rev = [device.proxy_id, device.rev, gateway ? `${gateway.on}.${(await sha256(gateway.host + gateway.port + gateway.cert)).slice(0, 12)}` : ''].join('.');
  const blockRev = device.block_version || '0';
  const reply = { status: 'on', name: device.user_name, rev, label: device.label, country: device.country, record, blockRev };
  reply.health = Date.now() - device.checked_at < HEALTH_FRESH ? device.health : 'new';
  reply.countries = choices(device.countries, device.blocked_countries, device.country);
  if (input.blockRev !== blockRev) reply.blocks = await blocksFor(env, device.user_id);
  if (input.rev === rev) return json(reply);

  // The gateway is also a second way to reach this server, so laptops always learn about it.
  reply.gateway = gateway;
  if (!gateway?.on) {
    reply.proxy = {
      protocol: device.protocol,
      host: device.host,
      port: device.port,
      username: device.username,
      password: await decrypt(env.APP_SECRET, device.password_enc),
    };
  }
  return json(reply);
}

export async function country(request, env) {
  return chooseCountry(request, env, await findDevice(request, env));
}

export async function report(request, env, id, ctx) {
  return saveProblem(request, env, await findDevice(request, env), ctx);
}

export async function forget(request, env) {
  const device = await findDevice(request, env);
  await env.DB.batch([env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(device.id), bumpVersion(env)]);
  return json({ ok: true });
}
