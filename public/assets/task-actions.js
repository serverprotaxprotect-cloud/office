// Smart task actions on the task lists (office.html loadTasks):
// 1. One main button per row that fits the task (Done / Stages d/t / Today's update), the rest in a "⋯" menu,
//    and a click anywhere on the row opens the task.
// 2. Quick update: status + remark with ready remarks, optional due date (moving it later needs a reason).
// 3. Smart complete: ready completion remarks; the toast names the next stage and who has it.
// 4. Tick several rows to Complete / Reassign / change Due date together.
(function () {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const jsq = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const toast = (m, t) => (typeof window.showToast === 'function' ? window.showToast(m, t) : console.log(m));
  const callApi = (path, opts) => (typeof api === 'function' ? api(path, opts) : Promise.resolve({ success: false, message: 'Please reload the page' }));
  const refresh = () => { try { window.refreshTaskPanels(); } catch (e) { /* ignore */ } };
  const meta = () => (typeof META !== 'undefined' ? META : { statuses: [], employees: [] });
  const me = () => (typeof user !== 'undefined' ? user : {});
  const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

  const UPDATE_REMARKS = ['Work in progress', 'Awaiting documents from client', 'Called client, awaiting reply', 'Under review', 'Payment / challan pending', 'Portal issue, will retry tomorrow', 'Awaiting DSC'];
  const DONE_REMARKS = ['Work completed, file updated', 'Filed, acknowledgement saved', 'Sent to client', 'Reviewed, all correct'];

  const style = document.createElement('style');
  style.textContent = `
    tr[data-ta-id]{cursor:pointer}
    tr[data-ta-id]:hover td{background:#f8fafc}
    .ta-main{border:0;border-radius:7px;padding:6px 12px;font-size:12.5px;font-weight:700;cursor:pointer;white-space:nowrap}
    .ta-done{background:#dcfce7;color:#166534}.ta-done:hover{background:#bbf7d0}
    .ta-stage{background:#ede9fe;color:#5b21b6}.ta-stage:hover{background:#ddd6fe}
    .ta-late{background:#fee2e2;color:#991b1b}.ta-late:hover{background:#fecaca}
    .ta-view{background:#e0f2fe;color:#075985}
    .ta-more{border:1px solid #cbd5e1;background:#fff;border-radius:7px;padding:5px 9px;font-weight:800;cursor:pointer;margin-left:4px}
    .ta-menu{position:fixed;z-index:9999;background:#fff;border:1px solid #e2e8f0;border-radius:9px;box-shadow:0 8px 24px rgba(0,0,0,.14);padding:5px;min-width:180px}
    .ta-menu button{display:block;width:100%;text-align:left;border:0;background:none;padding:8px 10px;border-radius:6px;font-size:13px;cursor:pointer}
    .ta-menu button:hover{background:#f1f5f9}
    .ta-chk{margin-right:6px;vertical-align:middle;cursor:pointer}
    .ta-qa{border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;border-radius:6px;padding:1px 6px;font-size:12px;line-height:18px;cursor:pointer;margin-left:4px;vertical-align:middle}
    .ta-qa:hover{background:#3730a3;color:#fff;border-color:#3730a3}
    .ta-pick{position:fixed;z-index:10000;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 10px 30px rgba(15,23,42,.18);width:250px;padding:8px;font-size:13px}
    .ta-pick .hd{font-size:11px;font-weight:700;color:#64748b;margin:0 2px 6px}
    .ta-pick input{width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:6px;padding:6px 8px;font:inherit;font-size:12.5px;margin-bottom:6px}
    .ta-pick .ls{max-height:260px;overflow:auto}
    .ta-pick .it{display:block;width:100%;text-align:left;border:0;background:none;padding:7px 8px;border-radius:6px;cursor:pointer;font:inherit;font-size:13px;color:#0f172a}
    .ta-pick .it:hover,.ta-pick .it.kb{background:#eef2ff}
    .ta-pick .it.cur{color:#94a3b8;cursor:default}.ta-pick .it.cur::after{content:' (current)';font-size:11px}
    .ta-pick .it small{color:#94a3b8;margin-left:4px}
    .ta-chips{display:flex;flex-wrap:wrap;gap:5px;margin:6px 0 2px}
    .ta-chips span{background:#f1f5f9;border:1px solid #e2e8f0;border-radius:12px;padding:3px 9px;font-size:11.5px;cursor:pointer}
    .ta-chips span:hover{background:#e0f2fe;border-color:#bae6fd}
    .ta-box label{display:block;font-size:11.5px;font-weight:700;color:#64748b;margin:10px 0 3px}
    .ta-box select,.ta-box input,.ta-box textarea{width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:7px;padding:8px 10px;font:inherit;font-size:13px}
    .ta-bulk{position:sticky;bottom:10px;z-index:50;display:none;align-items:center;gap:8px;flex-wrap:wrap;background:#1e293b;color:#fff;border-radius:10px;padding:10px 14px;margin-top:10px;box-shadow:0 6px 20px rgba(0,0,0,.2);font-size:13px}
    .ta-wait{display:inline-block;background:#fef3c7;color:#92400e;border:1px solid #fde68a;border-radius:7px;padding:5px 10px;font-size:12px;font-weight:700;white-space:nowrap}
    .tc-tabs{display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap}
    .tc-tabs button{border:1px solid #cbd5e1;background:#fff;border-radius:8px;padding:6px 14px;font-weight:700;font-size:13px;cursor:pointer}
    .tc-tabs button.on{background:#1e293b;color:#fff;border-color:#1e293b}
    .tc-tbl{width:100%;border-collapse:collapse;font-size:13px;background:#fff;border-radius:10px;overflow:hidden}
    .tc-tbl th{background:#f1f5f9;text-align:left;padding:9px 10px;font-size:12px;color:#475569}
    .tc-tbl td{padding:9px 10px;border-top:1px solid #e2e8f0;vertical-align:top}
    .tc-tbl .rs{color:#334155;max-width:340px}
    .tc-cnt{background:#ef4444;color:#fff;border-radius:10px;padding:0 7px;font-size:11px;margin-left:6px;font-weight:800}
    .ta-bulk button{border:0;border-radius:7px;padding:6px 12px;font-weight:700;cursor:pointer;font-size:12.5px}
  `;
  document.head.appendChild(style);

  // ── Row parts ─────────────────────────────────────────────
  const closed = (t) => ['Completed', 'Cancelled'].includes(t.status);
  const openStages = (t) => (t.job_total ? t.job_total - (t.job_done || 0) : 0);

  function checkbox(t) {
    if (closed(t)) return '';
    return `<input type="checkbox" class="ta-chk" data-id="${esc(t.task_id)}" onclick="event.stopPropagation();TA.picked()">`;
  }

  function actions(t) {
    const id = jsq(t.task_id);
    let main;
    if (closed(t)) main = `<button class="ta-main ta-view" onclick="event.stopPropagation();viewTask('${id}')">View</button>`;
    else if (openStages(t)) main = `<button class="ta-main ta-stage" title="The job completes when all stages are done" onclick="event.stopPropagation();viewTask('${id}')">&#129513; Stages ${t.job_done || 0}/${t.job_total}</button>`;
    else if (t.is_overdue) main = `<button class="ta-main ta-late" onclick="event.stopPropagation();TA.quick('${id}')">&#9888; Today's update</button>`;
    else main = `<button class="ta-main ta-done" onclick="event.stopPropagation();markTaskComplete('${id}', this)">&#10003; Done</button>`;
    if (t.cancel_pending && !closed(t)) main = `<span class="ta-wait" title="Cancellation requested. The task stays here until the owner, manager or HR decides.">&#9203; Waiting for manager approval</span>`;
    return `<div style="display:flex;align-items:center;white-space:nowrap">${main}<button class="ta-more" title="More options" onclick="event.stopPropagation();TA.menu(this,'${id}')">&#8943;</button></div>`;
  }

  function rowAttrs(t) {
    return ` data-ta-id="${esc(t.task_id)}" onclick="TA.rowClick(event,'${jsq(t.task_id)}')"`;
  }

  function rowClick(ev, id) {
    if (ev.target.closest('button,a,input,select,textarea,label,.wf-chip')) return;
    if (window.getSelection && String(window.getSelection())) return; // selecting text, not opening
    window.viewTask(id);
  }

  // ── ⋯ menu ────────────────────────────────────────────────
  let menuEl = null;
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
  document.addEventListener('click', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });
  window.addEventListener('scroll', closeMenu, true);

  function findTask(id) { return (lastTasks.get(id)) || { task_id: id }; }

  function menu(btn, id) {
    closeMenu();
    const t = findTask(id);
    const items = [
      ['&#128065; View', () => window.viewTask(id)],
      ['&#9998; Quick update (remark / status)', () => quick(id)],
    ];
    if (!closed(t) && !openStages(t)) items.push(['&#10003; Mark as Complete', () => window.markTaskComplete(id)]);
    if (!closed(t)) items.push(['&#128100; Reassign with remark', () => reassignOne(id)]);
    if (!closed(t) && !t.cancel_pending) items.push([cancelAccess.approver ? '&#10006; Cancel task (with reason)' : '&#10006; Request cancellation', () => requestCancel(id)]);
    items.push(['&#9881; Full update (reassign, fees...)', () => window.quickUpdate(id, t.status, t.priority, t.due_date || '')]);
    items.push(['&#128172; Chat', () => window.openChatForTask(id, t.client_id || '', t.legal_name || t.business_name || '', t.work_name || 'Task')]);
    menuEl = document.createElement('div');
    menuEl.className = 'ta-menu';
    items.forEach(([label, fn]) => {
      const b = document.createElement('button');
      b.innerHTML = label;
      b.onclick = (e) => { e.stopPropagation(); closeMenu(); fn(); };
      menuEl.appendChild(b);
    });
    document.body.appendChild(menuEl);
    const r = btn.getBoundingClientRect();
    const w = menuEl.offsetWidth;
    menuEl.style.top = Math.min(r.bottom + 4, window.innerHeight - menuEl.offsetHeight - 8) + 'px';
    menuEl.style.left = Math.max(8, r.right - w) + 'px';
  }

  // ── Small modal ──────────────────────────────────────────
  function modal(title, bodyHtml, okLabel, onOk) {
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.innerHTML = `<div class="modal ta-box" style="max-width:520px"><div class="modal-title">${title}</div>${bodyHtml}
      <div class="alert-err hidden ta-err" style="margin-top:10px"></div>
      <div class="modal-actions"><button class="btn-cancel ta-cancel">Cancel</button><button class="btn btn-primary ta-ok">${okLabel}</button></div></div>`;
    const close = () => wrap.remove();
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    wrap.querySelector('.ta-cancel').onclick = close;
    const err = wrap.querySelector('.ta-err');
    const ok = wrap.querySelector('.ta-ok');
    ok.onclick = async () => {
      err.classList.add('hidden');
      ok.disabled = true;
      const old = ok.innerHTML;
      ok.textContent = 'Saving...';
      try {
        const msg = await onOk(wrap);
        if (msg === false) { ok.disabled = false; ok.innerHTML = old; return; }
        close();
      } catch (e) {
        err.textContent = e.message || 'Error';
        err.classList.remove('hidden');
        ok.disabled = false;
        ok.innerHTML = old;
      }
    };
    wrap.querySelectorAll('.ta-chips span').forEach((c) => {
      c.onclick = () => {
        const ta = wrap.querySelector(c.parentElement.dataset.for);
        ta.value = ta.value.trim() ? ta.value.trim() + '. ' + c.textContent : c.textContent;
        ta.focus();
      };
    });
    document.body.appendChild(wrap);
    return wrap;
  }
  const chips = (list, target) => `<div class="ta-chips" data-for="${target}">${list.map((x) => `<span>${esc(x)}</span>`).join('')}</div>`;
  const statusOptions = (cur) => (meta().statuses || ['Pending', 'Pending by Client'])
    .filter((s) => s !== 'Completed' && s !== 'Cancelled')
    .map((s) => `<option${s === cur ? ' selected' : ''}>${esc(s)}</option>`).join('');
  const employeeOptions = () => (meta().employees || [])
    .map((e) => `<option value="${esc(e.emp_id)}" data-name="${esc(e.formal_name || e.name)}">${esc(e.formal_name || e.name)} (${esc(e.emp_id)})</option>`).join('');

  // ── 2. Quick update ──────────────────────────────────────
  function quick(id) {
    const t = findTask(id);
    const due = t.due_date ? String(t.due_date).slice(0, 10) : '';
    modal(`Quick update <small style="font-size:12px;color:#64748b">${esc(id)} &middot; ${esc(t.work_name || '')}</small>`, `
      ${t.is_overdue ? '<div class="alert-info" style="margin-bottom:6px">This task is past its due date. Please add today&#39;s progress. To extend the due date, a reason is required.</div>' : ''}
      <label>Today's progress (remark) *</label>
      <textarea class="ta-remark" rows="3" placeholder="e.g. Awaiting bank statement from client, expected tomorrow"></textarea>
      ${chips(UPDATE_REMARKS, '.ta-remark')}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <div><label>Status</label><select class="ta-status">${statusOptions(t.status)}</select></div>
        <div><label>Due date ${due ? '' : '(optional)'}</label><input type="date" class="ta-due" value="${esc(due)}"></div>
      </div>`, 'Save update', async (w) => {
      const remark = w.querySelector('.ta-remark').value.trim();
      if (!remark) throw new Error('Please enter a remark');
      const st = w.querySelector('.ta-status').value;
      const nd = w.querySelector('.ta-due').value;
      const body = { internal_remark: remark };
      if (st && st !== t.status) body.status = st;
      if (st === 'Pending by Client') body.client_pending_remark = remark;
      if (nd && nd !== due) body.due_date = nd;
      const d = await callApi(`/tasks/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) });
      if (!d.success) throw new Error(d.message || 'Update failed');
      toast('Update saved', 'success');
      refresh();
    });
  }

  // ── 3. Smart complete: ready remarks in the existing modal, next stage in the toast ──
  function enhanceCompleteModal() {
    const ta = document.getElementById('ct_completion_remark');
    if (!ta || document.getElementById('ta_done_chips')) return;
    const div = document.createElement('div');
    div.id = 'ta_done_chips';
    div.className = 'ta-chips';
    div.innerHTML = DONE_REMARKS.map((x) => `<span>${esc(x)}</span>`).join('');
    div.querySelectorAll('span').forEach((c) => { c.onclick = () => { ta.value = ta.value.trim() ? ta.value.trim() + '. ' + c.textContent : c.textContent; ta.focus(); }; });
    ta.insertAdjacentElement('afterend', div);
  }

  // ── 4. Bulk ──────────────────────────────────────────────
  function bar() {
    let el = document.getElementById('taBulk');
    if (!el) {
      el = document.createElement('div');
      el.id = 'taBulk';
      el.className = 'ta-bulk';
      el.innerHTML = `<b class="ta-n"></b>
        <button style="background:#22c55e;color:#fff" onclick="TA.bulk('complete')">&#10003; Complete</button>
        <button style="background:#38bdf8;color:#0f172a" onclick="TA.bulk('reassign')">&#128100; Reassign</button>
        <button style="background:#fbbf24;color:#1e293b" onclick="TA.bulk('due')">&#128197; Due date</button>
        <button style="background:#e2e8f0;color:#1e293b" onclick="TA.bulk('remark')">&#9998; Remark</button>
        <button style="background:transparent;color:#cbd5e1;border:1px solid #475569" onclick="TA.clear()">Clear</button>`;
      document.body.appendChild(el);
      el.style.position = 'fixed';
      el.style.left = '50%';
      el.style.transform = 'translateX(-50%)';
      el.style.bottom = '16px';
    }
    return el;
  }
  const pickedIds = () => [...document.querySelectorAll('.panel.active .ta-chk:checked, .ta-chk:checked')]
    .map((c) => c.dataset.id).filter((v, i, a) => a.indexOf(v) === i);
  function picked() {
    const ids = pickedIds();
    const el = bar();
    el.style.display = ids.length ? 'flex' : 'none';
    el.querySelector('.ta-n').textContent = `${ids.length} selected`;
  }
  function clear() {
    document.querySelectorAll('.ta-chk:checked').forEach((c) => { c.checked = false; });
    picked();
  }

  async function runAll(ids, makeBody, label) {
    let ok = 0;
    const fails = [];
    for (const id of ids) {
      const d = await callApi(`/tasks/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(makeBody(id)) }).catch(() => ({ success: false, message: 'Network error' }));
      if (d.success) ok++; else fails.push(`${id}: ${d.message || 'error'}`);
    }
    toast(`${label}: ${ok} done${fails.length ? `, ${fails.length} failed` : ''}`, fails.length ? 'error' : 'success');
    refresh();
    clear();
    if (fails.length) {
      modal('These tasks could not be updated', `<div style="font-size:12.5px;max-height:300px;overflow:auto">${fails.map(esc).join('<br>')}</div>`, 'OK', async () => {});
    }
  }

  // ── Quick assign: icon next to the name, click opens the employee list ──
  let pickEl = null;
  function closePick() { if (pickEl) { pickEl.remove(); pickEl = null; } }
  document.addEventListener('click', (e) => { if (pickEl && !pickEl.contains(e.target) && !e.target.closest('.ta-qa')) closePick(); });
  window.addEventListener('scroll', (e) => { if (pickEl && !pickEl.contains(e.target)) closePick(); }, true);
  function pick(btn, opts) {
    closePick();
    const list = meta().employees || [];
    pickEl = document.createElement('div');
    pickEl.className = 'ta-pick';
    pickEl.innerHTML = `<div class="hd">${esc(opts.title || 'Reassign to')}</div><input type="text" placeholder="Search employee">
      <div class="ls">${list.map((e) => `<button type="button" class="it${e.emp_id === opts.current ? ' cur' : ''}" data-id="${esc(e.emp_id)}" data-name="${esc(e.formal_name || e.name)}">${esc(e.formal_name || e.name)}<small>${esc(e.emp_id)}</small></button>`).join('') || '<div class="hd">No employees loaded</div>'}</div>`;
    document.body.appendChild(pickEl);
    const r = btn.getBoundingClientRect();
    const h = pickEl.offsetHeight;
    pickEl.style.top = (r.bottom + 4 + h > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px';
    pickEl.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 260)) + 'px';
    const inp = pickEl.querySelector('input');
    inp.oninput = () => {
      const v = inp.value.toLowerCase().trim();
      pickEl.querySelectorAll('.it').forEach((b) => { b.style.display = !v || b.textContent.toLowerCase().includes(v) ? '' : 'none'; });
    };
    inp.onkeydown = (e) => {
      if (e.key === 'Escape') closePick();
      if (e.key === 'Enter') { const b = [...pickEl.querySelectorAll('.it:not(.cur)')].find((x) => x.style.display !== 'none'); if (b) b.click(); }
    };
    pickEl.querySelectorAll('.it').forEach((b) => {
      b.onclick = async (e) => {
        e.stopPropagation();
        if (b.classList.contains('cur')) return;
        const emp = { id: b.dataset.id, name: b.dataset.name };
        closePick();
        btn.disabled = true;
        try { await opts.onPick(emp); } catch (err) { toast(err.message || 'Reassign failed', 'error'); }
        btn.disabled = false;
      };
    });
    setTimeout(() => inp.focus(), 30);
  }
  const qaIcon = '&#128100;&#8644;';
  // Task lists and task view: name + icon; pick a name and it is saved at once.
  function qaButton(t) {
    if (closed(t)) return '';
    return `<button type="button" class="ta-qa" title="Quick reassign" onclick="event.stopPropagation();TA.quickAssign(this,'${jsq(t.task_id)}')">${qaIcon}</button>`;
  }
  function quickAssign(btn, id) {
    const t = findTask(id);
    pick(btn, {
      current: t.assigned_to_id,
      title: `Reassign ${id}`,
      onPick: async (emp) => {
        const b = { assigned_to_id: emp.id, assigned_to_name: emp.name };
        if (!t.due_date) b.due_date = today();
        const d = await callApi(`/tasks/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(b) });
        if (!d.success) throw new Error(d.message || 'Reassign failed');
        t.assigned_to_id = emp.id; t.assigned_to_name = emp.name;
        toast(`${id} reassigned to ${emp.name}`, 'success');
        refresh();
      },
    });
  }

  function reassignOne(id) {
    const t = findTask(id);
    modal(`Reassign <small style="font-size:12px;color:#64748b">${esc(id)} &middot; ${esc(t.work_name || '')}</small>`,
      `<div style="font-size:12.5px;color:#475569;margin-bottom:6px">Currently with: <b>${esc(t.assigned_to_name || '--')}</b></div>
      <label>Assign to *</label><select class="ta-e"><option value="">-- Select employee --</option>${employeeOptions()}</select>
      <label>Remark (optional)</label><textarea class="ta-r" rows="2" placeholder="e.g. Assignee on leave"></textarea>`, 'Reassign', async (w) => {
      const sel = w.querySelector('.ta-e');
      if (!sel.value) throw new Error('Please select an employee');
      if (sel.value === t.assigned_to_id) throw new Error('This task is already assigned to this employee');
      const b = { assigned_to_id: sel.value, assigned_to_name: sel.options[sel.selectedIndex].dataset.name };
      const r = w.querySelector('.ta-r').value.trim();
      if (r) b.internal_remark = r;
      if (!t.due_date) b.due_date = today();
      const d = await callApi(`/tasks/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(b) });
      if (!d.success) throw new Error(d.message || 'Reassign failed');
      toast(`${id} reassigned to ${b.assigned_to_name}`, 'success');
      refresh();
    });
    setTimeout(() => { const s = document.querySelector('.ta-box .ta-e'); if (s) s.focus(); }, 50);
  }

  function bulk(kind) {
    const ids = pickedIds();
    if (!ids.length) return;
    const n = ids.length;
    if (kind === 'complete') {
      modal(`Complete ${n} tasks`, `
        <div class="alert-info">Tasks with open job stages or that need an SRN/UDIN cannot be completed here. Please complete them individually.</div>
        <label>Completion remark (applies to all) *</label><textarea class="ta-r" rows="3"></textarea>${chips(DONE_REMARKS, '.ta-r')}`, 'Complete', async (w) => {
        const r = w.querySelector('.ta-r').value.trim();
        if (!r) throw new Error('Please enter a remark');
        await runAll(ids, () => ({ status: 'Completed', completion_remark: r }), 'Complete');
      });
    } else if (kind === 'reassign') {
      modal(`Reassign ${n} tasks`, `<label>Assign to *</label><select class="ta-e"><option value="">-- Select employee --</option>${employeeOptions()}</select>
        <label>Remark (optional)</label><textarea class="ta-r" rows="2"></textarea>`, 'Reassign', async (w) => {
        const sel = w.querySelector('.ta-e');
        if (!sel.value) throw new Error('Please select an employee');
        const name = sel.options[sel.selectedIndex].dataset.name;
        const r = w.querySelector('.ta-r').value.trim();
        await runAll(ids, (id) => {
          const t = findTask(id);
          const b = { assigned_to_id: sel.value, assigned_to_name: name };
          if (r) b.internal_remark = r;
          if (!t.due_date) b.due_date = today();
          return b;
        }, 'Reassign');
      });
    } else if (kind === 'due') {
      modal(`Due date for ${n} tasks`, `<label>New due date *</label><input type="date" class="ta-d">
        <label>Reason * (required when extending the due date)</label><textarea class="ta-r" rows="2"></textarea>${chips(['Documents not received from client', 'Portal issue', 'Workload / priorities changed'], '.ta-r')}`, 'Save', async (w) => {
        const d = w.querySelector('.ta-d').value;
        const r = w.querySelector('.ta-r').value.trim();
        if (!d) throw new Error('Please select a date');
        if (!r) throw new Error('Please enter a reason');
        await runAll(ids, () => ({ due_date: d, internal_remark: r }), 'Due date');
      });
    } else if (kind === 'remark') {
      modal(`Remark on ${n} tasks`, `<label>Remark *</label><textarea class="ta-r" rows="3"></textarea>${chips(UPDATE_REMARKS, '.ta-r')}`, 'Save', async (w) => {
        const r = w.querySelector('.ta-r').value.trim();
        if (!r) throw new Error('Please enter a remark');
        await runAll(ids, () => ({ internal_remark: r }), 'Remark');
      });
    }
  }

  // ── 5. Cancel with approval ──────────────────────────────
  // Employees cannot cancel a task themselves: they ask, with a reason. The task stays in their list
  // as "Waiting for manager approval" until the owner, manager or HR approves (task Cancelled) or rejects.
  const CANCEL_REASONS = ['Duplicate task (same work already in another task)', 'Created by mistake', 'Client cancelled the work', 'Work not required / not applicable', 'Should be assigned to someone else'];
  const cancelAccess = { approver: false, pending: 0, loaded: false };

  function requestCancel(id) {
    const t = findTask(id);
    const approver = cancelAccess.approver;
    modal(`${approver ? 'Cancel task' : 'Request cancellation'} <small style="font-size:12px;color:#64748b">${esc(id)} &middot; ${esc(t.work_name || '')}</small>`, `
      <div class="alert-info" style="margin-bottom:6px">${approver
        ? 'The task will be cancelled now and kept in "Cancelled Tasks" with your reason.'
        : 'Your request goes to the owner, manager or HR. The task stays in your list as "Waiting for manager approval" until they decide.'}</div>
      <label>Reason for cancelling *</label>
      <textarea class="ta-cr" rows="3" placeholder="e.g. Same work already done in task TSKGB001-..."></textarea>
      ${chips(CANCEL_REASONS, '.ta-cr')}`, approver ? 'Cancel task' : 'Send request', async (w) => {
      const reason = w.querySelector('.ta-cr').value.trim();
      if (reason.length < 5) throw new Error('Please write the reason for cancelling');
      const d = await callApi(`/tasks/${encodeURIComponent(id)}/cancel-request`, { method: 'POST', body: JSON.stringify({ reason }) });
      if (!d.success) throw new Error(d.message || 'Request failed');
      if (d.status === 'pending') waitingNotice(t);
      else toast(d.message || 'Task cancelled', 'success');
      refresh();
      loadCancelAccess(true);
    });
  }

  function waitingNotice(t) {
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.innerHTML = `<div class="modal" style="max-width:420px;text-align:center">
      <div style="font-size:40px">&#9203;</div>
      <div class="modal-title" style="justify-content:center">Waiting for manager approval</div>
      <div style="font-size:13.5px;color:#334155;line-height:1.5">Your request to cancel <b>${esc(t.work_name || t.task_id)}</b> has been sent to the owner, manager and HR.<br>The task stays in your list until they decide. You will get a notification.</div>
      <div class="modal-actions" style="justify-content:center"><button class="btn btn-primary">OK</button></div></div>`;
    wrap.querySelector('button').onclick = () => wrap.remove();
    document.body.appendChild(wrap);
  }

  async function loadCancelAccess(force) {
    if (cancelAccess.loaded && !force) return cancelAccess;
    try {
      const d = await callApi('/tasks/cancel-requests?status=pending', { cache: false });
      if (d && d.success) {
        cancelAccess.approver = !!d.can_approve;
        cancelAccess.pending = (d.counts && d.counts.pending) || 0;
        cancelAccess.loaded = true;
        setupCancelTab();
      }
    } catch (e) { /* try again on the next list load */ }
    return cancelAccess;
  }

  const fmt = (v) => (v ? new Date(v).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '--');
  const tcState = { tab: 'pending' };

  function setupCancelTab() {
    if (!cancelAccess.approver) return;
    let sb = document.getElementById('sb-cancelled');
    if (!sb) {
      const anchor = document.getElementById('sb-completed');
      const dash = document.getElementById('panel-dashboard');
      if (!anchor || !dash) return;
      sb = document.createElement('div');
      sb.className = 'sb-item';
      sb.id = 'sb-cancelled';
      sb.onclick = () => window.showPanel('cancelled');
      anchor.insertAdjacentElement('afterend', sb);
      const panel = document.createElement('div');
      panel.className = 'panel';
      panel.id = 'panel-cancelled';
      panel.innerHTML = `<div class="page-title"><span>Cancelled Tasks <small style="font-size:12px;color:#64748b;font-weight:600">Employees cannot cancel a task on their own. Approve or reject their requests here.</small></span>
        <button class="btn-sm btn-view" id="tcRefresh">Refresh</button></div>
        <div class="tc-tabs"><button data-tab="pending">Waiting for approval</button><button data-tab="approved">Cancelled</button><button data-tab="rejected">Rejected requests</button></div>
        <div style="overflow:auto"><table class="tc-tbl"><thead id="tcHead"></thead><tbody id="tcBody"></tbody></table></div>`;
      dash.parentElement.appendChild(panel);
      panel.querySelector('#tcRefresh').onclick = loadCancelPanel;
      panel.querySelectorAll('.tc-tabs button').forEach((b) => { b.onclick = () => { tcState.tab = b.dataset.tab; loadCancelPanel(); }; });
      const original = window.showPanel;
      if (typeof original === 'function') {
        window.showPanel = function (name) {
          original.apply(this, arguments);
          if (name === 'cancelled') loadCancelPanel();
        };
      }
    }
    sb.innerHTML = `<span class="ic">&#10006;</span>Cancelled Tasks${cancelAccess.pending ? `<span class="tc-cnt">${cancelAccess.pending}</span>` : ''}`;
  }

  async function loadCancelPanel() {
    const body = document.getElementById('tcBody');
    const head = document.getElementById('tcHead');
    if (!body) return;
    document.querySelectorAll('#panel-cancelled .tc-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tcState.tab));
    const pending = tcState.tab === 'pending';
    head.innerHTML = `<tr><th>Task</th><th>Client / work</th><th>Assigned to</th><th>Requested by</th><th>Reason</th>${pending ? '<th>Action</th>' : '<th>Decided by</th><th>Remark</th>'}</tr>`;
    body.innerHTML = '<tr><td colspan="7">Loading...</td></tr>';
    const d = await callApi(`/tasks/cancel-requests?status=${tcState.tab}`, { cache: false });
    if (!d.success) { body.innerHTML = `<tr><td colspan="7">${esc(d.message || 'Could not load')}</td></tr>`; return; }
    if (pending) { cancelAccess.pending = (d.requests || []).length; setupCancelTab(); }
    if (!(d.requests || []).length) {
      body.innerHTML = `<tr><td colspan="7" class="empty-msg">${pending ? 'No requests waiting for approval.' : 'Nothing here yet.'}</td></tr>`;
      return;
    }
    body.innerHTML = d.requests.map((r) => `<tr>
      <td><a href="#" onclick="event.preventDefault();viewTask('${jsq(r.task_id)}')">${esc(r.task_id)}</a><div style="font-size:11.5px;color:#64748b">Due ${esc(r.due_date ? String(r.due_date).slice(0, 10) : '--')}</div></td>
      <td>${esc(r.legal_name || r.business_name || r.client_id || '--')}<div style="font-size:12px;color:#475569">${esc(r.work_name || '')}</div></td>
      <td>${esc(r.assigned_to_name || '--')}</td>
      <td>${esc(r.requested_by_name || r.requested_by_id)}<div style="font-size:11.5px;color:#64748b">${fmt(r.created_at)}</div></td>
      <td class="rs">${esc(r.reason)}</td>
      ${pending
        ? `<td style="white-space:nowrap"><button class="ta-main ta-done" onclick="TA.decideCancel(${Number(r.id)},'approve')">&#10003; Approve</button> <button class="ta-main ta-late" onclick="TA.decideCancel(${Number(r.id)},'reject')">&#10007; Reject</button></td>`
        : `<td>${esc(r.decided_by_name || '--')}<div style="font-size:11.5px;color:#64748b">${fmt(r.decided_at)}</div></td><td class="rs">${esc(r.decision_remark || '')}</td>`}
    </tr>`).join('');
  }

  function decideCancel(rid, action) {
    const approve = action === 'approve';
    modal(approve ? 'Approve cancellation' : 'Reject cancellation request', `
      <div class="alert-info" style="margin-bottom:6px">${approve
        ? 'The task (and its open stages, if it is a job) will be marked Cancelled and leave the employee&#39;s list. It stays under "Cancelled" with the reason.'
        : 'The task stays with the employee, who will be told to continue it.'}</div>
      <label>${approve ? 'Remark (optional)' : 'Why is it rejected? *'}</label>
      <textarea class="ta-dr" rows="3"></textarea>
      ${chips(approve ? ['Verified, duplicate', 'Verified, not required'] : ['The work is still required', 'Not a duplicate, please complete it'], '.ta-dr')}`,
    approve ? 'Approve' : 'Reject', async (w) => {
      const remark = w.querySelector('.ta-dr').value.trim();
      if (!approve && remark.length < 3) throw new Error('Please write why the request is rejected');
      const d = await callApi(`/tasks/cancel-requests/${rid}`, { method: 'PUT', body: JSON.stringify({ action, remark }) });
      if (!d.success) throw new Error(d.message || 'Failed');
      toast(approve ? `Task cancelled${d.stages_cancelled ? ` with ${d.stages_cancelled} open stage(s)` : ''}` : 'Request rejected', 'success');
      loadCancelPanel();
      refresh();
    });
  }

  // Task view: show the cancellation request, if any.
  function cancelDetail(data) {
    const box = document.getElementById('tcBox');
    if (!box) return;
    const r = (data && data.cancel_requests || [])[0];
    if (!r) { box.innerHTML = ''; return; }
    const color = { pending: '#92400e', approved: '#991b1b', rejected: '#166534' }[r.status] || '#334155';
    const label = { pending: '&#9203; Cancellation waiting for manager approval', approved: '&#10006; Cancelled', rejected: 'Cancellation request rejected' }[r.status] || r.status;
    box.innerHTML = `<div style="border:1px solid #e2e8f0;border-left:4px solid ${color};border-radius:8px;padding:10px 12px;margin:0 0 12px;font-size:13px">
      <div style="font-weight:800;color:${color}">${label}</div>
      <div style="margin-top:4px"><b>Reason</b> (${esc(r.requested_by_name || r.requested_by_id)}, ${fmt(r.created_at)}): ${esc(r.reason)}</div>
      ${r.decided_by_name ? `<div style="margin-top:3px"><b>${r.status === 'approved' ? 'Approved' : 'Decided'} by</b> ${esc(r.decided_by_name)}, ${fmt(r.decided_at)}${r.decision_remark && r.decision_remark !== r.reason ? `: ${esc(r.decision_remark)}` : ''}</div>` : ''}
    </div>`;
  }

  if (typeof api === 'function' && typeof token !== 'undefined' && token) setTimeout(() => loadCancelAccess(), 1200);

  // Lists hand their rows here so the menu and quick update know each task.
  const lastTasks = new Map();
  function remember(tasks) {
    (tasks || []).forEach((t) => lastTasks.set(t.task_id, t));
    setTimeout(picked, 0);
    enhanceCompleteModal();
    loadCancelAccess();
  }

  window.TA = { pick, qaButton, quickAssign, reassignOne, actions, checkbox, rowAttrs, rowClick, menu, quick, picked, clear, bulk, remember, requestCancel, decideCancel, cancelDetail, loadCancelAccess };
})();
