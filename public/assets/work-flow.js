// Work Flow (Stages) on office.html (see services/workFlowService.js):
// 1. Task view: a job card with every stage (who, status, due) and "add sub-task";
//    a stage task shows which job it belongs to.
// 2. Task lists: "Stages 3/9" on a job, "Part of <job>" on a stage task (office.html loadTasks).
// 3. Admins: a "Work Flows" page to set the stages of each work name.
(function () {
  if (!window.GBSession) return;
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const jsq = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const fmtDate = (d) => {
    if (!d) return '--';
    const x = new Date(String(d).length === 10 ? d + 'T00:00:00' : d);
    return isNaN(x) ? esc(d) : x.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };
  async function call(path, opts = {}) {
    const res = await GBSession.fetch('/api' + path, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    }, 'office');
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.message || 'Request failed');
    return data;
  }
  const toast = (msg, type) => (typeof window.showToast === 'function' ? window.showToast(msg, type) : alert(msg));
  const refresh = () => { try { if (typeof window.refreshTaskPanels === 'function') window.refreshTaskPanels(); } catch (e) { /* ignore */ } };

  const style = document.createElement('style');
  style.textContent = `
    .wf-card{border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;margin:0 0 14px;background:#f8fafc}
    .wf-card h4{margin:0 0 8px;font-size:13px;color:#1e293b;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
    .wf-bar{height:7px;background:#e2e8f0;border-radius:6px;overflow:hidden;margin:4px 0 10px}
    .wf-bar span{display:block;height:100%;background:#16a34a}
    .wf-tbl{width:100%;border-collapse:collapse;font-size:12px}
    .wf-tbl td,.wf-tbl th{padding:6px 5px;border-bottom:1px solid #e2e8f0;text-align:left;vertical-align:middle}
    .wf-tbl th{color:#64748b;font-weight:700}
    .wf-done{color:#16a34a;font-weight:700}.wf-late{color:#dc2626;font-weight:700}
    .wf-add{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}
    .wf-add input,.wf-add select{border:1px solid #cbd5e1;border-radius:6px;padding:6px 8px;font:inherit;font-size:12px}
    .wf-add input[type=text]{flex:1;min-width:180px}
    .wf-chip{display:inline-block;font-size:10.5px;font-weight:700;border-radius:10px;padding:1px 7px;margin-top:3px;cursor:pointer}
    .wf-chip.job{background:#ede9fe;color:#5b21b6}.wf-chip.stage{background:#e0f2fe;color:#075985}
    .wf-who{border:1px solid #cbd5e1;border-radius:6px;padding:4px 6px;font:inherit;font-size:12px;max-width:170px;background:#fff;cursor:pointer}
    .wf-who:hover{border-color:#2563eb}.wf-who.wf-saved{border-color:#16a34a;background:#dcfce7}
    .wf-all{display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:12px;color:#334155;margin:0 0 8px}
    .wf-all select{border:1px solid #cbd5e1;border-radius:6px;padding:4px 6px;font:inherit;font-size:12px}
    .wf-parent{background:#e0f2fe;border:1px solid #bae6fd;border-radius:8px;padding:8px 12px;font-size:12.5px;margin-bottom:12px}
    .wfm-flow{background:#fff;border-radius:10px;box-shadow:0 1px 4px rgba(0,0,0,.06);padding:14px 16px;margin-bottom:14px}
    .wfm-flow label{display:block;font-size:11px;font-weight:700;color:#64748b;margin:8px 0 3px}
    .wfm-flow input,.wfm-flow textarea{width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:6px;padding:7px 9px;font:inherit;font-size:13px}
    .wfm-flow textarea{min-height:120px;font-family:inherit}
    .wfm-row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
    @media (max-width:800px){.wfm-row{grid-template-columns:1fr}}
  `;
  document.head.appendChild(style);

  let flowsCache = null;
  async function flows(force) {
    if (!flowsCache || force) {
      try { flowsCache = await call('/work-flows'); } catch (e) { flowsCache = { flows: [], can_edit: false }; }
    }
    return flowsCache;
  }

  function employeeOptions() {
    const src = document.getElementById('upd_assign_to');
    return src ? src.innerHTML : '<option value="">-- Self --</option>';
  }

  // ── 1. Task view ────────────────────────────────────────────
  async function renderJob(data) {
    const box = document.getElementById('wfJobBox');
    if (!box || !data || !data.task) return;
    const t = data.task;
    let html = '';
    if (data.parent) {
      const p = data.parent;
      html += `<div class="wf-parent">&#129513; This is stage <b>${esc(p.stage_name)}</b> of job
        <a href="#" onclick="viewTask('${jsq(p.parent_task_id)}');return false"><b>${esc(p.parent_task_id)}</b></a>
        (${esc(p.work_name)}, ${esc(p.legal_name || p.business_name || '')}). Job owner: ${esc(p.assigned_to_name || '--')}</div>`;
    }
    const isOpen = !['Completed', 'Cancelled'].includes(t.status);
    if (data.job) {
      const j = data.job;
      const pct = j.total ? Math.round((j.done * 100) / j.total) : 0;
      html += `<div class="wf-card"><h4><span>&#129513; Job stages: ${j.done}/${j.total} done</span></h4>
        <div class="wf-bar"><span style="width:${pct}%"></span></div>
        ${j.stages.some((s) => !['Completed', 'Cancelled'].includes(s.status)) ? `<div class="wf-all">&#128100; Assign all open stages to:
          <select class="wf-all-sel"><option value="">-- Select employee --</option>${empOptions('')}</select>
          <button class="btn-sm btn-edit" onclick="WF.assignAll(this,'${jsq(t.task_id)}')">Assign</button></div>` : ''}
        <table class="wf-tbl"><thead><tr><th>#</th><th>Stage</th><th>Assigned to</th><th>Status</th><th>Due</th><th></th></tr></thead><tbody>
        ${j.stages.map((s, i) => {
          const done = ['Completed', 'Cancelled'].includes(s.status);
          return `<tr><td>${s.is_extra ? '+' : i + 1}</td><td>${esc(s.stage_name)}${s.is_extra ? ' <small style="color:#64748b">(sub-task)</small>' : ''}</td>
            <td>${done ? esc(s.assigned_to_name || '--') : whoSelect(s)}</td>
            <td class="${done ? 'wf-done' : (s.is_overdue ? 'wf-late' : '')}">${esc(s.status)}${done && s.completion_date ? ' <small>' + fmtDate(s.completion_date) + '</small>' : ''}</td>
            <td>${fmtDate(s.due_date)}</td>
            <td style="white-space:nowrap"><button class="btn-sm btn-view" onclick="viewTask('${jsq(s.task_id)}')">View</button>
              ${done ? '' : `<button class="btn-sm btn-edit" title="Status / assign" onclick="closeModal('taskDetailModal');quickUpdate('${jsq(s.task_id)}','${jsq(s.status)}','','${jsq(s.due_date || '')}')">Update / Assign</button>`}</td></tr>`;
        }).join('')}
        </tbody></table>
        ${isOpen ? addForm(t.task_id) : ''}
        <div style="font-size:11px;color:#64748b;margin-top:6px">Each stage is a separate task. Change the name under "Assigned to" to reassign it instantly, or use "Update / Assign" to change its status as well. The stage appears in that employee's task list and counts towards their work. The job completes only when all stages are done.</div>
      </div>`;
    } else if (!data.parent && isOpen) {
      const f = await flows();
      const flow = (f.flows || []).find((x) => x.enabled && x.stages.length && x.work_names.some((w) => w.toLowerCase() === String(t.work_name || '').toLowerCase()));
      html += `<div class="wf-card"><h4><span>&#129513; Stages / sub-tasks</span>
        ${flow ? `<button class="btn-sm btn-green" onclick="WF.applyFlow('${jsq(t.task_id)}')">"${esc(flow.name)}": add ${flow.stages.length} stages</button>` : ''}</h4>
        <div style="font-size:12px;color:#64748b">To split this work into parts, add sub-tasks.</div>
        ${addForm(t.task_id)}</div>`;
    }
    box.innerHTML = html;
  }

  // Quick reassign from the stage table (Gupta, 16 Dec): pick a name, saved at once.
  function empList() { return (typeof META !== 'undefined' && META.employees) ? META.employees : []; }
  function empOptions(cur) {
    return empList().map((e) => `<option value="${esc(e.emp_id)}" data-name="${esc(e.formal_name || e.name)}"${e.emp_id === cur ? ' selected' : ''}>${esc(e.formal_name || e.name)}</option>`).join('');
  }
  function whoSelect(s) {
    const list = empList();
    if (!list.length) return esc(s.assigned_to_name || '--');
    const known = list.some((e) => e.emp_id === s.assigned_to_id);
    return `<select class="wf-who" title="Change to reassign instantly" data-task="${esc(s.task_id)}" data-cur="${esc(s.assigned_to_id || '')}" onchange="WF.reassign(this)">
      ${known ? '' : `<option value="${esc(s.assigned_to_id || '')}" selected>${esc(s.assigned_to_name || '--')}</option>`}${empOptions(s.assigned_to_id)}</select>`;
  }
  async function putAssign(taskId, sel) {
    const opt = sel.options[sel.selectedIndex];
    return call(`/tasks/${encodeURIComponent(taskId)}`, { method: 'PUT', body: JSON.stringify({ assigned_to_id: sel.value, assigned_to_name: opt.dataset.name || opt.textContent.trim() }) });
  }
  async function reassign(sel) {
    const taskId = sel.dataset.task;
    if (!sel.value || sel.value === sel.dataset.cur) return;
    sel.disabled = true;
    try {
      await putAssign(taskId, sel);
      sel.dataset.cur = sel.value;
      sel.classList.add('wf-saved');
      setTimeout(() => sel.classList.remove('wf-saved'), 1500);
      toast(`${taskId} reassigned to ${sel.options[sel.selectedIndex].textContent.trim()}`, 'success');
      refresh();
    } catch (e) {
      sel.value = sel.dataset.cur;
      toast(e.message || 'Reassign failed', 'error');
    } finally { sel.disabled = false; }
  }
  async function assignAll(btn, jobId) {
    const box = btn.closest('.wf-card');
    const pick = box.querySelector('.wf-all-sel');
    if (!pick.value) { toast('Please select an employee', 'error'); return; }
    const sels = [...box.querySelectorAll('.wf-who')].filter((x) => x.dataset.cur !== pick.value);
    if (!sels.length) { toast('All open stages are already assigned to this employee', 'success'); return; }
    btn.disabled = true;
    let ok = 0; const fails = [];
    for (const x of sels) {
      x.value = pick.value;
      try { await putAssign(x.dataset.task, x); x.dataset.cur = x.value; ok++; } catch (e) { x.value = x.dataset.cur; fails.push(x.dataset.task); }
    }
    btn.disabled = false;
    toast(`${ok} stages assigned to ${pick.options[pick.selectedIndex].textContent.trim()}${fails.length ? `, ${fails.length} failed` : ''}`, fails.length ? 'error' : 'success');
    refresh();
  }

  function addForm(taskId) {
    return `<div class="wf-add" data-task="${esc(taskId)}">
      <input type="text" maxlength="200" placeholder="New sub-task, e.g. Collect bank statement from client" class="wf-name">
      <select class="wf-emp">${employeeOptions()}</select>
      <input type="date" class="wf-due" title="Due date (blank = job due date)">
      <button class="btn-sm btn-view" type="button" onclick="WF.addSubtask(this)">+ Sub-task</button></div>`;
  }

  async function addSubtask(btn) {
    const wrap = btn.closest('.wf-add');
    const taskId = wrap.dataset.task;
    const name = wrap.querySelector('.wf-name').value.trim();
    if (!name) { toast('Please enter a sub-task name', 'error'); return; }
    btn.disabled = true;
    try {
      const d = await call(`/tasks/${encodeURIComponent(taskId)}/subtasks`, {
        method: 'POST',
        body: JSON.stringify({ stage_name: name, assigned_to_id: wrap.querySelector('.wf-emp').value || undefined, due_date: wrap.querySelector('.wf-due').value || undefined }),
      });
      toast(d.message, 'success');
      refresh();
      window.viewTask(taskId);
    } catch (e) { toast(e.message, 'error'); btn.disabled = false; }
  }

  async function applyFlow(taskId) {
    try {
      const d = await call(`/tasks/${encodeURIComponent(taskId)}/apply-flow`, { method: 'POST', body: '{}' });
      toast(d.message, 'success');
      refresh();
      window.viewTask(taskId);
    } catch (e) { toast(e.message, 'error'); }
  }

  // ── 2. Task lists: stages fold under their job ─────────────
  const FLAT_KEY = 'wf_flat_list';
  const isFlat = () => { try { return localStorage.getItem(FLAT_KEY) === '1'; } catch (e) { return false; } };

  // Rows in display order: a job, then its stages that are in the same list (hidden until opened).
  // A stage can itself be a job (Annual Filing > AOC-4 Filing > its stages): it nests one level deeper.
  // A stage whose job is not in this list (it was passed to this person) stays a normal row.
  function group(tasks, tb) {
    addSwitch(tb);
    if (isFlat()) return tasks.map((t) => ({ t, flat: true }));
    const ids = new Set(tasks.map((t) => t.task_id));
    const kids = new Map();
    for (const t of tasks) {
      if (t.parent_task_id && ids.has(t.parent_task_id) && t.parent_task_id !== t.task_id) {
        if (!kids.has(t.parent_task_id)) kids.set(t.parent_task_id, []);
        kids.get(t.parent_task_id).push(t);
      }
    }
    const out = [];
    const seen = new Set();
    const emit = (t, depth) => {
      if (seen.has(t.task_id) || depth > 5) return;
      seen.add(t.task_id);
      const k = kids.get(t.task_id) || [];
      out.push({ t, kids: k.length, child: depth > 0, depth });
      for (const c of k) emit(c, depth + 1);
    };
    for (const t of tasks) {
      if (t.parent_task_id && ids.has(t.parent_task_id)) continue;
      emit(t, 0);
    }
    for (const t of tasks) if (!seen.has(t.task_id)) emit(t, 0); // safety: nothing is ever dropped
    return out;
  }

  function addSwitch(tb) {
    const table = tb && tb.closest('table');
    if (!table || table.dataset.wfSwitch) return;
    table.dataset.wfSwitch = '1';
    const bar = document.createElement('div');
    bar.style.cssText = 'font-size:12px;color:#475569;margin:0 0 6px;display:flex;justify-content:flex-end';
    bar.innerHTML = `<label style="cursor:pointer;display:inline-flex;gap:6px;align-items:center"><input type="checkbox" ${isFlat() ? 'checked' : ''}> Show stages separately</label>`;
    bar.querySelector('input').onchange = (e) => {
      try { localStorage.setItem(FLAT_KEY, e.target.checked ? '1' : '0'); } catch (err) { /* ignore */ }
      refresh();
    };
    (table.parentElement || table).insertAdjacentElement('beforebegin', bar);
  }

  function toggle(btn, jobId) {
    const tbody = btn.closest('tbody');
    if (!tbody) return;
    const open = btn.dataset.open !== '1';
    const direct = tbody.querySelectorAll(`tr[data-wf-parent="${CSS.escape(jobId)}"]`);
    if (open) {
      direct.forEach((r) => { r.style.display = ''; });
    } else {
      // Closing hides every level below, and folds any sub-job that was open.
      const hide = (id) => tbody.querySelectorAll(`tr[data-wf-parent="${CSS.escape(id)}"]`).forEach((r) => {
        r.style.display = 'none';
        const b = r.querySelector('button[data-open="1"]');
        if (b) { b.dataset.open = '0'; b.innerHTML = '&#9656; ' + b.dataset.label; }
        if (r.dataset.wfId) hide(r.dataset.wfId);
      });
      hide(jobId);
    }
    btn.dataset.open = open ? '1' : '0';
    btn.innerHTML = (open ? '&#9662;' : '&#9656;') + ' ' + btn.dataset.label;
  }

  function badge(t, kids, child) {
    if (child && !t.job_total) return '';
    if (t.job_total) {
      const now = t.current_stage ? ` &middot; Current: ${esc(t.current_stage)}${t.current_stage_with ? ' (' + esc(t.current_stage_with) + ')' : ''}` : ' &middot; All stages done';
      const label = `${kids} stage${kids === 1 ? '' : 's'}`;
      return `<br><span class="wf-chip job" title="Open job card" onclick="viewTask('${jsq(t.task_id)}')">&#129513; Stages ${t.job_done || 0}/${t.job_total}</span>
        <small style="color:#64748b">${now}</small>
        ${kids ? `<br><button type="button" class="wf-chip" style="border:1px solid #c4b5fd;background:#fff;color:#5b21b6" data-open="0" data-label="${esc(label)}" onclick="WF.toggle(this,'${jsq(t.task_id)}')">&#9656; ${esc(label)}</button>` : ''}`;
    }
    if (t.parent_task_id) return `<br><span class="wf-chip stage" title="Job: ${esc(t.parent_work_name || '')}" onclick="viewTask('${jsq(t.parent_task_id)}')">&#8627; Part of ${esc(t.parent_work_name || t.parent_task_id)}</span>`;
    return '';
  }

  // ── 3. Work Flows page (admins) ─────────────────────────────
  async function setupMasterPage() {
    const dash = document.getElementById('panel-dashboard');
    const anchor = document.getElementById('sb-allstages') || document.getElementById('sb-completed');
    if (!dash || !anchor) return;
    const f = await flows();
    if (!f.can_edit) return;
    const sb = document.createElement('div');
    sb.className = 'sb-item';
    sb.id = 'sb-workflows';
    sb.innerHTML = '<span class="ic">&#129513;</span>Work Flows';
    sb.onclick = () => window.showPanel('workflows');
    anchor.insertAdjacentElement('afterend', sb);
    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.id = 'panel-workflows';
    panel.innerHTML = `<div class="page-title"><span>Work Flows <small>Define the stages for each type of work. When a matching work name is assigned, a separate task is created for every stage.</small></span>
      <span><button class="btn-sm btn-view" onclick="WF.newFlow()">+ New Flow</button></span></div><div id="wfmList">Loading...</div>`;
    dash.parentElement.appendChild(panel);
    // Tracker: every job of a flow (e.g. Annual Filing) as one row, stage by stage.
    const sbt = document.createElement('div');
    sbt.className = 'sb-item';
    sbt.id = 'sb-wftracker';
    sbt.innerHTML = '<span class="ic">&#128203;</span>Filing Tracker';
    sbt.onclick = () => window.showPanel('wftracker');
    sb.insertAdjacentElement('afterend', sbt);
    const tp = document.createElement('div');
    tp.className = 'panel';
    tp.id = 'panel-wftracker';
    tp.innerHTML = `<div class="page-title"><span>Filing Tracker <small>Each company's work, stage by stage. Green = done, red = overdue.</small></span>
      <span><select id="wftFlow" onchange="WF.loadTracker(this.value)" style="padding:6px 8px;border-radius:6px;border:1px solid #cbd5e1"></select>
      <input id="wftSearch" placeholder="Search company" oninput="WF.filterTracker(this.value)" style="padding:6px 8px;border-radius:6px;border:1px solid #cbd5e1"></span></div>
      <div id="wftBody" style="overflow:auto">Loading...</div>`;
    dash.parentElement.appendChild(tp);
    const original = window.showPanel;
    if (typeof original === 'function') {
      window.showPanel = function (name) {
        original.apply(this, arguments);
        if (name === 'workflows') loadMaster();
        if (name === 'wftracker') loadTracker(document.getElementById('wftFlow').value || '');
      };
    }
  }

  function cell(s) {
    if (!s) return '<td style="color:#cbd5e1">--</td>';
    const done = s.status === 'Completed';
    const cancelled = s.status === 'Cancelled';
    const sub = s.job_total ? `<br><small>${s.job_done || 0}/${s.job_total} stages${s.current_stage ? ' &middot; ' + esc(s.current_stage) : ''}</small>` : '';
    const color = done ? '#dcfce7' : cancelled ? '#f1f5f9' : s.is_overdue ? '#fee2e2' : '#fff';
    return `<td style="background:${color};cursor:pointer;min-width:110px" title="${esc(s.stage_name)}" onclick="viewTask('${jsq(s.task_id)}')">
      ${done ? '&#10004; ' : ''}<b>${esc(s.status)}</b><br><small>${esc(s.assigned_to_name || '')}${!done && s.due_date ? ' &middot; ' + fmtDate(s.due_date) : ''}</small>${sub}</td>`;
  }

  async function loadTracker(flowId) {
    const body = document.getElementById('wftBody');
    body.innerHTML = 'Loading...';
    try {
      const d = await call('/work-flows/tracker' + (flowId ? '?flow_id=' + encodeURIComponent(flowId) : ''));
      const sel = document.getElementById('wftFlow');
      sel.innerHTML = (d.flows || []).map((f) => `<option value="${esc(f.id)}"${d.flow && String(f.id) === String(d.flow.id) ? ' selected' : ''}>${esc(f.name)}</option>`).join('');
      if (!d.flow) { body.innerHTML = 'No flows found.'; return; }
      const cols = d.flow.stages;
      const done = d.jobs.filter((j) => j.status === 'Completed').length;
      body.innerHTML = `<div style="font-size:12.5px;margin:0 0 8px;color:#475569">${d.jobs.length} jobs &middot; ${done} complete &middot; ${d.jobs.length - done} pending</div>
        <table class="wf-tbl" style="background:#fff"><thead><tr><th>Company</th><th>Job</th>${cols.map((c) => `<th>${esc(c.stage_name)}</th>`).join('')}<th>Extra</th></tr></thead><tbody>
        ${d.jobs.map((j) => {
          const bySeq = new Map(j.stages.filter((s) => !s.is_extra).map((s) => [Number(s.seq), s]));
          const extra = j.stages.filter((s) => s.is_extra || !cols.some((c) => Number(c.seq) === Number(s.seq)));
          const name = j.legal_name || j.business_name || j.client_id || '--';
          return `<tr class="wft-row" data-name="${esc(name.toLowerCase())}"><td><b>${esc(name)}</b><br><small>${esc(j.client_id || '')}</small></td>
            <td style="cursor:pointer" onclick="viewTask('${jsq(j.task_id)}')"><b>${esc(j.status)}</b><br><small>${esc(j.assigned_to_name || '')} &middot; ${esc(j.task_id)}</small></td>
            ${cols.map((c) => cell(bySeq.get(Number(c.seq)))).join('')}
            <td>${extra.map((s) => `<small style="cursor:pointer" onclick="viewTask('${jsq(s.task_id)}')">${s.status === 'Completed' ? '&#10004;' : '&#9711;'} ${esc(s.stage_name)}</small>`).join('<br>') || ''}</td></tr>`;
        }).join('')}</tbody></table>`;
      const q = document.getElementById('wftSearch').value;
      if (q) filterTracker(q);
    } catch (e) { body.innerHTML = esc(e.message); }
  }

  function filterTracker(q) {
    const v = String(q || '').toLowerCase().trim();
    document.querySelectorAll('#wftBody .wft-row').forEach((r) => { r.style.display = !v || r.dataset.name.includes(v) ? '' : 'none'; });
  }

  const stagesText = (st) => st.map((s) => s.stage_name + (s.department ? ' | ' + s.department + (s.grouping_name ? ' | ' + s.grouping_name : '') : '')).join('\n');
  function flowForm(fl) {
    const id = fl.id || '';
    return `<div class="wfm-flow" data-id="${esc(id)}">
      <div class="wfm-row"><div><label>Flow name</label><input class="wfm-name" value="${esc(fl.name || '')}" maxlength="200"></div>
        <div><label>Work names (one per line; stages are created when any of these is assigned)</label><textarea class="wfm-works" style="min-height:60px">${esc((fl.work_names || []).join('\n'))}</textarea></div></div>
      <label>Stages, in order (one per line; optional: Stage | Department | Group)</label>
      <textarea class="wfm-stages">${esc(stagesText(fl.stages || []))}</textarea>
      <label><input type="checkbox" class="wfm-enabled" style="width:auto" ${fl.enabled === false ? '' : 'checked'}> Enabled</label>
      <button class="btn-sm btn-green" onclick="WF.saveFlow(this)">Save</button></div>`;
  }

  async function loadMaster() {
    const el = document.getElementById('wfmList');
    const f = await flows(true);
    el.innerHTML = (f.flows || []).map(flowForm).join('') || 'No flows yet.';
  }

  function newFlow() {
    const el = document.getElementById('wfmList');
    el.insertAdjacentHTML('afterbegin', flowForm({ stages: [], enabled: true }));
  }

  async function saveFlow(btn) {
    const box = btn.closest('.wfm-flow');
    const stages = box.querySelector('.wfm-stages').value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [stage_name, department, grouping_name] = l.split('|').map((x) => (x || '').trim());
      return { stage_name, department, grouping_name };
    });
    const body = {
      name: box.querySelector('.wfm-name').value,
      work_names: box.querySelector('.wfm-works').value,
      stages,
      enabled: box.querySelector('.wfm-enabled').checked,
    };
    const id = box.dataset.id;
    btn.disabled = true;
    try {
      const d = await call('/work-flows' + (id ? '/' + encodeURIComponent(id) : ''), { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) });
      toast(d.message, 'success');
      loadMaster();
    } catch (e) { toast(e.message, 'error'); btn.disabled = false; }
  }

  window.WF = { renderJob, reassign, assignAll, addSubtask, applyFlow, badge, group, toggle, newFlow, saveFlow, loadTracker, filterTracker };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(setupMasterPage, 800));
  else setTimeout(setupMasterPage, 800);
})();
