// Tests every IP by loading a page through it, and moves people to a backup when one stops working.
import { connect } from 'cloudflare:sockets';
import { alertPhones } from './alerts.js';
import { decrypt } from './crypto.js';
import { HttpError, json } from './http.js';
import { bumpVersion, getSettings, logEntry, setSetting } from './settings.js';
import { TAKEN, refreshCountries } from './countries.js';
import { forgetOldReports } from './reports.js';
import { forgetOldDays } from './websites.js';

const PER_RUN = 8;
const AT_ONCE = 4; // each run may hold 6 open connections
const TIME_LIMIT = 12_000;
const SLOW = 4000;
const FAILS_BEFORE_DOWN = 2;
const GATEWAY_SILENT = 3 * 60_000;

const enc = new TextEncoder();
const dec = new TextDecoder('latin1');

// Reads exact amounts from a socket.
function streams(socket) {
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  let buffer = new Uint8Array(0);
  const more = async () => {
    const { value, done } = await reader.read();
    if (done) return false;
    const next = new Uint8Array(buffer.length + value.length);
    next.set(buffer);
    next.set(value, buffer.length);
    buffer = next;
    return true;
  };
  const take = async (size) => {
    while (buffer.length < size) if (!await more()) throw new Error('closed early');
    const out = buffer.slice(0, size);
    buffer = buffer.slice(size);
    return out;
  };
  const head = async () => {
    for (;;) {
      const end = dec.decode(buffer).indexOf('\r\n\r\n');
      if (end >= 0) return dec.decode(await take(end + 4));
      if (buffer.length > 65_536 || !await more()) throw new Error('unexpected reply');
    }
  };
  const rest = async (size) => {
    while (buffer.length < size && await more());
    return dec.decode(buffer);
  };
  const send = (data) => writer.write(typeof data === 'string' ? enc.encode(data) : new Uint8Array(data));
  const release = () => { writer.releaseLock(); reader.releaseLock(); };
  return { send, take, head, rest, release };
}

