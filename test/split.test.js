// Simulation: does the splitter keep its promises on many users
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';

const DAY = 864e5;
let clock = Date.UTC(2026, 0, 1, 12);
let seq = 0;
const newUid = () => 'ab-' + String(++seq).padStart(5, '0') + '-aaaaaaaa-aaa';
const newStore = () => new Store(':memory:', () => clock);

function start(store, { name = 'Test ' + (seq + 1), layer = 0, share = 100, shares = {}, weights = [50, 50], conds = [] } = {}) {
  const uid = newUid();
  store.saveTest({ uid, name, layer, share, shares, conds, variants: weights.map((w, i) => ({ name: 'ABCDEFGH'[i], w })) }, true);
  return store.test(uid);
}
const enter = (store, t, user, match = true) => store.init(t.uid, user, 'id', match);

// |observed - expected| within 4.5 standard errors: a false alarm once in about 150,000 checks. Seeds are fixed anyway
function near(n, total, share, what) {
  const se = Math.sqrt(total * share * (1 - share));
  assert.ok(Math.abs(n - total * share) <= 4.5 * se, `${what}: ${n} of ${total}, expected ${total * share}`);
}
const tally = list => list.reduce((m, v) => ({ ...m, [v]: (m[v] ?? 0) + 1 }), {});

test('variants get their shares', () => {
  const store = newStore();
  for (const weights of [[50, 50], [40, 30, 30], [90, 10], [33.33, 33.33, 33.34], [1, 99]]) {
    const layer = store.addLayer('w ' + weights).id;
    const t = start(store, { layer, weights });
    for (let i = 0; i < 40000; i++) enter(store, t, 'user-' + i);
    const { counts } = store.test(t.uid);
    assert.equal(counts.reduce((a, b) => a + b), 40000);
    counts.forEach((n, i) => near(n, 40000, weights[i] / 100, `${weights} variant ${i}`));
  }
});

test('a layer shares users out by traffic share, and its tests never share a user', () => {
  const store = newStore();
  for (const layer of [0, store.addLayer('checkout').id]) {
    const a = start(store, { layer, share: 60 });
    const b = start(store, { layer, share: 30, shares: { [a.id]: 60 } });
    let inA = 0, inB = 0;
    for (let i = 0; i < 40000; i++) {
      const [x, y] = i % 2 ? [enter(store, a, 'u' + i), enter(store, b, 'u' + i)] : [enter(store, b, 'u' + i), enter(store, a, 'u' + i)].reverse();
      assert.ok(!(x && y));
      inA += !!x; inB += !!y;
    }
    near(inA, 40000, 0.6, 'test A');
    near(inB, 40000, 0.3, 'test B');
  }
});

test('100% for two days, then 50/50 with a second test', () => {
  const store = newStore(), log = new Map();
  const visit = (t, from, to) => { for (let i = from; i < to; i++) { const v = enter(store, t, 'u' + i); if (v) log.set(t.uid + i, v); } };
  const a = start(store);
  visit(a, 0, 10000); clock += DAY;
  visit(a, 10000, 20000); clock += DAY;
  assert.equal(store.test(a.uid).users, 20000);
  const b = start(store, { share: 50, shares: { [a.id]: 50 } });
  // Everyone comes back, together with 20,000 new users
  for (let i = 0; i < 40000; i++) {
    const x = enter(store, a, 'u' + i), y = enter(store, b, 'u' + i);
    assert.ok(!(x && y));
    if (i < 20000) { assert.equal(x, log.get(a.uid + i)); assert.equal(y, null); }
  }
  const [ra, rb] = [store.test(a.uid), store.test(b.uid)];
  near(ra.users - 20000, 20000, 0.5, 'new users in A');
  near(rb.users, 20000, 0.5, 'new users in B');
  for (const r of [ra, rb]) near(r.counts[0], r.users, 0.5, 'variant A');
  assert.deepEqual(ra.days.map(d => d.n), [10000, 10000, ra.users - 20000]);

  // At 0% nobody new gets in, those inside stay
  store.saveSplit(0, { [a.id]: 0, [b.id]: 100 });
  for (let i = 0; i < 45000; i++) {
    const x = enter(store, a, 'u' + i);
    if (i < 20000) assert.equal(x, log.get(a.uid + i));
    if (i >= 40000) assert.equal(x, null);
  }
  assert.equal(store.test(a.uid).users, ra.users);

  // After the stop its users are free for the other test
  store.stopTest(a.uid);
  assert.equal(enter(store, a, 'u1'), null);
  assert.ok(enter(store, b, 'u1'));
});

test('tests of different layers overlap independently', () => {
  const store = newStore();
  const a = start(store, { layer: 0 }), b = start(store, { layer: store.addLayer('home').id });
  const pairs = tally(Array.from({ length: 40000 }, (_, i) => enter(store, a, 'u' + i) + enter(store, b, 'u' + i)));
  for (const p of ['AA', 'AB', 'BA', 'BB']) near(pairs[p], 40000, 0.25, p);
});

test('the share of traffic does not skew variants, and one test does not carry over into the next', () => {
  const store = newStore();
  const a = start(store, { share: 20 }), first = new Map();
  for (let i = 0; i < 60000; i++) { const v = enter(store, a, 'u' + i); if (v) first.set(i, v); }
  const r = store.test(a.uid);
  near(r.counts[0], r.users, 0.5, 'variant A at 20% traffic');
  store.stopTest(a.uid);
  const b = start(store, { share: 20 });
  const pairs = tally([...first].map(([i, v]) => v + enter(store, b, 'u' + i)));
  for (const p of ['AA', 'AB', 'BA', 'BB']) near(pairs[p], first.size, 0.25, p);
});

