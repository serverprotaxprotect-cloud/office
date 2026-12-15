// API for Claude, the AI assistant that assigns, monitors and reviews employees' tasks.
// Login: middleware/claudeAuth.js (Bearer CLAUDE_API_TOKEN). Reads are done here; creating
// and updating tasks is handed to the normal task routes (routes/tasks.js), so notifications,
// task history, GST/IT/ROC/PF/TM sync and performance tracking work exactly as for a person.
const express = require('express');
const db = require('../db');
const claudeAuth = require('../middleware/claudeAuth');
const tasksRouter = require('./tasks');

const router = express.Router();
router.use(claudeAuth);

function todayIST() {
  return new Date(Date.now() + 19800000).toISOString().slice(0, 10);
}
function isDate(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
}

const TASK_COLUMNS = `
  t.task_id, t.created_at, t.created_by_id, t.created_by_name,
  t.assigned_to_id, t.assigned_to_name, t.self_assigned,
  t.client_id, t.legal_name, t.business_name,
  t.work_name, t.work_description, t.department, t.grouping_name, t.work_category, t.is_custom_work,
  t.priority, t.status, to_char(t.due_date, 'YYYY-MM-DD') AS due_date,
  to_char(t.next_followup_date, 'YYYY-MM-DD') AS next_followup_date,
  to_char(t.completion_date, 'YYYY-MM-DD') AS completion_date,
  t.internal_remark, t.client_pending_remark, t.completion_remark, t.drive_link,
  t.fees_applicable, t.professional_fees, t.challan_amount, t.other_expense, t.total_amount,
  t.billing_status, t.last_updated_at, t.last_updated_by_id, t.last_updated_by_name`;

// ── GET /api/claude/me ── who Claude is logged in as
router.get('/me', (req, res) => {
  const u = req.user;
  res.json({
    success: true,
    acting_as_admin: u.username,
    role: u.role,
    organization: { id: u.organization_id, code: u.organization_code, name: u.organization_name },
    read_only: u.read_only,
    today_ist: todayIST(),
  });
});

