export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });

export async function body(request) {
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) {
    throw new HttpError(415, 'Send JSON.');
  }
  const text = await request.text();
  if (text.length > 100_000) throw new HttpError(413, 'That is too much data.');
  try {
    const data = JSON.parse(text);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* reported below */ }
  throw new HttpError(400, 'The request could not be read.');
}

export function text(value, label, { max = 80, required = true } = {}) {
  const v = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  if (!v && required) throw new HttpError(400, `Enter ${label}.`);
  if (v.length > max) throw new HttpError(400, `Keep ${label} under ${max} characters.`);
  return v;
}

export function whole(value, label, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new HttpError(400, `Set ${label} between ${min} and ${max}.`);
  }
  return n;
}

export function email(value) {
  const v = text(value, 'an email address', { max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new HttpError(400, 'Enter a full email address, like ali@company.com.');
  return v;
}

export async function throttle(env, key, limit, seconds) {
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO throttle (key, resets_at, count) VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN resets_at < ?3 THEN 1 ELSE count + 1 END,
       resets_at = CASE WHEN resets_at < ?3 THEN ?2 ELSE resets_at END
     RETURNING count`,
  ).bind(key, now + seconds * 1000, now).first();
  if (row.count > limit) throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
}
