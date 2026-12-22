// Phone notifications, using the Web Push standard. Messages are encrypted for the phone, so the
// push services of Google, Apple, Mozilla and Microsoft cannot read them.
import { b64url, decrypt, encrypt, fromB64url } from './crypto.js';
import { HttpError, body, json, text } from './http.js';
import { getSettings, logEntry, setSetting } from './settings.js';

const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*notify\.windows\.com)$/;
const MAX_PHONES = 10;
const enc = new TextEncoder();

function join(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    out.set(new Uint8Array(part), at);
    at += part.byteLength;
  }
  return out;
}

async function hkdf(salt, secret, info, bytes) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

// RFC 8291: only the phone holding the private key can open the message.
export async function sealMessage(message, p256dh, auth) {
  const phoneKey = fromB64url(p256dh);
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ourKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const theirs = await crypto.subtle.importKey('raw', phoneKey, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, pair.privateKey, 256);
  const secret = await hkdf(fromB64url(auth), shared, join(enc.encode('WebPush: info\0'), phoneKey, ourKey), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, secret, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const nonce = await hkdf(salt, secret, enc.encode('Content-Encoding: nonce\0'), 12);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, join(enc.encode(message), new Uint8Array([2])));
  return join(salt, new Uint8Array([0, 0, 16, 0, ourKey.length]), ourKey, sealed);
}

// This server's own signing key for push services, made once and kept encrypted.
async function pushKey(env) {
  const saved = await getSettings(env, 'push_public', 'push_private');
  if (saved.push_public && saved.push_private) {
    return { publicKey: saved.push_public, jwk: JSON.parse(await decrypt(env.APP_SECRET, saved.push_private)) };
  }
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const publicKey = b64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  await env.DB.batch([
    setSetting(env, 'push_public', publicKey),
    setSetting(env, 'push_private', await encrypt(env.APP_SECRET, JSON.stringify(jwk))),
  ]);
  return { publicKey, jwk };
}

async function send(env, phone, message, key, contact) {
  const part = (data) => b64url(enc.encode(JSON.stringify(data)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(phone.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact })}`;
  const signer = await crypto.subtle.importKey('jwk', key.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = b64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer, enc.encode(unsigned)));
  const response = await fetch(phone.endpoint, {
    method: 'POST',
    headers: {
      authorization: `vapid t=${unsigned}.${signature}, k=${key.publicKey}`,
      'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'high',
    },
    body: await sealMessage(message, phone.p256dh, phone.auth),
  });
  // The phone removed the app or turned notifications off.
  if (response.status === 404 || response.status === 410) await env.DB.prepare('DELETE FROM phones WHERE id = ?').bind(phone.id).run();
  return response.ok;
}

// Tells every phone. One failing phone never stops the others, or the work that caused the alert.
export async function alertPhones(env, title, text) {
  const { results } = await env.DB.prepare('SELECT * FROM phones').all();
  if (!results.length) return 0;
  const key = await pushKey(env);
  const contact = (await getSettings(env, 'public_url')).public_url || 'https://worknode.live';
  const message = JSON.stringify({ title, text });
  const sent = await Promise.all(results.map((phone) => send(env, phone, message, key, contact).catch((error) => {
    console.error('Alert failed:', error.message);
    return false;
  })));
  return sent.filter(Boolean).length;
}

export async function alertInfo(env) {
  const [{ publicKey }, phones] = await Promise.all([
    pushKey(env), env.DB.prepare('SELECT id, name, endpoint, created_at AS createdAt FROM phones ORDER BY created_at').all(),
  ]);
  return { publicKey, phones: phones.results };
}

export async function addPhone(request, env) {
  const input = await body(request);
  const endpoint = text(input.endpoint, 'a phone', { max: 1000 });
  let url;
  try { url = new URL(endpoint); } catch { /* reported below */ }
  if (url?.protocol !== 'https:' || !PUSH_HOSTS.test(url.hostname)) throw new HttpError(400, 'This browser uses a notification service that is not supported. Try Chrome.');
  const p256dh = text(input.p256dh, 'a key', { max: 200 });
  const auth = text(input.auth, 'a key', { max: 100 });
  if (fromB64url(p256dh).length !== 65 || fromB64url(auth).length !== 16) throw new HttpError(400, 'The browser sent an incomplete key. Try again.');
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM phones WHERE endpoint != ?').bind(endpoint).first();
  if (n >= MAX_PHONES) throw new HttpError(409, `Up to ${MAX_PHONES} devices can get alerts. Remove one first.`);
  const name = text(input.name, 'a device name', { max: 60 });
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO phones (id, endpoint, p256dh, auth, name, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh = ?3, auth = ?4, name = ?5`,
    ).bind(crypto.randomUUID(), endpoint, p256dh, auth, name, Date.now()),
    logEntry(env, `Turned on alerts for ${name}`),
  ]);
  return json({ ok: true }, 201);
}

export async function removePhone(env, id) {
  await env.DB.prepare('DELETE FROM phones WHERE id = ?').bind(id).run();
  return json({ ok: true });
}

export async function testAlert(env) {
  const sent = await alertPhones(env, 'Alerts are working', 'You will hear from Node Connect when something needs you.');
  if (!sent) throw new HttpError(502, 'The alert could not be delivered. Turn alerts off and on again on that device.');
  return json({ ok: true, sent });
}
