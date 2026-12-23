// Which websites people open while connected, which are blocked, and how much each person uses.
// Only names are kept, never pages or their content, and the app tells people about it.
import { HttpError, body, json, text } from './http.js';
import { getSettings, logEntry, setSetting } from './settings.js';

export const KEEP_DAYS = 14;
const MAX_SITES_PER_DAY = 600;
const MAX_BLOCKS = 1000;
const NO_NAME = 'no-name'; // traffic to a plain address
const SITE = /^(?=.{4,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{2,63}$/;
const DAY = 86_400_000;

const amount = (v, max = 1e12) => (Number.isFinite(v) && v > 0 ? Math.min(Math.round(v), max) : 0);
const dayText = (time) => new Date(time).toISOString().slice(0, 10);

// Accepts what people paste, like https://www.example.com/page.
export function readSite(value) {
  const site = text(value, 'a website', { max: 300 }).toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#:].*$/, '').replace(/^www\./, '').replace(/\.$/, '');
  if (!SITE.test(site) || /^[\d.]+$/.test(site)) throw new HttpError(400, 'Enter a website like example.com.');
  return site;
}

// Adds a laptop's report to its day. The day is the laptop's own, so "today" means what people expect.
export async function saveReport(env, device, report, record) {
  if (!report || typeof report !== 'object') return;
  const now = Date.now();
  const day = [dayText(now - DAY), dayText(now), dayText(now + DAY)].includes(report.day) ? report.day : dayText(now);
  const key = [day, device.user_id, device.id];
  const old = await env.DB.prepare('SELECT sites FROM days WHERE day = ? AND user_id = ? AND device_id = ?').bind(...key).first();
  let sites = old ? JSON.parse(old.sites) : {};
  if (record && report.sites && typeof report.sites === 'object') {
    for (const [site, facts] of Object.entries(report.sites).slice(0, 400)) {
      if ((site !== NO_NAME && !SITE.test(site)) || !Array.isArray(facts)) continue;
      const [opens, bytes, last] = Object.hasOwn(sites, site) ? sites[site] : [0, 0, 0];
      sites[site] = [opens + amount(facts[0], 1e6), bytes + amount(facts[1]), Math.max(last, Math.min(now, amount(facts[2], 1e14)))];
    }
    const all = Object.entries(sites);
    if (all.length > MAX_SITES_PER_DAY) sites = Object.fromEntries(all.sort((a, b) => b[1][2] - a[1][2]).slice(0, MAX_SITES_PER_DAY));
  }
  await env.DB.prepare(
    `INSERT INTO days (day, user_id, device_id, up, down, peak, sites) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT (day, user_id, device_id) DO UPDATE SET up = up + ?4, down = down + ?5, peak = MAX(peak, ?6), sites = ?7`,
  ).bind(...key, amount(report.up), amount(report.down), amount(report.peak, 1e11), JSON.stringify(sites)).run();
}

export async function blocksFor(env, userId) {
  const { results } = await env.DB.prepare(`SELECT DISTINCT site FROM blocks WHERE user_id IN ('', ?)`).bind(userId).all();
  return results.map((r) => r.site);
}

export const forgetOldDays = (env) => env.DB.prepare('DELETE FROM days WHERE day < ?').bind(dayText(Date.now() - KEEP_DAYS * DAY));

// ---- Admin panel ----

const range = (url) => {
  const today = url.searchParams.get('today');
  const days = Math.min(KEEP_DAYS, Math.max(1, Number(url.searchParams.get('days')) || 1));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today || '')) throw new HttpError(400, 'The date is missing.');
  return [today, dayText(Date.parse(today) - (days - 1) * DAY)];
};