// Asks the proxy to connect to a website.
async function reach(io, proxy, host, port) {
  if (proxy.protocol === 'socks5') {
    const signIn = Boolean(proxy.username || proxy.password);
    await io.send([5, 1, signIn ? 2 : 0]);
    const [version, method] = await io.take(2);
    if (version !== 5 || method === 0xff) throw new Error('sign-in refused');
    if (method === 2) {
      const [user, pass] = [proxy.username, proxy.password].map((v) => enc.encode(v));
      await io.send([1, user.length, ...user, pass.length, ...pass]);
      if ((await io.take(2))[1] !== 0) throw new Error('sign-in refused');
    }
    const name = enc.encode(host);
    await io.send([5, 1, 0, 3, name.length, ...name, port >> 8, port & 255]);
    const reply = await io.take(4);
    if (reply[1] !== 0) throw new Error('connection refused');
    await io.take((reply[3] === 1 ? 4 : reply[3] === 4 ? 16 : (await io.take(1))[0]) + 2);
    return;
  }
  const signIn = proxy.username || proxy.password
    ? `Proxy-Authorization: Basic ${btoa(String.fromCharCode(...enc.encode(`${proxy.username}:${proxy.password}`)))}\r\n` : '';
  await io.send(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${signIn}\r\n`);
  const status = Number((await io.head()).split(' ')[1]);
  if (status === 407) throw new Error('sign-in refused');
  if (!(status >= 200 && status < 300)) throw new Error('connection refused');
}

async function talk(socket, proxy, target) {
  const io = streams(socket);
  await reach(io, proxy, target.hostname, Number(target.port) || 80);
  await io.send(`GET /api/ip HTTP/1.1\r\nHost: ${target.host}\r\nConnection: close\r\n\r\n`);
  const status = Number((await io.head()).split(' ')[1]);
  if (!status) throw new Error('unexpected reply');
  if (status !== 200) return {}; // the IP works; only its country stays unknown
  try {
    return JSON.parse((await io.rest(2000)).match(/\{[^}]*\}/)[0]);
  } catch {
    return {};
  }
}

const withinLimit = (work, timer) => Promise.race([work, new Promise((_, reject) => {
  timer.id = setTimeout(() => reject(new Error('no answer')), TIME_LIMIT);
})]);

async function tryProxy(env, row, publicUrl) {
  const target = new URL(publicUrl);
  if (target.protocol === 'https:') target.port = '';
  const started = Date.now();
  let socket;
  const timer = {};
  try {
    const proxy = { ...row, password: await decrypt(env.APP_SECRET, row.password_enc) };
    socket = connect({ hostname: row.host, port: row.port });
    socket.closed.catch(() => {}); // a failure is reported by the read or write that hits it
    const seen = await withinLimit(talk(socket, proxy, target), timer);
    const latency = Date.now() - started;
    const wrongCountry = seen.country && /^[A-Z]{2}$/.test(seen.country) && seen.country !== row.country;
    return { health: wrongCountry ? 'country' : latency > SLOW ? 'slow' : 'ok', latency, country: seen.country || null };
  } catch (error) {
    return { health: 'down', reason: error.message };
  } finally {
    clearTimeout(timer.id);
    socket?.close().catch(() => {});
  }
}

// Opens the front page of one website through an IP, over a normal secure connection.
// open: it answered. turned-away: the website refused. seller: the proxy refused. silent: no answer.
async function trySite(proxy, site) {
  const started = Date.now();
  const timer = {};
  let socket;
  let step = 'seller';
  try {
    socket = connect({ hostname: proxy.host, port: proxy.port }, { secureTransport: 'starttls' });
    socket.closed.catch(() => {});
    const status = await withinLimit((async () => {
      const plain = streams(socket);
      await reach(plain, proxy, site, 443);
      step = 'silent';
      plain.release();
      const secure = socket.startTls({ expectedServerHostname: site });
      secure.closed.catch(() => {});
      const io = streams(secure);
      await io.send(`GET / HTTP/1.1\r\nHost: ${site}\r\nUser-Agent: Mozilla/5.0 (compatible; NodeConnectTest/1.0)\r\nAccept: text/html\r\nAccept-Language: en-GB,en\r\nConnection: close\r\n\r\n`);
      return Number((await io.head()).split(' ')[1]);
    })(), timer);
    const result = [401, 403, 429, 451, 503].includes(status) ? 'turned-away' : status ? 'open' : 'silent';
    return { site, result, status, ms: Date.now() - started };
  } catch (error) {
    return { site, result: step === 'seller' && /refused/.test(error.message) ? 'seller' : 'silent', ms: Date.now() - started };
  } finally {
    clearTimeout(timer.id);
    socket?.close().catch(() => {});
  }
}

export async function testSites(env, id) {
  const row = await env.DB.prepare('SELECT * FROM proxies WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'That IP no longer exists.');
  const { work_sites: saved } = await getSettings(env, 'work_sites');
  const sites = saved ? JSON.parse(saved) : [];
  if (!sites.length) throw new HttpError(400, 'Add your work websites first.');
  const proxy = { ...row, password: await decrypt(env.APP_SECRET, row.password_enc) };
  const results = [];
  for (let i = 0; i < sites.length; i += 5) results.push(...await Promise.all(sites.slice(i, i + 5).map((site) => trySite(proxy, site))));
  const test = { at: Date.now(), results };
  await env.DB.prepare('UPDATE proxies SET site_test = ? WHERE id = ?').bind(JSON.stringify(test), id).run();
  return json(test);
}

const plural = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;

// Fills one backup after another until everyone has a place. Each backup is tested first.
// Only in the same country: websites must never suddenly see people somewhere else.
async function moveToBackup(env, down, publicUrl) {
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE proxy_id = ?').bind(down.id).first();
  if (!n) return { moved: 0, left: 0, names: [] };
  const { results: backups } = await env.DB.prepare(
    `SELECT p.*, p.max_users - ${TAKEN} AS free
       FROM proxies p WHERE p.is_backup = 1 AND p.enabled = 1 AND p.health != 'down' AND p.id != ? AND p.country = ?
      ORDER BY p.health = 'ok' DESC, free DESC`,
  ).bind(down.id, down.country).all();

  let left = n;
  const names = [];
  for (const backup of backups) {
    if (!left) break;
    if (backup.free < 1 || (await tryProxy(env, backup, publicUrl)).health === 'down') continue;
    const count = Math.min(left, backup.free);
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET proxy_id = ?1 WHERE id IN (SELECT id FROM users WHERE proxy_id = ?2 ORDER BY enabled DESC, name LIMIT ?3)').bind(backup.id, down.id, count),
      env.DB.prepare('UPDATE proxies SET is_backup = 0 WHERE id = ?').bind(backup.id),
      bumpVersion(env),
    ]);
    left -= count;
    names.push(backup.label);
  }
  return { moved: n - left, left, names };
}

async function record(env, row, result, publicUrl) {
  const now = Date.now();
  if (result.health === 'down') {
    const fails = row.fails + 1;
    const confirmed = fails >= FAILS_BEFORE_DOWN;
    await env.DB.prepare(`UPDATE proxies SET fails = ?, checked_at = ?, health = ? WHERE id = ?`)
      .bind(fails, now, confirmed ? 'down' : row.health, row.id).run();
    if (!confirmed) return null;
    // While it stays down, keep trying to seat anyone still on it.
    const move = await moveToBackup(env, row, publicUrl);
    if (row.health === 'down' && !move.moved) return null;
    const outcome = move.moved
      ? `Moved ${plural(move.moved)} to ${move.names.join(' and ')}.${move.left ? ` ${plural(move.left)} still need an IP.` : ''}`
      : move.left ? `No backup is free. ${plural(move.left)} cannot work.` : 'Nobody was using it.';
    return { title: `${row.label} stopped working`, text: outcome, note: `${row.label} stopped working (${result.reason}). ${outcome}` };
  }

  const back = row.health === 'down';
  const { n } = back ? await env.DB.prepare(`SELECT ${TAKEN} AS n FROM proxies p WHERE p.id = ?`).bind(row.id).first() : { n: 1 };
  const becomesBackup = back && !n;
  await env.DB.prepare('UPDATE proxies SET fails = 0, checked_at = ?, health = ?, latency = ?, seen_country = ?, is_backup = CASE WHEN ? THEN 1 ELSE is_backup END WHERE id = ?')
    .bind(now, result.health, result.latency, result.country, becomesBackup ? 1 : 0, row.id).run();
  if (back) {
    const text = becomesBackup ? 'It is now a backup.' : 'People on it can connect again.';
    return { title: `${row.label} is working again`, text, note: `${row.label} is working again. ${text}` };
  }
  if (result.health === 'country' && row.health !== 'country') {
    const text = `Websites see it in ${result.country}, not ${row.country}. Ask your seller to replace it.`;
    return { title: `${row.label} shows the wrong country`, text, note: `${row.label} shows the wrong country. ${text}` };
  }
  return null;
}

async function tell(env, message) {
  await logEntry(env, message.note || `${message.title}. ${message.text}`).run();
  await alertPhones(env, message.title, message.text);
}

async function checkGateway(env) {
  const g = await getSettings(env, 'gateway_on', 'gateway_seen', 'gateway_silent');
  if (g.gateway_on !== '1' || !g.gateway_seen) return;
  const silent = Date.now() - Number(g.gateway_seen) > GATEWAY_SILENT;
  if (silent === (g.gateway_silent === '1')) return;
  await setSetting(env, 'gateway_silent', silent ? '1' : '0').run();
  await tell(env, silent
    ? { title: 'Your gateway stopped answering', text: 'Nobody can connect through it. Check the server, or turn the gateway off in Settings.' }
    : { title: 'Your gateway is back', text: 'People can connect again.' });
}

export async function runChecks(env) {
  await env.DB.batch([forgetOldDays(env), forgetOldReports(env), refreshCountries(env)]);
  await checkGateway(env);
  const { public_url: publicUrl } = await getSettings(env, 'public_url');
  if (!publicUrl) return; // set the first time the admin opens the panel
  const { results } = await env.DB.prepare(
    'SELECT * FROM proxies WHERE enabled = 1 ORDER BY (fails > 0 AND health != \'down\') DESC, checked_at LIMIT ?',
  ).bind(PER_RUN).all();
  for (let i = 0; i < results.length; i += AT_ONCE) {
    const group = results.slice(i, i + AT_ONCE);
    const checked = await Promise.all(group.map((row) => tryProxy(env, row, publicUrl)));
    // One at a time from here, so two failing IPs never claim the same backup places.
    for (const [j, result] of checked.entries()) {
      const message = await record(env, group[j], result, publicUrl);
      if (message) await tell(env, message);
    }
  }
}
