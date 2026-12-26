// Problems people send from the app's Help page. The app shows them exactly what is sent.
import { alertPhones } from './alerts.js';
import { HttpError, body, json, text, throttle } from './http.js';

const KEEP_DAYS = 30;
const MAX_FACTS = 20;
const PER_HOUR = 5;

function readFacts(facts) {
  if (!Array.isArray(facts) || facts.length > MAX_FACTS) throw new HttpError(400, 'The report could not be read.');
  return facts.map((fact) => {
    if (!Array.isArray(fact)) throw new HttpError(400, 'The report could not be read.');
    return [text(fact[0], 'a detail', { max: 60 }), text(fact[1], 'a detail', { max: 300, required: false })];
  });
}

export async function saveReport(request, env, device, ctx) {
  if (device.status !== 'approved' || !device.user_id) throw new HttpError(403, 'Your admin has to approve this laptop first.');
  const input = await body(request);
  const note = text(input.note, 'your message', { max: 500, required: false });
  const facts = readFacts(input.facts);
  await throttle(env, `report:${device.id}`, PER_HOUR, 3600);
  await env.DB.prepare('INSERT INTO reports (id, user_id, device, note, facts, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), device.user_id, device.name, note, JSON.stringify(facts), Date.now()).run();
  ctx.waitUntil(alertPhones(env, `${device.user_name} needs help`, note || facts[0]?.join(': ') || 'Open the panel to see what failed.'));
  return json({ ok: true }, 201);
}

export const listReports = (env) => env.DB.prepare(
  'SELECT id, user_id AS userId, device, note, facts, created_at AS createdAt FROM reports ORDER BY created_at DESC LIMIT 100',
);

export const forgetOldReports = (env) => env.DB.prepare('DELETE FROM reports WHERE created_at < ?').bind(Date.now() - KEEP_DAYS * 86_400_000);

export async function closeReport(env, id) {
  await env.DB.prepare('DELETE FROM reports WHERE id = ?').bind(id).run();
  return json({ ok: true });
}
