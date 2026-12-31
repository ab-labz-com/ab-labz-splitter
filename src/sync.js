// Copies new rows from the splitter to your Postgres. Run it on a schedule.
// The database password is given to this command only, the splitter itself never sees it.
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const COLUMNS = ['id', 'experiment_id', 'experiment_name', 'variant', 'user_id', 'id_type', 'created_at'];

export async function sync({ url, token, databaseUrl, table = 'db_experiments' }) {
  if (!/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/.test(table)) throw new Error('TABLE must look like db_experiments or schema.db_experiments');
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    // Without this check a user who may only insert would need the right to create tables
    if (!(await db.query('select to_regclass($1) as t', [table])).rows[0].t) {
      await db.query(`create table if not exists ${table} (
        id bigint primary key,
        experiment_id text not null,
        experiment_name text not null,
        variant text not null,
        user_id text not null,
        id_type text not null,
        created_at timestamptz not null
      )`);
    }
    let after = Number((await db.query(`select coalesce(max(id), 0) as id from ${table}`)).rows[0].id), added = 0;
    for (;;) {
      const res = await fetch(`${url.replace(/\/+$/, '')}/export?after=${after}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error(`The splitter answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const { rows, last } = await res.json();
      // Happens when the splitter lost its data and started from 1 again. New rows would be skipped silently
      if (last < after) throw new Error(`${table} has rows up to id ${after}, but the splitter only has ${last}. Was its volume deleted? Sync into a new table by setting TABLE.`);
      if (!rows.length) return added;
      const columns = COLUMNS.map(c => rows.map(r => r[c]));
      const { rowCount } = await db.query(
        `insert into ${table} (${COLUMNS.join(', ')})
         select * from unnest($1::bigint[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::timestamptz[])
         on conflict (id) do nothing`, columns);
      added += rowCount;
      after = rows.at(-1).id;
    }
  } finally {
    await db.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { SPLITTER_URL: url, EXPORT_TOKEN: token, DATABASE_URL: databaseUrl, TABLE: table } = process.env;
  if (!url || !token || !databaseUrl) {
    console.error('Set SPLITTER_URL, EXPORT_TOKEN and DATABASE_URL.');
    process.exit(1);
  }
  sync({ url, token, databaseUrl, table: table || undefined }).then(
    n => console.log(`Rows added: ${n}`),
    e => { console.error(`Sync failed: ${e.message || e.code || e}`); process.exit(1); });
}