export async function history(request, env) {
  const url = new URL(request.url);
  const [, since] = range(url);
  const user = url.searchParams.get('user') || '';
  const [sites, blocks, settings] = await Promise.all([
    env.DB.prepare(
      `SELECT j.key AS site, SUM(json_extract(j.value, '$[0]')) AS opens, SUM(json_extract(j.value, '$[1]')) AS bytes,
              MAX(json_extract(j.value, '$[2]')) AS last, COUNT(DISTINCT d.user_id) AS people
         FROM days d, json_each(d.sites) j
        WHERE d.day >= ?1 AND (?2 = '' OR d.user_id = ?2)
        GROUP BY j.key ORDER BY last DESC LIMIT 1000`,
    ).bind(since, user).all(),
    env.DB.prepare('SELECT user_id AS userId, site, created_at AS createdAt FROM blocks ORDER BY site').all(),
    getSettings(env, 'record_sites'),
  ]);
  return json({ now: Date.now(), record: settings.record_sites !== '0', sites: sites.results, blocks: blocks.results });
}

export async function usage(request, env) {
  const [today, since] = range(new URL(request.url));
  const [{ results }, { work_sites: sites }] = await Promise.all([
    env.DB.prepare(
      `SELECT user_id AS userId, SUM(up + down) AS week, SUM(CASE WHEN day = ?1 THEN up + down ELSE 0 END) AS today, MAX(peak) AS peak
         FROM days WHERE day >= ?2 GROUP BY user_id`,
    ).bind(today, since).all(),
    getSettings(env, 'work_sites'),
  ]);
  return json({ people: results, workSites: sites ? JSON.parse(sites) : [] });
}

const nextBlocks = (env) => env.DB.prepare(
  `INSERT INTO settings (key, value) VALUES ('block_version', '1')
   ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
);

async function readBlock(request, env) {
  const input = await body(request);
  const site = readSite(input.site);
  if (!input.userId) return { site, userId: '', who: 'everyone' };
  const user = await env.DB.prepare('SELECT id, name FROM users WHERE id = ?').bind(input.userId).first();
  if (!user) throw new HttpError(404, 'That person no longer exists.');
  return { site, userId: user.id, who: user.name };
}

export async function block(request, env) {
  const { site, userId, who } = await readBlock(request, env);
  const own = new URL(request.url).hostname;
  if (own === site || own.endsWith(`.${site}`)) throw new HttpError(400, 'Node Connect itself runs on that address, so it cannot be blocked.');
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM blocks').first();
  if (n >= MAX_BLOCKS) throw new HttpError(400, `You can block up to ${MAX_BLOCKS} websites.`);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO blocks (user_id, site, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').bind(userId, site, Date.now()),
    nextBlocks(env), logEntry(env, `Blocked ${site} for ${who}`),
  ]);
  return json({ ok: true, site });
}

export async function unblock(request, env) {
  const { site, userId, who } = await readBlock(request, env);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM blocks WHERE user_id = ? AND site = ?').bind(userId, site),
    nextBlocks(env), logEntry(env, `Allowed ${site} again for ${who}`),
  ]);
  return json({ ok: true });
}

export async function setRecording(request, env) {
  const on = (await body(request)).on === true;
  await env.DB.batch([setSetting(env, 'record_sites', on ? '1' : '0'), logEntry(env, `Turned website history ${on ? 'on' : 'off'}`)]);
  return json({ ok: true });
}

export async function clearHistory(env) {
  await env.DB.batch([env.DB.prepare(`UPDATE days SET sites = '{}'`), logEntry(env, 'Deleted all website history')]);
  return json({ ok: true });
}

export async function setWorkSites(request, env) {
  const { sites } = await body(request);
  if (!Array.isArray(sites) || sites.length > 10) throw new HttpError(400, 'Enter up to 10 websites.');
  const clean = [...new Set(sites.map(readSite))];
  await env.DB.batch([setSetting(env, 'work_sites', JSON.stringify(clean)), env.DB.prepare('UPDATE proxies SET site_test = NULL')]);
  return json({ ok: true, sites: clean });
}
