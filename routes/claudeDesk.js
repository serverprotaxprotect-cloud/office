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
      `SELECT id, to_char(checkin_date,'YYYY-MM-DD') AS checkin_date, kind, title, message, created_at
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
    if (reason.length < 5) return res.status(400).json({ success: false, message: 'Please write your reason (at least a few words).' });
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

// ── GET /api/claude-desk/access ── can this user see the Claude Report tab?
router.get('/access', authMiddleware, ready, async (req, res) => {
  try {
    res.json({ success: true, can_view_report: await desk.canViewReport(req.user) });
  } catch (err) {
    res.json({ success: true, can_view_report: false });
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
