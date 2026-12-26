// People can choose a country in the app. They get one IP in each, and keep it, so websites
// see the same address every time they come back to that country.
import { HttpError, body, json, text, throttle } from './http.js';
import { bumpVersion, logEntry } from './settings.js';

const CHANGES_PER_HOUR = 30;
export const countryName = (code) => ({ GB: 'the UK', US: 'the USA', AE: 'the UAE', NL: 'the Netherlands' }[code]
  || new Intl.DisplayNames(['en'], { type: 'region' }).of(code));

// Places taken on proxy p: people using it now, and people who come back to it from another country.
export const TAKEN = `((SELECT COUNT(*) FROM users u WHERE u.proxy_id = p.id) + (SELECT COUNT(*) FROM saved_ips s WHERE s.proxy_id = p.id))`;

export const refreshCountries = (env) => env.DB.prepare(
  `INSERT OR REPLACE INTO settings (key, value)
     SELECT 'countries', COALESCE(GROUP_CONCAT(DISTINCT country), '') FROM proxies WHERE enabled = 1 AND is_backup = 0`,
);

export const splitCodes = (codes) => (codes || '').split(',').filter(Boolean);

// The country in use is always listed, also when its last normal IP is gone.
export function choices(all, blocked, current) {
  const no = splitCodes(blocked);
  return [...new Set([...splitCodes(all).filter((c) => !no.includes(c)), current])].sort();
}

// Gives a person another IP. The one they leave stays theirs if it is in another country.
export async function assign(env, user, proxy) {
  const old = user.proxy_id && await env.DB.prepare('SELECT id, country FROM proxies WHERE id = ?').bind(user.proxy_id).first();
  const steps = [env.DB.prepare('UPDATE users SET proxy_id = ? WHERE id = ?').bind(proxy?.id ?? null, user.id)];
  if (!proxy) return steps;
  if (old && old.country !== proxy.country) {
    steps.push(env.DB.prepare('INSERT OR REPLACE INTO saved_ips (user_id, country, proxy_id) VALUES (?, ?, ?)').bind(user.id, old.country, old.id));
  }
  steps.push(env.DB.prepare('DELETE FROM saved_ips WHERE user_id = ? AND country = ?').bind(user.id, proxy.country));
  return steps;
}

async function findIp(env, userId, country) {
  const own = await env.DB.prepare(
    `SELECT p.* FROM saved_ips s JOIN proxies p ON p.id = s.proxy_id
      WHERE s.user_id = ? AND s.country = ? AND p.enabled = 1 AND p.health != 'down'`,
  ).bind(userId, country).first();
  if (own) return own;
  return env.DB.prepare(
    `SELECT p.* FROM proxies p
      WHERE p.country = ? AND p.enabled = 1 AND p.is_backup = 0 AND p.health != 'down' AND ${TAKEN} < p.max_users
      ORDER BY p.health IN ('ok', 'new') DESC, ${TAKEN} * 1.0 / p.max_users, p.label LIMIT 1`,
  ).bind(country).first();
}

export async function chooseCountry(request, env, device) {
  if (device.status !== 'approved' || !device.user_enabled || !device.proxy_id) throw new HttpError(403, 'Your admin has to give you access first.');
  const country = text((await body(request)).country, 'a country', { max: 2 }).toUpperCase();
  if (country === device.country) return json({ ok: true });
  if (!choices(device.countries, device.blocked_countries, device.country).includes(country)) throw new HttpError(403, 'You cannot use that country. Ask your admin.');
  await throttle(env, `country:${device.id}`, CHANGES_PER_HOUR, 3600);
  const proxy = await findIp(env, device.user_id, country);
  if (!proxy) throw new HttpError(409, `No place is free in ${countryName(country)} right now. Ask your admin.`);
  await env.DB.batch([
    ...await assign(env, { id: device.user_id, proxy_id: device.proxy_id }, proxy),
    logEntry(env, `${device.user_name} switched to ${countryName(country)}, using ${proxy.label}`),
    bumpVersion(env),
  ]);
  return json({ ok: true });
}
