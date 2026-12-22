import * as admin from './admin.js';
import * as device from './device.js';
import { HttpError, json } from './http.js';

const routes = [
  ['POST', /^\/api\/device\/register$/, device.register],
  ['POST', /^\/api\/device\/check-in$/, device.checkIn],
  ['POST', /^\/api\/device\/forget$/, device.forget],
  ['POST', /^\/api\/admin\/login$/, admin.login],
  ['POST', /^\/api\/admin\/logout$/, admin.logout],
];

const adminRoutes = [
  ['GET', /^\/api\/admin\/state$/, (req, env) => admin.state(env)],
  ['GET', /^\/api\/admin\/activity$/, (req, env) => admin.activity(env)],
  ['POST', /^\/api\/admin\/requests\/([\w-]+)\/approve$/, admin.approve],
  ['POST', /^\/api\/admin\/requests\/([\w-]+)\/reject$/, (req, env, id) => admin.reject(env, id)],
  ['PATCH', /^\/api\/admin\/users\/([\w-]+)$/, admin.updateUser],
  ['DELETE', /^\/api\/admin\/users\/([\w-]+)$/, (req, env, id) => admin.deleteUser(env, id)],
  ['DELETE', /^\/api\/admin\/devices\/([\w-]+)$/, (req, env, id) => admin.deleteDevice(env, id)],
  ['POST', /^\/api\/admin\/proxies$/, admin.addProxies],
  ['PATCH', /^\/api\/admin\/proxies\/([\w-]+)$/, admin.updateProxy],
  ['DELETE', /^\/api\/admin\/proxies\/([\w-]+)$/, (req, env, id) => admin.deleteProxy(env, id)],
  ['POST', /^\/api\/admin\/proxies\/([\w-]+)\/move$/, admin.moveEveryone],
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

async function route(request, env) {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/api/ip') {
    return json({ ip: request.headers.get('cf-connecting-ip') || '', country: request.cf?.country || '' });
  }
  if (request.method === 'GET' && url.pathname === '/api/speed') return speedSample();
  if (!env.ADMIN_KEY || !env.APP_SECRET) throw new HttpError(503, 'Setup is not finished. Run "npm run setup" in the server folder.');

  // SameSite=Strict already blocks cross-site cookies; this is the second lock.
  const origin = request.headers.get('origin');
  if (url.pathname.startsWith('/api/admin/') && origin && origin !== url.origin) throw new HttpError(403, 'Open the admin panel directly.');

  const open = match(routes, request.method, url.pathname);
  if (open) return open.handler(request, env);

  const locked = match(adminRoutes, request.method, url.pathname);
  if (locked) {
    await admin.requireAdmin(request, env);
    return locked.handler(request, env, locked.id);
  }
  throw new HttpError(404, 'Not found.');
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message, code: error.code }, error.status);
      console.error(error);
      return json({ error: 'Something went wrong on the server. Try again.' }, 500);
    }
  },
};
