import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, UserError } from './store.js';
import sdk from '../sdk/splitter.js';

const SESSION_MS = 7 * 864e5;
const LOGIN_LIMIT = 10; // wrong passwords per minute from one address

const root = new URL('../', import.meta.url);
const digest = s => createHash('sha256').update(String(s)).digest();
const equal = (a, b) => timingSafeEqual(digest(a), digest(b));

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body, headers = {}) {
  const json = body !== undefined && !Buffer.isBuffer(body);
  res.writeHead(status, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...(json && { 'content-type': 'application/json' }), ...headers });
  res.end(json ? JSON.stringify(body) : body);
}

async function readJson(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'The request is too large.');
    chunks.push(c);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body && typeof body === 'object') return body;
  } catch {}
  throw new HttpError(400, 'The request is not valid JSON.');
}

const listener = handle => async (req, res) => {
  try {
    await handle(req, res, new URL(req.url, 'http://localhost'));
  } catch (e) {
    if (res.headersSent) return res.destroy();
    const status = e instanceof UserError ? 422 : e.status ?? 500;
    if (status === 500) console.error(e);
    send(res, status, { error: status === 500 ? 'Something went wrong. See the log of the container.' : e.message }, status === 413 ? { connection: 'close' } : {});
  }
};

// The public side: the only thing that has to be reachable from the internet
export function publicServer(store, { userId = { web: 'user_id', app: 'user_id' }, origins = '*' } = {}) {
  const sdkFile = readFileSync(new URL('sdk/splitter.js', root));
  const allowed = origins.split(',').map(o => o.trim()).filter(Boolean);
  return createServer(listener(async (req, res, url) => {
    const origin = req.headers.origin;
    if (allowed.includes('*')) res.setHeader('access-control-allow-origin', '*');
    else {
      res.setHeader('vary', 'origin');
      if (allowed.includes(origin)) res.setHeader('access-control-allow-origin', origin);
    }
    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /splitter.js') return send(res, 200, sdkFile, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=300' });
    if (route === 'GET /health') return send(res, 200, { ok: true });
    if (route === 'GET /v1/config') {
      store.addParams((url.searchParams.get('params') ?? '').split(',').filter(Boolean).slice(0, 100));
      return send(res, 200, { userId, tests: store.conditions() });
    }
    if (route === 'POST /v1/init') {
      const { test, user, platform = 'web', match, params } = await readJson(req, 4096);
      if (typeof test !== 'string' || typeof user !== 'string' || !user || user.length > 200) throw new HttpError(400, 'Send test and user as strings, user up to 200 characters.');
      if (!Object.hasOwn(userId, platform)) throw new HttpError(400, 'platform must be "web" or "app".');
      // The browser SDK checks the conditions itself and sends match. A backend sends params and they are checked here
      const values = params && typeof params === 'object' ? params : {};
      store.addParams(Object.keys(values));
      const fits = typeof match === 'boolean' ? match : sdk.matches(store.running.get(test)?.conds ?? [], values);
      return send(res, 200, { variant: store.init(test, user, userId[platform], fits) });
    }
    throw new HttpError(404, 'Not found.');
  }));
}

