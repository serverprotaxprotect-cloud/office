// Task cancellation with approval.
// Employees cannot cancel (or delete) a task themselves. They ask for it with a reason; the task
// keeps showing in their list as "Cancellation awaiting approval" until the owner, a manager or HR
// approves (task becomes Cancelled and leaves the employee's open list) or rejects it (task stays).
// Every request and decision is kept, with reasons, in task_cancel_requests.
//
// Purely additive: one new table, nothing existing is changed.
const db = require('../db');

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS task_cancel_requests (
    id BIGSERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL DEFAULT current_organization_id(),
    task_id VARCHAR(60) NOT NULL,
    requested_by_id VARCHAR(60) NOT NULL,
    requested_by_name VARCHAR(255),
    reason TEXT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    task_status_before VARCHAR(60),
    decided_by_id VARCHAR(60),
    decided_by_name VARCHAR(255),
    decision_remark TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_at TIMESTAMPTZ
  )`,
  `CREATE INDEX IF NOT EXISTS task_cancel_requests_task ON task_cancel_requests (organization_id, task_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS task_cancel_requests_one_pending ON task_cancel_requests (organization_id, task_id) WHERE status = 'pending'`,
  `ALTER TABLE task_cancel_requests ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE task_cancel_requests FORCE ROW LEVEL SECURITY`,
  `DROP POLICY IF EXISTS task_cancel_requests_tenant ON task_cancel_requests`,
  `CREATE POLICY task_cancel_requests_tenant ON task_cancel_requests
    USING (current_setting('app.bypass_rls', true) = 'on' OR organization_id = current_organization_id())
    WITH CHECK (current_setting('app.bypass_rls', true) = 'on' OR organization_id = current_organization_id())`,
];

let ready = null;
function ensureTables() {
  if (!ready) {
    ready = (async () => {
      const exists = await db.runWithTenant({ bypassTenant: true }, () => db.query(
        `SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_name = 'task_cancel_requests'`
      ));
      if (exists.rows[0].n === 1) return;
      for (const sql of STATEMENTS) {
        await db.runWithTenant({ bypassTenant: true }, () => db.query(sql));
      }
    })().catch((err) => { ready = null; throw err; });
  }
  return ready;
}

// Who may approve: any admin login (owner, office manager, HR), Claude, and employees whose
// designation names them Director, Manager or HR.
async function canApprove(user) {
  if (!user) return false;
  if (user.is_claude || user.is_admin || user.user_type === 'admin') return true;
  if (!user.emp_id) return false;
  const r = await db.query(
    `SELECT 1 FROM emplist WHERE emp_id=$1 AND status='Active'
        AND designation ~* '(^|[^a-z])(director|manager|hr)([^a-z]|$)'`,
    [user.emp_id]
  );
  return r.rows.length > 0;
}

module.exports = { ensureTables, canApprove, STATEMENTS };
