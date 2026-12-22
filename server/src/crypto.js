const enc = new TextEncoder();
const dec = new TextDecoder();

const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const b64url = (buf) => toB64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const fromB64url = (s) => {
  try {
    return fromB64(s.replace(/-/g, '+').replace(/_/g, '/'));
  } catch {
    return new Uint8Array(0);
  }
};

export const randomToken = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

// No 0/O/1/I/L, so the code can be read out over the phone.
const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export function matchCode() {
  let out = '';
  while (out.length < 4) {
    const [b] = crypto.getRandomValues(new Uint8Array(1));
    if (b < 248) out += CODE_CHARS[b % CODE_CHARS.length];
  }
  return out;
}

export async function sha256(text) {
  return b64url(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

export async function sameSecret(a, b) {
  const [x, y] = await Promise.all([a, b].map((v) => crypto.subtle.digest('SHA-256', enc.encode(v))));
  return crypto.subtle.timingSafeEqual(x, y);
}

async function derive(secret, label) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', key, enc.encode(label));
}

const aesKey = async (secret, usage) =>
  crypto.subtle.importKey('raw', await derive(secret, 'proxy-passwords'), 'AES-GCM', false, [usage]);

export async function encrypt(secret, text) {
  if (!text) return '';
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret, 'encrypt'), enc.encode(text));
  return `${toB64(iv)}.${toB64(data)}`;
}

export async function decrypt(secret, stored) {
  if (!stored) return '';
  const [iv, data] = stored.split('.').map(fromB64);
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await aesKey(secret, 'decrypt'), data));
}

// The admin key is part of the signature, so changing it signs out every open session.
const sessionSignature = async (env, expires) =>
  b64url(await derive(env.APP_SECRET, `session:${await sha256(env.ADMIN_KEY)}:${expires}`));

export async function createSession(env, seconds) {
  const expires = Math.floor(Date.now() / 1000) + seconds;
  return `${expires}.${await sessionSignature(env, expires)}`;
}

export async function validSession(env, cookie) {
  const [expires, signature] = (cookie || '').split('.');
  if (!expires || !signature || !(Number(expires) > Date.now() / 1000)) return false;
  return sameSecret(signature, await sessionSignature(env, expires));
}
