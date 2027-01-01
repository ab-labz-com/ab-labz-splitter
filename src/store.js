import * as sqlite from 'node:sqlite';
import { pickTest, pickVariant } from './split.js';

const Database = sqlite.Database ?? sqlite.DatabaseSync; // the old name is the only one in Node 24

const SCHEMA = `
create table if not exists layers (
  id integer primary key autoincrement,
  name text not null
) strict;
insert or ignore into layers (id, name) values (0, 'No layer');
create table if not exists tests (
  id integer primary key autoincrement,
  uid text not null unique,
  name text not null,
  layer_id integer not null references layers (id),
  old_layer text,
  status text not null check (status in ('draft', 'running', 'finished')),
  share real not null,
  variants text not null,
  conds text not null,
  started_at integer,
  ended_at integer
) strict;
-- Who is in which group. One row per user and experiment: the first entry only
create table if not exists assignments (
  id integer primary key autoincrement,
  test_id integer not null references tests (id),
  user_id text not null,
  id_type text not null,
  variant integer not null,
  created_at integer not null,
  unique (test_id, user_id)
) strict;
-- Ready totals, so that the admin never counts the table above
create table if not exists counts (
  test_id integer not null,
  day text not null,
  variant integer not null,
  n integer not null,
  primary key (test_id, day, variant)
) strict, without rowid;
-- Users put into a variant by hand. They are never written to assignments or counts
create table if not exists testers (
  id integer primary key autoincrement,
  test_id integer not null references tests (id),
  user_id text not null,
  variant integer not null,
  unique (test_id, user_id)
) strict;
create table if not exists params (name text primary key) strict, without rowid;
`;

const MAX_PARAMS = 100;
const DAY = 864e5;
const UID = /^ab-[a-z0-9]{5}-[a-z0-9]{8}-[a-z0-9]{3}$/;
const OPS = ['=', '!=', 'in'];

