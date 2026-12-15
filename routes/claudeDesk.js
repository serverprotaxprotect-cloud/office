// Claude Desk, the side people use (see services/claudeDeskService.js):
// employees answer Claude's check-ins; owner / manager read the Claude Report and leave
// instructions for Claude. Claude's own side is in routes/claude.js under /api/claude/desk.
const express = require('express');
const db = require('../db');
const authMiddleware = require('../middleware/auth');
const desk = require('../services/claudeDeskService');

const router = express.Router();

async function ready(req, res, next) {
  try {
    await desk.ensureTables();
    next();
  } catch (err) {
    console.error('claude desk tables:', err.message);
    res.status(503).json({ success: false, message: 'Claude Desk is not set up yet (run npm run claude-desk:migrate:apply).' });
  }
}

async function viewerOnly(req, res, next) {
  try {
    if (await desk.canViewReport(req.user)) return next();
    return res.status(403).json({ success: false, message: 'Only the owner and manager can see the Claude Report.' });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
}

// ── GET /api/claude-desk/my ── open check-ins for the logged-in employee (for the popup)
router.get('/my', authMiddleware, ready, async (req, res) => {
  try {
    if (req.user.user_type !== 'employee' || req.user.is_claude) return res.json({ success: true, checkins: [] });
    const r = await db.query(
      `SELECT id, to_char(checkin_date,'YYYY-MM-DD') AS checkin_date, kind, title, message, payload, created_at
         FROM claude_checkins
        WHERE organization_id=$1 AND emp_id=$2 AND status='open'
        ORDER BY created_at ASC LIMIT 10`,
      [req.user.organization_id, req.user.emp_id]
    );
    res.json({ success: true, checkins: r.rows });
  } catch (err) {
    console.error('claude desk my:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── POST /api/claude-desk/my/:id/reason ── employee answers a check-in {reason}
router.post('/my/:id/reason', authMiddleware, ready, async (req, res) => {
  try {
    const reason = desk.clean(req.body?.reason, 3000);
    if (reason.length < 2) return res.status(400).json({ success: false, message: 'Please write your reason (at least a few words).' });
    const r = await db.query(
      `UPDATE claude_checkins SET reason=$1, reason_at=NOW(), status='answered', updated_at=NOW()
        WHERE id=$2 AND organization_id=$3 AND emp_id=$4 AND status='open'
        RETURNING id`,
      [reason, req.params.id, req.user.organization_id, req.user.emp_id]
    );
    if (!r.rows.length) return res.status(404).json({ success: false, message: 'Check-in not found or already answered.' });
    res.json({ success: true });
  } catch (err) {
    console.error('claude desk reason:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── Fun side: streaks, badges and the weekly leaderboard ──────
// Points this week (Mon-Sat, IST): 1 per task update, 3 per task completed, 2 per on-time day (in by 10:20).
const ONTIME = '10:20:59';
// The contest started in the week of Monday 14 Dec 2026: no "last week's star" from before that.
const CONTEST_START = '2026-12-14';
function lastWeekCounts() {
  const ist = new Date(Date.now() + 19800000);
  const dow = (ist.getUTCDay() + 6) % 7; // Monday = 0
  const thisMonday = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - dow));
  const lastMonday = new Date(thisMonday.getTime() - 7 * 86400000).toISOString().slice(0, 10);
  return lastMonday >= CONTEST_START;
}

// weeksAgo 0 = this week, 1 = last week.
async function weekPoints(org, weeksAgo = 0) {
  const r = await db.query(
    `WITH wk AS (SELECT (date_trunc('week', (NOW() AT TIME ZONE 'Asia/Kolkata')))::date - 7 * $2::int AS d0,
                        (date_trunc('week', (NOW() AT TIME ZONE 'Asia/Kolkata')))::date - 7 * $2::int + 7 AS d1),
     emp AS (SELECT emp_id, COALESCE(formal_name, name) AS name FROM emplist
               WHERE status='Active' AND emp_id NOT IN ('PTP-0001','PTP-0002') AND emp_id NOT ILIKE 'ZZ%'),
     upd AS (SELECT h.updated_by_id AS emp_id, COUNT(*)::int AS n
               FROM task_history h, wk WHERE (h.updated_at AT TIME ZONE 'Asia/Kolkata')::date >= wk.d0
                AND (h.updated_at AT TIME ZONE 'Asia/Kolkata')::date < wk.d1 GROUP BY 1),
     -- only tasks the assignee completed themselves (bulk completions by admin/Claude don't count)
     done AS (SELECT t.assigned_to_id AS emp_id, COUNT(DISTINCT t.task_id)::int AS n,
                     COUNT(DISTINCT t.task_id) FILTER (WHERE t.due_date IS NULL OR t.completion_date <= t.due_date)::int AS on_time
               FROM tasks t JOIN task_history h ON h.task_id = t.task_id AND h.new_status = 'Completed'
                    AND h.updated_by_id = t.assigned_to_id, wk
              WHERE t.status='Completed' AND t.active_flag=true
                AND (h.updated_at AT TIME ZONE 'Asia/Kolkata')::date >= wk.d0
                AND (h.updated_at AT TIME ZONE 'Asia/Kolkata')::date < wk.d1 GROUP BY 1),
     att AS (SELECT a.emp_id, COUNT(*) FILTER (WHERE a.first_in IS NOT NULL AND a.first_in::time <= $1::time)::int AS on_time_days,
                    COUNT(*)::int AS days
               FROM daily_attendance a, wk WHERE a.date::date >= wk.d0 AND a.date::date < wk.d1 GROUP BY 1)
     SELECT emp.emp_id, emp.name, COALESCE(upd.n,0) AS updates, COALESCE(done.n,0) AS completed,
            COALESCE(done.on_time,0) AS completed_on_time, COALESCE(att.on_time_days,0) AS on_time_days, COALESCE(att.days,0) AS days,
            COALESCE(upd.n,0) + 3*COALESCE(done.n,0) + 2*COALESCE(att.on_time_days,0) AS points
       FROM emp LEFT JOIN upd USING (emp_id) LEFT JOIN done USING (emp_id) LEFT JOIN att USING (emp_id)
      ORDER BY points DESC, name`, [ONTIME, weeksAgo]);
  return r.rows;
}

async function streaks(empId) {
  // Working days (Mon-Sat) back from today; today counts only once it has something.
  const [upd, att] = await Promise.all([
    db.query(`SELECT DISTINCT to_char((updated_at AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d
                FROM task_history WHERE updated_by_id=$1 AND updated_at > NOW() - INTERVAL '45 days'`, [empId]),
    db.query(`SELECT to_char(date::date,'YYYY-MM-DD') AS d, (first_in IS NOT NULL AND first_in::time <= $2::time) AS ok
                FROM daily_attendance WHERE emp_id=$1 AND date::date > CURRENT_DATE - 45`, [empId, ONTIME]),
  ]);
  const updDays = new Set(upd.rows.map((r) => r.d));
  const attMap = new Map(att.rows.map((r) => [r.d, r.ok]));
  const count = (has, todayMayWait) => {
    let n = 0;
    const d = new Date(Date.now() + 5.5 * 3600e3);
    for (let i = 0; i < 45; i++, d.setUTCDate(d.getUTCDate() - 1)) {
      if (d.getUTCDay() === 0) continue;
      const k = d.toISOString().slice(0, 10);
      const v = has(k);
      if (v === null) continue;          // holiday / no record: skip, don't break
      if (v) n++;
      else if (i === 0 && todayMayWait) continue; // no update yet today: the day isn't over
      else break;
    }
    return n;
  };
  return {
    update_streak: count((k) => updDays.has(k), true),
    ontime_streak: count((k) => (attMap.has(k) ? attMap.get(k) : null)),
  };
}

function badges(me, st) {
  const out = [];
  if (st.ontime_streak >= 5) out.push({ icon: '🐦', name: 'Early Bird', why: `${st.ontime_streak} din se time par` });
  if (st.update_streak >= 5) out.push({ icon: '🔥', name: 'Update Machine', why: `${st.update_streak} din se roz update` });
  if (me && me.updates >= 25) out.push({ icon: '✍️', name: 'Remark Star', why: `is hafte ${me.updates} updates` });
  if (me && me.completed_on_time >= 5) out.push({ icon: '🥷', name: 'Deadline Ninja', why: `${me.completed_on_time} kaam time par complete` });
  if (me && me.completed >= 15) out.push({ icon: '🏁', name: 'Finisher', why: `is hafte ${me.completed} kaam complete` });
  return out;
}

// ── GET /api/claude-desk/my/stats ── my streaks, badges, points and the week's top 5
router.get('/my/stats', authMiddleware, ready, async (req, res) => {
  try {
    const [board, last] = await Promise.all([weekPoints(req.user.organization_id), weekPoints(req.user.organization_id, 1)]);
    const top = board.filter((r) => r.points > 0).slice(0, 5).map((r) => ({ name: r.name, points: r.points }));
    const last_week_star = lastWeekCounts() && last[0] && last[0].points > 0 ? { name: last[0].name, points: last[0].points } : null;
    if (req.user.user_type !== 'employee' || req.user.is_claude) return res.json({ success: true, top, last_week_star });
    const me = board.find((r) => r.emp_id === req.user.emp_id) || null;
    const st = await streaks(req.user.emp_id);
    const rank = me ? board.findIndex((r) => r.emp_id === me.emp_id) + 1 : null;
    res.json({ success: true, me: me && { ...me, rank }, ...st, badges: badges(me, st), top, last_week_star });
  } catch (err) {
    console.error('claude desk stats:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/claude-desk/leaderboard ── full week board (owner / manager)
router.get('/leaderboard', authMiddleware, ready, viewerOnly, async (req, res) => {
  try {
    res.json({ success: true, board: await weekPoints(req.user.organization_id, req.query.week === 'last' ? 1 : 0) });
  } catch (err) {
    console.error('claude desk leaderboard:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/claude-desk/access ── can this user see the Claude Report tab?
router.get('/access', authMiddleware, ready, async (req, res) => {
  try {
    res.json({ success: true, can_view_report: await desk.canViewReport(req.user) });
  } catch (err) {
    // A passing DB hiccup must not look like "no access": the page retries on 503.
    console.error('claude desk access:', err.message);
    res.status(503).json({ success: false, message: 'Please try again' });
  }
});

// ── GET /api/claude-desk/report ── reports, check-ins and instructions
// ?days=7 (check-ins window, max 60)  emp_id=<filter>
router.get('/report', authMiddleware, ready, viewerOnly, async (req, res) => {
  try {
    const org = req.user.organization_id;
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 7, 1), 60);
    const params = [org, days];
    let empFilter = '';
    if (req.query.emp_id) { params.push(String(req.query.emp_id)); empFilter = `AND emp_id=$${params.length}`; }
    const [reports, checkins, instructions] = await Promise.all([
      db.query(
        `SELECT id, to_char(report_date,'YYYY-MM-DD') AS report_date, title, body, created_at
           FROM claude_reports WHERE organization_id=$1 ORDER BY report_date DESC, id DESC LIMIT 30`,
        [org]
      ),
      db.query(
        `SELECT id, emp_id, employee_name, to_char(checkin_date,'YYYY-MM-DD') AS checkin_date, kind, title, message,
                reason, reason_at, verdict, claude_note, reviewed_at, status, created_at
           FROM claude_checkins
          WHERE organization_id=$1 AND checkin_date >= (CURRENT_DATE - $2::int) ${empFilter}
          ORDER BY checkin_date DESC, employee_name, id DESC LIMIT 500`,
        params
      ),
      db.query(
        `SELECT id, author_name, message, claude_reply, replied_at, created_at
           FROM claude_instructions WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 50`,
        [org]
      ),
    ]);
    res.json({ success: true, reports: reports.rows, checkins: checkins.rows, instructions: instructions.rows });
  } catch (err) {
    console.error('claude desk report:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── POST /api/claude-desk/instructions ── owner / manager leaves an instruction for Claude {message}
router.post('/instructions', authMiddleware, ready, viewerOnly, async (req, res) => {
  try {
    const message = desk.clean(req.body?.message, 4000);
    if (!message) return res.status(400).json({ success: false, message: 'Write the instruction first.' });
    const u = req.user;
    const r = await db.query(
      `INSERT INTO claude_instructions (organization_id, author_id, author_name, message)
       VALUES ($1,$2,$3,$4) RETURNING id, created_at`,
      [u.organization_id, u.emp_id || u.username || String(u.id), u.formal_name || u.name || u.username, message]
    );
    res.json({ success: true, instruction: r.rows[0] });
  } catch (err) {
    console.error('claude desk instruction:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

module.exports = router;
