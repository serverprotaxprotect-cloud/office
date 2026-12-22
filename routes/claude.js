// API for Claude, the AI assistant that assigns, monitors and reviews employees' tasks.
// Login: middleware/claudeAuth.js (Bearer CLAUDE_API_TOKEN). Reads are done here; creating
// and updating tasks is handed to the normal task routes (routes/tasks.js), so notifications,
// task history, GST/IT/ROC/PF/TM sync and performance tracking work exactly as for a person.
const express = require('express');
const db = require('../db');
const claudeAuth = require('../middleware/claudeAuth');
const tasksRouter = require('./tasks');
const desk = require('../services/claudeDeskService');
const { createNotif } = require('./notifications');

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

// ── Claude Desk (check-ins, reports, instructions; see services/claudeDeskService.js) ──
async function deskReady(req, res, next) {
  try { await desk.ensureTables(); next(); } catch (err) {
    console.error('claude desk tables:', err.message);
    res.status(503).json({ success: false, message: 'Claude Desk tables missing: ' + err.message });
  }
}

// POST /api/claude/desk/checkins {emp_id, kind, title, message, checkin_date?, notify? (default true on create: also a notification; true on update: notify again), payload?}
// One open check-in per employee, day and kind: a second one updates the first.
router.post('/desk/checkins', deskReady, async (req, res) => {
  try {
    const b = req.body || {};
    const empId = desk.clean(b.emp_id, 50);
    const title = desk.clean(b.title, 200);
    const message = desk.clean(b.message, 4000);
    const kind = desk.KINDS.includes(b.kind) ? b.kind : 'other';
    const date = isDate(b.checkin_date) ? b.checkin_date : todayIST();
    // payload (optional): {chips:[...]} quick replies, {tasks:[...], bulk:[...]} Daily Wrap, {confetti:true} praise
    let payload = null;
    if (b.payload && typeof b.payload === 'object') {
      payload = JSON.stringify(b.payload);
      if (payload.length > 60000) return res.status(400).json({ success: false, message: 'payload too large' });
    }
    if (!empId || !title || !message) return res.status(400).json({ success: false, message: 'emp_id, title and message required' });
    let emp = await db.query(`SELECT emp_id, COALESCE(formal_name, name) AS name FROM emplist WHERE emp_id=$1`, [empId]);
    // A question for the owner / an admin login: emp_id is the admin username (e.g. CSAK2017).
    if (!emp.rows.length && (kind === 'question' || kind === 'training')) {
      emp = await db.query(`SELECT username AS emp_id, name FROM admins WHERE username=$1 AND status='Active'`, [empId]);
    }
    if (!emp.rows.length) return res.status(404).json({ success: false, message: 'Employee not found' });
    const org = req.user.organization_id;
    const existing = await db.query(
      `SELECT id FROM claude_checkins WHERE organization_id=$1 AND emp_id=$2 AND checkin_date=$3::date AND kind=$4 AND status='open' LIMIT 1`,
      [org, empId, date, kind]
    );
    let row;
    if (existing.rows.length) {
      row = (await db.query(
        `UPDATE claude_checkins SET title=$1, message=$2, payload=COALESCE($4::jsonb, payload), updated_at=NOW() WHERE id=$3 RETURNING *`,
        [title, message, existing.rows[0].id, payload]
      )).rows[0];
    } else {
      row = (await db.query(
        `INSERT INTO claude_checkins (organization_id, emp_id, employee_name, checkin_date, kind, title, message, payload)
         VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8::jsonb) RETURNING *`,
        [org, empId, emp.rows[0].name, date, kind, title, message, payload]
      )).rows[0];
    }
    // The same words also stay in the employee's notifications, to read again after the popup.
    // notify:true on an update re-sends the new words as a fresh notification
    if ((!existing.rows.length && b.notify !== false) || (existing.rows.length && b.notify === true)) {
      await createNotif(empId, 'claude_desk', `🤖 Claude: ${title}`, message, null);
    }
    res.json({ success: true, updated: !!existing.rows.length, checkin: row });
  } catch (err) {
    console.error('claude desk checkin:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// GET /api/claude/desk/checkins ?status=open|answered|reviewed|closed|all (default answered)  since=YYYY-MM-DD  emp_id
router.get('/desk/checkins', deskReady, async (req, res) => {
  try {
    const params = [req.user.organization_id];
    const conds = ['organization_id=$1'];
    const status = String(req.query.status || 'answered');
    if (status !== 'all') { params.push(status); conds.push(`status=$${params.length}`); }
    if (isDate(req.query.since)) { params.push(req.query.since); conds.push(`checkin_date >= $${params.length}::date`); }
    if (req.query.emp_id) { params.push(String(req.query.emp_id)); conds.push(`emp_id=$${params.length}`); }
    const r = await db.query(
      `SELECT *, to_char(checkin_date,'YYYY-MM-DD') AS checkin_day FROM claude_checkins
        WHERE ${conds.join(' AND ')} ORDER BY checkin_date DESC, id DESC LIMIT 500`,
      params
    );
    res.json({ success: true, checkins: r.rows });
  } catch (err) {
    console.error('claude desk list:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// PUT /api/claude/desk/checkins/:id {verdict: genuine|not_genuine|follow_up, claude_note, status?: reviewed|closed|open, notify?: true sends claude_note to the employee}
router.put('/desk/checkins/:id', deskReady, async (req, res) => {
  try {
    const b = req.body || {};
    const verdict = desk.VERDICTS.includes(b.verdict) ? b.verdict : null;
    const status = desk.STATUSES.includes(b.status) ? b.status : (verdict ? 'reviewed' : null);
    const r = await db.query(
      `UPDATE claude_checkins SET verdict=COALESCE($1,verdict), claude_note=COALESCE($2,claude_note),
              status=COALESCE($3,status), reviewed_at=CASE WHEN $1::text IS NULL THEN reviewed_at ELSE NOW() END,
              updated_at=NOW()
        WHERE id=$4 AND organization_id=$5 RETURNING *`,
      [verdict, b.claude_note === undefined ? null : desk.clean(b.claude_note, 3000), status, req.params.id, req.user.organization_id]
    );
    if (!r.rows.length) return res.status(404).json({ success: false, message: 'Check-in not found' });
    // notify:true tells the employee the outcome (e.g. a points dispute accepted or rejected)
    if (b.notify === true && r.rows[0].claude_note) {
      await createNotif(r.rows[0].emp_id, 'claude_desk', `🤖 Claude: ${r.rows[0].title}`, r.rows[0].claude_note, null);
    }
    res.json({ success: true, checkin: r.rows[0] });
  } catch (err) {
    console.error('claude desk review:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// POST /api/claude/desk/announcements {kind?, title, payload, show_from (ISO), show_until (ISO)}
// payload for kind eotw: {name, week_label, points, tasks, on_time, highlights:[..], runners_up:[..], cta}
router.post('/desk/announcements', deskReady, async (req, res) => {
  try {
    const b = req.body || {};
    const title = desk.clean(b.title, 200);
    const from = Date.parse(b.show_from), until = Date.parse(b.show_until);
    if (!title || !b.payload || typeof b.payload !== 'object' || !from || !until || until <= from) {
      return res.status(400).json({ success: false, message: 'title, payload, show_from and show_until required' });
    }
    const r = await db.query(
      `INSERT INTO claude_announcements (organization_id, kind, title, payload, show_from, show_until)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6) RETURNING *`,
      [req.user.organization_id, desk.clean(b.kind, 30) || 'eotw', title, JSON.stringify(b.payload), new Date(from).toISOString(), new Date(until).toISOString()]);
    res.json({ success: true, announcement: r.rows[0] });
  } catch (err) {
    console.error('claude desk announce:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});
// GET /api/claude/desk/announcements  DELETE /api/claude/desk/announcements/:id
router.get('/desk/announcements', deskReady, async (req, res) => {
  const r = await db.query(`SELECT * FROM claude_announcements WHERE organization_id=$1 ORDER BY id DESC LIMIT 50`, [req.user.organization_id]);
  res.json({ success: true, announcements: r.rows });
});
router.delete('/desk/announcements/:id', deskReady, async (req, res) => {
  const r = await db.query(`DELETE FROM claude_announcements WHERE id=$1 AND organization_id=$2 RETURNING id`, [req.params.id, req.user.organization_id]);
  res.json({ success: !!r.rows.length });
});

// POST /api/claude/desk/reports {report_date?, title, body}
router.post('/desk/reports', deskReady, async (req, res) => {
  try {
    const b = req.body || {};
    const title = desk.clean(b.title, 200);
    const body = desk.clean(b.body, 60000);
    if (!title || !body) return res.status(400).json({ success: false, message: 'title and body required' });
    const r = await db.query(
      `INSERT INTO claude_reports (organization_id, report_date, title, body) VALUES ($1,$2::date,$3,$4) RETURNING *`,
      [req.user.organization_id, isDate(b.report_date) ? b.report_date : todayIST(), title, body]
    );
    res.json({ success: true, report: r.rows[0] });
  } catch (err) {
    console.error('claude desk report:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// GET /api/claude/desk/instructions ?unanswered=1
router.get('/desk/instructions', deskReady, async (req, res) => {
  try {
    const only = req.query.unanswered === '1' ? 'AND replied_at IS NULL' : '';
    const r = await db.query(
      `SELECT * FROM claude_instructions WHERE organization_id=$1 ${only} ORDER BY created_at DESC LIMIT 100`,
      [req.user.organization_id]
    );
    res.json({ success: true, instructions: r.rows });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// PUT /api/claude/desk/instructions/:id {claude_reply}
router.put('/desk/instructions/:id', deskReady, async (req, res) => {
  try {
    const reply = desk.clean(req.body?.claude_reply, 4000);
    if (!reply) return res.status(400).json({ success: false, message: 'claude_reply required' });
    const r = await db.query(
      `UPDATE claude_instructions SET claude_reply=$1, replied_at=NOW() WHERE id=$2 AND organization_id=$3 RETURNING *`,
      [reply, req.params.id, req.user.organization_id]
    );
    if (!r.rows.length) return res.status(404).json({ success: false, message: 'Instruction not found' });
    res.json({ success: true, instruction: r.rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// GET / PUT /api/claude/desk/settings {report_viewers: "PTP-0002,..."} (employees who may see the report)
router.get('/desk/settings', deskReady, async (req, res) => {
  const r = await db.query(`SELECT * FROM claude_desk_settings WHERE organization_id=$1`, [req.user.organization_id]);
  res.json({ success: true, settings: r.rows[0] || { report_viewers: '' } });
});
router.put('/desk/settings', deskReady, async (req, res) => {
  try {
    const viewers = desk.clean(req.body?.report_viewers, 1000);
    const r = await db.query(
      `INSERT INTO claude_desk_settings (organization_id, report_viewers, updated_at) VALUES ($1,$2,NOW())
       ON CONFLICT (organization_id) DO UPDATE SET report_viewers=EXCLUDED.report_viewers, updated_at=NOW()
       RETURNING *`,
      [req.user.organization_id, viewers]
    );
    res.json({ success: true, settings: r.rows[0] });
  } catch (err) {
    console.error('claude desk settings:', err.message);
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