export class UserError extends Error {}
const check = (ok, message) => { if (!ok) throw new UserError(message); };

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const text = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const share = v => (typeof v === 'number' && v >= 0 && v <= 100 ? v : 0);
const sum = list => list.reduce((a, n) => a + n, 0);
// Local calendar day, so that the TZ variable of the container decides when a day starts
const dayOf = ms => {
  const d = new Date(ms), two = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

export class Store {
  constructor(file, now = Date.now) {
    this.now = now;
    this.db = new Database(file);
    this.db.exec('pragma journal_mode = wal; pragma synchronous = normal; pragma foreign_keys = on;');
    this.db.exec(SCHEMA);
    this.sql = Object.fromEntries(Object.entries({
      assigned: 'select variant from assignments where test_id = ? and user_id = ?',
      assign: 'insert into assignments (test_id, user_id, id_type, variant, created_at) values (?, ?, ?, ?, ?)',
      count: 'insert into counts values (?, ?, ?, 1) on conflict do update set n = n + 1',
      page: `select a.id, t.uid, t.name, t.variants, a.variant, a.user_id, a.id_type, a.created_at
             from assignments a join tests t on t.id = a.test_id where a.id > ? order by a.id limit ?`,
      // The biggest id ever given, also when its row is deleted. Ids are never given twice
      last: "select coalesce(max(seq), 0) as id from sqlite_sequence where name = 'assignments'",
    }).map(([k, q]) => [k, this.db.prepare(q)]));
    this.loadRunning();
    this.params = new Set(this.db.prepare('select name from params').all().map(p => p.name));
  }

  close() { this.db.close(); }

  tx(fn) {
    this.db.exec('begin immediate');
    try {
      const out = fn();
      this.db.exec('commit');
      return out;
    } catch (e) {
      this.db.exec('rollback');
      throw e;
    }
  }

  // Every admin change goes through here, so the running experiments in memory are never stale
  change(fn) {
    const out = this.tx(fn);
    this.loadRunning();
    return out;
  }

  loadRunning() {
    this.running = new Map();
    this.byLayer = new Map();
    for (const t of this.tests("where status = 'running' order by started_at, id")) {
      t.testers = new Map(this.testers(t.id).map(u => [u.user, u.variant]));
      this.running.set(t.uid, t);
      this.byLayer.set(t.layer, [...(this.byLayer.get(t.layer) ?? []), t]);
    }
  }

  tests(where = '', ...args) {
    return this.db.prepare(`select * from tests ${where}`).all(...args).map(r => ({
      id: r.id, uid: r.uid, name: r.name, layer: r.layer_id, oldLayer: r.old_layer, status: r.status, share: r.share,
      variants: JSON.parse(r.variants), conds: JSON.parse(r.conds), startedAt: r.started_at, endedAt: r.ended_at,
    }));
  }

  // written: the user had entered the experiment before being added by hand, and that row stays in the data
  testers(testId) {
    return this.db.prepare(`select t.user_id as user, t.variant, a.variant as written from testers t
      left join assignments a on a.test_id = t.test_id and a.user_id = t.user_id where t.test_id = ? order by t.id`).all(testId);
  }

  // ---- For the SDK

  // Conditions of the running experiments. They are checked in the SDK, so parameter values never get here
  conditions() {
    return Object.fromEntries([...this.running.values()].map(t => [t.uid, t.conds]));
  }

  addParams(names) {
    for (const name of names) {
      if (this.params.size >= MAX_PARAMS) return;
      if (this.params.has(name) || !/^[\w.-]{1,64}$/.test(name)) continue;
      this.db.prepare('insert into params values (?)').run(name);
      this.params.add(name);
    }
  }

  // The variant's name, or null when the user is not in the experiment
  init(uid, userId, idType, match) {
    const test = this.running.get(uid);
    if (!test) return null;
    const layer = this.byLayer.get(test.layer);
    // A variant set by hand comes before every other rule, and nothing is written
    if (test.testers.has(userId)) return test.variants[test.testers.get(userId)].name;
    if (layer.some(t => t.testers.has(userId))) return null;
    const old = this.sql.assigned.get(test.id, userId);
    if (old) return test.variants[old.variant].name;
    if (!match) return null;
    if (layer.some(t => t !== test && this.sql.assigned.get(t.id, userId))) return null;
    if (pickTest(layer, test.layer, userId) !== test) return null;
    const variant = pickVariant(test, userId), now = this.now();
    this.tx(() => {
      this.sql.assign.run(test.id, userId, idType, variant, now);
      this.sql.count.run(test.id, dayOf(now), variant);
    });
    return test.variants[variant].name;
  }

  // ---- For sync

  export(after, limit) {
    const rows = this.sql.page.all(after, limit).map(r => ({
      id: r.id, experiment_id: r.uid, experiment_name: r.name, variant: JSON.parse(r.variants)[r.variant].name,
      user_id: r.user_id, id_type: r.id_type, created_at: new Date(r.created_at).toISOString(),
    }));
    return { rows, last: this.sql.last.get().id };
  }

  // ---- For the admin

  layers() {
    const drafts = this.db.prepare("select count(*) as n from tests where layer_id = ? and status = 'draft'");
    return this.db.prepare('select id, name from layers order by id').all().map(l => ({
      ...l,
      drafts: drafts.get(l.id).n,
      running: (this.byLayer.get(l.id) ?? []).map(t => ({ id: t.id, name: t.name, share: t.share })),
    }));
  }

  addLayer(raw) {
    const name = text(raw, 100);
    check(name, 'Give the layer a name.');
    check(!this.layers().some(l => same(l.name, name)), 'There is already a layer with this name.');
    return { id: Number(this.db.prepare('insert into layers (name) values (?)').run(name).lastInsertRowid) };
  }

  deleteLayer(id) {
    this.change(() => {
      const layer = this.layer(id);
      check(id !== 0, '"No layer" cannot be deleted.');
      check(!this.byLayer.has(id), 'Stop the running experiments of this layer first.');
      this.db.prepare("update tests set old_layer = ? where layer_id = ? and status = 'finished'").run(layer.name, id);
      this.db.prepare('update tests set layer_id = 0 where layer_id = ?').run(id);
      this.db.prepare('delete from layers where id = ?').run(id);
    });
  }

  layer(id) {
    const layer = Number.isInteger(id) && this.db.prepare('select id, name from layers where id = ?').get(id);
    check(layer, 'This layer no longer exists. Reload the page.');
    return layer;
  }

  // shares: { experiment id: percent } for every running experiment of the layer; extra: share of an experiment that is about to start
  setShares(layerId, shares, extra = 0) {
    const live = this.byLayer.get(layerId) ?? [], values = Object.values(shares ?? {});
    check(values.length === live.length && live.every(t => Object.hasOwn(shares, t.id)), 'The running experiments of this layer have changed. Reload the page.');
    check([...values, extra].every(n => typeof n === 'number' && n >= 0 && n <= 100), 'Each share must be a number from 0 to 100.');
    check(sum(values) + extra <= 100.001, 'The shares add up to more than 100%.');
    for (const t of live) this.db.prepare('update tests set share = ? where id = ?').run(shares[t.id], t.id);
  }

  saveSplit(layerId, shares) {
    this.change(() => {
      this.layer(layerId);
      this.setShares(layerId, shares);
    });
  }

  // Creates an experiment or updates a draft. With start it also starts it and saves the split of the layer
  saveTest(input, start) {
    const uid = String(input?.uid), name = text(input?.name), layer = input?.layer;
    const list = v => (Array.isArray(v) ? v.slice(0, 100) : []);
    const variants = list(input?.variants).map(v => ({ name: text(v?.name), w: share(v?.w) }));
    const conds = list(input?.conds).map(c => ({ p: text(c?.p), op: OPS.includes(c?.op) ? c.op : '=', v: text(c?.v, 2000) }));
    this.change(() => {
      check(UID.test(uid), 'The experiment ID is not valid.');
      check(name, 'Give the experiment a name.');
      this.layer(layer);
      const all = this.tests(), old = all.find(t => t.uid === uid);
      check(!old || old.status === 'draft', 'This experiment has already started. Reload the page.');
      check(!all.some(t => t.uid !== uid && same(t.name, name)), 'There is already an experiment with this name.');
      if (start) {
        const names = variants.map(v => v.name);
        check(names.length >= 2, 'An experiment needs at least two variants.');
        check(names.every(Boolean), 'Every variant needs a name.');
        check(new Set(names).size === names.length, 'Variant names must differ.');
        check(variants.every(v => v.w > 0), 'Every variant needs a share above 0%.');
        check(Math.abs(sum(variants.map(v => v.w)) - 100) < 0.01, 'Variant shares must add up to 100%.');
        check(conds.every(c => c.p && c.v), 'Choose a parameter and a value in every condition, or remove it.');
        check(input.share > 0, 'Give this experiment some traffic.');
        this.setShares(layer, input.shares, input.share);
      }
      const values = [name, layer, start ? 'running' : 'draft', share(input.share), JSON.stringify(variants), JSON.stringify(conds), start ? this.now() : null, uid];
      this.db.prepare(old
        ? 'update tests set name = ?, layer_id = ?, status = ?, share = ?, variants = ?, conds = ?, started_at = ? where uid = ?'
        : 'insert into tests (name, layer_id, status, share, variants, conds, started_at, uid) values (?, ?, ?, ?, ?, ?, ?, ?)').run(...values);
    });
  }

  stopTest(uid) {
    this.change(() => {
      check(this.running.has(uid), 'This experiment is not running. Reload the page.');
      this.db.prepare("update tests set status = 'finished', ended_at = ? where uid = ?").run(this.now(), uid);
    });
  }

  // A million rows take seconds, so they go in small parts and init keeps answering in between.
  // If it is interrupted, the experiment is still in the list and can be deleted again
  async deleteTest(uid) {
    const [test] = this.tests('where uid = ?', uid);
    check(test, 'This experiment no longer exists. Reload the page.');
    check(test.status !== 'running', 'Stop the experiment before you delete it.');
    const part = this.db.prepare('delete from assignments where id in (select id from assignments where test_id = ? limit 5000)');
    while (part.run(test.id).changes) await new Promise(next => setImmediate(next));
    this.change(() => {
      for (const table of ['testers', 'counts']) this.db.prepare(`delete from ${table} where test_id = ?`).run(test.id);
      this.db.prepare('delete from tests where id = ?').run(test.id);
    });
  }

  // variant: its index, or null to remove the user
  setTester(uid, rawUser, variant) {
    this.change(() => {
      const test = this.running.get(uid), user = text(rawUser, 201);
      check(test, 'This experiment is not running. Reload the page.');
      check(user && user.length <= 200, 'Enter a user ID, up to 200 characters.');
      if (variant === null) return this.db.prepare('delete from testers where test_id = ? and user_id = ?').run(test.id, user);
      check(Number.isInteger(variant) && test.variants[variant], 'There is no such variant.');
      this.db.prepare('insert into testers (test_id, user_id, variant) values (?, ?, ?) on conflict do update set variant = excluded.variant').run(test.id, user, variant);
    });
  }

  withCounts(tests) {
    const by = new Map(tests.map(t => [t.id, t.variants.map(() => 0)]));
    for (const c of this.db.prepare('select test_id, variant, sum(n) as n from counts group by 1, 2').all()) {
      if (by.has(c.test_id)) by.get(c.test_id)[c.variant] = c.n;
    }
    const names = new Map(this.layers().map(l => [l.id, l.name]));
    return tests.map(t => {
      const counts = by.get(t.id);
      return { ...t, counts, users: sum(counts), layerName: t.oldLayer ? `${t.oldLayer} (deleted)` : names.get(t.layer) };
    });
  }

  listTests({ q = '', status = 'all', layer = 'all', sort = 'status', dir = 1, page = 0, size = 20 }) {
    const needle = q.trim().toLowerCase();
    const found = this.withCounts(this.tests('order by id desc')).filter(t =>
      (!needle || t.name.toLowerCase().includes(needle) || t.uid.includes(needle))
      && (layer === 'all' || (!t.oldLayer && String(t.layer) === layer)));
    const statuses = ['running', 'draft', 'finished'];
    const tabs = { all: found.length };
    for (const s of statuses) tabs[s] = found.filter(t => t.status === s).length;
    // null means "no value" and always goes to the bottom
    const keys = {
      name: t => t.name.toLowerCase(), layer: t => t.layerName, status: t => statuses.indexOf(t.status),
      share: t => (t.status === 'finished' ? null : t.share), variants: t => t.variants.length,
      users: t => (t.status === 'draft' ? null : t.users),
    };
    const key = Object.hasOwn(keys, sort) ? keys[sort] : keys.status;
    const rows = found.filter(t => status === 'all' || t.status === status).sort((x, y) => {
      const a = key(x), b = key(y);
      if (a === null || b === null) return (a === null) - (b === null);
      return (typeof a === 'string' ? a.localeCompare(b) : a - b) * dir;
    });
    const at = Math.min(page, Math.max(0, Math.ceil(rows.length / size) - 1));
    return { rows: rows.slice(at * size, (at + 1) * size), total: rows.length, page: at, size, tabs };
  }

  // One experiment with its users per day for the last 14 days
  test(uid) {
    const [test] = this.withCounts(this.tests('where uid = ?', uid));
    check(test, 'There is no such experiment.');
    if (test.status === 'draft') return { ...test, days: [] };
    const noon = day => Date.parse(`${day}T12:00:00Z`); // whole days in UTC, free of clock changes
    const end = noon(dayOf(test.endedAt ?? this.now())), first = Math.max(noon(dayOf(test.startedAt)), end - 13 * DAY);
    const users = new Map(this.db.prepare('select day, sum(n) as n from counts where test_id = ? group by day').all(test.id).map(d => [d.day, d.n]));
    const days = [];
    for (let t = first; t <= end; t += DAY) {
      const day = new Date(t).toISOString().slice(0, 10);
      days.push({ day, n: users.get(day) ?? 0 });
    }
    return { ...test, days, testers: this.testers(test.id) };
  }
}
