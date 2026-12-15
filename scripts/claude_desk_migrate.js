require('dotenv').config();
if (process.env.OWNER_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.OWNER_DATABASE_URL;
}
const db = require('../db');
const { STATEMENTS } = require('../services/claudeDeskService');

// Purely additive: four new tables for Claude Desk. Nothing existing is altered or deleted.
// The app also creates them on first use, so running this is only needed if that fails.
async function run() {
  const apply = process.argv.includes('--apply');
  if (!apply) {
    console.log('Dry run. Use --apply to run the Claude Desk migration.');
    STATEMENTS.forEach((s, i) => console.log(`${i + 1}. ${s.split('\n')[0]}`));
    await db.rawPool.end();
    return;
  }
  const conn = await db.rawPool.connect();
  try {
    await conn.query('BEGIN');
    for (const s of STATEMENTS) await conn.query(s);
    await conn.query('COMMIT');
    console.log('Claude Desk migration applied.');
  } catch (err) {
    await conn.query('ROLLBACK');
    console.error(err);
    process.exitCode = 1;
  } finally {
    conn.release();
    await db.rawPool.end();
  }
}

run();
