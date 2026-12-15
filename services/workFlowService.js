// Work Flow (Stages): a big piece of work (AOC-4, MGT-7, an incorporation ...) is done in
// stages, often by different people. A "work flow" lists those stages for a work name.
// When a task with that work name is created, every stage becomes its own task (a "stage
// task") linked to the main task (the "job"). Stage tasks start with the job's assignee,
// who can pass any stage on to someone else; a stage task is an ordinary task, so it shows
// in that person's list and counts for that person. Stages may run in parallel. The job can
// be completed only when every stage is done. Anyone on the job can add extra sub-tasks.
//
// Purely additive: three new tables; the tasks table is not changed.
const db = require('../db');

const tenantPolicy = (table, name) => [
  `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`,
  `DROP POLICY IF EXISTS ${name} ON ${table}`,
  `CREATE POLICY ${name} ON ${table}
    USING (current_setting('app.bypass_rls', true) = 'on' OR organization_id = current_organization_id())
    WITH CHECK (current_setting('app.bypass_rls', true) = 'on' OR organization_id = current_organization_id())`,
];

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS work_flows (
    id BIGSERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL DEFAULT current_organization_id(),
    name VARCHAR(200) NOT NULL,
    work_names TEXT NOT NULL DEFAULT '',
    description TEXT,
    enabled BOOLEAN NOT NULL DEFAULT true,
    created_by_name VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  ...tenantPolicy('work_flows', 'work_flows_tenant_policy'),

  `CREATE TABLE IF NOT EXISTS work_flow_stages (
    id BIGSERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL DEFAULT current_organization_id(),
    flow_id BIGINT NOT NULL REFERENCES work_flows(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    stage_name VARCHAR(200) NOT NULL,
    department VARCHAR(100),
    grouping_name VARCHAR(150)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_work_flow_stages_flow ON work_flow_stages (flow_id, seq)`,
  ...tenantPolicy('work_flow_stages', 'work_flow_stages_tenant_policy'),

  `CREATE TABLE IF NOT EXISTS task_stage_links (
    id BIGSERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL DEFAULT current_organization_id(),
    parent_task_id VARCHAR(60) NOT NULL,
    child_task_id VARCHAR(60) NOT NULL,
    seq INTEGER NOT NULL DEFAULT 0,
    stage_name VARCHAR(200) NOT NULL,
    flow_id BIGINT,
    is_extra BOOLEAN NOT NULL DEFAULT false,
    created_by_name VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_task_stage_links_child ON task_stage_links (organization_id, child_task_id)`,
  `CREATE INDEX IF NOT EXISTS idx_task_stage_links_parent ON task_stage_links (organization_id, parent_task_id, seq)`,
  ...tenantPolicy('task_stage_links', 'task_stage_links_tenant_policy'),
];

