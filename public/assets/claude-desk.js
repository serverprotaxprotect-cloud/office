// Claude Desk on the office pages (see services/claudeDeskService.js):
// 1. Employees: a popup with Claude's open check-ins; a reason must be written for each.
// 2. Owner / manager: a "Claude Report" tab on office.html with Claude's reports, every
//    check-in with the reason and Claude's view, and a box to give Claude instructions.
(function () {
  if (!window.GBSession) return;
  const scope = /attendance\.html/.test(location.pathname) ? 'attendance' : 'office';
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDate = (d) => {
    if (!d) return '';
    const x = new Date(String(d).length === 10 ? d + 'T00:00:00' : d);
    return isNaN(x) ? esc(d) : x.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };
  const fmtTime = (d) => {
    if (!d) return '';
    const x = new Date(d);
    return isNaN(x) ? '' : x.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  };
  async function call(path, opts = {}) {
    const res = await GBSession.fetch('/api/claude-desk' + path, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    }, scope);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.message || 'Request failed');
    return data;
  }

  const style = document.createElement('style');
  style.textContent = `
    #cdOverlay{position:fixed;inset:0;background:rgba(15,23,42,.72);z-index:100000;display:none;align-items:center;justify-content:center;padding:16px}
    #cdOverlay.open{display:flex}
    .cd-box{background:#fff;border-radius:12px;max-width:620px;width:100%;max-height:90vh;overflow:auto;box-shadow:0 20px 60px rgba(0,0,0,.35);font-family:inherit}
    .cd-head{padding:18px 22px;border-bottom:1px solid #e2e8f0;display:flex;gap:12px;align-items:center}
    .cd-head .cd-av{width:40px;height:40px;border-radius:50%;background:#d97706;color:#fff;font-weight:800;display:flex;align-items:center;justify-content:center;flex-shrink:0}
    .cd-head h2{margin:0;font-size:17px;color:#0f172a}.cd-head p{margin:2px 0 0;font-size:12px;color:#64748b}
    .cd-item{padding:16px 22px;border-bottom:1px solid #f1f5f9}
    .cd-item h3{margin:0 0 6px;font-size:14px;color:#1e293b}.cd-item .cd-msg{font-size:13px;line-height:1.6;color:#334155;white-space:pre-wrap}
    .cd-item .cd-date{font-size:11px;color:#94a3b8;margin-bottom:6px}
    .cd-item textarea{width:100%;box-sizing:border-box;min-height:80px;margin-top:10px;border:1px solid #cbd5e1;border-radius:8px;padding:9px;font:inherit;font-size:13px;resize:vertical}
    .cd-item .cd-err{color:#dc2626;font-size:12px;margin-top:6px;min-height:14px}
    .cd-btn{border:0;border-radius:8px;padding:9px 14px;font-size:13px;font-weight:700;cursor:pointer;background:#2563eb;color:#fff;margin-top:8px}
    .cd-btn:disabled{opacity:.6;cursor:default}
    .cd-foot{padding:12px 22px 18px;font-size:11px;color:#64748b}
    body.cd-blocked{overflow:hidden}
    .cdr-grid{display:grid;gap:16px}
    .cdr-card{background:#fff;border-radius:10px;box-shadow:0 1px 4px rgba(0,0,0,.06);padding:14px 16px}
    .cdr-card h3{margin:0 0 10px;font-size:14px;color:#1e293b}
    .cdr-report{border-left:4px solid #d97706;padding:8px 12px;margin-bottom:10px;background:#fffbeb;border-radius:6px}
    .cdr-report summary{cursor:pointer;font-weight:700;font-size:13px}
    .cdr-report pre{white-space:pre-wrap;font:inherit;font-size:13px;line-height:1.6;margin:8px 0 0;color:#334155}
    .cdr-tbl{width:100%;border-collapse:collapse;font-size:12px}
    .cdr-tbl th,.cdr-tbl td{border-bottom:1px solid #f1f5f9;padding:7px 6px;text-align:left;vertical-align:top}
    .cdr-tbl th{background:#f8fafc;color:#475569;font-weight:700;position:sticky;top:0}
    .cdr-badge{display:inline-block;padding:2px 8px;border-radius:20px;font-size:11px;font-weight:700;white-space:nowrap}
    .cdr-genuine{background:#dcfce7;color:#166534}.cdr-not_genuine{background:#fee2e2;color:#991b1b}
    .cdr-follow_up{background:#fef3c7;color:#92400e}.cdr-pending{background:#e2e8f0;color:#334155}
    .cdr-ins textarea{width:100%;box-sizing:border-box;min-height:70px;border:1px solid #cbd5e1;border-radius:8px;padding:9px;font:inherit;font-size:13px}
    .cdr-insitem{border-top:1px solid #f1f5f9;padding:8px 0;font-size:13px}
    .cdr-insitem .who{font-size:11px;color:#64748b}.cdr-insitem .reply{margin-top:4px;padding:6px 10px;background:#f1f5f9;border-radius:6px;white-space:pre-wrap}
  `;
  document.head.appendChild(style);

  // ── 1. Employee popup ───────────────────────────────────────
  let overlay = null;
  function renderPopup(list) {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'cdOverlay';
      document.body.appendChild(overlay);
      overlay.addEventListener('click', onPopupClick);
    }
    if (!list.length) {
      overlay.classList.remove('open');
      document.body.classList.remove('cd-blocked');
      return;
    }
    const user = GBSession.userFor(scope) || {};
    overlay.innerHTML = `<div class="cd-box" role="dialog" aria-modal="true">
      <div class="cd-head"><div class="cd-av">C</div><div>
        <h2>${esc(user.formal_name || user.name || '')}, ek minute baat karni hai</h2>
        <p>Claude (office assistant) ka message. Har sawal ka jawab likh kar Save karein, phir aap kaam jaari rakh sakte hain.</p>
      </div></div>
      ${list.map((c) => `<div class="cd-item" data-id="${esc(c.id)}">
        <div class="cd-date">${fmtDate(c.checkin_date)}</div>
        <h3>${esc(c.title)}</h3>
        <div class="cd-msg">${esc(c.message)}</div>
        <textarea maxlength="3000" placeholder="Apna reason / jawab yahan likhein..."></textarea>
        <div class="cd-err"></div>
        <button class="cd-btn" type="button" data-cd-save="${esc(c.id)}">Save</button>
      </div>`).join('')}
      <div class="cd-foot">Aapka jawab Claude padhega aur manager ki report mein jayega. Sach aur saaf likhein.</div>
    </div>`;
    overlay.classList.add('open');
    document.body.classList.add('cd-blocked');
  }

  async function onPopupClick(event) {
    const btn = event.target.closest('[data-cd-save]');
    if (!btn) return;
    const item = btn.closest('.cd-item');
    const text = item.querySelector('textarea').value.trim();
    const err = item.querySelector('.cd-err');
    if (text.length < 5) { err.textContent = 'Kripya apna reason likhein.'; item.querySelector('textarea').focus(); return; }
    btn.disabled = true;
    err.textContent = '';
    try {
      await call(`/my/${encodeURIComponent(btn.dataset.cdSave)}/reason`, { method: 'POST', body: JSON.stringify({ reason: text }) });
      await loadPopup();
    } catch (e) {
      err.textContent = e.message;
      btn.disabled = false;
    }
  }

  async function loadPopup() {
    const user = GBSession.userFor(scope) || {};
    if (user.user_type !== 'employee' || !GBSession.tokenFor(scope)) return;
    try {
      const data = await call('/my');
      renderPopup(data.checkins || []);
    } catch (e) {
      console.warn('[Claude Desk]', e.message);
    }
  }

  // ── 2. Claude Report tab (office.html only) ─────────────────
  const reportState = { days: 7 };
  async function setupReportTab() {
    const dash = document.getElementById('panel-dashboard');
    const sbAnchor = document.getElementById('sb-chat') || document.getElementById('sb-notifications');
    if (!dash || !sbAnchor) return;
    let access;
    try { access = await call('/access'); } catch { return; }
    if (!access.can_view_report) return;

    const sb = document.createElement('div');
    sb.className = 'sb-item';
    sb.id = 'sb-claudereport';
    sb.innerHTML = '<span class="ic">&#129302;</span>Claude Report';
    sb.onclick = () => window.showPanel('claudereport');
    sbAnchor.insertAdjacentElement('afterend', sb);

    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.id = 'panel-claudereport';
    panel.innerHTML = `<div class="page-title"><span>Claude Report <small>Attendance, tasks and employees' reasons, as seen by Claude</small></span>
      <span><select id="cdrDays" style="margin-right:8px"><option value="1">Aaj</option><option value="7" selected>Last 7 days</option><option value="30">Last 30 days</option></select>
      <button class="btn-sm btn-view" id="cdrRefresh">Refresh</button></span></div>
      <div class="cdr-grid">
        <div class="cdr-card cdr-ins"><h3>Claude ko instruction</h3>
          <textarea id="cdrInsText" maxlength="4000" placeholder="Jaise: Harshit ka reason theek hai, unhe 2 din chhoot do. Ya: Saturday ko late check mat karna."></textarea>
          <button class="cd-btn" id="cdrInsSend" type="button">Bhejo</button> <span id="cdrInsMsg" style="font-size:12px;color:#64748b"></span>
          <div id="cdrInsList"></div></div>
        <div class="cdr-card"><h3>Claude ki reports</h3><div id="cdrReports">Loading...</div></div>
        <div class="cdr-card"><h3>Employees se baat (check-ins)</h3><div style="overflow:auto;max-height:60vh"><table class="cdr-tbl">
          <thead><tr><th>Date</th><th>Employee</th><th>Baat</th><th>Employee ka reason</th><th>Claude ki raay</th></tr></thead>
          <tbody id="cdrCheckins"><tr><td colspan="5">Loading...</td></tr></tbody></table></div></div>
      </div>`;
    dash.parentElement.appendChild(panel);
    panel.querySelector('#cdrRefresh').onclick = loadReport;
    panel.querySelector('#cdrDays').onchange = (e) => { reportState.days = Number(e.target.value) || 7; loadReport(); };
    panel.querySelector('#cdrInsSend').onclick = sendInstruction;

    const original = window.showPanel;
    if (typeof original === 'function') {
      window.showPanel = function (name) {
        original.apply(this, arguments);
        if (name === 'claudereport') loadReport();
      };
    }
  }

  const VERDICT = { genuine: 'Genuine', not_genuine: 'Genuine nahi', follow_up: 'Follow-up', pending: 'Review baaki' };

  async function loadReport() {
    const repEl = document.getElementById('cdrReports');
    const chkEl = document.getElementById('cdrCheckins');
    const insEl = document.getElementById('cdrInsList');
    try {
      const d = await call(`/report?days=${reportState.days}`);
      repEl.innerHTML = d.reports.length ? d.reports.map((r, i) => `<details class="cdr-report"${i === 0 ? ' open' : ''}>
          <summary>${fmtDate(r.report_date)}: ${esc(r.title)}</summary><pre>${esc(r.body)}</pre></details>`).join('')
        : '<div style="font-size:13px;color:#64748b">Abhi koi report nahi.</div>';
      chkEl.innerHTML = d.checkins.length ? d.checkins.map((c) => `<tr>
          <td>${fmtDate(c.checkin_date)}</td>
          <td><b>${esc(c.employee_name || c.emp_id)}</b><br><span style="color:#94a3b8">${esc(c.emp_id)}</span></td>
          <td><b>${esc(c.title)}</b><div style="white-space:pre-wrap;color:#475569">${esc(c.message)}</div></td>
          <td>${c.reason ? `<div style="white-space:pre-wrap">${esc(c.reason)}</div><span style="color:#94a3b8">${fmtTime(c.reason_at)}</span>` : '<span style="color:#dc2626">Abhi jawab nahi diya</span>'}</td>
          <td><span class="cdr-badge cdr-${esc(c.verdict)}">${esc(VERDICT[c.verdict] || c.verdict)}</span>${c.claude_note ? `<div style="white-space:pre-wrap;margin-top:4px">${esc(c.claude_note)}</div>` : ''}</td>
        </tr>`).join('') : '<tr><td colspan="5">Is samay mein koi check-in nahi.</td></tr>';
      insEl.innerHTML = d.instructions.map((x) => `<div class="cdr-insitem">
          <div class="who">${esc(x.author_name || '')}, ${fmtTime(x.created_at)}</div>
          <div style="white-space:pre-wrap">${esc(x.message)}</div>
          ${x.claude_reply ? `<div class="reply"><b>Claude:</b> ${esc(x.claude_reply)}</div>` : '<div class="who">Claude agli baar padhega.</div>'}
        </div>`).join('');
    } catch (e) {
      repEl.textContent = e.message;
    }
  }

  async function sendInstruction() {
    const box = document.getElementById('cdrInsText');
    const msg = document.getElementById('cdrInsMsg');
    const text = box.value.trim();
    if (!text) { box.focus(); return; }
    try {
      await call('/instructions', { method: 'POST', body: JSON.stringify({ message: text }) });
      box.value = '';
      msg.textContent = 'Bhej diya. Claude agli baar padhega.';
      loadReport();
    } catch (e) {
      msg.textContent = e.message;
    }
  }

  if (!/login|forgot-password|signup/.test(location.pathname)) {
    window.addEventListener('load', () => setTimeout(() => {
      loadPopup();
      setupReportTab();
      setInterval(loadPopup, 15 * 60000);
    }, 800));
  }
})();
