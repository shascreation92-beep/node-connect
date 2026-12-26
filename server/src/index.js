import * as admin from './admin.js';
import * as alerts from './alerts.js';
import { refreshCountries } from './countries.js';
import * as device from './device.js';
import * as gateway from './gateway.js';
import { runChecks, testSites } from './health.js';
import { HttpError, json } from './http.js';
import { readOffer, saveOffer } from './offer.js';
import { closeReport } from './reports.js';
import { bumpVersion } from './settings.js';
import * as websites from './websites.js';

const routes = [
  ['POST', /^\/api\/device\/register$/, device.register],
  ['POST', /^\/api\/device\/check-in$/, device.checkIn],
  ['POST', /^\/api\/device\/forget$/, device.forget],
  ['POST', /^\/api\/device\/country$/, device.country],
  ['POST', /^\/api\/device\/report$/, device.report],
  ['POST', /^\/api\/gateway\/sync$/, gateway.sync],
  ['POST', /^\/api\/admin\/login$/, admin.login],
  ['POST', /^\/api\/admin\/logout$/, admin.logout],
];

const adminRoutes = [
  ['GET', /^\/api\/admin\/state$/, admin.state],
  ['GET', /^\/api\/admin\/extras$/, (req, env) => admin.extras(env)],
  ['POST', /^\/api\/admin\/phones$/, alerts.addPhone],
  ['POST', /^\/api\/admin\/phones\/test$/, (req, env) => alerts.testAlert(env)],
  ['DELETE', /^\/api\/admin\/phones\/([\w-]+)$/, (req, env, id) => alerts.removePhone(env, id)],
  ['POST', /^\/api\/admin\/gateway$/, (req, env) => gateway.createGateway(env)],
  ['PUT', /^\/api\/admin\/offer$/, saveOffer],
  ['PATCH', /^\/api\/admin\/gateway$/, gateway.switchGateway],
  ['DELETE', /^\/api\/admin\/gateway$/, (req, env) => gateway.removeGateway(env)],
  ['GET', /^\/api\/admin\/activity$/, (req, env) => admin.activity(env)],
  ['DELETE', /^\/api\/admin\/reports\/([\w-]+)$/, (req, env, id) => closeReport(env, id)],
  ['POST', /^\/api\/admin\/requests\/([\w-]+)\/approve$/, admin.approve],
  ['POST', /^\/api\/admin\/requests\/([\w-]+)\/reject$/, (req, env, id) => admin.reject(env, id)],
  ['PATCH', /^\/api\/admin\/users\/([\w-]+)$/, admin.updateUser],
  ['DELETE', /^\/api\/admin\/users\/([\w-]+)$/, (req, env, id) => admin.deleteUser(env, id)],
  ['DELETE', /^\/api\/admin\/devices\/([\w-]+)$/, (req, env, id) => admin.deleteDevice(env, id)],
  ['POST', /^\/api\/admin\/proxies$/, admin.addProxies],
  ['PATCH', /^\/api\/admin\/proxies\/([\w-]+)$/, admin.updateProxy],
  ['DELETE', /^\/api\/admin\/proxies\/([\w-]+)$/, (req, env, id) => admin.deleteProxy(env, id)],
  ['POST', /^\/api\/admin\/proxies\/([\w-]+)\/move$/, admin.moveEveryone],
  ['POST', /^\/api\/admin\/proxies\/([\w-]+)\/test$/, (req, env, id) => testSites(env, id)],
  ['GET', /^\/api\/admin\/usage$/, websites.usage],
  ['PUT', /^\/api\/admin\/work-sites$/, websites.setWorkSites],
  ['GET', /^\/api\/admin\/websites$/, websites.history],
  ['PATCH', /^\/api\/admin\/websites$/, websites.setRecording],
  ['DELETE', /^\/api\/admin\/websites$/, (req, env) => websites.clearHistory(env)],
  ['POST', /^\/api\/admin\/blocks$/, websites.block],
  ['DELETE', /^\/api\/admin\/blocks$/, websites.unblock],
];

function match(table, method, path) {
  for (const [m, pattern, handler] of table) {
    const found = m === method && path.match(pattern);
    if (found) return { handler, id: found[1] };
  }
  return null;
}

// 4 MB of random data, so nothing on the way can shrink it and flatter the result.
const SPEED_CHUNKS = 64;
function speedSample() {
  const chunk = crypto.getRandomValues(new Uint8Array(65_536));
  let left = SPEED_CHUNKS;
  const stream = new ReadableStream({
    pull(controller) {
      if (left-- > 0) controller.enqueue(chunk.slice());
      else controller.close();
    },
  });
  return new Response(stream, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store, no-transform' } });
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/api/ip') {
    return json({ ip: request.headers.get('cf-connecting-ip') || '', country: request.cf?.country || '', network: request.cf?.asOrganization || '', networkNumber: request.cf?.asn || 0 });
  }
  if (request.method === 'GET' && url.pathname === '/api/offer') return json(await readOffer(env));
  if (request.method === 'GET' && url.pathname === '/api/speed') return speedSample();
  if (!env.ADMIN_KEY || !env.APP_SECRET) throw new HttpError(503, 'Setup is not finished. Run "npm run setup" in the server folder.');

  // SameSite=Strict already blocks cross-site cookies; this is the second lock.
  const origin = request.headers.get('origin');
  if (url.pathname.startsWith('/api/admin/') && origin && origin !== url.origin) throw new HttpError(403, 'Open the admin panel directly.');

  const open = match(routes, request.method, url.pathname);
  if (open) return open.handler(request, env, open.id, ctx);

  const locked = match(adminRoutes, request.method, url.pathname);
  if (locked) {
    await admin.requireAdmin(request, env);
    const response = await locked.handler(request, env, locked.id);
    if (request.method !== 'GET') await env.DB.batch([bumpVersion(env), refreshCountries(env)]); // the gateway and the apps pick up the change
    return response;
  }
  throw new HttpError(404, 'Not found.');
}

export default {
  async scheduled(event, env) {
    if (env.ADMIN_KEY && env.APP_SECRET) await runChecks(env);
  },

  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message, code: error.code }, error.status);
      console.error(error);
      return json({ error: 'Something went wrong on the server. Try again.' }, 500);
    }
  },
};
