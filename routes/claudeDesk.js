// Claude Desk, the side people use (see services/claudeDeskService.js):
// employees answer Claude's check-ins; owner / manager read the Claude Report and leave
// instructions for Claude. Claude's own side is in routes/claude.js under /api/claude/desk.
const express = require('express');
const db = require('../db');
const authMiddleware = require('../middleware/auth');
const desk = require('../services/claudeDeskService');
const workPoints = require('../utils/workPoints');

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
    if (req.user.is_claude || !['employee', 'admin'].includes(req.user.user_type)) return res.json({ success: true, checkins: [] });
    const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
    // Owner / admin logins (emp_id = admin username) only get questions sent to them; no attendance.
    if (req.user.user_type === 'admin') {
      const q = await db.query(
        `SELECT id, to_char(checkin_date,'YYYY-MM-DD') AS checkin_date, kind, title, message, payload, created_at
           FROM claude_checkins WHERE organization_id=$1 AND emp_id=$2 AND status='open'
            AND (kind <> 'training' OR (checkin_date = $3::date AND ($4::int BETWEEN 11 AND 16 OR payload->>'show_now' = 'true')))
          ORDER BY created_at ASC LIMIT 10`,
        [req.user.organization_id, req.user.emp_id, today, new Date(Date.now() + 19800000).getUTCHours()]
      );
      return res.json({ success: true, today, punched_in: true, punched_out: false, checkins: q.rows.map(hideQuizAnswers) });
    }
    const [r, p] = await Promise.all([
      db.query(
        `SELECT id, to_char(checkin_date,'YYYY-MM-DD') AS checkin_date, kind, title, message, payload, created_at
           FROM claude_checkins
          WHERE organization_id=$1 AND emp_id=$2 AND status='open'
            -- Training / compliance updates (Gupta, 22 Dec): only on their own day, 11 AM to 5 PM IST,
            -- so they never get in the way of punch IN / OUT.
            AND (kind <> 'training' OR (checkin_date = $3::date AND ($4::int BETWEEN 11 AND 16 OR payload->>'show_now' = 'true')))
          ORDER BY created_at ASC LIMIT 10`,
        [req.user.organization_id, req.user.emp_id, today, new Date(Date.now() + 19800000).getUTCHours()]
      ),
      // Popups wait until the employee has marked IN today (Gupta, 22 Dec).
      db.query(`SELECT action FROM attendance_log WHERE emp_id=$1 AND date::date=$2`, [req.user.emp_id, today])
        .catch(() => ({ rows: [] })),
    ]);
    res.json({
      success: true,
      today,
      punched_in: p.rows.some((x) => x.action === 'IN'),
      punched_out: p.rows.some((x) => x.action === 'OUT'),
      checkins: r.rows.map(hideQuizAnswers),
    });
  } catch (err) {
    console.error('claude desk my:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── Training quiz ─────────────────────────────────────────
// payload.questions [{q, options[], answer (index), explain}] (old single payload.quiz still works).
// The answers never go to the browser before the quiz is submitted; the server scores it.
const QUIZ_POINTS = 2;
function quizQuestions(pl) {
  const list = Array.isArray(pl && pl.questions) ? pl.questions : (pl && pl.quiz && pl.quiz.q ? [pl.quiz] : []);
  return list.filter((x) => x && x.q && Array.isArray(x.options) && x.options.length >= 2).slice(0, 6);
}
function hideQuizAnswers(row) {
  if (row.kind !== 'training' || !row.payload) return row;
  const pl = { ...row.payload };
  const qs = quizQuestions(pl);
  delete pl.quiz; delete pl.result;
  pl.questions = qs.map((x) => ({ q: x.q, options: x.options }));
  return { ...row, payload: pl };
}

// ── POST /api/claude-desk/my/:id/quiz ── employee submits the training quiz {answers: [option index, ...]}
router.post('/my/:id/quiz', authMiddleware, ready, async (req, res) => {
  try {
    const r = await db.query(
      `SELECT id, payload FROM claude_checkins
        WHERE id=$1 AND organization_id=$2 AND emp_id=$3 AND kind='training' AND status='open'`,
      [req.params.id, req.user.organization_id, req.user.emp_id]
    );
    if (!r.rows.length) return res.status(404).json({ success: false, message: 'Quiz not found or already submitted.' });
    const pl = r.rows[0].payload || {};
    const qs = quizQuestions(pl);
    const answers = Array.isArray(req.body?.answers) ? req.body.answers.map((a) => Number(a)) : [];
    if (!qs.length || answers.length !== qs.length || answers.some((a, i) => !Number.isInteger(a) || a < 0 || a >= qs[i].options.length)) {
      return res.status(400).json({ success: false, message: 'Please answer every question.' });
    }
    const review = qs.map((x, i) => ({ q: x.q, options: x.options, answer: Number(x.answer), picked: answers[i], correct: answers[i] === Number(x.answer), explain: x.explain || '' }));
    const correct = review.filter((x) => x.correct).length;
    const points = correct * QUIZ_POINTS;
    const result = { answers, correct, total: qs.length, points, at: new Date().toISOString() };
    const reason = `Quiz: ${correct}/${qs.length} correct (+${points} points)`;
    const u = await db.query(
      `UPDATE claude_checkins SET reason=$1, reason_at=NOW(), status='answered', updated_at=NOW(),
              payload = COALESCE(payload, '{}'::jsonb) || jsonb_build_object('result', $2::jsonb)
        WHERE id=$3 AND organization_id=$4 AND emp_id=$5 AND status='open' RETURNING id`,
      [reason, JSON.stringify(result), req.params.id, req.user.organization_id, req.user.emp_id]
    );
    if (!u.rows.length) return res.status(409).json({ success: false, message: 'Quiz already submitted.' });
    res.json({ success: true, correct, total: qs.length, points, review });
  } catch (err) {
    console.error('claude desk quiz:', err.message);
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
          AND NOT (kind = 'training' AND (payload ? 'questions' OR payload ? 'quiz'))
        RETURNING id`,
      [reason, req.params.id, req.user.organization_id, req.user.emp_id]
    );
    if (!r.rows.length) {
      // An old page (loaded before the quiz) sends a plain answer for a quiz: ask for a refresh.
      const q = await db.query(`SELECT 1 FROM claude_checkins WHERE id=$1 AND organization_id=$2 AND emp_id=$3 AND status='open' AND kind='training'`,
        [req.params.id, req.user.organization_id, req.user.emp_id]).catch(() => ({ rows: [] }));
      if (q.rows.length) return res.status(409).json({ success: false, message: 'This update now has a quiz. Please refresh the page (press F5) to take it.' });
      return res.status(404).json({ success: false, message: 'Check-in not found or already answered.' });
    }
    res.json({ success: true });
  } catch (err) {
    console.error('claude desk reason:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── Fun side: streaks, badges and the weekly leaderboard ──────
// Points (Mon-Sat, IST): see pointsBetween and utils/workPoints.js.
const ONTIME = '10:20:59';
// The contest started on Monday 14 Dec 2026. Since 19 Dec (Gupta) a contest week runs from
// Saturday 3:00 PM IST, when the winner is announced, to the next Saturday 3:00 PM IST.
const CONTEST_START = '2026-12-14';
const CONTEST_START_TS = Date.parse('2026-12-14T00:00:00+05:30');
const WEEK_MS = 7 * 86400000;
// Start (ms) of the contest week weeksAgo back from now (0 = the running week).
function weekStartMs(weeksAgo = 0) {
  const ist = new Date(Date.now() + 19800000);
  // latest Saturday 15:00 IST at or before now
  let sat = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 15, 0, 0) - 19800000;
  const dow = ist.getUTCDay(); // Saturday = 6
  sat -= ((dow + 1) % 7) * 86400000;
  if (sat > Date.now()) sat -= WEEK_MS;
  return sat - weeksAgo * WEEK_MS;
}
function weekRange(weeksAgo = 0) {
  const s = weekStartMs(weeksAgo);
  return [Math.max(s, CONTEST_START_TS), s + WEEK_MS];
}
function lastWeekCounts() { return weekRange(1)[1] > CONTEST_START_TS; }

// Date helpers (IST, YYYY-MM-DD).
function istToday() { return new Date(Date.now() + 19800000).toISOString().slice(0, 10); }
function addDays(d, n) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function mondayOf(d) { const x = new Date(d + 'T00:00:00Z'); return addDays(d, -((x.getUTCDay() + 6) % 7)); }
function monthStart(d, monthsAgo = 0) { const x = new Date(d + 'T00:00:00Z'); return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() - monthsAgo, 1)).toISOString().slice(0, 10); }

// Points of every active employee between t0 (incl.) and t1 (excl.): ms timestamps, or IST dates (YYYY-MM-DD).
// A day's attendance belongs to the period that holds noon IST of that day.
const toTs = (v) => (typeof v === 'number' ? new Date(v).toISOString() : v + 'T00:00:00+05:30');
async function pointsBetween(org, t0, t1) {
  const d0 = toTs(t0), d1 = toTs(t1);
  // Effort-based (Gupta, 16 Dec): each completed task earns 1-10 points by the kind of work
  // (utils/workPoints.js), +1 if done by its due date; training quiz: 2 per correct answer; updates: 1 per task per day (creating
  // a task is not an update; a task that ends Cancelled earns nothing); +2 per day in by 10:20.
  const [base, done] = await Promise.all([
    db.query(
      `WITH wk AS (SELECT $2::timestamptz AS d0, $3::timestamptz AS d1),
       emp AS (SELECT emp_id, COALESCE(formal_name, name) AS name FROM emplist
                 WHERE status='Active' AND emp_id NOT IN ('PTP-0001','PTP-0002') AND emp_id NOT ILIKE 'ZZ%'),
       upd AS (SELECT x.emp_id, COUNT(*)::int AS n FROM (
                 SELECT DISTINCT h.updated_by_id AS emp_id, h.task_id, (h.updated_at AT TIME ZONE 'Asia/Kolkata')::date AS d
                   FROM task_history h, wk
                  WHERE COALESCE(h.action,'') <> 'Created'
                    AND NOT EXISTS (SELECT 1 FROM claude_task_points dp WHERE dp.task_id = h.task_id AND dp.kind = 'duplicate')
                    -- Cancelled tasks earn nothing, not even for updates made before the cancel (Gupta, 22 Dec).
                    AND NOT EXISTS (SELECT 1 FROM tasks ct WHERE ct.task_id = h.task_id AND ct.status = 'Cancelled')
                    AND h.updated_at >= wk.d0 AND h.updated_at < wk.d1) x GROUP BY 1),
       att AS (SELECT a.emp_id, COUNT(*) FILTER (WHERE a.first_in IS NOT NULL AND a.first_in::time <= $1::time)::int AS on_time_days,
                      COUNT(*)::int AS days
                 FROM daily_attendance a, wk
                WHERE ((a.date::date + time '12:00') AT TIME ZONE 'Asia/Kolkata') >= wk.d0
                  AND ((a.date::date + time '12:00') AT TIME ZONE 'Asia/Kolkata') < wk.d1 GROUP BY 1),
       -- Training quiz (Gupta, 23 Dec): 2 points per correct answer, counted when submitted.
       qz AS (SELECT c.emp_id, SUM(COALESCE((c.payload->'result'->>'points')::int, 0))::int AS n
                FROM claude_checkins c, wk
               WHERE c.kind = 'training' AND c.payload ? 'result'
                 AND c.reason_at >= wk.d0 AND c.reason_at < wk.d1 GROUP BY 1)
       SELECT emp.emp_id, emp.name, COALESCE(upd.n,0) AS updates,
              COALESCE(att.on_time_days,0) AS on_time_days, COALESCE(att.days,0) AS days,
              COALESCE(qz.n,0) AS quiz_points
         FROM emp LEFT JOIN upd USING (emp_id) LEFT JOIN att USING (emp_id) LEFT JOIN qz USING (emp_id)`, [ONTIME, d0, d1]),
    // only tasks the assignee completed themselves (bulk completions by admin/Claude don't count)
    db.query(
      `WITH wk AS (SELECT $1::timestamptz AS d0, $2::timestamptz AS d1)
       SELECT DISTINCT ON (t.task_id) t.assigned_to_id AS emp_id, t.task_id, t.work_name, t.completion_remark,
              (t.due_date IS NULL OR t.completion_date <= t.due_date) AS on_time,
              (t.due_date IS NOT NULL AND t.completion_date <= t.due_date) AS on_time_bonus,
              EXISTS (SELECT 1 FROM task_stage_links l WHERE l.parent_task_id = t.task_id) AS is_job,
              p.points AS override, p.kind AS override_kind
         FROM tasks t
         JOIN task_history h ON h.task_id = t.task_id AND h.new_status = 'Completed' AND h.updated_by_id = t.assigned_to_id
         LEFT JOIN claude_task_points p ON p.task_id = t.task_id, wk
        WHERE t.status='Completed' AND t.active_flag=true
          AND h.updated_at >= wk.d0 AND h.updated_at < wk.d1`, [d0, d1]),
  ]);
  const per = new Map();
  for (const t of done.rows) {
    const e = per.get(t.emp_id) || { completed: 0, completed_on_time: 0, work_points: 0 };
    e.completed++;
    if (t.on_time) e.completed_on_time++;
    e.work_points += workPoints.taskPoints(t).points;
    per.set(t.emp_id, e);
  }
  return base.rows.map((r) => {
    const e = per.get(r.emp_id) || { completed: 0, completed_on_time: 0, work_points: 0 };
    return { ...r, ...e, points: r.updates + e.work_points + 2 * r.on_time_days + (r.quiz_points || 0) };
  }).sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
}

// weeksAgo 0 = this week, 1 = last week (Saturday 3 PM to Saturday 3 PM).
function weekPoints(org, weeksAgo = 0) {
  const [t0, t1] = weekRange(weeksAgo);
  return pointsBetween(org, t0, t1);
}
// monthsAgo 0 = this month, 1 = last month (never before the contest started).
function monthPoints(org, monthsAgo = 0) {
  const m0 = monthStart(istToday(), monthsAgo);
  const d0 = m0 < CONTEST_START ? CONTEST_START : m0;
  return pointsBetween(org, d0, monthStart(istToday(), monthsAgo - 1));
}
// All points since the contest started: decides the level.
function totalPoints(org) { return pointsBetween(org, CONTEST_START, addDays(istToday(), 1)); }

// Levels by total points since the contest started.
const LEVELS = [
  { name: 'Bronze', icon: '🥉', at: 0 },
  { name: 'Silver', icon: '🥈', at: 100 },
  { name: 'Gold', icon: '🥇', at: 300 },
  { name: 'Platinum', icon: '💎', at: 700 },
];
function levelFor(total) {
  let i = 0;
  while (i + 1 < LEVELS.length && total >= LEVELS[i + 1].at) i++;
  const next = LEVELS[i + 1] || null;
  return { name: LEVELS[i].name, icon: LEVELS[i].icon, total, next: next && { name: next.name, icon: next.icon, at: next.at, need: next.at - total } };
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
    const org = req.user.organization_id;
    const [board, last, month, total] = await Promise.all([weekPoints(org), weekPoints(org, 1), monthPoints(org), totalPoints(org)]);
    const top = board.filter((r) => r.points > 0).slice(0, 5).map((r) => ({ name: r.name, points: r.points }));
    const last_week_star = lastWeekCounts() && last[0] && last[0].points > 0 ? { name: last[0].name, points: last[0].points } : null;
    const month_top = month.filter((r) => r.points > 0).slice(0, 3).map((r) => ({ name: r.name, points: r.points }));
    if (req.user.user_type !== 'employee' || req.user.is_claude) return res.json({ success: true, top, last_week_star, month_top });
    const me = board.find((r) => r.emp_id === req.user.emp_id) || null;
    const st = await streaks(req.user.emp_id);
    const myTotal = (total.find((r) => r.emp_id === req.user.emp_id) || {}).points || 0;
    const mi = month.findIndex((r) => r.emp_id === req.user.emp_id);
    const my_month = mi >= 0 ? { points: month[mi].points } : null;
    // Employees see the race without names or their own rank (Gupta, 22 Dec): the winner is
    // revealed only in the Saturday 3 PM announcement. Owner / manager still see the names.
    const hide = (rows) => rows.map((r) => ({ name: '???', points: r.points }));
    res.json({ success: true, me, ...st, badges: badges(me, st), top: hide(top), last_week_star, month_top: hide(month_top), my_month, level: me ? levelFor(myTotal) : null, names_hidden: true });
  } catch (err) {
    console.error('claude desk stats:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/claude-desk/leaderboard ── full week board (owner / manager)
router.get('/leaderboard', authMiddleware, ready, viewerOnly, async (req, res) => {
  try {
    const org = req.user.organization_id;
    const period = String(req.query.period || (req.query.week === 'last' ? 'lastweek' : 'week'));
    const pick = { week: () => weekPoints(org), lastweek: () => weekPoints(org, 1), month: () => monthPoints(org), lastmonth: () => monthPoints(org, 1) };
    const [board, total] = await Promise.all([(pick[period] || pick.week)(), totalPoints(org)]);
    const tot = new Map(total.map((r) => [r.emp_id, r.points]));
    res.json({ success: true, period: pick[period] ? period : 'week', board: board.map((r) => ({ ...r, level: levelFor(tot.get(r.emp_id) || 0) })) });
  } catch (err) {
    console.error('claude desk leaderboard:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/claude-desk/task-points/:taskId ── how many points a task is worth (any logged-in user)
router.get('/task-points/:taskId', authMiddleware, ready, async (req, res) => {
  try {
    const r = await db.query(
      `SELECT t.task_id, t.work_name, t.completion_remark, t.status,
              EXISTS (SELECT 1 FROM task_stage_links l WHERE l.parent_task_id = t.task_id) AS is_job,
              p.points AS override, p.set_by_name, p.reason, p.kind
         FROM tasks t LEFT JOIN claude_task_points p ON p.task_id = t.task_id
        WHERE t.task_id = $1`, [req.params.taskId]);
    if (!r.rows.length) return res.status(404).json({ success: false, message: 'Task not found' });
    const t = r.rows[0];
    const v = workPoints.taskPoints({ ...t, on_time_bonus: false });
    res.json({ success: true, task_id: t.task_id, points: v.base, is_job: t.is_job, override: t.override, set_by: t.set_by_name || null,
      reason: t.reason || null, kind: t.kind || null,
      can_edit: await desk.canViewReport(req.user) });
  } catch (err) {
    console.error('claude desk task points:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── PUT /api/claude-desk/task-points/:taskId {points|null, reason?, kind?: manual|duplicate} ── owner / manager set a task's points by hand
router.put('/task-points/:taskId', authMiddleware, ready, viewerOnly, async (req, res) => {
  try {
    const raw = req.body ? req.body.points : null;
    if (raw === null || raw === '' || raw === undefined) {
      await db.query(`DELETE FROM claude_task_points WHERE task_id=$1`, [req.params.taskId]);
      return res.json({ success: true, override: null });
    }
    const pts = Number(raw);
    if (!Number.isInteger(pts) || pts < 0 || pts > 30) return res.status(400).json({ success: false, message: 'Points must be a whole number from 0 to 30' });
    const t = await db.query(`SELECT 1 FROM tasks WHERE task_id=$1`, [req.params.taskId]);
    if (!t.rows.length) return res.status(404).json({ success: false, message: 'Task not found' });
    const kind = req.body.kind === 'duplicate' ? 'duplicate' : 'manual';
    if (kind === 'duplicate' && pts !== 0) return res.status(400).json({ success: false, message: 'A duplicate task must be set to 0 points' });
    const reason = req.body.reason ? String(req.body.reason).trim().slice(0, 1000) : null;
    await db.query(
      `INSERT INTO claude_task_points (organization_id, task_id, points, set_by_id, set_by_name, reason, kind)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (organization_id, task_id) DO UPDATE SET points=EXCLUDED.points, set_by_id=EXCLUDED.set_by_id,
         set_by_name=EXCLUDED.set_by_name, reason=EXCLUDED.reason, kind=EXCLUDED.kind, updated_at=NOW()`,
      [req.user.organization_id, req.params.taskId, pts, req.user.emp_id || req.user.username || null, req.user.formal_name || req.user.name || null, reason, kind]);
    res.json({ success: true, override: pts, kind, reason });
  } catch (err) {
    console.error('claude desk set task points:', err.message);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/claude-desk/announcement ── the announcement showing now (any logged-in user)
router.get('/announcement', authMiddleware, ready, async (req, res) => {
  try {
    const r = await db.query(
      `SELECT id, kind, title, payload FROM claude_announcements
        WHERE show_from <= NOW() AND show_until > NOW() ORDER BY show_from DESC LIMIT 1`);
    res.json({ success: true, announcement: r.rows[0] || null });
  } catch (err) {
    res.json({ success: true, announcement: null });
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