const modules = 'node_modules/';
const FILES = {
  '/': ['admin/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['admin/app.js', 'text/javascript; charset=utf-8'],
  '/srm.js': ['admin/srm.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['admin/style.css', 'text/css; charset=utf-8'],
  '/logo.png': ['admin/logo.png', 'image/png'],
  '/preact.js': [`${modules}htm/preact/standalone.module.js`, 'text/javascript; charset=utf-8'],
  '/onest.woff2': [`${modules}@fontsource-variable/onest/files/onest-latin-wght-normal.woff2`, 'font/woff2'],
  '/onest-cyrillic.woff2': [`${modules}@fontsource-variable/onest/files/onest-cyrillic-wght-normal.woff2`, 'font/woff2'],
  '/mono.woff2': [`${modules}@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2`, 'font/woff2'],
};

// The private side: the admin, and the export for sync
export function adminServer(store, { password, exportToken }) {
  const files = Object.fromEntries(Object.entries(FILES).map(([path, [file, type]]) => [path, { type, body: readFileSync(new URL(file, root)) }]));
  const sessions = new Map();
  let wrong = [];

  const cookie = (req, value, age) => `splitter=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;
  const token = req => /(?:^|; )splitter=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
  // Behind a proxy the last address in the header is the one the proxy saw, the rest can be made up by the client
  const address = req => (req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim() || req.socket.remoteAddress;
  const signedIn = req => (sessions.get(token(req)) ?? 0) > Date.now();

  return createServer(listener(async (req, res, url) => {
    res.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('referrer-policy', 'no-referrer');
    const path = url.pathname, route = `${req.method} ${path}`;

    if (req.method === 'GET' && Object.hasOwn(files, path)) return send(res, 200, files[path].body, { 'content-type': files[path].type, 'cache-control': 'no-cache' });

    if (route === 'GET /export') {
      if (!exportToken) throw new HttpError(404, 'Export is off. Set EXPORT_TOKEN to turn it on.');
      if (!equal(req.headers.authorization, `Bearer ${exportToken}`)) throw new HttpError(401, 'Wrong export token.');
      const int = (name, def) => { const n = Number(url.searchParams.get(name) ?? def); return Number.isSafeInteger(n) && n >= 0 ? n : def; };
      return send(res, 200, store.export(int('after', 0), Math.min(10000, int('limit', 10000))));
    }

    if (!path.startsWith('/api/')) throw new HttpError(404, 'Not found.');
    // Another site cannot send this content type here without permission, so it cannot act for a signed-in admin
    if (req.method !== 'GET' && !/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Send JSON.');

    if (route === 'POST /api/login') {
      const given = (await readJson(req, 4096)).password;
      const now = Date.now(), from = address(req);
      wrong = wrong.filter(w => w.at > now - 60000);
      if (wrong.filter(w => w.from === from).length >= LOGIN_LIMIT) throw new HttpError(429, 'Too many wrong passwords. Try again in a minute.');
      if (!equal(given, password)) {
        wrong.push({ from, at: now });
        throw new HttpError(403, 'Wrong password.');
      }
      for (const [k, until] of sessions) if (until <= now) sessions.delete(k);
      const id = randomBytes(32).toString('base64url');
      sessions.set(id, now + SESSION_MS);
      return send(res, 200, {}, { 'set-cookie': cookie(req, id, SESSION_MS / 1000) });
    }
    if (!signedIn(req)) throw new HttpError(401, 'Sign in first.');
    if (route === 'POST /api/logout') {
      sessions.delete(token(req));
      return send(res, 200, {}, { 'set-cookie': cookie(req, '', 0) });
    }

    const body = () => readJson(req, 1e5);
    if (route === 'GET /api/tests') {
      const p = Object.fromEntries(url.searchParams);
      return send(res, 200, store.listTests({ ...p, dir: p.dir === '-1' ? -1 : 1, page: Math.max(0, Math.trunc(Number(p.page)) || 0), size: 20 }));
    }
    if (route === 'POST /api/tests') {
      const input = await body();
      store.saveTest(input, input.start === true);
      return send(res, 200, {});
    }
    if (route === 'GET /api/layers') return send(res, 200, store.layers());
    if (route === 'POST /api/layers') return send(res, 200, store.addLayer((await body()).name));
    if (route === 'GET /api/params') return send(res, 200, [...store.params].sort());

    const [, , kind, id, action = ''] = path.split('/');
    switch (`${req.method} ${kind} ${action}`) {
      case 'GET tests ': return send(res, 200, store.test(id));
      case 'DELETE tests ': await store.deleteTest(id); return send(res, 200, {});
      case 'POST tests stop': store.stopTest(id); return send(res, 200, {});
      case 'POST tests testers': { const { user, variant } = await body(); store.setTester(id, user, variant); return send(res, 200, {}); }
      case 'POST layers split': store.saveSplit(Number(id), (await body()).shares); return send(res, 200, {});
      case 'DELETE layers ': store.deleteLayer(Number(id)); return send(res, 200, {});
    }
    throw new HttpError(404, 'Not found.');
  }));
}

function main() {
  const env = process.env;
  const stop = message => { console.error(message); process.exit(1); };
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 12) stop('Set ADMIN_PASSWORD, at least 12 characters.');
  if (env.EXPORT_TOKEN && env.EXPORT_TOKEN.length < 20) stop('EXPORT_TOKEN must be at least 20 characters. Try: openssl rand -hex 32');

  const file = env.DATA_FILE || 'data/splitter.db';
  mkdirSync(dirname(file), { recursive: true });
  const store = new Store(file);
  const servers = [
    [publicServer(store, { userId: { web: env.USER_ID_WEB || 'user_id', app: env.USER_ID_APP || 'user_id' }, origins: env.ALLOWED_ORIGINS || '*' }), env.PORT || 8080, 'SDK'],
    [adminServer(store, { password: env.ADMIN_PASSWORD, exportToken: env.EXPORT_TOKEN }), env.ADMIN_PORT || 8081, 'Admin'],
  ];
  for (const [server, port, name] of servers) server.listen(port, () => console.log(`${name} is on port ${port}`));

  const shutdown = () => {
    let open = servers.length;
    for (const [server] of servers) {
      server.close(() => { if (!--open) { store.close(); process.exit(0); } });
      server.closeIdleConnections();
    }
    setTimeout(() => { store.close(); process.exit(0); }, 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