// Starting flows, saved for an organisation the first time it has none. The office can
// change them on the "Work Flows" page.
const DEFAULT_FLOWS = [
  {
    name: 'AOC-4 Filing',
    work_names: ['AOC-4 Filing'],
    description: 'Annual filing: financial statements (AOC-4).',
    stages: [
      ['Balance Sheet Preparation', 'CA Services', 'Accounts Department'],
      ['UDIN Collection & Verification (Audit)'],
      ['AOC-4 Attachments Preparation'],
      ['AOC-4 Form Filling (portal / excel)'],
      ['AOC-4 Attachments Review'],
      ['AOC-4 Form Review'],
      ['AOC-4 DSC Sign & Upload'],
      ['AOC-4 Payment (challan)'],
      ['AOC-4 SRN Update'],
    ],
  },
  {
    name: 'MGT-7 / MGT-7A Filing',
    work_names: ['MGT-7 Filing', 'MGT-7A Filing'],
    description: 'Annual filing: annual return (MGT-7 / MGT-7A).',
    stages: [
      ['MGT-7 Attachments Preparation'],
      ['MGT-7 Form Filling (portal / excel)'],
      ['MGT-7 Attachments Review'],
      ['MGT-7 Form Review'],
      ['MGT-7 DSC Sign & Upload'],
      ['MGT-7 Payment (challan)'],
      ['MGT-7 SRN Update'],
    ],
  },
  {
    name: 'LLP Incorporation',
    work_names: ['LLP Incorporation'],
    description: 'New LLP: DSC, name, FiLLiP, filing, certificate.',
    stages: [
      ['DSC - Partner 1', 'Common Services', 'Business Registration Department'],
      ['DSC - Partner 2', 'Common Services', 'Business Registration Department'],
      ['LLP Name Application (RUN-LLP)'],
      ['FiLLiP Form & Documents Preparation'],
      ['FiLLiP Review'],
      ['FiLLiP DSC Sign & Filing'],
      ['Incorporation Payment'],
      ['Certificate / LLPIN Update'],
    ],
  },
  {
    name: 'Company Incorporation',
    work_names: ['Private Limited Company Incorporation', 'One Person Company Incorporation', 'Section 8 Company Incorporation'],
    description: 'New company: DSC, name, SPICe+, filing, certificate.',
    stages: [
      ['DSC - Director 1', 'Common Services', 'Business Registration Department'],
      ['DSC - Director 2', 'Common Services', 'Business Registration Department'],
      ['Company Name Application (SPICe+ Part A)'],
      ['SPICe+ Part B, MOA/AOA & AGILE Preparation'],
      ['SPICe+ Review'],
      ['SPICe+ DSC Sign & Filing'],
      ['Incorporation Payment'],
      ['Certificate / CIN Update'],
    ],
  },
];

let ready = null;
function ensureTables() {
  if (!ready) {
    ready = (async () => {
      const exists = await db.runWithTenant({ bypassTenant: true }, () => db.query(
        `SELECT COUNT(*)::int AS n FROM information_schema.tables
          WHERE table_name IN ('work_flows','work_flow_stages','task_stage_links')`
      ));
      if (exists.rows[0].n === 3) return;
      for (const sql of STATEMENTS) {
        await db.runWithTenant({ bypassTenant: true }, () => db.query(sql));
      }
    })().catch((err) => { ready = null; throw err; });
  }
  return ready;
}