test('only the first entry is written', () => {
  const store = newStore(), t = start(store);
  const v = enter(store, t, 'one');
  for (let i = 0; i < 5; i++) assert.equal(enter(store, t, 'one'), v);
  assert.equal(store.export(0, 10).rows.length, 1);
  assert.equal(store.test(t.uid).users, 1);
});

test('conditions keep people out, but never throw out those already in', () => {
  const store = newStore(), t = start(store);
  assert.equal(enter(store, t, 'one', false), null);
  const v = enter(store, t, 'one', true);
  assert.ok(v);
  assert.equal(enter(store, t, 'one', false), v);
});

test('users added by hand come before every rule and stay out of the data', () => {
  const store = newStore(), a = start(store), b = start(store, { share: 0.01, shares: { [a.id]: 0 } });
  store.setTester(b.uid, 'me', 1);
  assert.equal(enter(store, b, 'me', false), 'B', 'conditions and traffic do not matter');
  assert.equal(enter(store, a, 'me'), null, 'still one test per layer');
  store.setTester(b.uid, 'me', 0);
  assert.equal(enter(store, b, 'me'), 'A');
  assert.equal(store.export(0, 10).rows.length, 0);
  assert.equal(store.test(b.uid).users, 0);
  assert.deepEqual({ ...store.test(b.uid).testers[0] }, { user: 'me', variant: 0, written: null });

  // Someone already in a test: the row stays, and the old variant comes back after removal
  store.saveSplit(0, { [a.id]: 100, [b.id]: 0 });
  const v = enter(store, a, 'one'), other = v === 'A' ? 1 : 0;
  store.setTester(a.uid, 'one', other);
  assert.equal(enter(store, a, 'one'), 'AB'[other]);
  assert.equal(store.test(a.uid).testers[0].written, 1 - other);
  store.setTester(b.uid, 'one', 0);
  store.setTester(a.uid, 'one', null);
  assert.deepEqual([enter(store, a, 'one'), enter(store, b, 'one')], [null, 'A'], 'moved to another test of the layer');
  store.setTester(b.uid, 'one', null);
  assert.equal(enter(store, a, 'one'), v);
  assert.equal(store.export(0, 10).rows.length, 1);

  store.setTester(a.uid, 'me', 0);
  store.stopTest(a.uid);
  assert.equal(enter(store, a, 'me'), null);
  assert.throws(() => store.setTester(a.uid, 'me', 1), /not running/);
});

test('a deleted experiment leaves nothing behind and does not touch the others', async () => {
  const store = newStore(), a = start(store), b = start(store, { layer: store.addLayer('home').id });
  for (let i = 0; i < 6000; i++) { enter(store, b, 'u' + i); enter(store, a, 'u' + i); }
  const kept = store.test(b.uid), v = enter(store, b, 'u1');
  store.setTester(a.uid, 'me', 0);
  await assert.rejects(store.deleteTest(a.uid), /Stop the experiment/);
  store.stopTest(a.uid);
  await store.deleteTest(a.uid);
  for (const table of ['assignments', 'counts', 'testers']) assert.equal(store.db.prepare(`select count(*) as n from ${table} where test_id = ?`).get(a.id).n, 0, table);
  assert.deepEqual(store.listTests({}).rows.map(t => t.uid), [b.uid]);
  assert.deepEqual([store.test(b.uid), enter(store, b, 'u1')], [kept, v]);

  // The newest row was deleted, but its number is not given again
  assert.equal(store.export(0, 1).last, 12000);
  const c = start(store, { name: a.name });
  enter(store, c, 'u1');
  assert.deepEqual(store.export(12000, 10).rows.map(r => [r.id, r.experiment_id]), [[12001, c.uid]]);

  const draft = newUid();
  store.saveTest({ uid: draft, name: 'Draft', layer: 0, variants: [], conds: [] }, false);
  await store.deleteTest(draft);
  assert.throws(() => store.test(draft), /no such/);
});

test('the admin rules hold on the server too', () => {
  const store = newStore(), a = start(store, { share: 70 });
  assert.throws(() => start(store, { share: 50, shares: { [a.id]: 70 } }), /more than 100/);
  assert.throws(() => start(store, { share: 20 }), /have changed/); // the admin did not know about test A
  assert.throws(() => start(store, { share: 20, shares: { [a.id]: 70 }, weights: [50, 40] }), /add up to 100/);
  assert.throws(() => start(store, { share: 20, shares: { [a.id]: 70 }, name: a.name.toUpperCase() }), /already an experiment/);
  assert.throws(() => store.saveTest({ ...a, variants: [] }, false), /already started/);
  assert.throws(() => store.saveSplit(0, { [a.id]: NaN }), /from 0 to 100/);
  assert.equal(store.test(a.uid).share, 70);

  const layer = store.addLayer('Home').id, b = start(store, { layer });
  assert.throws(() => store.addLayer('hOME'), /already a layer/);
  assert.throws(() => store.deleteLayer(layer), /Stop the running/);
  assert.throws(() => store.deleteLayer(0), /cannot be deleted/);
  store.saveTest({ uid: newUid(), name: 'Draft', layer, variants: [], conds: [] }, false);
  store.stopTest(b.uid);
  store.deleteLayer(layer);
  assert.deepEqual(store.listTests({}).rows.map(t => t.layerName), ['No layer', 'No layer', 'Home (deleted)']);
});
