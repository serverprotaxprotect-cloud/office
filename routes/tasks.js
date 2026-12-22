const taskIds = require('../utils/taskIds');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const authMiddleware = require('../middleware/auth');

const router = express.Router();
const { createNotif } = require('./notifications');
const { syncGSTForTaskStatus } = require('../services/gstService');
const { syncIncomeTaxForTaskStatus } = require('../services/incomeTaxService');
const { syncComplianceForTaskStatus } = require('../services/complianceService');
const { syncPFESICForTaskStatus } = require('../services/pfEsicService');
const { syncTrademarkForTaskStatus } = require('../services/trademarkService');
const {
  listRules: listWorkModuleRules,
  getLinkContext: getWorkLinkContext,
  prepareModuleLink,
  unlinkedReportableTasks,
} = require('../services/taskLinkingService');
const {
  meaningfulTaskChange,
  recordWorkActivity,
  evaluateEmployee,
} = require('../services/performanceService');
const { resolveWorkClassification } = require('../services/workClassificationService');
const workFlow = require('../services/workFlowService');
const taskCancel = require('../services/taskCancelService');

// ── IST helper (Asia/Kolkata = UTC+5:30) ─────────────────────
function nowIST()   { return new Date(Date.now() + (5.5 * 60 * 60 * 1000)); }
function todayIST() { return nowIST().toISOString().split('T')[0]; }
function optionalAmount(value) {
  if (value === undefined || value === null || value === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

// Helper: is this user an admin with full-view rights?
const isAdminView = u => u.user_type === 'admin' && ['Director', 'Office Manager', 'HR'].includes(u.role);
const orgTaskPrefix = u => String(u.organization_code || 'ORG').replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 8) || 'ORG';

// ── GET /api/tasks/meta ───────────────────────────────────────
router.get('/meta', authMiddleware, async (req, res) => {
  try {
    const [wn, st, pr, emps, workRules] = await Promise.all([
      db.query(
        `SELECT id, name, work_category, grouping_name, department, sac_code, sac_description
           FROM work_names
          WHERE organization_id IS NULL
          ORDER BY name, work_category NULLS LAST, department NULLS LAST`
      ),
      db.query('SELECT status FROM task_status_master ORDER BY id'),
      db.query('SELECT priority FROM task_priority_master ORDER BY id'),
      db.query(
        `SELECT e.emp_id, e.formal_name, e.name, e.designation, e.photo,
                CASE
                  WHEN da.final_status IS NOT NULL THEN da.final_status
                  WHEN al.emp_id IS NOT NULL THEN 'Present'
                  ELSE 'Absent'
                END AS today_attendance_status,
                CASE WHEN al.emp_id IS NOT NULL THEN true ELSE false END AS punched_today,
                COALESCE(da.first_in::text, al.first_in::text) AS first_in,
                COALESCE(da.last_out::text, al.last_out::text) AS last_out
           FROM emplist e
           LEFT JOIN daily_attendance da
             ON da.emp_id = e.emp_id
            AND da.date::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
           LEFT JOIN (
             SELECT emp_id,
                    MIN(time) FILTER (WHERE action='IN') AS first_in,
                    MAX(time) FILTER (WHERE action='OUT') AS last_out
               FROM attendance_log
              WHERE date::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
              GROUP BY emp_id
           ) al ON al.emp_id = e.emp_id
          WHERE e.status='Active'
          ORDER BY e.name`
      ),
      listWorkModuleRules(),
    ]);
    res.json({
      success: true,
      work_names: wn.rows,
      work_module_rules: workRules,
      statuses: st.rows.map(r => r.status),
      priorities: pr.rows.map(r => r.priority),
      employees: emps.rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/tasks/dashboard ──────────────────────────────────
router.get('/dashboard', authMiddleware, async (req, res) => {
  const { emp_id } = req.user;
  try {
    if (isAdminView(req.user)) {
      // Admin view: all-employee stats
      const [allActive, overdue, completedToday, empBreakdown, statusBreak, deptBreak] = await Promise.all([
        db.query(`SELECT COUNT(*) FROM tasks WHERE active_flag=true AND status NOT IN ('Completed','Cancelled')`),
        db.query(`SELECT COUNT(*) FROM tasks WHERE active_flag=true AND due_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date AND status NOT IN ('Completed','Cancelled')`),
        db.query(`SELECT COUNT(*) FROM tasks WHERE status='Completed' AND completion_date::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date`),
        db.query(
          `SELECT t.assigned_to_name, t.assigned_to_id,
                  COALESCE(e.designation, a.role, '--') AS designation,
                  COUNT(*) as cnt
             FROM tasks t
             LEFT JOIN emplist e ON e.emp_id=t.assigned_to_id
             LEFT JOIN admins a ON a.username=t.assigned_to_id
            WHERE t.active_flag=true AND t.status NOT IN ('Completed','Cancelled')
            GROUP BY t.assigned_to_id, t.assigned_to_name, e.designation, a.role
            ORDER BY cnt DESC
            LIMIT 15`
        ),
        db.query(`SELECT status, COUNT(*) as cnt FROM tasks WHERE active_flag=true AND status NOT IN ('Cancelled') GROUP BY status ORDER BY cnt DESC`),
        db.query(
          `SELECT COALESCE(department,'Unclassified') AS department, COUNT(*) as cnt
             FROM tasks
            WHERE active_flag=true AND status NOT IN ('Completed','Cancelled')
            GROUP BY COALESCE(department,'Unclassified')
            ORDER BY cnt DESC`
        ),
      ]);
      return res.json({
        success: true,
        is_admin_view: true,
        all_active: parseInt(allActive.rows[0].count),
        overdue: parseInt(overdue.rows[0].count),
        completed_today: parseInt(completedToday.rows[0].count),
        department_breakdown: deptBreak.rows,
        emp_breakdown: empBreakdown.rows,
        status_breakdown: statusBreak.rows,
      });
    }

    // Employee view
    const [mine, assignedByMe, allActive, overdue] = await Promise.all([
      db.query(`SELECT COUNT(*) FROM tasks WHERE assigned_to_id=$1 AND active_flag=true AND status NOT IN ('Completed','Cancelled')`, [emp_id]),
      db.query(`SELECT COUNT(*) FROM tasks WHERE created_by_id=$1 AND assigned_to_id<>$1 AND active_flag=true AND status NOT IN ('Completed','Cancelled')`, [emp_id]),
      db.query(`SELECT COUNT(*) FROM tasks WHERE active_flag=true AND status NOT IN ('Completed','Cancelled')`),
      db.query(`SELECT COUNT(*) FROM tasks WHERE assigned_to_id=$1 AND active_flag=true AND due_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date AND status NOT IN ('Completed','Cancelled')`, [emp_id]),
    ]);
    const statusBreak = await db.query(
      `SELECT status, COUNT(*) as cnt FROM tasks WHERE assigned_to_id=$1 AND active_flag=true GROUP BY status ORDER BY cnt DESC`,
      [emp_id]
    );
    const deptBreak = await db.query(
      `SELECT COALESCE(department,'Unclassified') AS department, COUNT(*) as cnt
         FROM tasks
        WHERE assigned_to_id=$1 AND active_flag=true AND status NOT IN ('Completed','Cancelled')
        GROUP BY COALESCE(department,'Unclassified')
        ORDER BY cnt DESC`,
      [emp_id]
    );
    res.json({
      success: true,
      is_admin_view: false,
      my_active: parseInt(mine.rows[0].count),
      assigned_by_me: parseInt(assignedByMe.rows[0].count),
      all_active: parseInt(allActive.rows[0].count),
      overdue: parseInt(overdue.rows[0].count),
      status_breakdown: statusBreak.rows,
      department_breakdown: deptBreak.rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/tasks ────────────────────────────────────────────
router.get('/counts', authMiddleware, async (req, res) => {
  const { emp_id } = req.user;
  const completedScope = isAdminView(req.user)
    ? { sql: '', params: [] }
    : { sql: 'AND (assigned_to_id=$1 OR created_by_id=$1)', params: [emp_id] };
  try {
    const [my, assignedByMe, all, completed] = await Promise.all([
      db.query(
        `SELECT COUNT(*) FROM tasks
          WHERE assigned_to_id=$1
            AND active_flag=true
            AND status NOT IN ('Completed','Cancelled')`,
        [emp_id]
      ),
      db.query(
        `SELECT COUNT(*) FROM tasks
          WHERE created_by_id=$1
            AND assigned_to_id<>$1
            AND active_flag=true
            AND status NOT IN ('Completed','Cancelled')`,
        [emp_id]
      ),
      db.query(
        `SELECT COUNT(*) FROM tasks
          WHERE active_flag=true
            AND status NOT IN ('Completed','Cancelled')`
      ),
      db.query(
        `SELECT COUNT(*) FROM tasks
          WHERE active_flag=true
            AND status IN ('Completed','Cancelled')
            ${completedScope.sql}`,
        completedScope.params
      ),
    ]);
    res.json({
      success: true,
      counts: {
        my: parseInt(my.rows[0].count, 10) || 0,
        assigned_by_me: parseInt(assignedByMe.rows[0].count, 10) || 0,
        all: parseInt(all.rows[0].count, 10) || 0,
        completed: parseInt(completed.rows[0].count, 10) || 0,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

router.get('/', authMiddleware, async (req, res) => {
  const { emp_id } = req.user;
  const { view = 'my', status, priority, work_name, department, grouping_name, work_category, search, emp_filter, date_from, date_to, sort_order, page = 1, limit = 100 } = req.query;

  const offset = (parseInt(page) - 1) * parseInt(limit);
  const params = [];
  const conds = ['t.active_flag = true'];

  if (view === 'my') {
    params.push(emp_id); conds.push(`t.assigned_to_id = $${params.length}`);
    conds.push(`t.status NOT IN ('Completed','Cancelled')`);
  } else if (view === 'assigned_by_me') {
    params.push(emp_id); conds.push(`t.created_by_id = $${params.length}`);
    params.push(emp_id); conds.push(`t.assigned_to_id <> $${params.length}`);
    conds.push(`t.status NOT IN ('Completed','Cancelled')`);
  } else if (view === 'completed') {
    // Employee's own completed tasks
    conds.push(`t.status IN ('Completed','Cancelled')`);
    params.push(emp_id); conds.push(`(t.assigned_to_id = $${params.length} OR t.created_by_id = $${params.length})`);
  } else if (view === 'all_completed') {
    // Admin: all employees' completed tasks
    conds.push(`t.status IN ('Completed','Cancelled')`);
    if (emp_filter) { params.push(emp_filter); conds.push(`(t.assigned_to_id = $${params.length} OR t.created_by_id = $${params.length})`); }
  } else if (view === 'all') {
    // Admin: all active tasks
    if (!status) conds.push(`t.status NOT IN ('Completed','Cancelled')`);
    if (emp_filter) { params.push(emp_filter); conds.push(`(t.assigned_to_id = $${params.length} OR t.created_by_id = $${params.length})`); }
  } else if (view === 'all_stages') {
    // Admin: every task across every status (pending + completed + cancelled)
    if (emp_filter) { params.push(emp_filter); conds.push(`(t.assigned_to_id = $${params.length} OR t.created_by_id = $${params.length})`); }
  }

  if (status) { params.push(status); conds.push(`t.status = $${params.length}`); }
  if (priority) { params.push(priority); conds.push(`t.priority = $${params.length}`); }
  if (work_name) { params.push(work_name); conds.push(`t.work_name = $${params.length}`); }
  if (department) {
    if (department === 'Unclassified') conds.push(`t.department IS NULL`);
    else { params.push(department); conds.push(`t.department = $${params.length}`); }
  }
  if (grouping_name) {
    if (grouping_name === 'Unclassified') conds.push(`t.grouping_name IS NULL`);
    else { params.push(grouping_name); conds.push(`t.grouping_name = $${params.length}`); }
  }
  if (work_category) {
    if (work_category === 'Unclassified') conds.push(`t.work_category IS NULL`);
    else { params.push(work_category); conds.push(`t.work_category = $${params.length}`); }
  }
  if (search) {
    params.push(`%${search}%`);
    const n = params.length;
    conds.push(`(t.task_id ILIKE $${n} OR t.legal_name ILIKE $${n} OR t.business_name ILIKE $${n} OR t.work_name ILIKE $${n} OR t.client_id ILIKE $${n} OR t.assigned_to_name ILIKE $${n})`);
  }

  const dateColumn = ['completed', 'all_completed'].includes(view) ? 't.completion_date::date' : 't.due_date::date';
  if (date_from) { params.push(date_from); conds.push(`${dateColumn} >= $${params.length}::date`); }
  if (date_to) { params.push(date_to); conds.push(`${dateColumn} <= $${params.length}::date`); }

  let orderBy = `CASE WHEN t.status IN ('Completed','Cancelled') THEN 1 ELSE 0 END,
         t.due_date ASC NULLS LAST, t.created_at DESC`;
  if (['assigned_by_me', 'all', 'all_stages', 'completed', 'all_completed'].includes(view)) {
    // Default for these views: date-wise, latest on top
    orderBy = `${dateColumn} DESC NULLS LAST, t.created_at DESC`;
  }
  if (sort_order === 'oldest' || sort_order === 'newest') {
    const dir = sort_order === 'oldest' ? 'ASC' : 'DESC';
    orderBy = `${dateColumn} ${dir} NULLS LAST, t.created_at ${dir}`;
  }

  const where = conds.join(' AND ');
  try {
    await taskCancel.ensureTables();
    params.push(parseInt(limit)); params.push(offset);
    const result = await db.query(
      `SELECT t.task_id, t.created_at, t.assigned_to_id, t.assigned_to_name,
              t.created_by_id, t.created_by_name,
              t.client_id, t.legal_name, t.business_name, t.agent_name,
              t.work_name, t.priority, t.status, t.due_date, t.start_date,
              t.internal_remark, t.client_pending_remark, t.next_followup_date,
              t.professional_fees, t.total_amount, t.billing_status,
              t.last_updated_at, t.completion_date, t.drive_link,
              t.work_category, t.grouping_name, t.department, t.is_custom_work,
              CASE WHEN t.due_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date AND t.status NOT IN ('Completed','Cancelled') THEN true ELSE false END as is_overdue,
              EXISTS (SELECT 1 FROM task_cancel_requests cr WHERE cr.task_id = t.task_id AND cr.status = 'pending') AS cancel_pending
       FROM tasks t WHERE ${where}
       ORDER BY ${orderBy}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    const cntParams = params.slice(0, -2);
    const cnt = await db.query(`SELECT COUNT(*) FROM tasks t WHERE ${where}`, cntParams);
    await workFlow.decorateTasks(result.rows);
    res.json({ success: true, tasks: result.rows, total: parseInt(cnt.rows[0].count), page: parseInt(page), limit: parseInt(limit) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/tasks/notifications ─────────────────────────────
router.get('/notifications', authMiddleware, async (req, res) => {
  const { emp_id } = req.user;
  try {
    if (isAdminView(req.user)) {
      // Admin: all-employee overdue + due today + attendance reminder
      const [dueTodayRes, overdueRes, assignedRes, absentRes] = await Promise.all([
        db.query(
          `SELECT task_id, work_name, legal_name, business_name, client_id, due_date, status, priority, assigned_to_name, created_by_name
           FROM tasks WHERE due_date::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date AND status NOT IN ('Completed','Cancelled') AND active_flag=true ORDER BY priority DESC`
        ),
        db.query(
          `SELECT task_id, work_name, legal_name, business_name, client_id, due_date, status, priority, assigned_to_name, created_by_name
           FROM tasks WHERE due_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date AND status NOT IN ('Completed','Cancelled') AND active_flag=true ORDER BY due_date ASC LIMIT 50`
        ),
        db.query(
          `SELECT task_id, work_name, legal_name, business_name, client_id, due_date, status, priority, created_by_name, assigned_to_name, created_at
           FROM tasks WHERE created_at >= NOW() - INTERVAL '7 days' AND active_flag=true ORDER BY created_at DESC LIMIT 30`
        ),
        db.query(
          `SELECT e.emp_id, e.formal_name, e.name, e.designation
           FROM emplist e
           WHERE e.status = 'Active'
             AND e.emp_id NOT IN (
               SELECT DISTINCT emp_id FROM attendance_log WHERE date::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
             )
           ORDER BY e.name`
        ),
      ]);
      return res.json({
        success: true,
        is_admin_view: true,
        due_today: dueTodayRes.rows,
        overdue: overdueRes.rows,
        recently_assigned: assignedRes.rows,
        attendance_not_marked: absentRes.rows,
        total_alerts: dueTodayRes.rows.length + overdueRes.rows.length + absentRes.rows.length,
      });
    }

    // Employee view
    const [dueTodayRes, overdueRes, assignedRes, attCheckRes] = await Promise.all([
      db.query(
        `SELECT task_id, work_name, legal_name, business_name, client_id, due_date, status, priority, assigned_to_name, created_by_name
         FROM tasks WHERE assigned_to_id=$1 AND due_date::date=(NOW() AT TIME ZONE 'Asia/Kolkata')::date AND status NOT IN ('Completed','Cancelled') AND active_flag=true ORDER BY priority DESC`,
        [emp_id]
      ),
      db.query(
        `SELECT task_id, work_name, legal_name, business_name, client_id, due_date, status, priority, created_by_name
         FROM tasks WHERE assigned_to_id=$1 AND due_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date AND status NOT IN ('Completed','Cancelled') AND active_flag=true ORDER BY due_date ASC LIMIT 20`,
        [emp_id]
      ),
      db.query(
        `SELECT task_id, work_name, legal_name, business_name, client_id, due_date, status, priority, created_by_name, created_at
         FROM tasks WHERE assigned_to_id=$1 AND self_assigned=false AND created_at >= NOW()-INTERVAL '7 days' AND active_flag=true ORDER BY created_at DESC LIMIT 20`,
        [emp_id]
      ),
      db.query(
        `SELECT COUNT(*) FROM attendance_log WHERE emp_id=$1 AND date::date=(NOW() AT TIME ZONE 'Asia/Kolkata')::date`,
        [emp_id]
      ),
    ]);
    const forgotAttendance = parseInt(attCheckRes.rows[0].count) === 0;
    res.json({
      success: true,
      is_admin_view: false,
      due_today: dueTodayRes.rows,
      overdue: overdueRes.rows,
      recently_assigned: assignedRes.rows,
      attendance_not_marked: [],
      forgot_attendance: forgotAttendance,
      total_alerts: dueTodayRes.rows.length + overdueRes.rows.length + (forgotAttendance ? 1 : 0),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/tasks/:id ────────────────────────────────────────
router.get('/work-link-context', authMiddleware, async (req, res) => {
  const conn = await db.pool.connect();
  try {
    const context = await getWorkLinkContext(conn, req.user, req.query);
    res.json({ success: true, ...context });
  } catch (err) {
    console.error('[task work-link-context]', err);
    res.status(err.statusCode || 500).json({ success: false, message: err.message || 'Server error' });
  } finally {
    conn.release();
  }
});

router.get('/unlinked-reportable', authMiddleware, async (req, res) => {
  if (!isAdminView(req.user)) return res.status(403).json({ success: false, message: 'Access denied' });
  try {
    const rows = await unlinkedReportableTasks(db, req.query);
    res.json({ success: true, tasks: rows.rows });
  } catch (err) {
    console.error('[unlinked reportable tasks]', err);
    res.status(500).json({ success: false, message: err.message || 'Server error' });
  }
});

// ── GET /api/tasks/custom-work (admin) ────────────────────────
// Distinct custom / unclassified work names pending review.
router.get('/custom-work', authMiddleware, async (req, res) => {
  if (!isAdminView(req.user)) return res.status(403).json({ success: false, message: 'Access denied' });
  try {
    const rows = await db.query(
      `SELECT work_name,
              COUNT(*)::int AS task_count,
              COUNT(*) FILTER (WHERE status NOT IN ('Completed','Cancelled'))::int AS active_count,
              MAX(created_at) AS last_used
         FROM tasks
        WHERE is_custom_work = true AND active_flag = true
        GROUP BY work_name
        ORDER BY COUNT(*) DESC, MAX(created_at) DESC`
    );
    res.json({ success: true, items: rows.rows });
  } catch (err) {
    console.error('[custom work list]', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── POST /api/tasks/custom-work/classify (admin) ──────────────
// Classify every task carrying a custom work name: either map it to an
// existing master work name (work_name_id) or assign a manual
// department/group/category. Optionally save the name into the master so it
// appears in future suggestions.
router.post('/custom-work/classify', authMiddleware, async (req, res) => {
  if (!isAdminView(req.user)) return res.status(403).json({ success: false, message: 'Access denied' });
  const { work_name, work_name_id, department, grouping_name, work_category, add_to_master } = req.body;
  if (!work_name) return res.status(400).json({ success: false, message: 'work_name required' });
  if (!work_name_id && !department) {
    return res.status(400).json({ success: false, message: 'Select a master work name or a department' });
  }
  const conn = await db.pool.connect();
  try {
    await conn.query('BEGIN');
    let cls;
    if (work_name_id) {
      const m = await conn.query(
        `SELECT id, name, work_category, grouping_name, department FROM work_names WHERE id=$1`,
        [work_name_id]
      );
      if (!m.rows.length) {
        const err = new Error('Master work name not found');
        err.statusCode = 404;
        throw err;
      }
      const row = m.rows[0];
      cls = { work_name_id: row.id, work_category: row.work_category, grouping_name: row.grouping_name, department: row.department };
    } else {
      cls = { work_name_id: null, work_category: work_category || null, grouping_name: grouping_name || null, department };
    }

    let addedToMaster = false;
    if (add_to_master && !work_name_id) {
      const dup = await conn.query(
        `SELECT id FROM work_names WHERE lower(name)=lower($1) LIMIT 1`,
        [work_name]
      );
      if (!dup.rows.length) {
        const ins = await conn.query(
          `INSERT INTO work_names (organization_id, name, work_category, grouping_name, department, source)
           VALUES ($1,$2,$3,$4,$5,'admin-review')
           RETURNING id`,
          [req.user.organization_id, work_name, cls.work_category, cls.grouping_name, cls.department]
        );
        cls.work_name_id = ins.rows[0].id;
        addedToMaster = true;
      }
    }

    const upd = await conn.query(
      `UPDATE tasks
          SET work_name_id=$1, work_category=$2, grouping_name=$3, department=$4, is_custom_work=false
        WHERE is_custom_work = true AND work_name IS NOT DISTINCT FROM $5`,
      [cls.work_name_id, cls.work_category, cls.grouping_name, cls.department, work_name]
    );
    await conn.query('COMMIT');
    res.json({
      success: true,
      message: `Classified ${upd.rowCount} task(s) as ${cls.department}${addedToMaster ? ' and added to work master' : ''}`,
      updated: upd.rowCount,
      added_to_master: addedToMaster,
    });
  } catch (err) {
    try { await conn.query('ROLLBACK'); } catch {}
    console.error('[custom work classify]', err);
    res.status(err.statusCode || 500).json({ success: false, message: err.message || 'Server error' });
  } finally {
    conn.release();
  }
});

// ── Work Flow (Stages) ────────────────────────────────────────
// Job owner (assignee), its creator and admins may add stages / sub-tasks to a job.
const canManageJob = (user, task) => isAdminView(user) || user.is_claude ||
  task.assigned_to_id === user.emp_id || task.created_by_id === user.emp_id;

async function loadTaskForUpdate(conn, taskId) {
  const r = await conn.query('SELECT * FROM tasks WHERE task_id=$1 AND active_flag=true FOR UPDATE', [taskId]);
  if (!r.rows.length) { const e = new Error('Task not found'); e.statusCode = 404; throw e; }
  return r.rows[0];
}

router.get('/:id/stages', authMiddleware, async (req, res) => {
  try {
    await workFlow.ensureTables();
    const stages = await workFlow.stagesOf(null, req.params.id);
    const parent = await workFlow.parentOf(null, req.params.id);
    res.json({ success: true, stages, parent });
  } catch (err) {
    console.error('[work flow] stages:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// Put the work flow's stages on an existing task (one that had none).
router.post('/:id/apply-flow', authMiddleware, async (req, res) => {
  const conn = await db.pool.connect();
  try {
    await conn.query('BEGIN');
    await workFlow.ensureDefaults(conn, req.user.organization_id);
    const parent = await loadTaskForUpdate(conn, req.params.id);
    if (!canManageJob(req.user, parent)) { const e = new Error('Access denied'); e.statusCode = 403; throw e; }
    if (['Completed', 'Cancelled'].includes(parent.status)) { const e = new Error('This task is already closed'); e.statusCode = 400; throw e; }
    const flows = await workFlow.listFlows(conn, req.user.organization_id);
    const flow = req.body.flow_id
      ? flows.find(f => String(f.id) === String(req.body.flow_id) && f.enabled)
      : await workFlow.findFlowForWork(conn, req.user.organization_id, parent.work_name);
    if (!flow || !flow.stages.length) { const e = new Error('No work flow is set up for this work'); e.statusCode = 404; throw e; }
    const created = await workFlow.applyFlow(conn, req.user, parent, flow, req.body.link || null, { financial_year: req.body.financial_year || null });
    await conn.query('COMMIT');
    res.json({ success: true, message: `${created.length} stages created`, stages: created });
  } catch (err) {
    try { await conn.query('ROLLBACK'); } catch {}
    if (!err.statusCode) console.error('[work flow] apply:', err);
    res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : 'Server error' });
  } finally { conn.release(); }
});

// Add an extra sub-task to a job (after or besides the fixed stages).
router.post('/:id/subtasks', authMiddleware, async (req, res) => {
  const stageName = workFlow.clean(req.body.stage_name || req.body.work_name, 200);
  if (!stageName) return res.status(400).json({ success: false, message: 'Please enter a sub-task name' });
  const conn = await db.pool.connect();
  try {
    await conn.query('BEGIN');
    await workFlow.ensureTables();
    const parent = await loadTaskForUpdate(conn, req.params.id);
    if (!canManageJob(req.user, parent)) { const e = new Error('Access denied'); e.statusCode = 403; throw e; }
    if (['Completed', 'Cancelled'].includes(parent.status)) { const e = new Error('This task is already closed'); e.statusCode = 400; throw e; }
    let assignee = null;
    if (req.body.assigned_to_id) {
      const e = await conn.query(`SELECT emp_id, formal_name, name FROM emplist WHERE emp_id=$1 AND status='Active'`, [req.body.assigned_to_id]);
      if (!e.rows.length) { const er = new Error('Employee not found'); er.statusCode = 400; throw er; }
      assignee = { id: e.rows[0].emp_id, name: e.rows[0].formal_name || e.rows[0].name };
    }
    const max = await conn.query(`SELECT COALESCE(MAX(seq),0)::int AS m FROM task_stage_links WHERE parent_task_id=$1`, [parent.task_id]);
    const created = await workFlow.createStageTask(conn, req.user, parent,
      { stage_name: stageName, seq: max.rows[0].m + 1, label: `Sub-task: ${stageName}` },
      { assigned_to_id: assignee?.id, assigned_to_name: assignee?.name, due_date: req.body.due_date || null,
        work_description: req.body.work_description, is_extra: true });
    await conn.query('COMMIT');
    if (created.assigned_to_id !== req.user.emp_id) {
      await createNotif(created.assigned_to_id, 'task_assigned', '📋 Naya Sub-task',
        `"${stageName}" (job: ${parent.work_name}, ${parent.legal_name || parent.business_name || parent.task_id}) assigned to you by ${req.user.formal_name || req.user.name}`,
        created.task_id).catch(() => {});
    }
    res.json({ success: true, message: 'Sub-task created', task: created });
  } catch (err) {
    try { await conn.query('ROLLBACK'); } catch {}
    if (!err.statusCode) console.error('[work flow] subtask:', err);
    res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : 'Server error' });
  } finally { conn.release(); }
});

// Admin: attach an existing task to a job as one of its stages (for work already split up by hand).
router.post('/:id/link-stage', authMiddleware, async (req, res) => {
  if (!isAdminView(req.user) && !req.user.is_claude) return res.status(403).json({ success: false, message: 'Access denied' });
  const childId = workFlow.clean(req.body.child_task_id, 60);
  const stageName = workFlow.clean(req.body.stage_name, 200);
  if (!childId) return res.status(400).json({ success: false, message: 'child_task_id required' });
  const conn = await db.pool.connect();
  try {
    await conn.query('BEGIN');
    await workFlow.ensureTables();
    const parent = await loadTaskForUpdate(conn, req.params.id);
    const child = await loadTaskForUpdate(conn, childId);
    if (child.task_id === parent.task_id) { const e = new Error('Same task'); e.statusCode = 400; throw e; }
    // A job may hold sub-jobs (e.g. Annual Filing > AOC-4 Filing > its stages), but never itself.
    if (await workFlow.isAncestor(conn, child.task_id, parent.task_id)) { const e = new Error('This link would create a loop'); e.statusCode = 400; throw e; }
    const current = await workFlow.parentOf(conn, child.task_id);
    if (current && current.parent_task_id === parent.task_id) { const e = new Error('This task is already a stage of this job'); e.statusCode = 409; throw e; }
    if (current && !req.body.move) { const e = new Error(`This task is already a stage of job ${current.parent_task_id} (use move:true to move it here)`); e.statusCode = 409; throw e; }
    if (current) await conn.query(`DELETE FROM task_stage_links WHERE child_task_id=$1`, [child.task_id]);
    const max = await conn.query(`SELECT COALESCE(MAX(seq),0)::int AS m FROM task_stage_links WHERE parent_task_id=$1`, [parent.task_id]);
    const seq = Number(req.body.seq) || max.rows[0].m + 1;
    await conn.query(
      `INSERT INTO task_stage_links (organization_id, parent_task_id, child_task_id, seq, stage_name, is_extra, created_by_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [req.user.organization_id, parent.task_id, child.task_id, seq, stageName || child.work_name || 'Stage', !req.body.seq, req.user.formal_name || req.user.name]
    );
    await conn.query('COMMIT');
    res.json({ success: true, message: current ? `Stage moved here from ${current.parent_task_id}` : 'Stage linked' });
  } catch (err) {
    try { await conn.query('ROLLBACK'); } catch {}
    if (!err.statusCode) console.error('[work flow] link:', err);
    res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : 'Server error' });
  } finally { conn.release(); }
});

// ── Task cancellation with approval ───────────────────────────
// Employees ask; the owner, a manager or HR approves or rejects. Approved = task Cancelled.
async function cancelTaskNow(conn, user, old, remark) {
  const by = user.formal_name || user.name;
  await conn.query(
    `UPDATE tasks SET status='Cancelled', completion_date=COALESCE(completion_date,$1::date),
            internal_remark=$2, last_updated_at=NOW(), last_updated_by_id=$3, last_updated_by_name=$4
      WHERE task_id=$5`,
    [todayIST(), remark, user.emp_id, by, old.task_id]
  );
  await conn.query(
    `INSERT INTO task_history (log_id,task_id,action,old_status,new_status,old_assigned_to,new_assigned_to,old_due_date,new_due_date,updated_by_id,updated_by_name,updated_at,remark)
     VALUES ($1,$2,'Cancelled',$3,'Cancelled',$4,$4,$5,$5,$6,$7,NOW(),$8)`,
    ['LOG_' + uuidv4().replace(/-/g,'').slice(0,10), old.task_id, old.status, old.assigned_to_name, old.due_date, user.emp_id, by, remark]
  );
  const prev = { ...old, status: old.status };
  await syncGSTForTaskStatus(conn, prev, 'Cancelled', user, remark);
  await syncIncomeTaxForTaskStatus(conn, prev, 'Cancelled', user, remark);
  await syncComplianceForTaskStatus(conn, prev, 'Cancelled', user, remark);
  await syncPFESICForTaskStatus(conn, prev, 'Cancelled', user, remark);
  await syncTrademarkForTaskStatus(conn, old.task_id, 'Cancelled', user);
}

// Cancel the task and, for a job, its stages that are still open.
async function cancelWithStages(conn, user, old, remark) {
  await cancelTaskNow(conn, user, old, remark);
  await workFlow.ensureTables();
  const stages = await conn.query(
    `SELECT t.* FROM task_stage_links l JOIN tasks t ON t.task_id=l.child_task_id
      WHERE l.parent_task_id=$1 AND t.active_flag=true AND t.status NOT IN ('Completed','Cancelled')`,
    [old.task_id]
  );
  for (const st of stages.rows) await cancelWithStages(conn, user, st, `Job ${old.task_id} cancelled: ${remark}`);
  return stages.rows.length;
}

const cancelRemark = (reqRow, decider, note) =>
  `Cancelled. Reason (${reqRow.requested_by_name || reqRow.requested_by_id}): ${reqRow.reason}` +
  (decider ? ` | Approved by ${decider}${note ? ': ' + note : ''}` : '');

// GET /api/tasks/cancel-requests?status=pending|approved|rejected|all
// Approvers see everyone's requests; an employee sees their own.
router.get('/cancel-requests', authMiddleware, async (req, res) => {
  try {
    await taskCancel.ensureTables();
    const approver = await taskCancel.canApprove(req.user);
    const params = [];
    const conds = ['true'];
    const st = String(req.query.status || 'pending');
    if (st !== 'all') { params.push(st); conds.push(`r.status=$${params.length}`); }
    if (!approver) { params.push(req.user.emp_id); conds.push(`r.requested_by_id=$${params.length}`); }
    const r = await db.query(
      `SELECT r.*, t.work_name, t.legal_name, t.business_name, t.client_id, t.assigned_to_id, t.assigned_to_name,
              t.due_date, t.status AS task_status, t.created_by_name
         FROM task_cancel_requests r LEFT JOIN tasks t ON t.task_id=r.task_id
        WHERE ${conds.join(' AND ')}
        ORDER BY COALESCE(r.decided_at, r.created_at) DESC LIMIT 300`,
      params
    );
    const counts = await db.query(
      `SELECT status, COUNT(*)::int AS n FROM task_cancel_requests r
        WHERE ${approver ? 'true' : 'r.requested_by_id=$1'} GROUP BY status`,
      approver ? [] : [req.user.emp_id]
    );
    res.json({ success: true, can_approve: approver, requests: r.rows,
      counts: Object.fromEntries(counts.rows.map(x => [x.status, x.n])) });
  } catch (err) {
    console.error('[task cancel] list:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// POST /api/tasks/:id/cancel-request {reason}
// Employee: request goes to the owner / manager / HR. Approver: the task is cancelled at once.
router.post('/:id/cancel-request', authMiddleware, async (req, res) => {
  const reason = String(req.body.reason || '').trim().slice(0, 2000);
  if (reason.length < 5) return res.status(400).json({ success: false, message: 'Please write the reason for cancelling (at least a few words).' });
  try {
    await taskCancel.ensureTables();
    const approver = await taskCancel.canApprove(req.user);
    const conn = await db.pool.connect();
    let out;
    let task;
    try {
      await conn.query('BEGIN');
      const t = await conn.query('SELECT * FROM tasks WHERE task_id=$1 AND active_flag=true FOR UPDATE', [req.params.id]);
      if (!t.rows.length) { const e = new Error('Task not found'); e.statusCode = 404; throw e; }
      task = t.rows[0];
      if (['Completed', 'Cancelled'].includes(task.status)) { const e = new Error(`This task is already ${task.status}.`); e.statusCode = 400; throw e; }
      const mine = [task.assigned_to_id, task.created_by_id].includes(req.user.emp_id);
      if (!approver && !mine) { const e = new Error('You can request cancellation only for your own tasks.'); e.statusCode = 403; throw e; }
      const open = await conn.query(`SELECT id FROM task_cancel_requests WHERE task_id=$1 AND status='pending'`, [task.task_id]);
      const by = req.user.formal_name || req.user.name || req.user.emp_id;
      if (approver) {
        const row = { requested_by_id: req.user.emp_id, requested_by_name: by, reason };
        if (open.rows.length) {
          await conn.query(
            `UPDATE task_cancel_requests SET status='approved', decided_by_id=$1, decided_by_name=$2, decision_remark=$3, decided_at=NOW() WHERE id=$4`,
            [req.user.emp_id, by, reason, open.rows[0].id]);
        } else {
          await conn.query(
            `INSERT INTO task_cancel_requests (task_id, requested_by_id, requested_by_name, reason, status, task_status_before, decided_by_id, decided_by_name, decided_at)
             VALUES ($1,$2,$3,$4,'approved',$5,$2,$3,NOW())`,
            [task.task_id, req.user.emp_id, by, reason, task.status]);
        }
        const stages = await cancelWithStages(conn, req.user, task, cancelRemark(row, null));
        out = { status: 'approved', message: `Task cancelled${stages ? ` (with ${stages} open stage${stages > 1 ? 's' : ''})` : ''}.` };
      } else {
        if (open.rows.length) { const e = new Error('A cancellation request for this task is already waiting for approval.'); e.statusCode = 409; throw e; }
        const ins = await conn.query(
          `INSERT INTO task_cancel_requests (task_id, requested_by_id, requested_by_name, reason, task_status_before)
           VALUES ($1,$2,$3,$4,$5) RETURNING id`,
          [task.task_id, req.user.emp_id, by, reason, task.status]);
        await conn.query(
          `INSERT INTO task_history (log_id,task_id,action,old_status,new_status,updated_by_id,updated_by_name,updated_at,remark)
           VALUES ($1,$2,'Cancel requested',$3,$3,$4,$5,NOW(),$6)`,
          ['LOG_' + uuidv4().replace(/-/g,'').slice(0,10), task.task_id, task.status, req.user.emp_id, by, 'Cancellation requested: ' + reason]);
        out = { status: 'pending', id: ins.rows[0].id, message: 'Request sent. The task stays in your list as "Waiting for manager approval" until the owner, manager or HR decides.' };
      }
      await conn.query('COMMIT');
    } catch (err) {
      await conn.query('ROLLBACK');
      throw err;
    } finally {
      conn.release();
    }
    if (out.status === 'pending') {
      try {
        const ap = await db.query(
          `SELECT emp_id FROM emplist WHERE status='Active' AND emp_id<>$1
              AND designation ~* '(^|[^a-z])(director|manager|hr)([^a-z]|$)'`, [req.user.emp_id]);
        for (const a of ap.rows) {
          await createNotif(a.emp_id, 'task_cancel_request', 'Task cancellation request',
            `${req.user.formal_name || req.user.name} asked to cancel "${task.work_name || task.task_id}" (${task.legal_name || task.business_name || ''}). Reason: ${reason}`, task.task_id);
        }
      } catch (e) { console.error('[task cancel] notify:', e.message); }
    }
    res.json({ success: true, ...out });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ success: false, message: 'A cancellation request for this task is already waiting for approval.' });
    if (!err.statusCode) console.error('[task cancel] request:', err);
    res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : 'Server error' });
  }
});

// PUT /api/tasks/cancel-requests/:rid {action:'approve'|'reject', remark}
router.put('/cancel-requests/:rid', authMiddleware, async (req, res) => {
  const action = String(req.body.action || '');
  const note = String(req.body.remark || '').trim().slice(0, 2000);
  if (!['approve', 'reject'].includes(action)) return res.status(400).json({ success: false, message: 'Choose approve or reject.' });
  if (action === 'reject' && note.length < 3) return res.status(400).json({ success: false, message: 'Please write why the request is rejected.' });
  try {
    await taskCancel.ensureTables();
    if (!(await taskCancel.canApprove(req.user))) return res.status(403).json({ success: false, message: 'Only the owner, a manager or HR can decide cancellation requests.' });
    const by = req.user.formal_name || req.user.name || req.user.emp_id;
    const conn = await db.pool.connect();
    let rq; let task; let stages = 0;
    try {
      await conn.query('BEGIN');
      const r = await conn.query(`SELECT * FROM task_cancel_requests WHERE id=$1 FOR UPDATE`, [req.params.rid]);
      if (!r.rows.length) { const e = new Error('Request not found'); e.statusCode = 404; throw e; }
      rq = r.rows[0];
      if (rq.status !== 'pending') { const e = new Error(`This request was already ${rq.status}.`); e.statusCode = 409; throw e; }
      const t = await conn.query('SELECT * FROM tasks WHERE task_id=$1 FOR UPDATE', [rq.task_id]);
      task = t.rows[0];
      await conn.query(
        `UPDATE task_cancel_requests SET status=$1, decided_by_id=$2, decided_by_name=$3, decision_remark=$4, decided_at=NOW() WHERE id=$5`,
        [action === 'approve' ? 'approved' : 'rejected', req.user.emp_id, by, note || null, rq.id]);
      if (action === 'approve' && task && !['Completed', 'Cancelled'].includes(task.status)) {
        stages = await cancelWithStages(conn, req.user, task, cancelRemark(rq, by, note));
      } else if (task) {
        await conn.query(
          `INSERT INTO task_history (log_id,task_id,action,old_status,new_status,updated_by_id,updated_by_name,updated_at,remark)
           VALUES ($1,$2,$3,$4,$4,$5,$6,NOW(),$7)`,
          ['LOG_' + uuidv4().replace(/-/g,'').slice(0,10), task.task_id, action === 'approve' ? 'Cancel approved' : 'Cancel rejected', task.status, req.user.emp_id, by,
           action === 'approve' ? `Cancellation approved (task already ${task.status})` : 'Cancellation rejected: ' + note]);
      }
      await conn.query('COMMIT');
    } catch (err) {
      await conn.query('ROLLBACK');
      throw err;
    } finally {
      conn.release();
    }
    const label = `"${task?.work_name || rq.task_id}"`;
    try {
      await createNotif(rq.requested_by_id, 'task_cancel_decision',
        action === 'approve' ? 'Task cancellation approved' : 'Task cancellation not approved',
        action === 'approve' ? `${by} approved cancelling ${label}.${note ? ' Note: ' + note : ''}` : `${by} did not approve cancelling ${label}. Please continue the task. Note: ${note}`,
        rq.task_id);
    } catch (e) { console.error('[task cancel] notify:', e.message); }
    res.json({ success: true, status: action === 'approve' ? 'approved' : 'rejected', stages_cancelled: stages });
  } catch (err) {
    if (!err.statusCode) console.error('[task cancel] decide:', err);
    res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : 'Server error' });
  }
});

router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const r = await db.query('SELECT * FROM tasks WHERE task_id=$1', [req.params.id]);
    if (!r.rows.length) return res.status(404).json({ success: false, message: 'Task not found' });
    const hist = await db.query('SELECT * FROM task_history WHERE task_id=$1 ORDER BY updated_at DESC', [req.params.id]);
    let job = null;
    let parent = null;
    try {
      await workFlow.ensureTables();
      const stages = await workFlow.stagesOf(null, req.params.id);
      if (stages.length) job = { stages, total: stages.length, done: stages.filter(x => ['Completed','Cancelled'].includes(x.status)).length };
      parent = await workFlow.parentOf(null, req.params.id);
    } catch (wfErr) { console.error('[work flow] task view:', wfErr.message); }
    const compliance = await db.query(
      `SELECT id, compliance_code, compliance_name, financial_year, srn
         FROM company_compliance_records
        WHERE linked_task_id=$1
        LIMIT 1`,
      [req.params.id]
    );
    let cancelRequests = [];
    try {
      await taskCancel.ensureTables();
      cancelRequests = (await db.query(`SELECT * FROM task_cancel_requests WHERE task_id=$1 ORDER BY created_at DESC`, [req.params.id])).rows;
    } catch (cErr) { console.error('[task cancel] task view:', cErr.message); }
    res.json({ success: true, task: r.rows[0], history: hist.rows, company_compliance: compliance.rows[0] || null, job, parent, cancel_requests: cancelRequests });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── POST /api/tasks (create) ──────────────────────────────────
router.post('/', authMiddleware, async (req, res) => {
  const { emp_id, name, formal_name } = req.user;
  const {
    client_id, agent_id, agent_name, legal_name, business_name,
    mobile_number, email_id, drive_link,
    work_name, work_description, priority, due_date,
    assigned_to_id, assigned_to_name,
    internal_remark, professional_fees, challan_amount, other_expense, fees_applicable,
    work_name_id, module_link,
    custom_department, custom_grouping_name, skip_stages,
  } = req.body;
  if (!work_name) return res.status(400).json({ success: false, message: 'Work name required' });
  if (!due_date) return res.status(400).json({ success: false, message: 'Due date required' });
  const now = new Date(); // real time; the id carries the IST date (utils/taskIds.js)
  const conn = await db.pool.connect();
  try {
    await conn.query('BEGIN');
    const taskId = await taskIds.nextTaskId(conn, req.user);
    const isSelf = !assigned_to_id || assigned_to_id === emp_id;
    const toId = assigned_to_id || emp_id;
    const toName = assigned_to_name || formal_name || name;
    const total = (parseFloat(professional_fees) || 0) + (parseFloat(challan_amount) || 0) + (parseFloat(other_expense) || 0);
    const moduleLinkResult = await prepareModuleLink(conn, req.user, {
      client_id: client_id || null,
      work_name,
      work_name_id: work_name_id || null,
      due_date: due_date || null,
      assigned_to_id: toId,
      assigned_to_name: toName,
      module_link,
    }, taskId);
    const workClass = await resolveWorkClassification(conn, { work_name, work_name_id });
    if (workClass.is_custom_work && custom_department) {
      // Other Work: employee picked the department manually; keep the custom
      // flag so the name still lands in the admin review queue.
      workClass.department = custom_department;
      workClass.grouping_name = custom_grouping_name || null;
    }
    await conn.query(
      `INSERT INTO tasks (task_id,created_at,created_by_id,created_by_name,assigned_to_id,assigned_to_name,client_id,agent_id,agent_name,legal_name,business_name,mobile_number,email_id,drive_link,work_name,work_description,priority,status,due_date,internal_remark,fees_applicable,challan_amount,professional_fees,other_expense,total_amount,self_assigned,billing_status,active_flag,work_name_id,work_category,grouping_name,department,is_custom_work)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'Pending',$18,$19,$20,$21,$22,$23,$24,$25,'Not Applicable',true,$26,$27,$28,$29,$30)`,
      [taskId, now, emp_id, formal_name || name, toId, toName, client_id||null, agent_id||null, agent_name||null, legal_name||null, business_name||null, mobile_number||null, email_id||null, drive_link||null, work_name, work_description||null, priority||'Medium', due_date||null, internal_remark||null, fees_applicable||null, parseFloat(challan_amount)||null, parseFloat(professional_fees)||null, parseFloat(other_expense)||null, total||null, isSelf, workClass.work_name_id, workClass.work_category, workClass.grouping_name, workClass.department, workClass.is_custom_work]
    );
    await conn.query(
      `INSERT INTO task_history (log_id,task_id,action,new_status,new_assigned_to,new_due_date,updated_by_id,updated_by_name,updated_at,remark)
       VALUES ($1,$2,'Created','Pending',$3,$4,$5,$6,NOW(),$7)`,
      [
        'LOG_' + uuidv4().replace(/-/g,'').slice(0,10),
        taskId,
        toName,
        due_date||null,
        emp_id,
        formal_name||name,
        moduleLinkResult ? `${internal_remark || ''}${internal_remark ? '\n' : ''}Linked to ${moduleLinkResult.label}` : (internal_remark||null),
      ]
    );
    // Work Flow: a work name with stages gets one stage task per stage (see services/workFlowService.js).
    let stagesCreated = [];
    if (!skip_stages) {
      await workFlow.ensureDefaults(conn, req.user.organization_id);
      const flow = await workFlow.findFlowForWork(conn, req.user.organization_id, work_name);
      if (flow) {
        const parentRow = (await conn.query('SELECT * FROM tasks WHERE task_id=$1', [taskId])).rows[0];
        stagesCreated = await workFlow.applyFlow(conn, req.user, parentRow, flow, null, { financial_year: req.body.financial_year || null });
      }
    }
    await conn.query('COMMIT');
    try {
      await recordWorkActivity({
        user: req.user,
        taskId,
        activityType: 'task_created',
        description: `Task created: ${work_name}`,
        metadata: { assigned_to_id: toId, self_assigned: isSelf, due_date },
      });
    } catch (activityErr) {
      console.error('[Performance] task create activity:', activityErr.message);
    }
    evaluateEmployee(toId).catch(error => {
      console.error('[Employee Monitor] task assignment evaluation:', error.message);
    });
    // ── Notification: task assigned ──────────────────────────
    if (!isSelf) {
      await createNotif(
        toId, 'task_assigned',
        '📋 Naya Task Assign Hua',
        `"${work_name}" has been assigned to you by ${formal_name || name}${due_date ? '. Due: ' + new Date(due_date).toLocaleDateString('en-IN', {day:'2-digit',month:'short',year:'numeric'}) : ''}`,
        taskId
      );
    }
    res.json({ success: true, message: (moduleLinkResult ? 'Task created and linked!' : 'Task created!') + (stagesCreated.length ? ` ${stagesCreated.length} stages created.` : ''), task_id: taskId, module_link: moduleLinkResult || null, stages: stagesCreated });
  } catch (err) {
    try { await conn.query('ROLLBACK'); } catch {}
    console.error(err);
    res.status(err.statusCode || 500).json({ success: false, message: err.message || 'Server error', existing_task_id: err.existing_task_id || null });
  } finally {
    conn.release();
  }
});

// ── Work Flow: when the last open stage of a job is completed, the job completes too, and so on
// upward (Annual Filing > AOC-4 Filing > stages). A job linked to a company compliance record
// needs an SRN: it closes only when one is known (given with this update or already on the record).
async function autoCloseJobs(conn, user, childTaskId, srnUdin) {
  const closed = [];
  let current = childTaskId;
  for (let depth = 0; depth < 5; depth++) {
    const link = await conn.query(`SELECT parent_task_id FROM task_stage_links WHERE child_task_id=$1 LIMIT 1`, [current]);
    if (!link.rows.length) break;
    const parentId = link.rows[0].parent_task_id;
    const open = await conn.query(
      `SELECT 1 FROM task_stage_links l JOIN tasks t ON t.task_id=l.child_task_id AND t.active_flag=true
        WHERE l.parent_task_id=$1 AND t.status NOT IN ('Completed','Cancelled') LIMIT 1`, [parentId]);
    if (open.rows.length) break;
    const pr = await conn.query(`SELECT * FROM tasks WHERE task_id=$1 AND active_flag=true FOR UPDATE`, [parentId]);
    const parent = pr.rows[0];
    if (!parent || ['Completed', 'Cancelled'].includes(parent.status)) break;
    const comp = await conn.query(`SELECT srn FROM company_compliance_records WHERE linked_task_id=$1 LIMIT 1`, [parentId]);
    const srn = String(srnUdin || comp.rows[0]?.srn || '').trim();
    if (comp.rows.length && !srn) break;
    const remark = 'Saare stages complete (auto)' + (srn ? `. SRN/UDIN: ${srn}` : '');
    await conn.query(
      `UPDATE tasks SET status='Completed', completion_remark=COALESCE(completion_remark,$1), completion_date=COALESCE(completion_date,$2::date),
              last_updated_at=NOW(), last_updated_by_id=$3, last_updated_by_name=$4 WHERE task_id=$5`,
      [remark, todayIST(), user.emp_id, user.formal_name || user.name, parentId]);
    await conn.query(
      `INSERT INTO task_history (log_id,task_id,action,old_status,new_status,updated_by_id,updated_by_name,updated_at,remark)
       VALUES ($1,$2,'Updated',$3,'Completed',$4,$5,NOW(),$6)`,
      ['LOG_' + uuidv4().replace(/-/g,'').slice(0,10), parentId, parent.status, user.emp_id, user.formal_name || user.name, remark]);
    const syncTask = { ...parent, status: parent.status };
    await syncGSTForTaskStatus(conn, syncTask, 'Completed', user, remark);
    await syncIncomeTaxForTaskStatus(conn, syncTask, 'Completed', user, remark);
    await syncComplianceForTaskStatus(conn, syncTask, 'Completed', user, remark, srn || null);
    await syncPFESICForTaskStatus(conn, syncTask, 'Completed', user, remark, srn || null);
    await syncTrademarkForTaskStatus(conn, parentId, 'Completed', user);
    closed.push(parentId);
    current = parentId;
    srnUdin = null; // an SRN belongs to the job it was given for, not to the jobs above it
  }
  return closed;
}

// ── PUT /api/tasks/:id (update) ───────────────────────────────
router.put('/:id', authMiddleware, async (req, res) => {
  const { emp_id, name, formal_name } = req.user;
  const taskId = req.params.id;
  const { status, priority, due_date, assigned_to_id, assigned_to_name, internal_remark, client_pending_remark, completion_remark, next_followup_date, drive_link, professional_fees, challan_amount, other_expense, fees_applicable, srn_udin } = req.body;
  let old;
  let meaningfulChange = null;
  let autoClosed = [];
  try {
    const conn = await db.pool.connect();
    try {
      await conn.query('BEGIN');
      const existing = await conn.query('SELECT * FROM tasks WHERE task_id=$1 FOR UPDATE', [taskId]);
      if (!existing.rows.length) {
        const err = new Error('Task not found');
        err.statusCode = 404;
        throw err;
      }
      old = existing.rows[0];
      if (status === 'Cancelled' && old.status !== 'Cancelled' && !(await taskCancel.canApprove(req.user))) {
        const err = new Error('Employees cannot cancel a task directly. Use "Request cancellation" with a reason; the owner, manager or HR will approve it.');
        err.statusCode = 403;
        throw err;
      }
      meaningfulChange = meaningfulTaskChange(old, req.body);
      if (assigned_to_id && assigned_to_id !== old.assigned_to_id && !due_date && !old.due_date) {
        const err = new Error('Due date required before reassigning task');
        err.statusCode = 400;
        throw err;
      }
      // Moving a due date later needs a reason, so the report can show why.
      if (due_date && old.due_date) {
        const oldDue = new Date(old.due_date).toISOString().slice(0, 10);
        const newDue = String(due_date).slice(0, 10);
        if (newDue > oldDue && !String(internal_remark || client_pending_remark || '').trim()) {
          const err = new Error('Please give a reason (in the remark) for extending the due date');
          err.statusCode = 400;
          throw err;
        }
      }
      let linkedCompliance = null;
      await workFlow.ensureTables();
      if (status === 'Completed') {
        // A job (task with stages) closes only when every stage is done.
        const openStages = await conn.query(
          `SELECT l.stage_name FROM task_stage_links l
             JOIN tasks t ON t.task_id = l.child_task_id AND t.active_flag = true
            WHERE l.parent_task_id=$1 AND t.status NOT IN ('Completed','Cancelled')`,
          [taskId]
        );
        if (openStages.rows.length) {
          const err = new Error(`Please complete all stages first: ${openStages.rows.length} remaining (${openStages.rows.slice(0, 3).map(x => x.stage_name).join(', ')}${openStages.rows.length > 3 ? ', ...' : ''})`);
          err.statusCode = 400;
          throw err;
        }
        const completionText = String(completion_remark || '').trim();
        if (!completionText) {
          const err = new Error('Completion remarks required before completing task');
          err.statusCode = 400;
          throw err;
        }
        const compRes = await conn.query(
          `SELECT id, compliance_code, compliance_name, srn
             FROM company_compliance_records
            WHERE linked_task_id=$1
            FOR UPDATE`,
          [taskId]
        );
        linkedCompliance = compRes.rows[0] || null;
        if (linkedCompliance && !String(srn_udin || linkedCompliance.srn || '').trim()) {
          const err = new Error('SRN/UDIN required before completing company compliance task');
          err.statusCode = 400;
          throw err;
        }
      }
      const professionalFees = optionalAmount(professional_fees);
      const challanAmount = optionalAmount(challan_amount);
      const otherExpense = optionalAmount(other_expense);
      const total = (professionalFees ?? Number(old.professional_fees || 0)) + (challanAmount ?? Number(old.challan_amount || 0)) + (otherExpense ?? Number(old.other_expense || 0));
      const completionDate = status && ['Completed','Cancelled'].includes(status) && !old.completion_date ? todayIST() : old.completion_date;
      await conn.query(
        `UPDATE tasks SET status=COALESCE($1,status), priority=COALESCE($2,priority), due_date=COALESCE($3::date,due_date), assigned_to_id=COALESCE($4,assigned_to_id), assigned_to_name=COALESCE($5,assigned_to_name), internal_remark=COALESCE($6,internal_remark), client_pending_remark=COALESCE($7,client_pending_remark), completion_remark=COALESCE($8,completion_remark), next_followup_date=COALESCE($9::date,next_followup_date), drive_link=COALESCE($10,drive_link), professional_fees=COALESCE($11,professional_fees), challan_amount=COALESCE($12,challan_amount), other_expense=COALESCE($13,other_expense), total_amount=$14, fees_applicable=COALESCE($15,fees_applicable), completion_date=$16, last_updated_at=NOW(), last_updated_by_id=$17, last_updated_by_name=$18 WHERE task_id=$19`,
        [status||null, priority||null, due_date||null, assigned_to_id||null, assigned_to_name||null, internal_remark||null, client_pending_remark||null, completion_remark||null, next_followup_date||null, drive_link||null, professionalFees, challanAmount, otherExpense, total||null, fees_applicable||null, completionDate||null, emp_id, formal_name||name, taskId]
      );
      if (assigned_to_id && assigned_to_id !== old.assigned_to_id) {
        // Job passed to someone else: open stages still with the old person go along.
        await conn.query(
          `UPDATE tasks SET assigned_to_id=$1, assigned_to_name=$2, last_updated_at=NOW(), last_updated_by_id=$3, last_updated_by_name=$4
            WHERE task_id IN (SELECT child_task_id FROM task_stage_links WHERE parent_task_id=$5)
              AND assigned_to_id=$6 AND status NOT IN ('Completed','Cancelled') AND active_flag=true`,
          [assigned_to_id, assigned_to_name || null, emp_id, formal_name || name, taskId, old.assigned_to_id]
        );
      }
      await conn.query(
        `INSERT INTO task_history (log_id,task_id,action,old_status,new_status,old_assigned_to,new_assigned_to,old_due_date,new_due_date,updated_by_id,updated_by_name,updated_at,remark)
         VALUES ($1,$2,'Updated',$3,$4,$5,$6,$7,$8,$9,$10,NOW(),$11)`,
        ['LOG_' + uuidv4().replace(/-/g,'').slice(0,10), taskId, old.status, status||old.status, old.assigned_to_name, assigned_to_name||old.assigned_to_name, old.due_date, due_date||old.due_date, emp_id, formal_name||name, internal_remark||completion_remark||null]
      );
      if (status && status !== old.status) {
        const syncRemark = completion_remark || client_pending_remark || internal_remark || null;
        await syncGSTForTaskStatus(
          conn,
          { ...old, assigned_to_id: assigned_to_id || old.assigned_to_id, status: old.status },
          status,
          req.user,
          syncRemark
        );
        await syncIncomeTaxForTaskStatus(
          conn,
          { ...old, assigned_to_id: assigned_to_id || old.assigned_to_id, status: old.status },
          status,
          req.user,
          syncRemark
        );
        await syncComplianceForTaskStatus(
          conn,
          { ...old, assigned_to_id: assigned_to_id || old.assigned_to_id, status: old.status },
          status,
          req.user,
          syncRemark,
          srn_udin
        );
        await syncPFESICForTaskStatus(
          conn,
          { ...old, assigned_to_id: assigned_to_id || old.assigned_to_id, status: old.status },
          status,
          req.user,
          syncRemark,
          srn_udin
        );
        await syncTrademarkForTaskStatus(conn, old.task_id, status, req.user);
      }
      if (status === 'Completed' && status !== old.status) {
        autoClosed = await autoCloseJobs(conn, req.user, taskId, srn_udin);
      }
      await conn.query('COMMIT');
    } catch (err) {
      await conn.query('ROLLBACK');
      throw err;
    } finally {
      conn.release();
    }
    const newAssignee = assigned_to_id || old.assigned_to_id;
    const newAssigneeName = assigned_to_name || old.assigned_to_name;
    const taskLabel = `"${old.work_name || old.task_id}"`;
    const byName = formal_name || name;
    if (meaningfulChange) {
      try {
        await recordWorkActivity({
          user: req.user,
          taskId,
          activityType: meaningfulChange.activityType,
          description: `${old.work_name || taskId}: ${meaningfulChange.changedFields.join(', ')} updated`,
          metadata: {
            changed_fields: meaningfulChange.changedFields,
            old_status: old.status,
            new_status: status || old.status,
          },
        });
      } catch (activityErr) {
        console.error('[Performance] task update activity:', activityErr.message);
      }
    }
    const affectedEmployees = new Set([old.assigned_to_id, assigned_to_id].filter(Boolean));
    for (const affectedEmpId of affectedEmployees) {
      evaluateEmployee(affectedEmpId).catch(error => {
        console.error('[Employee Monitor] task update evaluation:', error.message);
      });
    }

    // ── Notification: reassigned ──────────────────────────────
    if (assigned_to_id && assigned_to_id !== old.assigned_to_id) {
      // Notify new assignee
      await createNotif(
        assigned_to_id, 'task_reassigned',
        '🔄 Task Aapko Reassign Hua',
        `${taskLabel} has been assigned to you by ${byName}${due_date ? '. Due: ' + new Date(due_date||old.due_date).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}) : ''}`,
        taskId
      );
      // Notify old assignee
      if (old.assigned_to_id && old.assigned_to_id !== emp_id) {
        await createNotif(
          old.assigned_to_id, 'task_reassigned',
          '🔄 Task Reassign Hua',
          `${taskLabel} has been reassigned to ${newAssigneeName} by ${byName}`,
          taskId
        );
      }
    }

    // ── Notification: status changed (notify creator if someone else updated) ──
    if (status && status !== old.status && old.created_by_id && old.created_by_id !== emp_id) {
      const statusLabels = { 'Completed': '✅ Complete', 'Cancelled': '❌ Cancel', 'Pending by Client': '⏳ Client Pending' };
      await createNotif(
        old.created_by_id, 'task_status',
        `${statusLabels[status] || '📝 Status Update'}: ${taskLabel}`,
        `${taskLabel} status changed to "${status}" by ${byName}`,
        taskId
      );
    }

    // ── Work Flow: a stage finished -> tell the job's owner and whoever has the next stage ──
    let nextStage = null;
    if (status === 'Completed' && status !== old.status) {
      try {
        const job = await workFlow.parentOf(null, taskId);
        const open = job ? (await workFlow.stagesOf(null, job.parent_task_id)).filter(x => !['Completed','Cancelled'].includes(x.status)) : [];
        const next = open.find(x => !x.is_extra) || open[0];
        if (next) {
          nextStage = { task_id: next.task_id, stage_name: next.stage_name, assigned_to_id: next.assigned_to_id, assigned_to_name: next.assigned_to_name };
          if (next.assigned_to_id && next.assigned_to_id !== emp_id) {
            await createNotif(
              next.assigned_to_id, 'task_status',
              `▶ Aapki baari: ${next.stage_name}`,
              `"${job.work_name}" (${job.legal_name || job.business_name || job.parent_task_id}): stage "${job.stage_name}" was completed by ${byName}. "${next.stage_name}" is now assigned to you.`,
              next.task_id
            );
          }
        }
        if (job && job.assigned_to_id && job.assigned_to_id !== emp_id) {
          const left = open.length;
          await createNotif(
            job.assigned_to_id, 'task_status',
            `✅ Stage complete: ${job.stage_name}`,
            `"${job.work_name}" (${job.legal_name || job.business_name || job.parent_task_id}) : stage "${job.stage_name}" was completed by ${byName}. ${left ? left + ' stage(s) remaining.' : 'All stages are done; the job can now be completed.'}`,
            job.parent_task_id
          );
        }
      } catch (wfErr) { console.error('[work flow] stage notify:', wfErr.message); }
    }

    const nextText = nextStage ? ` Agla stage: ${nextStage.stage_name}${nextStage.assigned_to_name ? ' (' + nextStage.assigned_to_name + ')' : ''}.` : '';
    res.json({ success: true, message: (autoClosed.length ? `Task updated. All stages are done, so job ${autoClosed.join(', ')} is also complete.` : 'Task updated!') + nextText, auto_completed: autoClosed, next_stage: nextStage });
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : 'Server error' });
  }
});

module.exports = router;
