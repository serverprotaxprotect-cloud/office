// Work Flow master: which work names are done in stages, and the stages (services/workFlowService.js).
const express = require('express');
const db = require('../db');
const authMiddleware = require('../middleware/auth');
const workFlow = require('../services/workFlowService');

const router = express.Router();
const isAdminView = (u) => u.is_claude || (u.user_type === 'admin' && ['Director', 'Office Manager', 'HR'].includes(u.role));
const { clean } = workFlow;

router.get('/', authMiddleware, async (req, res) => {
  try {
    const flows = await workFlow.listFlows(null, req.user.organization_id);
    res.json({ success: true, flows, can_edit: isAdminView(req.user) });
  } catch (err) {
    console.error('[work flows] list:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

function readBody(body) {
  const name = clean(body.name, 200);
  const workNames = Array.isArray(body.work_names) ? body.work_names.map((x) => clean(x, 250)).filter(Boolean) : workFlow.splitNames(body.work_names);
  const stages = (Array.isArray(body.stages) ? body.stages : [])
    .map((s) => (typeof s === 'string' ? { stage_name: s } : s || {}))
    .map((s) => ({ stage_name: clean(s.stage_name, 200), department: clean(s.department, 100) || null, grouping_name: clean(s.grouping_name, 150) || null }))
    .filter((s) => s.stage_name);
  if (!name) { const e = new Error('Please enter a flow name'); e.statusCode = 400; throw e; }
  if (!workNames.length) { const e = new Error('Kam se kam ek work name do'); e.statusCode = 400; throw e; }
  if (!stages.length) { const e = new Error('Kam se kam ek stage do'); e.statusCode = 400; throw e; }
  if (stages.length > 40) { const e = new Error('A flow cannot have more than 40 stages'); e.statusCode = 400; throw e; }
  return { name, workNames, stages, description: clean(body.description, 1000) || null, enabled: body.enabled !== false };
}

async function saveFlow(req, res, flowId) {
  if (!isAdminView(req.user)) return res.status(403).json({ success: false, message: 'Access denied' });
  const conn = await db.pool.connect();
  try {
    const b = readBody(req.body || {});
    await workFlow.ensureDefaults(null, req.user.organization_id);
    await conn.query('BEGIN');
    // A work name may belong to one enabled flow only.
    const others = await conn.query(`SELECT id, name, work_names FROM work_flows WHERE enabled=true AND ($1::bigint IS NULL OR id<>$1)`, [flowId || null]);
    if (b.enabled) {
      for (const o of others.rows) {
        const clash = workFlow.splitNames(o.work_names).find((w) => b.workNames.some((x) => x.toLowerCase() === w.toLowerCase()));
        if (clash) { const e = new Error(`"${clash}" is already in flow "${o.name}"`); e.statusCode = 409; throw e; }
      }
    }
    let id = flowId;
    const by = req.user.formal_name || req.user.name;
    if (id) {
      const u = await conn.query(
        `UPDATE work_flows SET name=$1, work_names=$2, description=$3, enabled=$4, updated_at=NOW() WHERE id=$5 RETURNING id`,
        [b.name, b.workNames.join('\n'), b.description, b.enabled, id]);
      if (!u.rows.length) { const e = new Error('Flow not found'); e.statusCode = 404; throw e; }
      await conn.query(`DELETE FROM work_flow_stages WHERE flow_id=$1`, [id]);
    } else {
      const r = await conn.query(
        `INSERT INTO work_flows (organization_id, name, work_names, description, enabled, created_by_name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [req.user.organization_id, b.name, b.workNames.join('\n'), b.description, b.enabled, by]);
      id = r.rows[0].id;
    }
    let seq = 1;
    for (const s of b.stages) {
      await conn.query(
        `INSERT INTO work_flow_stages (organization_id, flow_id, seq, stage_name, department, grouping_name) VALUES ($1,$2,$3,$4,$5,$6)`,
        [req.user.organization_id, id, seq++, s.stage_name, s.department, s.grouping_name]);
    }
    await conn.query('COMMIT');
    res.json({ success: true, message: 'Work Flow saved', id });
  } catch (err) {
    try { await conn.query('ROLLBACK'); } catch {}
    if (!err.statusCode) console.error('[work flows] save:', err);
    res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : 'Server error' });
  } finally { conn.release(); }
}

router.get('/tracker', authMiddleware, async (req, res) => {
  if (!isAdminView(req.user)) return res.status(403).json({ success: false, message: 'Access denied' });
  try {
    const data = await workFlow.tracker(req.user.organization_id, req.query.flow_id);
    res.json({ success: true, ...data });
  } catch (err) {
    console.error('[work flows] tracker:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

router.post('/', authMiddleware, (req, res) => saveFlow(req, res, null));
router.put('/:id', authMiddleware, (req, res) => saveFlow(req, res, req.params.id));

module.exports = router;