// ── GET /api/claude/employees ── working list only (no PAN, Aadhaar, bank or salary)
// ?status=Active (default) | all
router.get('/employees', async (req, res) => {
  try {
    const all = String(req.query.status || '').toLowerCase() === 'all';
    const r = await db.query(
      `SELECT id, emp_id, name, formal_name, designation, email_id, mobile_no, status,
              date_of_joining
       FROM emplist ${all ? '' : `WHERE status = 'Active'`}
       ORDER BY name`
    );
    res.json({ success: true, employees: r.rows });
  } catch (err) {
    console.error('claude employees:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/claude/clients ── find clients to put on tasks
// ?search=<client id, name, mobile, email, GSTIN or PAN>  limit (default 50, max 200)
router.get('/clients', async (req, res) => {
  try {
    const q = String(req.query.search || '').trim();
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const params = [];
    let where = '';
    if (q) {
      params.push(`%${q}%`);
      where = `WHERE client_id ILIKE $1 OR legal_name ILIKE $1 OR business_name ILIKE $1
                  OR mobile_number ILIKE $1 OR email_id ILIKE $1 OR gst_no ILIKE $1 OR pan_no ILIKE $1`;
    }
    const r = await db.query(
      `SELECT client_id, legal_name, business_name, agent_id, agent_name, mobile_number, email_id,
              status, city, state, gst_no, pan_no
       FROM clients ${where}
       ORDER BY legal_name NULLS LAST LIMIT ${limit}`,
      params
    );
    res.json({ success: true, clients: r.rows });
  } catch (err) {
    console.error('claude clients:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/claude/tasks ── filters, all optional:
// status=open (default) | closed | all | <exact status>
// assigned_to=<emp_id>  created_by=<emp_id>  self_assigned=1|0
// overdue=1 (open and due before today)  due_from / due_to=YYYY-MM-DD
// updated_since=<ISO time> (changed since, for reviews)  created_since=<ISO time>
// search=<text in work, client or remarks>  limit (default 200, max 1000)  offset
router.get('/tasks', async (req, res) => {
  try {
    const q = req.query;
    const params = [];
    const conds = ['t.active_flag = true'];
    const add = (sql, value) => { params.push(value); conds.push(sql.replace('?', `$${params.length}`)); };

    const status = String(q.status || 'open');
    if (status === 'open') conds.push(`t.status NOT IN ('Completed','Cancelled')`);
    else if (status === 'closed') conds.push(`t.status IN ('Completed','Cancelled')`);
    else if (status !== 'all') add('t.status = ?', status);

    if (q.assigned_to) add('t.assigned_to_id = ?', String(q.assigned_to));
    if (q.created_by) add('t.created_by_id = ?', String(q.created_by));
    if (q.self_assigned === '1' || q.self_assigned === 'true') conds.push('t.self_assigned = true');
    if (q.self_assigned === '0' || q.self_assigned === 'false') conds.push('COALESCE(t.self_assigned, false) = false');
    if (q.overdue === '1' || q.overdue === 'true') {
      conds.push(`t.status NOT IN ('Completed','Cancelled')`);
      add('t.due_date < ?::date', todayIST());
    }
    if (isDate(q.due_from)) add('t.due_date >= ?::date', q.due_from);
    if (isDate(q.due_to)) add('t.due_date <= ?::date', q.due_to);
    if (q.updated_since) add('COALESCE(t.last_updated_at, t.created_at) >= ?::timestamptz', String(q.updated_since));
    if (q.created_since) add('t.created_at >= ?::timestamptz', String(q.created_since));
    if (q.search) {
      params.push(`%${String(q.search)}%`);
      const p = `$${params.length}`;
      conds.push(`(t.work_name ILIKE ${p} OR t.legal_name ILIKE ${p} OR t.business_name ILIKE ${p}
                   OR t.work_description ILIKE ${p} OR t.internal_remark ILIKE ${p} OR t.task_id ILIKE ${p})`);
    }

    const limit = Math.min(Math.max(parseInt(q.limit, 10) || 200, 1), 1000);
    const offset = Math.max(parseInt(q.offset, 10) || 0, 0);
    const where = conds.join(' AND ');

    const [rows, count] = await Promise.all([
      db.query(
        `SELECT ${TASK_COLUMNS} FROM tasks t WHERE ${where}
         ORDER BY t.due_date ASC NULLS LAST, t.created_at DESC
         LIMIT ${limit} OFFSET ${offset}`,
        params
      ),
      db.query(`SELECT COUNT(*)::int AS n FROM tasks t WHERE ${where}`, params),
    ]);
    res.json({ success: true, total: count.rows[0].n, limit, offset, tasks: rows.rows });
  } catch (err) {
    console.error('claude tasks:', err.message);
    const bad = /invalid input syntax|date\/time/i.test(err.message);
    res.status(bad ? 400 : 500).json({ success: false, message: bad ? 'Bad filter value' : 'Server error' });
  }
});

// ── GET /api/claude/tasks/summary ── open work per employee (pending, overdue, due today)
router.get('/tasks/summary', async (req, res) => {
  try {
    const today = todayIST();
    const r = await db.query(
      `SELECT t.assigned_to_id, MAX(t.assigned_to_name) AS assigned_to_name,
              COUNT(*)::int AS open_tasks,
              COUNT(*) FILTER (WHERE t.due_date < $1::date)::int AS overdue,
              COUNT(*) FILTER (WHERE t.due_date = $1::date)::int AS due_today,
              COUNT(*) FILTER (WHERE t.status = 'Pending by Client')::int AS pending_by_client,
              COUNT(*) FILTER (WHERE t.self_assigned = true)::int AS self_assigned,
              to_char(MIN(t.due_date), 'YYYY-MM-DD') AS earliest_due
       FROM tasks t
       WHERE t.active_flag = true AND t.status NOT IN ('Completed','Cancelled')
       GROUP BY t.assigned_to_id
       ORDER BY overdue DESC, open_tasks DESC`,
      [today]
    );
    res.json({ success: true, today_ist: today, employees: r.rows });
  } catch (err) {
    console.error('claude summary:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/claude/tasks/:id ── one task with its full history
router.get('/tasks/:id', async (req, res) => {
  try {
    const t = await db.query(`SELECT ${TASK_COLUMNS} FROM tasks t WHERE t.task_id = $1`, [req.params.id]);
    if (!t.rows.length) return res.status(404).json({ success: false, message: 'Task not found' });
    const h = await db.query('SELECT * FROM task_history WHERE task_id = $1 ORDER BY updated_at ASC', [req.params.id]);
    res.json({ success: true, task: t.rows[0], history: h.rows });
  } catch (err) {
    console.error('claude task:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── Create and update go through the normal task routes ──
// POST /api/claude/tasks       same body as POST /api/tasks (assigned_to_id, assigned_to_name,
//                              work_name, due_date, priority, client_id, work_description, ...)
// PUT  /api/claude/tasks/:id   same body as PUT /api/tasks/:id (status, due_date, internal_remark, ...)
// Nothing else of the task routes is reachable from here, and there is no delete.
router.use('/tasks', (req, res, next) => {
  const isCreate = req.method === 'POST' && (req.path === '/' || req.path === '');
  const isUpdate = req.method === 'PUT' && /^\/[^/]+$/.test(req.path);
  if (!isCreate && !isUpdate) return res.status(404).json({ success: false, message: 'Not found' });
  if (isCreate && !req.body?.assigned_to_id) {
    return res.status(400).json({ success: false, message: 'assigned_to_id (employee emp_id) required' });
  }
  return tasksRouter(req, res, next);
});

router.use((req, res) => res.status(404).json({ success: false, message: 'Not found' }));

module.exports = router;
