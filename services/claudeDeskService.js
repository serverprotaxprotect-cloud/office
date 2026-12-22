// Claude Desk: Claude (the AI assistant) watches attendance and tasks like a person would.
// When something needs a word with an employee (late arrival, tasks not updated, unclear
// remarks ...) Claude writes a short, polite check-in. The employee sees it as a popup on the
// office pages and must write a reason. Claude reads the reason at its next run and notes
// whether it is genuine. Claude's daily reports, the check-ins and the instructions that the
// owner / manager write for Claude are shown on the "Claude Report" tab.
//
// Purely additive: three new tables, nothing existing is changed.
const db = require('../db');

const tenantPolicy = (table, name) => [
  `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`,
  `DROP POLICY IF EXISTS ${name} ON ${table}`,
  `CREATE POLICY ${name} ON ${table}
    USING (current_setting('app.bypass_rls', true) = 'on' OR organization_id = current_organization_id())
    WITH CHECK (current_setting('app.bypass_rls', true) = 'on' OR organization_id = current_organization_id())`,
];

const POINTS_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS claude_task_points (
    id BIGSERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL DEFAULT current_organization_id(),
    task_id VARCHAR(60) NOT NULL,
    points INTEGER NOT NULL,
    set_by_id VARCHAR(60),
    set_by_name VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (organization_id, task_id)
  )`,
  ...tenantPolicy('claude_task_points', 'claude_task_points_tenant'),
  // Additive: why the points were changed, and whether the task was found to be a duplicate
  // (duplicate work earns no points and its updates do not count either).
  `ALTER TABLE claude_task_points ADD COLUMN IF NOT EXISTS reason TEXT`,
  `ALTER TABLE claude_task_points ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'manual'`,
];

// Announcements Claude schedules for everyone (e.g. Employee of the Week at Saturday 3 PM).
const ANNOUNCE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS claude_announcements (
    id BIGSERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL DEFAULT current_organization_id(),
    kind VARCHAR(30) NOT NULL DEFAULT 'eotw',
    title VARCHAR(200) NOT NULL,
    payload JSONB,
    show_from TIMESTAMPTZ NOT NULL,
    show_until TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  ...tenantPolicy('claude_announcements', 'claude_announcements_tenant'),
];

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS claude_checkins (
    id BIGSERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL DEFAULT current_organization_id(),
    emp_id VARCHAR(50) NOT NULL,
    employee_name VARCHAR(255),
    checkin_date DATE NOT NULL,
    kind VARCHAR(40) NOT NULL DEFAULT 'other',
    title VARCHAR(200) NOT NULL,
    message TEXT NOT NULL,
    reason TEXT,
    reason_at TIMESTAMPTZ,
    verdict VARCHAR(30) NOT NULL DEFAULT 'pending',
    claude_note TEXT,
    reviewed_at TIMESTAMPTZ,
    status VARCHAR(20) NOT NULL DEFAULT 'open',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_claude_checkins_emp ON claude_checkins (organization_id, emp_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_claude_checkins_date ON claude_checkins (organization_id, checkin_date DESC)`,
  ...tenantPolicy('claude_checkins', 'claude_checkins_tenant_policy'),

  `CREATE TABLE IF NOT EXISTS claude_reports (
    id BIGSERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL DEFAULT current_organization_id(),
    report_date DATE NOT NULL,
    title VARCHAR(200) NOT NULL,
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_claude_reports_date ON claude_reports (organization_id, report_date DESC)`,
  ...tenantPolicy('claude_reports', 'claude_reports_tenant_policy'),

  `CREATE TABLE IF NOT EXISTS claude_instructions (
    id BIGSERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL DEFAULT current_organization_id(),
    author_id VARCHAR(80),
    author_name VARCHAR(255),
    message TEXT NOT NULL,
    claude_reply TEXT,
    replied_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  ...tenantPolicy('claude_instructions', 'claude_instructions_tenant_policy'),

  `CREATE TABLE IF NOT EXISTS claude_desk_settings (
    organization_id INTEGER PRIMARY KEY DEFAULT current_organization_id(),
    report_viewers TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  ...tenantPolicy('claude_desk_settings', 'claude_desk_settings_tenant_policy'),
];

let ready = null;

// Creates the tables the first time they are needed (scripts/claude_desk_migrate.js does the same).
function ensureTables() {
  if (!ready) {
    ready = (async () => {
      const exists = await db.runWithTenant({ bypassTenant: true }, () => db.query(
        `SELECT COUNT(*)::int AS n FROM information_schema.tables
          WHERE table_name IN ('claude_checkins','claude_reports','claude_instructions','claude_desk_settings')`
      ));
      if (exists.rows[0].n !== 4) {
        for (const sql of STATEMENTS) {
          await db.runWithTenant({ bypassTenant: true }, () => db.query(sql));
        }
      }
      // Additive: extra data for a check-in (quick-reply chips, the Daily Wrap task list, praise).
      await db.runWithTenant({ bypassTenant: true }, () => db.query(`ALTER TABLE claude_checkins ADD COLUMN IF NOT EXISTS payload JSONB`));
      // Additive: points the owner / manager set by hand for a task (effort-based contest points).
      for (const sql of POINTS_STATEMENTS) {
        await db.runWithTenant({ bypassTenant: true }, () => db.query(sql));
      }
      for (const sql of ANNOUNCE_STATEMENTS) {
        await db.runWithTenant({ bypassTenant: true }, () => db.query(sql));
      }
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

const KINDS = ['late_arrival', 'absent', 'task_update', 'no_task', 'remark', 'overdue', 'praise', 'wrap', 'points', 'question', 'training', 'other'];
const VERDICTS = ['pending', 'genuine', 'not_genuine', 'follow_up'];
const STATUSES = ['open', 'answered', 'reviewed', 'closed'];

function clean(value, max) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  return max ? text.slice(0, max) : text;
}

// Owner / admins always see the report; employees only when listed in report_viewers.
async function canViewReport(user) {
  if (!user) return false;
  if (user.is_admin || user.user_type === 'admin') return true;
  await ensureTables();
  const r = await db.query(
    `SELECT report_viewers FROM claude_desk_settings WHERE organization_id=$1`,
    [user.organization_id]
  );
  const list = clean(r.rows[0]?.report_viewers).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  return list.includes(String(user.emp_id || '').toUpperCase());
}

module.exports = { STATEMENTS, ensureTables, canViewReport, KINDS, VERDICTS, STATUSES, clean };
