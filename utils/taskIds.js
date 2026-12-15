// Task ids and task timestamps, in one place.
//  - tasks.created_at stores the REAL moment (like every other timestamptz column).
//  - The id's date part is the India (IST) date: TSK<org>-<yyyymmdd>-<seq>.
//  - <seq> continues from the highest id already used for that IST day, so ids
//    don't repeat between 00:00 and 05:30 IST (when the UTC date is still the day before).
const IST_MS = 5.5 * 3600 * 1000;

function orgTaskPrefix(actor = {}) {
  return String(actor.organization_code || 'ORG').replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 8) || 'ORG';
}

function istDateKey(d = new Date()) {
  return new Date(d.getTime() + IST_MS).toISOString().slice(0, 10).replace(/-/g, '');
}

async function nextTaskId(conn, actor) {
  const prefix = orgTaskPrefix(actor);
  const base = `TSK${prefix}-${istDateKey()}-`;
  const r = await conn.query(
    `SELECT MAX(substring(task_id from $2::int)::int) AS n FROM tasks
      WHERE task_id LIKE $1 AND substring(task_id from $2::int) ~ '^[0-9]{1,6}$'`,
    [base + '%', base.length + 1]
  );
  let n = (parseInt(r.rows[0] && r.rows[0].n, 10) || 0) + 1;
  for (let i = 0; i < 50; i++, n++) {
    const id = base + String(n).padStart(3, '0');
    const dup = await conn.query('SELECT 1 FROM tasks WHERE task_id=$1', [id]);
    if (!dup.rows.length) return id;
  }
  return base + Math.random().toString(36).slice(2, 8).toUpperCase();
}

module.exports = { IST_MS, orgTaskPrefix, istDateKey, nextTaskId };
