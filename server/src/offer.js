// What the app shows people before they ask for access. Payment itself happens outside the app.
import { splitCodes } from './countries.js';
import { HttpError, body, json, text } from './http.js';
import { getSettings, logEntry, setSetting } from './settings.js';

const PERIODS = ['', 'month', 'year', 'once'];

export async function readOffer(env) {
  const s = await getSettings(env, 'offer_price', 'offer_period', 'offer_pay', 'countries', 'record_sites');
  return {
    price: Number(s.offer_price) || 0, period: s.offer_period || '', pay: s.offer_pay || '',
    countries: splitCodes(s.countries).sort(), recorded: s.record_sites !== '0',
  };
}

export async function saveOffer(request, env) {
  const input = await body(request);
  const price = Number(input.price);
  if (!Number.isFinite(price) || price < 0 || price > 100_000) throw new HttpError(400, 'Enter a price like 20, or 0 to hide it.');
  if (!PERIODS.includes(input.period)) throw new HttpError(400, 'Choose how often people pay.');
  const pay = text(input.pay, 'how to pay', { max: 120, required: false });
  const rounded = Math.round(price * 100) / 100;
  await env.DB.batch([
    setSetting(env, 'offer_price', rounded), setSetting(env, 'offer_period', input.period), setSetting(env, 'offer_pay', pay),
    logEntry(env, rounded ? `Set the price to $${rounded}${input.period === 'once' ? ' once' : input.period && ` a ${input.period}`}` : 'Hid the price'),
  ]);
  return json({ ok: true });
}