const seeded = new Set();
async function ensureDefaults(conn, organizationId) {
  await ensureTables();
  if (!organizationId || seeded.has(organizationId)) return;
  const runner = conn || db;
  const have = await runner.query(`SELECT COUNT(*)::int AS n FROM work_flows WHERE organization_id=$1`, [organizationId]);
  if (have.rows[0].n === 0) {
    for (const f of DEFAULT_FLOWS) {
      const r = await runner.query(
        `INSERT INTO work_flows (organization_id, name, work_names, description, created_by_name)
         VALUES ($1,$2,$3,$4,'System') RETURNING id`,
        [organizationId, f.name, f.work_names.join('\n'), f.description]
      );
      let seq = 1;
      for (const [stage, dept, grp] of f.stages) {
        await runner.query(
          `INSERT INTO work_flow_stages (organization_id, flow_id, seq, stage_name, department, grouping_name)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [organizationId, r.rows[0].id, seq++, stage, dept || null, grp || null]
        );
      }
    }
  }
  seeded.add(organizationId);
}

const clean = (v, max) => {
  const t = v === undefined || v === null ? '' : String(v).trim();
  return max ? t.slice(0, max) : t;
};
const splitNames = (text) => clean(text).split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);

async function listFlows(conn, organizationId) {
  await ensureDefaults(conn, organizationId);
  const runner = conn || db;
  const flows = await runner.query(`SELECT * FROM work_flows ORDER BY name`);
  const stages = await runner.query(`SELECT * FROM work_flow_stages ORDER BY flow_id, seq, id`);
  return flows.rows.map((f) => ({
    ...f,
    work_names: splitNames(f.work_names),
    stages: stages.rows.filter((s) => String(s.flow_id) === String(f.id)),
  }));
}

async function findFlowForWork(conn, organizationId, workName) {
  const name = clean(workName).toLowerCase();
  if (!name) return null;
  const flows = await listFlows(conn, organizationId);
  return flows.find((f) => f.enabled && f.stages.length && f.work_names.some((w) => w.toLowerCase() === name)) || null;
}

// Same id format as routes/tasks.js (TSK<org>-<yyyymmdd>-<seq>).
async function nextTaskId(conn, user, nowIST) {
  const prefix = String(user.organization_code || 'ORG').replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 8) || 'ORG';
  const dateKey = nowIST.toISOString().split('T')[0].replace(/-/g, '');
  const cnt = await conn.query(`SELECT COUNT(*) FROM tasks WHERE created_at::date = CURRENT_DATE`);
  let n = parseInt(cnt.rows[0].count, 10) + 1;
  // Guard against an id already taken (deleted rows / clock edge).
  for (;;) {
    const id = `TSK${prefix}-${dateKey}-${String(n).padStart(3, '0')}`;
    const dup = await conn.query(`SELECT 1 FROM tasks WHERE task_id=$1`, [id]);
    if (!dup.rows.length) return id;
    n += 1;
  }
}

// Creates one stage task under the job (parent task row). Runs inside the caller's transaction.
async function createStageTask(conn, user, parent, stage, opts) {
  const nowIST = new Date(Date.now() + 5.5 * 3600 * 1000);
  const taskId = await nextTaskId(conn, user, nowIST);
  const toId = opts.assigned_to_id || parent.assigned_to_id;
  const toName = opts.assigned_to_name || parent.assigned_to_name;
  const byName = user.formal_name || user.name;
  const desc = clean(opts.work_description) ||
    `${stage.label} for "${parent.work_name}" (job ${parent.task_id}).\nYe kaam poora hote hi task Completed karo aur remark mein kya kiya likho; job card par apne aap tick lag jayega.`;
  await conn.query(
    `INSERT INTO tasks (task_id,created_at,created_by_id,created_by_name,assigned_to_id,assigned_to_name,client_id,agent_id,agent_name,legal_name,business_name,mobile_number,email_id,drive_link,work_name,work_description,priority,status,due_date,internal_remark,self_assigned,billing_status,active_flag,work_name_id,work_category,grouping_name,department,is_custom_work)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'Pending',$18,$19,$20,'Not Applicable',true,NULL,$21,$22,$23,false)`,
    [taskId, nowIST, user.emp_id, byName, toId, toName, parent.client_id, parent.agent_id, parent.agent_name,
      parent.legal_name, parent.business_name, parent.mobile_number, parent.email_id, parent.drive_link,
      clean(stage.stage_name, 250), desc, parent.priority || 'Medium', opts.due_date || parent.due_date || null,
      `Stage of job ${parent.task_id}`, toId === user.emp_id,
      parent.work_category, stage.grouping_name || parent.grouping_name, stage.department || parent.department]
  );
  await conn.query(
    `INSERT INTO task_history (log_id,task_id,action,new_status,new_assigned_to,new_due_date,updated_by_id,updated_by_name,updated_at,remark)
     VALUES ($1,$2,'Created','Pending',$3,$4,$5,$6,NOW(),$7)`,
    ['LOG_' + Math.random().toString(36).slice(2, 12), taskId, toName, opts.due_date || parent.due_date || null,
      user.emp_id, byName, `Stage of job ${parent.task_id}: ${stage.stage_name}`]
  );
  await conn.query(
    `INSERT INTO task_stage_links (organization_id, parent_task_id, child_task_id, seq, stage_name, flow_id, is_extra, created_by_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [user.organization_id, parent.task_id, taskId, stage.seq || 0, clean(stage.stage_name, 200), stage.flow_id || null, !!opts.is_extra, byName]
  );
  return { task_id: taskId, stage_name: stage.stage_name, assigned_to_id: toId, assigned_to_name: toName };
}

// link: optional { <stage seq>: <existing task id> } - an existing task (e.g. attachments already
// made as a separate task) becomes that stage instead of a new stage task.
async function applyFlow(conn, user, parent, flow, link, opts = {}) {
  const existing = await conn.query(`SELECT COUNT(*)::int AS n FROM task_stage_links WHERE parent_task_id=$1 AND is_extra=false`, [parent.task_id]);
  if (existing.rows[0].n > 0) {
    const err = new Error('Is task par stages pehle se lage hain.');
    err.statusCode = 409;
    throw err;
  }
  const out = [];
  const total = flow.stages.length;
  for (const s of flow.stages) {
    const existingId = link && clean(link[s.seq] || link[String(s.seq)], 60);
    if (existingId) {
      const t = await conn.query(`SELECT task_id, assigned_to_id, assigned_to_name FROM tasks WHERE task_id=$1 AND active_flag=true`, [existingId]);
      if (!t.rows.length || existingId === parent.task_id) {
        const err = new Error(`Stage ${s.seq}: task ${existingId} nahi mila`); err.statusCode = 400; throw err;
      }
      const used = await conn.query(`SELECT 1 FROM task_stage_links WHERE child_task_id=$1 LIMIT 1`, [existingId]);
      if (!used.rows.length && await isAncestor(conn, existingId, parent.task_id)) { const err = new Error(`Task ${existingId}: loop`); err.statusCode = 400; throw err; }
      if (used.rows.length) { const err = new Error(`Task ${existingId} pehle se kisi job se juda hai`); err.statusCode = 409; throw err; }
      await conn.query(
        `INSERT INTO task_stage_links (organization_id, parent_task_id, child_task_id, seq, stage_name, flow_id, is_extra, created_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,false,$7)`,
        [user.organization_id, parent.task_id, existingId, s.seq, clean(s.stage_name, 200), flow.id, user.formal_name || user.name]);
      out.push({ task_id: existingId, stage_name: s.stage_name, linked: true, assigned_to_id: t.rows[0].assigned_to_id, assigned_to_name: t.rows[0].assigned_to_name });
      continue;
    }
    const made = await createStageTask(conn, user, parent, {
      ...s, flow_id: flow.id, label: `Stage ${s.seq}/${total}: ${s.stage_name}`,
    }, {});
    out.push(made);
    if (!opts.depth) await makeSubJob(conn, user, parent, flow, made, opts);
  }
  return out;
}

// A stage that is itself a flow's work (Annual Filing > "AOC-4 Filing") becomes a sub-job: it takes
// the master work name, is linked to the company's compliance record for the financial year when it
// can be (opts.financial_year), and gets that flow's own stages.
async function makeSubJob(conn, user, parent, flow, made, opts) {
  let name = made.stage_name;
  let company = null;
  if (parent.client_id) {
    const c = await conn.query(`SELECT cin, company_name FROM companies WHERE client_id=$1 ORDER BY id LIMIT 2`, [parent.client_id]);
    if (c.rows.length === 1) company = c.rows[0];
  }
  if (/^MGT-7\s*\/\s*MGT-7A/i.test(name)) {
    // Section 8 / public / producer companies file MGT-7; other (small, OPC) companies MGT-7A.
    const big = company && (/NPL|PLC/i.test(company.cin || '') || /PRODUCER/i.test(company.company_name || ''));
    name = big ? 'MGT-7 Filing' : 'MGT-7A Filing';
  }
  const flows = await listFlows(conn, user.organization_id);
  const sub = flows.find((f) => f.enabled && String(f.id) !== String(flow.id) && f.stages.length &&
    f.work_names.some((w) => w.toLowerCase() === name.toLowerCase()));
  if (!sub) return;
  const master = await conn.query(
    `SELECT id, work_category, grouping_name, department FROM work_names WHERE lower(name)=lower($1) ORDER BY organization_id NULLS FIRST, id LIMIT 1`, [name]);
  const m = master.rows[0] || {};
  await conn.query(
    `UPDATE tasks SET work_name=$1, work_name_id=$2, work_category=COALESCE($3,work_category), grouping_name=COALESCE($4,grouping_name), department=COALESCE($5,department) WHERE task_id=$6`,
    [name, m.id || null, m.work_category || null, m.grouping_name || null, m.department || null, made.task_id]);
  await conn.query(`UPDATE task_stage_links SET stage_name=$1 WHERE child_task_id=$2`, [name, made.task_id]);
  made.stage_name = name;
  if (company && opts.financial_year) {
    await conn.query('SAVEPOINT wf_sub_link');
    try {
      const { prepareModuleLink } = require('./taskLinkingService');
      const linked = await prepareModuleLink(conn, user, {
        client_id: parent.client_id, work_name: name, work_name_id: m.id || null, due_date: parent.due_date,
        assigned_to_id: made.assigned_to_id, assigned_to_name: made.assigned_to_name,
        module_link: { confirmed: true, cin: company.cin, financial_year: opts.financial_year },
      }, made.task_id);
      if (linked) made.module_link = linked.label;
      await conn.query('RELEASE SAVEPOINT wf_sub_link');
    } catch (err) {
      await conn.query('ROLLBACK TO SAVEPOINT wf_sub_link');
      made.module_link_error = err.message;
    }
  }
  const row = (await conn.query('SELECT * FROM tasks WHERE task_id=$1', [made.task_id])).rows[0];
  made.stages = await applyFlow(conn, user, row, sub, null, { depth: 1 });
}

// true when `ancestorId` is `taskId` itself or sits above it in the job chain.
async function isAncestor(conn, ancestorId, taskId) {
  let cur = taskId;
  for (let i = 0; i < 8 && cur; i++) {
    if (cur === ancestorId) return true;
    const r = await (conn || db).query(`SELECT parent_task_id FROM task_stage_links WHERE child_task_id=$1 LIMIT 1`, [cur]);
    cur = r.rows[0]?.parent_task_id || null;
  }
  return false;
}

async function stagesOf(conn, parentTaskId) {
  const r = await (conn || db).query(
    `SELECT l.child_task_id AS task_id, l.seq, l.stage_name, l.is_extra, l.created_by_name,
            t.assigned_to_id, t.assigned_to_name, t.status, t.due_date, t.completion_date, t.completion_remark,
            t.internal_remark, t.last_updated_at,
            CASE WHEN t.due_date < CURRENT_DATE AND t.status NOT IN ('Completed','Cancelled') THEN true ELSE false END AS is_overdue
       FROM task_stage_links l
       JOIN tasks t ON t.task_id = l.child_task_id AND t.active_flag = true
      WHERE l.parent_task_id=$1
      ORDER BY l.is_extra, l.seq, l.id`,
    [parentTaskId]
  );
  return r.rows;
}

async function parentOf(conn, childTaskId) {
  const r = await (conn || db).query(
    `SELECT l.parent_task_id, l.stage_name, l.seq, p.work_name, p.assigned_to_id, p.assigned_to_name, p.status, p.legal_name, p.business_name
       FROM task_stage_links l JOIN tasks p ON p.task_id = l.parent_task_id
      WHERE l.child_task_id=$1 LIMIT 1`,
    [childTaskId]
  );
  return r.rows[0] || null;
}

// For the task lists: job progress for parents, the job id for stage tasks.
async function decorateTasks(rows) {
  if (!rows || !rows.length) return rows;
  try {
    await ensureTables();
    const ids = rows.map((t) => t.task_id);
    const [jobs, parents, current] = await Promise.all([
      db.query(
        `SELECT l.parent_task_id, COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE t.status IN ('Completed','Cancelled'))::int AS done
           FROM task_stage_links l JOIN tasks t ON t.task_id = l.child_task_id AND t.active_flag = true
          WHERE l.parent_task_id = ANY($1)
          GROUP BY l.parent_task_id`, [ids]),
      db.query(
        `SELECT l.child_task_id, l.parent_task_id, l.stage_name, p.work_name AS parent_work_name
           FROM task_stage_links l LEFT JOIN tasks p ON p.task_id = l.parent_task_id
          WHERE l.child_task_id = ANY($1)`, [ids]),
      // The stage now in hand: the first open stage of each job.
      db.query(
        `SELECT DISTINCT ON (l.parent_task_id) l.parent_task_id, l.stage_name, t.assigned_to_name
           FROM task_stage_links l JOIN tasks t ON t.task_id = l.child_task_id AND t.active_flag = true
          WHERE l.parent_task_id = ANY($1) AND t.status NOT IN ('Completed','Cancelled')
          ORDER BY l.parent_task_id, l.is_extra, l.seq, l.id`, [ids]),
    ]);
    const jm = new Map(jobs.rows.map((r) => [r.parent_task_id, r]));
    const pm = new Map(parents.rows.map((r) => [r.child_task_id, r]));
    const cm = new Map(current.rows.map((r) => [r.parent_task_id, r]));
    for (const t of rows) {
      const j = jm.get(t.task_id);
      if (j) { t.job_total = j.total; t.job_done = j.done; }
      const c = cm.get(t.task_id);
      if (c) { t.current_stage = c.stage_name; t.current_stage_with = c.assigned_to_name; }
      const p = pm.get(t.task_id);
      if (p) { t.parent_task_id = p.parent_task_id; t.stage_name = p.stage_name; t.parent_work_name = p.parent_work_name; }
    }
  } catch (err) {
    console.error('[work flow] decorate:', err.message);
  }
  return rows;
}

// Tracker: every job of a flow with its stages; a stage that is a sub-job carries its own progress.
async function tracker(organizationId, flowId) {
  await ensureDefaults(null, organizationId);
  const flows = await listFlows(null, organizationId);
  const flow = flows.find((f) => String(f.id) === String(flowId))
    || flows.find((f) => /annual filing/i.test(f.name)) || flows[0] || null;
  const list = flows.map((f) => ({ id: f.id, name: f.name }));
  if (!flow) return { flow: null, flows: list, jobs: [] };
  const names = flow.work_names.map((w) => w.toLowerCase());
  const jobs = await db.query(
    `SELECT t.task_id, t.client_id, t.legal_name, t.business_name, t.work_name, t.assigned_to_name, t.status, t.due_date,
            CASE WHEN t.due_date < CURRENT_DATE AND t.status NOT IN ('Completed','Cancelled') THEN true ELSE false END AS is_overdue
       FROM tasks t
      WHERE t.active_flag=true AND lower(t.work_name) = ANY($1)
        AND EXISTS (SELECT 1 FROM task_stage_links l WHERE l.parent_task_id=t.task_id)
      ORDER BY CASE WHEN t.status IN ('Completed','Cancelled') THEN 1 ELSE 0 END, COALESCE(t.legal_name,t.business_name)
      LIMIT 500`, [names]);
  const out = [];
  for (const j of jobs.rows) {
    const stages = await stagesOf(null, j.task_id);
    await decorateTasks(stages);
    out.push({ ...j, stages });
  }
  return { flow, flows: list, jobs: out };
}

module.exports = {
  tracker,
  STATEMENTS, DEFAULT_FLOWS, ensureTables, ensureDefaults, listFlows, findFlowForWork,
  applyFlow, createStageTask, stagesOf, parentOf, isAncestor, decorateTasks, clean, splitNames,
};
