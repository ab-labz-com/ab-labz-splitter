import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { Store } from '../src/store.js';
import { publicServer, adminServer } from '../src/server.js';

const PASSWORD = 'correct horse battery', TOKEN = 'export-token-export-token';
const store = new Store(':memory:');
const servers = [
  publicServer(store, { userId: { web: 'client_id', app: 'device_id' }, origins: 'https://shop.example' }),
  adminServer(store, { password: PASSWORD, exportToken: TOKEN }),
];
let pub, adm, cookie;

before(async () => {
  for (const s of servers) { s.listen(0); await once(s, 'listening'); }
  [pub, adm] = servers.map(s => `http://localhost:${s.address().port}`);
});
after(() => servers.forEach(s => { s.close(); s.closeAllConnections(); }));

const api = (method, path, body, headers = {}) => fetch(adm + path, { method, body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', cookie: cookie ?? '', ...headers } });
const sdk = () => {
  const module = { exports: {} };
  new Function('module', readFileSync(new URL('../sdk/splitter.js', import.meta.url), 'utf8'))(module);
  return module.exports;
};
const uid = n => `ab-${String(n).padStart(5, '0')}-aaaaaaaa-aaa`;
const AB = [{ name: 'A', w: 50 }, { name: 'B', w: 50 }];

test('nothing in the admin works without the password', async () => {
  for (const [m, p] of [['GET', '/api/tests'], ['GET', '/api/layers'], ['GET', '/api/params'], ['GET', '/api/tests/x'], ['POST', '/api/tests'], ['POST', '/api/layers'], ['POST', '/api/tests/x/stop'], ['POST', '/api/tests/x/testers'], ['POST', '/api/layers/0/split'], ['DELETE', '/api/layers/1'], ['DELETE', '/api/tests/x']]) {
    assert.equal((await api(m, p, m === 'POST' ? {} : undefined)).status, 401, m + p);
  }
  assert.equal((await api('POST', '/api/login', { password: 'nope' })).status, 403);
  const res = await api('POST', '/api/login', { password: PASSWORD });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  cookie = res.headers.get('set-cookie').split(';')[0];
  assert.equal((await api('GET', '/api/tests')).status, 200);
  assert.equal((await api('POST', '/api/layers', { name: 'x' }, { 'content-type': 'text/plain' })).status, 415);
});

test('wrong passwords lock out one address, not everyone', async () => {
  const login = (password, from) => api('POST', '/api/login', { password }, { 'x-forwarded-for': from }).then(res => res.status);
  // The client can make up everything but the last address
  const guesses = await Promise.all(Array.from({ length: 15 }, (_, i) => login('nope', `10.0.0.${i}, 203.0.113.7`)));
  assert.equal(guesses.filter(s => s === 403).length, 10);
  assert.equal(await login(PASSWORD, '203.0.113.7'), 429);
  assert.equal(await login(PASSWORD, '198.51.100.1'), 200);
});

test('the session cookie is only sent over HTTPS behind an HTTPS proxy', async () => {
  const cookieOf = async headers => (await api('POST', '/api/login', { password: PASSWORD }, headers)).headers.get('set-cookie');
  assert.match(await cookieOf({ 'x-forwarded-proto': 'https' }), /; Secure$/);
  assert.doesNotMatch(await cookieOf({}), /Secure/);
});

test('the public side has no admin and no export', async () => {
  for (const p of ['/api/tests', '/export', '/', '/app.js', '/../package.json']) assert.equal((await fetch(pub + p)).status, 404, p);
  assert.equal((await fetch(pub + '/health')).status, 200);
  assert.equal((await fetch(pub + '/health', { headers: { origin: 'https://evil.example' } })).headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(pub + '/health', { headers: { origin: 'https://shop.example' } })).headers.get('access-control-allow-origin'), 'https://shop.example');
  assert.equal((await fetch(pub + '/v1/init', { method: 'POST', body: '{' })).status, 400);
  assert.equal((await fetch(pub + '/v1/init', { method: 'POST', body: JSON.stringify({ test: 'x', user: 'a'.repeat(9000) }) })).status, 413);
});

test('SDK: from init to the export', async () => {
  const conds = [{ p: 'is_bot', op: '=', v: '0' }, { p: 'geo', op: 'in', v: 'DE, FR' }, { p: 'platform', op: '!=', v: 'ios' }];
  let res = await api('POST', '/api/tests', { uid: uid(1), name: 'One', layer: 0, share: 100, shares: {}, variants: AB, conds, start: true });
  assert.equal(res.status, 200);
  const enter = async (id, params, more = {}) => {
    const e = sdk();
    e.setup({ url: pub, ids: { client_id: id, device_id: 'd-' + id }, params, ...more });
    return e.init(uid(1));
  };
  const good = { is_bot: false, geo: 'FR', platform: 'web' };
  const v = await enter('u1', good);
  assert.ok(['A', 'B'].includes(v));
  assert.equal(await enter('u1', { ...good, geo: 'US' }), v, 'stays in after moving');
  assert.equal(await enter('u2', { ...good, geo: 'US' }), null);
  assert.equal(await enter('u3', { ...good, is_bot: true }), null);
  assert.equal(await enter('u4', { ...good, platform: 'ios' }), null);
  assert.equal(await enter('u5', { is_bot: 0, geo: 'DE' }), null, 'no value, no entry');
  for (const bad of [undefined, null, '', 'undefined']) assert.equal(await enter(bad, good), null);
  assert.ok(await enter('u6', good, { platform: 'app' }));

  assert.equal((await fetch(adm + '/export')).status, 401);
  const { rows, last } = await (await fetch(adm + '/export?after=0', { headers: { authorization: 'Bearer ' + TOKEN } })).json();
  assert.deepEqual(rows.map(r => [r.id, r.user_id, r.id_type, r.experiment_name]), [[1, 'u1', 'client_id', 'One'], [2, 'd-u6', 'device_id', 'One']]);
  assert.equal(rows[0].variant, v);
  assert.equal(last, 2);
  assert.deepEqual(await (await api('GET', '/api/params')).json(), ['geo', 'is_bot', 'platform']);
});

test('a backend sends params, and the server checks the conditions', async () => {
  const init = async (user, more) => (await (await fetch(pub + '/v1/init', { method: 'POST', body: JSON.stringify({ test: uid(1), user, ...more }) })).json()).variant;
  const params = { is_bot: false, geo: 'DE', platform: 'web', plan: 'pro' };
  const v = await init('b1', { params });
  assert.ok(['A', 'B'].includes(v));
  assert.equal(await init('b1', { params: { ...params, geo: 'US' } }), v, 'stays in after moving');
  assert.equal(await init('b2', { params: { ...params, geo: 'US' } }), null);
  assert.equal(await init('b3', { params: { ...params, is_bot: 1 } }), null);
  for (const more of [{}, { params: null }, { params: {} }, { params: 'x' }]) assert.equal(await init('b4', more), null, 'forgotten params let nobody in');
  assert.ok((await (await api('GET', '/api/params')).json()).includes('plan'));
});

test('a user added by hand gets the chosen variant, and SDK shows the ID to add', async () => {
  const visit = async () => {
    const e = sdk();
    e.setup({ url: pub, ids: { client_id: ' me ' }, params: { geo: 'US' } }); // does not match the conditions
    return [await e.id(), await e.init(uid(1))];
  };
  const put = async (user, variant) => (await api('POST', `/api/tests/${uid(1)}/testers`, { user, variant })).status;
  assert.deepEqual(await visit(), ['me', null]);
  for (const [i, name] of [[0, 'A'], [1, 'B'], [0, 'A'], [null, null]]) {
    assert.equal(await put('me', i), 200);
    assert.deepEqual(await visit(), ['me', name]);
  }
  for (const bad of [2, -1, 0.5, '0', undefined]) assert.equal(await put('me', bad), 422);
  assert.equal(await put(' ', 0), 422);
  assert.equal(await sdk().id(), null);
});

test('a stopped experiment can be deleted, and the export goes on from the same number', async () => {
  const read = async after => (await fetch(`${adm}/export?after=${after}`, { headers: { authorization: 'Bearer ' + TOKEN } })).json();
  const { last } = await read(0);
  assert.equal((await api('DELETE', '/api/tests/' + uid(1))).status, 422, 'still running');
  await api('POST', `/api/tests/${uid(1)}/stop`, {});
  assert.equal((await api('DELETE', '/api/tests/' + uid(1))).status, 200);
  assert.deepEqual(await read(0), { rows: [], last });
  assert.equal((await api('GET', '/api/tests/' + uid(1))).status, 422);
  assert.equal((await api('DELETE', '/api/tests/' + uid(1))).status, 422);
});

test('SDK: when the splitter is down, init gives null and does not throw', async () => {
  const e = sdk();
  assert.equal(await e.init(uid(1)), null);
  e.setup({ url: 'http://localhost:1', ids: { client_id: 'u' } });
  assert.equal(await e.init(uid(1)), null);
});

test('sync copies only new rows', { skip: !process.env.TEST_DATABASE_URL && 'set TEST_DATABASE_URL to an empty Postgres' }, async () => {
  const { sync } = await import('../src/sync.js');
  const { default: pg } = await import('pg');
  const o = { url: adm, token: TOKEN, databaseUrl: process.env.TEST_DATABASE_URL, table: 'splitter_test' };
  const db = new pg.Client(o.databaseUrl);
  await db.connect();
  await db.query('drop table if exists splitter_test');
  const before = store.export(0, 10000).rows.length;
  try {
    await api('POST', '/api/tests', { uid: uid(2), name: 'Two', layer: (await (await api('POST', '/api/layers', { name: 'home' })).json()).id, share: 100, shares: {}, variants: AB, conds: [], start: true });
    for (let i = 0; i < 25000; i++) store.init(uid(2), 'user ' + i, 'client_id', true);
    assert.equal(await sync(o), before + 25000);
    assert.equal(await sync(o), 0);
    store.init(uid(2), "o'neil \"x\", {юзер}", 'client_id', true);
    assert.equal(await sync(o), 1);
    const { rows: [r] } = await db.query('select count(*)::int as n, count(distinct user_id)::int as users, max(created_at) > now() - interval \'1 minute\' as fresh, bool_or(user_id = $1) as odd from splitter_test', ["o'neil \"x\", {юзер}"]);
    assert.deepEqual(r, { n: before + 25001, users: before + 25001, fresh: true, odd: true });
    // Deleting an experiment does not stop sync, and the copied rows stay
    store.stopTest(uid(2));
    await store.deleteTest(uid(2));
    assert.equal(await sync(o), 0);
    await api('POST', '/api/tests', { uid: uid(3), name: 'Three', layer: 0, share: 100, shares: {}, variants: AB, conds: [], start: true });
    store.init(uid(3), 'next', 'client_id', true);
    assert.equal(await sync(o), 1);
    assert.equal((await db.query('select count(*)::int as n from splitter_test')).rows[0].n, before + 25002);
    await db.query("insert into splitter_test values (999999, 'x', 'x', 'A', 'x', 'x', now())");
    await assert.rejects(sync(o), /volume deleted/);
    await assert.rejects(sync({ ...o, token: 'wrong' }), /401/);
  } finally {
    await db.query('drop table if exists splitter_test');
    await db.end();
  }
});
