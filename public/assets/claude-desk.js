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
    .cd-item textarea.cd-wnote{min-height:56px}
    .cd-item .cd-err{color:#dc2626;font-size:12px;margin-top:6px;min-height:14px}
    .cd-btn{border:0;border-radius:8px;padding:9px 14px;font-size:13px;font-weight:700;cursor:pointer;background:#2563eb;color:#fff;margin-top:8px}
    .cd-btn:disabled{opacity:.6;cursor:default}
    .cd-foot{padding:12px 22px 18px;font-size:11px;color:#64748b}
    body.cd-blocked{overflow:hidden}
    #cdOverlay .cd-later{display:block;margin:10px auto 0;background:none;border:1px solid #cbd5e1;border-radius:20px;padding:7px 16px;color:#475569;font-size:13px;cursor:pointer;font-family:inherit}
    #cdOverlay .cd-later:hover{background:#f1f5f9}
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
  // Kinds: praise (confetti + one tap), wrap (Daily Wrap: 1-tap task updates + bulk work progress),
  // anything else (message + quick-reply chips + a short answer).
  const funStyle = document.createElement('style');
  funStyle.textContent = `
    .cd-box{border-radius:18px}
    .cd-head{background:linear-gradient(135deg,#6366f1,#ec4899);color:#fff;border-radius:18px 18px 0 0;border-bottom:0}
    .cd-head h2{color:#fff}.cd-head p{color:#fce7f3}
    .cd-head .cd-av{background:#fff;color:#6366f1;font-size:22px}
    .cd-streak{margin-left:auto;background:rgba(255,255,255,.2);border-radius:20px;padding:4px 10px;font-size:12px;font-weight:800;white-space:nowrap}
    .cd-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
    .cd-chip{border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;border-radius:16px;padding:5px 11px;font-size:12.5px;cursor:pointer}
    .cd-chip:hover,.cd-chip.on{background:#6366f1;color:#fff;border-color:#6366f1}
    .cd-tp{margin:8px 0 4px 18px;padding:0;font-size:13px;line-height:1.5;color:#1e293b}
    .cd-src{font-size:11.5px;color:#64748b;margin:2px 0 6px}
    .cd-quiz{background:#f8fafc;border:1px dashed #cbd5e1;border-radius:10px;padding:9px 11px;margin:8px 0;font-size:13px}
    .cd-quiz .cd-chip.ok{background:#16a34a;color:#fff;border-color:#16a34a}
    .cd-quiz .cd-chip.bad{background:#dc2626;color:#fff;border-color:#dc2626}
    .cd-quiz .cd-chip:disabled{cursor:default}
    .cd-tx{margin-top:7px;font-size:12.5px;color:#334155}
    .cd-qhead{font-size:13px;color:#4338ca;margin:4px 0 8px}
    .cd-opts{display:flex;flex-direction:column;gap:6px;margin-top:7px}
    .cd-opt{text-align:left;border:1px solid #cbd5e1;background:#fff;border-radius:9px;padding:8px 11px;font-size:13px;cursor:pointer}
    .cd-opt:hover{border-color:#6366f1}
    .cd-opt.on{background:#eef2ff;border-color:#6366f1;font-weight:700}
    .cd-opt.ok{background:#16a34a;color:#fff;border-color:#16a34a}
    .cd-opt.bad{background:#dc2626;color:#fff;border-color:#dc2626}
    .cd-opt:disabled{cursor:default}
    .cd-note{font-size:12px;color:#92400e;background:#fef3c7;border-radius:8px;padding:6px 9px;margin:8px 0}
    .cd-score{font-size:16px;font-weight:800;color:#1e293b;margin:10px 0}
    .cd-item.praise{background:linear-gradient(180deg,#fefce8,#fff)}
    .cd-btn.fun{background:linear-gradient(135deg,#f59e0b,#ec4899)}
    .cd-wt{width:100%;border-collapse:collapse;margin-top:10px;font-size:12.5px}
    .cd-wt td{border-top:1px solid #f1f5f9;padding:8px 4px;vertical-align:top}
    .cd-wt .w{font-weight:700;color:#1e293b}.cd-wt .c{color:#64748b;font-size:11.5px}
    .cd-wt .late{color:#dc2626;font-weight:700}
    .cd-tap{display:flex;gap:4px;flex-wrap:wrap}
    .cd-tap button{border:1px solid #e2e8f0;background:#fff;border-radius:14px;padding:4px 9px;font-size:12px;cursor:pointer;white-space:nowrap}
    .cd-tap button.on{background:#16a34a;color:#fff;border-color:#16a34a}
    .cd-tap button.on.mid{background:#2563eb;border-color:#2563eb}.cd-tap button.on.wait{background:#d97706;border-color:#d97706}
    .cd-wt input{width:100%;box-sizing:border-box;border:1px solid #e2e8f0;border-radius:6px;padding:5px 7px;font:inherit;font-size:12px;margin-top:5px}
    .cd-bulk{background:#f5f3ff;border:1px solid #ddd6fe;border-radius:10px;padding:10px 12px;margin-top:10px;font-size:12.5px}
    .cd-bulk .bar{height:7px;background:#e9d5ff;border-radius:6px;overflow:hidden;margin:6px 0}
    .cd-bulk .bar span{display:block;height:100%;background:linear-gradient(90deg,#8b5cf6,#ec4899)}
    .cd-bulk input{width:70px;border:1px solid #c4b5fd;border-radius:6px;padding:4px 6px;font:inherit}
    .cd-bulk input.note{width:100%;box-sizing:border-box;margin-top:6px}
    .cd-confetti{position:fixed;top:-12px;width:9px;height:14px;z-index:100001;pointer-events:none;animation:cdfall linear forwards}
    @keyframes cdfall{to{transform:translateY(105vh) rotate(720deg);opacity:.7}}
    #cdFun{position:fixed;left:14px;bottom:14px;z-index:9000;background:linear-gradient(135deg,#6366f1,#ec4899);color:#fff;border-radius:22px;padding:7px 13px;font-size:12.5px;font-weight:800;cursor:pointer;box-shadow:0 6px 18px rgba(99,102,241,.4);font-family:inherit}
    #cdFunCard{position:fixed;left:14px;bottom:58px;z-index:9001;width:300px;max-width:calc(100vw - 28px);background:#fff;border-radius:14px;box-shadow:0 14px 40px rgba(0,0,0,.25);padding:14px 16px;font-size:12.5px;display:none}
    #cdFunCard h4{margin:0 0 8px;font-size:14px}
    #cdFunCard .b{display:inline-block;background:#fef3c7;border-radius:12px;padding:3px 8px;margin:0 4px 4px 0}
    #cdFunCard ol{margin:6px 0 0;padding-left:20px}
    #cdFunCard .tips{margin-top:10px;background:#f1f5f9;border-radius:10px;padding:8px 10px}
    #cdFunCard .tips .h{display:block;font-weight:800;margin-bottom:4px}
    #cdFunCard .tips ul{margin:0;padding-left:18px}
    #cdFlyer{position:fixed;inset:0;z-index:99990;background:rgba(15,23,42,.78);display:flex;align-items:center;justify-content:center;padding:16px;animation:cdFade .35s ease}
    #cdFlyer .fl{position:relative;width:440px;max-width:100%;max-height:92vh;overflow:auto;border-radius:22px;color:#fff;text-align:center;padding:26px 24px 22px;
      background:linear-gradient(135deg,#312e81,#7c3aed,#db2777,#f59e0b);background-size:300% 300%;animation:cdGrad 8s ease infinite,cdPop .55s cubic-bezier(.2,1.4,.4,1);box-shadow:0 25px 70px rgba(0,0,0,.45)}
    #cdFlyer .trophy{font-size:72px;line-height:1;display:inline-block;animation:cdBounce 1.6s ease-in-out infinite;filter:drop-shadow(0 8px 14px rgba(0,0,0,.35))}
    #cdFlyer .kicker{letter-spacing:3px;font-size:11px;font-weight:800;opacity:.85;margin-top:8px;text-transform:uppercase}
    #cdFlyer h2{margin:4px 0 4px;font-size:26px;font-weight:900;background:linear-gradient(90deg,#fff,#fde68a,#fff);background-size:200% auto;-webkit-background-clip:text;background-clip:text;color:transparent;animation:cdShine 2.5s linear infinite}
    #cdFlyer .sub{font-size:14px;opacity:.95;margin-bottom:14px}
    #cdFlyer .last{background:rgba(255,255,255,.16);border-radius:12px;padding:8px 10px;font-size:13px;margin-bottom:12px}
    #cdFlyer .race{background:rgba(255,255,255,.12);border-radius:14px;padding:10px 12px;text-align:left}
    #cdFlyer .race .r{display:flex;align-items:center;gap:8px;margin:6px 0;font-size:13px}
    #cdFlyer .race .n{width:120px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:700}
    #cdFlyer .race .bar{flex:1;height:10px;background:rgba(255,255,255,.2);border-radius:6px;overflow:hidden}
    #cdFlyer .race .bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,#fde68a,#f59e0b);border-radius:6px;transition:width 1.4s cubic-bezier(.2,.8,.2,1)}
    #cdFlyer .me{margin-top:10px;font-size:13.5px;font-weight:800}
    #cdFlyer .tips{text-align:left;background:#fff;color:#1e293b;border-radius:14px;padding:12px 14px;margin-top:14px;font-size:13px}
    #cdFlyer .tips .h{display:block;font-weight:800;margin-bottom:6px;color:#7c3aed}
    #cdFlyer .tips ul{margin:0;padding-left:18px}
    #cdFlyer .tips li{margin:3px 0}
    #cdFlyer .go{margin-top:16px;border:0;border-radius:24px;padding:11px 26px;font-weight:900;font-size:15px;color:#7c3aed;background:#fff;cursor:pointer;animation:cdPulse 1.8s ease-in-out infinite;font-family:inherit}
    #cdFlyer .x{position:absolute;right:12px;top:10px;background:none;border:0;color:#fff;font-size:22px;cursor:pointer;opacity:.8}
    #cdFlyer .star{position:absolute;pointer-events:none;animation:cdFloat linear infinite;opacity:.8}
    @keyframes cdFade{from{opacity:0}to{opacity:1}}
    @keyframes cdPop{from{transform:scale(.6) translateY(30px);opacity:0}to{transform:none;opacity:1}}
    @keyframes cdGrad{0%{background-position:0% 50%}50%{background-position:100% 50%}100%{background-position:0% 50%}}
    @keyframes cdBounce{0%,100%{transform:translateY(0) rotate(-4deg)}50%{transform:translateY(-12px) rotate(4deg)}}
    @keyframes cdShine{to{background-position:200% center}}
    @keyframes cdPulse{0%,100%{transform:scale(1);box-shadow:0 0 0 0 rgba(255,255,255,.6)}50%{transform:scale(1.05);box-shadow:0 0 0 10px rgba(255,255,255,0)}}
    @keyframes cdFloat{from{transform:translateY(0) rotate(0)}to{transform:translateY(-520px) rotate(360deg)}}
  `;
  document.head.appendChild(funStyle);

  const CHIPS = {
    late_arrival: ['🚦 Traffic / jam', '🚌 Gaadi / bus late', '🏥 Tabiyat theek nahi', '🏠 Ghar ka zaroori kaam', '📱 App / punch issue', '😴 Aankh der se khuli, sorry!'],
    absent: ['🤒 Bimar hoon', '🏠 Ghar ka zaroori kaam', '📝 Leave apply ki thi', '🚌 Bahar gaya tha'],
    overdue: ['📄 Client ke docs nahi aaye', '💸 Client ka payment pending', '🌐 Portal issue', '🔄 Kaam chal raha hai, jaldi khatam', '🙋 Help chahiye'],
    task_update: ['🔄 Kaam chal raha hai', '📄 Client ka wait', '🌐 Portal issue', '🙋 Help chahiye'],
    no_task: ['📝 Abhi task bana raha hoon', '🏃 Field / bahar ka kaam tha', '📚 Training / seekh raha tha', '🙋 Kaam nahi mila'],
    remark: ['✍️ Theek se remark likh deta hoon', '🔄 Kaam chal raha hai'],
    other: ['👍 Samajh gaya', '🙏 Kal se dhyan rakhunga', '✅ Theek hai'],
  };
  const WRAP_BTNS = [['done', '✅ Ho gaya'], ['mid', '🔄 Chal raha'], ['wait', '⏳ Client wait']];
  const REMARK_HINTS = ['Kaam chalu hai', 'Client se docs ka wait', 'Review mein hai', 'Kal tak ho jayega', 'Payment pending'];

  let overlay = null;
  let current = [];
  const greet = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Namaste' : 'Good evening'; };
  const quizKey = (id) => 'cdQuizStarted:' + id;
  const quizStarted = (id) => { try { return !!localStorage.getItem(quizKey(id)); } catch (e) { return false; } };
  // Training is optional (Gupta, 23 Dec): "Skip" (after an "are you sure") hides it from the popup;
  // it stays open and can be taken later from the notifications or the "Today's quiz" button (till 5 PM).
  const skipKey = (id) => 'cdTrainSkip:' + id;
  const trainSkipped = (id) => { try { return !!localStorage.getItem(skipKey(id)); } catch (e) { return false; } };
  let pendingTraining = [];
  const parsePayload = (c) => { try { return typeof c.payload === 'string' ? JSON.parse(c.payload) : (c.payload || {}); } catch (e) { return {}; } };

  function confetti() {
    const colors = ['#f59e0b', '#ec4899', '#6366f1', '#10b981', '#ef4444', '#3b82f6'];
    for (let i = 0; i < 90; i++) {
      const p = document.createElement('div');
      p.className = 'cd-confetti';
      p.style.left = Math.random() * 100 + 'vw';
      p.style.background = colors[i % colors.length];
      p.style.animationDuration = (1.8 + Math.random() * 2.2) + 's';
      p.style.animationDelay = (Math.random() * 0.6) + 's';
      document.body.appendChild(p);
      setTimeout(() => p.remove(), 5000);
    }
  }

  function wrapHtml(c, pl) {
    const tasks = pl.tasks || [];
    const bulk = pl.bulk || [];
    return `${tasks.length ? `<table class="cd-wt">${tasks.map((t) => `<tr data-task="${esc(t.task_id)}">
        <td style="width:52%"><div class="w">${esc(t.work_name || '')}</div><div class="c">${esc(t.client || '')} &middot; ${esc(t.task_id)}</div>
          ${t.due ? `<div class="c ${t.overdue ? 'late' : ''}">Due ${fmtDate(t.due)}${t.overdue ? ' (nikal gayi)' : ''}</div>` : ''}</td>
        <td><div class="cd-tap">${WRAP_BTNS.map(([k, l]) => `<button type="button" data-wrap="${k}" class="${k}">${l}</button>`).join('')}</div>
          <input class="rm" maxlength="300" placeholder="Ek line remark (optional)" list="cdRemarkHints"></td></tr>`).join('')}</table>
        <datalist id="cdRemarkHints">${REMARK_HINTS.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>` : ''}
      ${bulk.map((g, i) => {
        const pct = g.total ? Math.round((g.done || 0) * 100 / g.total) : 0;
        return `<div class="cd-bulk" data-bulk="${i}"><b>${esc(g.label)}</b>: ${g.done || 0}/${g.total} ho gaye${g.overdue ? `, <span style="color:#dc2626">${g.overdue} ki due date nikal gayi</span>` : ''}
          <div class="bar"><span style="width:${pct}%"></span></div>
          ${g.line ? `<div style="margin-bottom:6px">${esc(g.line)}</div>` : ''}
          Aaj kitne aage badhe? <input type="number" min="0" class="n" placeholder="0">
          <input class="note" maxlength="300" placeholder="Kya hua, kya atka (jaise: 5 ka payment pending)"></div>`;
      }).join('')}
      <textarea class="cd-wnote" maxlength="2000" placeholder="${tasks.length || bulk.length ? 'Aur kuch? Aaj ka kaam apne shabdon mein (optional)' : 'Aaj aapne kya-kya kaam kiya, yahan likhiye...'}"></textarea>`;
  }

  function renderPopup(list, stats, opts = {}) {
    current = list;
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
    const name = String(user.formal_name || user.name || '').replace(/^(Mr|Mrs|Miss|Ms)\.?\s+/i, '');
    const streak = stats && stats.update_streak ? `<div class="cd-streak">🔥 ${stats.update_streak} din streak</div>` : '';
    const formal = list.every((c) => c.kind === 'question');
    overlay.innerHTML = `<div class="cd-box" role="dialog" aria-modal="true">
      <div class="cd-head"><div class="cd-av">🤖</div><div>
        ${formal ? `<h2>Dear ${esc(name)},</h2><p>A quick question from Claude Desk. One tap is enough.</p>`
          : list.every((c) => c.kind === 'training') && user.user_type === 'admin' ? `<h2>Dear ${esc(name)},</h2><p>Today's compliance update for the team, with a short quiz.</p>`
          : list.every((c) => c.kind === 'training') ? `<h2>${greet()} ${esc(name)} ji!</h2><p>Aaj ka compliance update aur ek chhota sa quiz. 2 minute, aur aap ek step aage 📚</p>`
          : `<h2>${greet()} ${esc(name)} ji!</h2><p>Claude ka chhota sa message. Ek tap mein jawab do, phir kaam pe lag jao 🚀</p>`}
      </div>${streak}</div>
      ${list.map((c) => {
        const pl = parsePayload(c);
        const kind = c.kind || 'other';
        if (kind === 'praise') {
          return `<div class="cd-item praise" data-id="${esc(c.id)}" data-kind="praise">
            <h3>${esc(c.title)}</h3><div class="cd-msg">${esc(c.message)}</div>
            <button class="cd-btn fun" type="button" data-cd-save="${esc(c.id)}" data-quick="🙏 Thank you!">🙏 Thank you!</button><div class="cd-err"></div></div>`;
        }
        if (kind === 'wrap') {
          return `<div class="cd-item" data-id="${esc(c.id)}" data-kind="wrap">
            <div class="cd-date">${fmtDate(c.checkin_date)}</div><h3>${esc(c.title)}</h3><div class="cd-msg">${esc(c.message)}</div>
            ${wrapHtml(c, pl)}
            <div class="cd-err"></div><button class="cd-btn fun" type="button" data-cd-save="${esc(c.id)}">🚀 Din ka update bhejo</button></div>`;
        }
        if (kind === 'training') {
          // Daily compliance update, then a quiz (Gupta, 23 Dec): read the update, tap Next, answer every
          // question and submit. No going back to the update once the quiz has started. The server scores
          // it: 2 points for each correct answer.
          const pts = (pl.points || []).map((x) => `<li>${esc(x)}</li>`).join('');
          const formalT = user.user_type === 'admin';
          const qs = Array.isArray(pl.questions) ? pl.questions : [];
          const started = qs.length && quizStarted(c.id);
          const quiz = qs.length ? `<div class="cd-quizbox" ${started ? '' : 'style="display:none"'}>
              <div class="cd-qhead">🧠 Quiz: ${qs.length} sawaal, har sahi jawab par <b>2 points</b></div>
              ${qs.map((x, qi) => `<div class="cd-quiz" data-qi="${qi}"><b>Q${qi + 1}.</b> ${esc(x.q)}
                <div class="cd-opts">${x.options.map((o, oi) => `<button type="button" class="cd-opt" data-qi="${qi}" data-oi="${oi}">${String.fromCharCode(65 + oi)}. ${esc(o)}</button>`).join('')}</div></div>`).join('')}
              <div class="cd-err"></div>
              <button class="cd-btn fun" type="button" data-quiz-submit="${esc(c.id)}" disabled>Sabhi sawaal ka jawab do 👆</button></div>` : '';
          const read = `<div class="cd-read" ${started ? 'style="display:none"' : ''}>
              <div class="cd-msg">${esc(c.message)}</div>
              ${pts ? `<ul class="cd-tp">${pts}</ul>` : ''}
              ${pl.source ? `<div class="cd-src">Source: ${esc(pl.source)}</div>` : ''}
              ${qs.length ? `<div class="cd-note">Dhyan se padh lo: Next dabane ke baad update wapas nahi dikhega 🙂</div>
                <button class="cd-btn fun" type="button" data-quiz-next="${esc(c.id)}">Next: Quiz shuru karo ➡️</button>`
                : `<div class="cd-err"></div><button class="cd-btn fun" type="button" data-cd-save="${esc(c.id)}" data-quick="📚 Padh liya, samajh gaya">✅ Padh liya, samajh gaya</button>`}</div>`;
          return `<div class="cd-item training" data-id="${esc(c.id)}" data-kind="training">
            <div class="cd-date">📚 ${esc(pl.topic || 'Compliance update')} · ${fmtDate(c.checkin_date)}</div><h3>${esc(c.title)}</h3>
            ${read}${quiz}<div class="cd-result"></div>
            ${qs.length ? `<div class="cd-skipbox">
              <button type="button" class="cd-later" data-train-skip="${esc(c.id)}">⏭ ${formalT ? 'Skip for now' : 'Abhi skip karo (baad mein de sakte ho)'}</button>
              <div class="cd-skipask" style="display:none">
                <div class="cd-note">${formalT ? `Are you sure you want to skip? This quiz is worth <b>${qs.length * 2} points</b>. You can take it later from Notifications (until 5 PM).`
                  : `Are you sure you want to skip? Ye quiz <b>${qs.length * 2} points</b> ka hai, jo aapko Employee of the Week ya Employee of the Month banne mein help kar sakta hai 🏆 Baad mein Notifications se de sakte ho (5 PM tak).`}</div>
                <div class="cd-chips"><button type="button" class="cd-chip" data-train-skip-yes="${esc(c.id)}">${formalT ? 'Yes, skip' : 'Haan, skip karo'}</button>
                  <button type="button" class="cd-btn fun" data-train-skip-no="1">${formalT ? 'No, take the quiz' : 'Nahi, quiz dunga 💪'}</button></div>
              </div></div>` : ''}</div>`;
        }
        if (kind === 'points') {
          // Duplicate work found: points cut, with the reason; accept, or raise a dispute with a reason.
          const rows = (pl.tasks || []).map((t) => `<tr><td><b>${esc(t.task_id || '')}</b><br><small>${esc(t.work_name || '')}${t.client ? ' · ' + esc(t.client) : ''}</small></td>
            <td style="color:#b91c1c;font-weight:700;white-space:nowrap">−${esc(t.points_cut ?? 0)}</td><td><small>${esc(t.reason || '')}</small></td></tr>`).join('');
          return `<div class="cd-item" data-id="${esc(c.id)}" data-kind="points">
            <div class="cd-date">${fmtDate(c.checkin_date)}</div><h3>${esc(c.title)}</h3><div class="cd-msg">${esc(c.message)}</div>
            ${rows ? `<table class="cd-wt"><tr><th style="text-align:left">Task</th><th>Points</th><th style="text-align:left">Kyun</th></tr>${rows}</table>` : ''}
            <div class="cd-chips"><button type="button" class="cd-btn fun" data-cd-save="${esc(c.id)}" data-quick="✅ Theek hai, samajh gaya. Aage se duplicate task nahi banaunga.">✅ Theek hai, samajh gaya</button>
              <button type="button" class="cd-chip" data-dispute="1">⚖️ Dispute raise karo</button></div>
            <div class="cd-disp" style="display:none"><textarea maxlength="3000" placeholder="Kaun sa task duplicate nahi hai aur kyun? Task ID ke saath poori baat likho..."></textarea>
              <div class="cd-err"></div><button class="cd-btn" type="button" data-cd-save="${esc(c.id)}" data-disp="1">Dispute bhejo ⚖️</button></div>
          </div>`;
        }
        const chips = (pl.chips && pl.chips.length ? pl.chips : (CHIPS[kind] || CHIPS.other));
        return `<div class="cd-item" data-id="${esc(c.id)}" data-kind="${esc(kind)}">
          <div class="cd-date">${fmtDate(c.checkin_date)}</div>
          <h3>${esc(c.title)}</h3>
          <div class="cd-msg">${esc(c.message)}</div>
          <div class="cd-chips">${chips.map((x) => `<button type="button" class="cd-chip">${esc(x)}</button>`).join('')}</div>
          <textarea maxlength="3000" placeholder="${kind === 'question' ? 'Choose an option above, or add a note (optional)...' : 'Upar se ek chuno, ya apne shabdon mein likho...'}"></textarea>
          <div class="cd-err"></div>
          <button class="cd-btn" type="button" data-cd-save="${esc(c.id)}">${kind === 'question' ? 'Submit answer' : 'Bhej do ✈️'}</button>
        </div>`;
      }).join('')}
      <div class="cd-foot">${formal ? 'Your answer is recorded in the Claude Report.' : 'Aapka jawab Claude padhega aur manager ki report mein jayega. Sach likho, Claude samajhdar hai 😉'}</div>
      ${opts.snooze ? '<button type="button" class="cd-later" data-cd-later="1">⏸ Not now (remind me in 30 minutes)</button>' : ''}
      ${opts.closable ? '<button type="button" class="cd-later" data-cd-close="1">Close</button>' : ''}
    </div>`;
    overlay.classList.add('open');
    document.body.classList.add('cd-blocked');
    if (list.some((c) => c.kind === 'praise' || parsePayload(c).confetti)) confetti();
  }

  async function taskPut(id, body) {
    const sc = GBSession.tokenFor('office') ? 'office' : scope;
    const res = await GBSession.fetch('/api/tasks/' + encodeURIComponent(id), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }, sc);
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.success) throw new Error(d.message || 'Update failed');
    return d;
  }

  async function saveWrap(item) {
    const lines = [];
    const errs = [];
    for (const row of item.querySelectorAll('tr[data-task]')) {
      const on = row.querySelector('.cd-tap button.on');
      const rm = row.querySelector('.rm').value.trim();
      if (!on && !rm) continue;
      const id = row.dataset.task;
      const k = on ? on.dataset.wrap : 'mid';
      const body = k === 'done' ? { status: 'Completed', completion_remark: rm || 'Work completed (Daily Wrap)' }
        : k === 'wait' ? { status: 'Pending by Client', client_pending_remark: rm || 'Awaiting client', internal_remark: rm || 'Awaiting client' }
        : { internal_remark: rm || 'Work in progress' };
      try {
        await taskPut(id, body);
        lines.push(`${id}: ${k === 'done' ? 'Ho gaya' : k === 'wait' ? 'Client wait' : 'Chal raha'}${rm ? ' - ' + rm : ''}`);
      } catch (e) { errs.push(`${id}: ${e.message}`); }
    }
    item.querySelectorAll('.cd-bulk').forEach((b) => {
      const n = b.querySelector('.n').value;
      const note = b.querySelector('.note').value.trim();
      if (n !== '' || note) lines.push(`${b.querySelector('b').textContent}: aaj ${n || 0} aage badhe${note ? ' - ' + note : ''}`);
    });
    const wn = item.querySelector('.cd-wnote');
    if (wn && wn.value.trim()) lines.push('Note: ' + wn.value.trim());
    return { lines, errs };
  }

  async function onPopupClick(event) {
    const disp = event.target.closest('[data-dispute]');
    if (disp) {
      const box = disp.closest('.cd-item').querySelector('.cd-disp');
      box.style.display = box.style.display === 'none' ? '' : 'none';
      disp.classList.toggle('on');
      if (box.style.display !== 'none') box.querySelector('textarea').focus();
      return;
    }
    const tskip = event.target.closest('[data-train-skip]');
    if (tskip) { const ask = tskip.parentElement.querySelector('.cd-skipask'); tskip.style.display = 'none'; ask.style.display = ''; return; }
    if (event.target.closest('[data-train-skip-no]')) {
      const box = event.target.closest('.cd-skipbox');
      box.querySelector('.cd-skipask').style.display = 'none'; box.querySelector('[data-train-skip]').style.display = ''; return;
    }
    const tyes = event.target.closest('[data-train-skip-yes]');
    if (tyes) {
      try { localStorage.setItem(skipKey(tyes.dataset.trainSkipYes), '1'); } catch (e) { /* ignore */ }
      renderPopup([], null, {});
      await loadPopup();
      return;
    }
    const qnext = event.target.closest('[data-quiz-next]');
    if (qnext) {
      const item = qnext.closest('.cd-item');
      try { localStorage.setItem(quizKey(qnext.dataset.quizNext), '1'); } catch (e) { /* ignore */ }
      item.querySelector('.cd-read').remove(); // no going back to the update
      item.querySelector('.cd-quizbox').style.display = '';
      return;
    }
    const opt = event.target.closest('.cd-opt');
    if (opt) {
      const box = opt.closest('.cd-quizbox');
      if (box.dataset.done) return;
      opt.parentElement.querySelectorAll('.cd-opt').forEach((b) => b.classList.remove('on'));
      opt.classList.add('on');
      const total = box.querySelectorAll('.cd-quiz').length;
      const picked = box.querySelectorAll('.cd-opt.on').length;
      const sub = box.querySelector('[data-quiz-submit]');
      sub.disabled = picked < total;
      sub.textContent = picked < total ? `${picked}/${total} jawab diye, baaki bhi do 👆` : '✅ Submit karo';
      return;
    }
    const qsub = event.target.closest('[data-quiz-submit]');
    if (qsub) {
      const box = qsub.closest('.cd-quizbox');
      const item = qsub.closest('.cd-item');
      const err = box.querySelector('.cd-err');
      const answers = [...box.querySelectorAll('.cd-quiz')].map((q) => { const on = q.querySelector('.cd-opt.on'); return on ? Number(on.dataset.oi) : -1; });
      if (answers.some((a) => a < 0)) { err.textContent = 'Sabhi sawaal ka jawab do 🙂'; return; }
      qsub.disabled = true; qsub.textContent = 'Check ho raha hai...';
      try {
        const r = await call(`/my/${encodeURIComponent(qsub.dataset.quizSubmit)}/quiz`, { method: 'POST', body: JSON.stringify({ answers }) });
        box.dataset.done = '1';
        try { localStorage.removeItem(quizKey(qsub.dataset.quizSubmit)); } catch (e) { /* ignore */ }
        r.review.forEach((x, qi) => {
          const q = box.querySelector(`.cd-quiz[data-qi="${qi}"]`);
          q.querySelectorAll('.cd-opt').forEach((b) => {
            b.disabled = true;
            if (Number(b.dataset.oi) === x.answer) b.classList.add('ok');
            else if (Number(b.dataset.oi) === x.picked) b.classList.add('bad');
          });
          if (x.explain) q.insertAdjacentHTML('beforeend', `<div class="cd-tx">${x.correct ? '✅' : '❌'} ${esc(x.explain)}</div>`);
        });
        qsub.remove();
        const res = item.querySelector('.cd-result');
        res.innerHTML = `<div class="cd-score">${r.correct === r.total ? '🏆' : r.correct ? '👏' : '📖'} ${r.correct}/${r.total} sahi · <b>+${r.points} points</b></div>
          <button class="cd-btn" type="button" data-quiz-done="1">Theek hai 👍</button>`;
        if (r.correct === r.total) confetti();
      } catch (e2) {
        err.textContent = e2.message; qsub.disabled = false; qsub.textContent = '✅ Submit karo';
      }
      return;
    }
    if (event.target.closest('[data-quiz-done]')) { lastStats = null; await loadPopup(); return; }
    const chip = event.target.closest('.cd-chip');
    if (chip) {
      const ta = chip.closest('.cd-item').querySelector('textarea');
      chip.classList.toggle('on');
      const picked = [...chip.parentElement.querySelectorAll('.cd-chip.on')].map((x) => x.textContent);
      const typed = ta.value.split('\n').filter((l) => !Object.values(CHIPS).flat().includes(l) && !l.startsWith('• ')).join('\n').trim();
      ta.value = picked.map((x) => '• ' + x).join('\n') + (typed ? '\n' + typed : '');
      return;
    }
    const tap = event.target.closest('[data-wrap]');
    if (tap) {
      const was = tap.classList.contains('on');
      tap.parentElement.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
      if (!was) tap.classList.add('on');
      return;
    }
    const btn = event.target.closest('[data-cd-save]');
    if (!btn) return;
    const item = btn.closest('.cd-item');
    const err = item.querySelector('.cd-err');
    err.textContent = '';
    let text = btn.dataset.quick || '';
    btn.disabled = true;
    try {
      if (item.dataset.kind === 'wrap') {
        const { lines, errs } = await saveWrap(item);
        if (errs.length) { err.textContent = 'Ye update nahi hue: ' + errs.join(' | '); }
        if (!lines.length && !errs.length) { err.textContent = 'Kam se kam ek task par tap karo, ginti likho, ya neeche apne kaam ke baare mein likho 🙂'; btn.disabled = false; return; }
        if (!lines.length) { btn.disabled = false; return; }
        text = 'Daily Wrap:\n' + lines.join('\n') + (errs.length ? '\nNahi hue: ' + errs.join(' | ') : '');
      } else if (btn.dataset.disp) {
        text = item.querySelector('.cd-disp textarea').value.trim();
        if (text.length < 15) { err.textContent = 'Dispute ka reason thoda detail mein likho (kaun sa task, kyun duplicate nahi hai) 🙂'; btn.disabled = false; return; }
        text = 'DISPUTE: ' + text;
      } else if (!text) {
        text = item.querySelector('textarea').value.trim();
        if (text.length < 2) { err.textContent = 'Ek chip chuno ya do shabd likh do 🙂'; item.querySelector('textarea').focus(); btn.disabled = false; return; }
      }
      await call(`/my/${encodeURIComponent(btn.dataset.cdSave)}/reason`, { method: 'POST', body: JSON.stringify({ reason: text }) });
      if (item.dataset.kind === 'wrap' && !err.textContent) confetti();
      if (!err.textContent) await loadPopup();
      else btn.disabled = false;
    } catch (e) {
      err.textContent = e.message;
      btn.disabled = false;
    }
  }

  let lastStats = null;
  async function loadStats() {
    try { lastStats = await call('/my/stats'); } catch (e) { lastStats = null; }
    renderFun();
    return lastStats;
  }

  // Owner / manager: a small race chip (no own score) that opens the top 5.
  function renderViewerFun(st) {
    if (!st || document.getElementById('cdFun')) return;
    const top = st.top || [];
    const chip = document.createElement('div');
    chip.id = 'cdFun';
    chip.title = "This week's Employee of the Week race";
    chip.innerHTML = top.length ? `🏆 ${esc(String(top[0].name).replace(/^(Mr|Mrs|Miss|Ms)\.?\s*/i, ''))} leads &middot; ${top[0].points} pts` : '🏆 Employee of the Week race';
    const card = document.createElement('div');
    card.id = 'cdFunCard';
    card.innerHTML = `<h4>🏆 Employee of the Week race</h4>
      <ol>${top.map((t) => `<li>${esc(t.name)} &middot; ${t.points} pts</li>`).join('') || '<li>No points yet this week</li>'}</ol>
      ${st.last_week_star ? `<div style="margin-top:6px">👑 Last week's star: <b>${esc(st.last_week_star.name)}</b> (${st.last_week_star.points} pts)</div>` : ''}
      ${(st.month_top || []).length ? `<div style="margin-top:8px;font-weight:700">📅 Employee of the Month race</div><ol>${st.month_top.map((t) => `<li>${esc(t.name)} &middot; ${t.points} pts</li>`).join('')}</ol>` : ''}
      <div style="margin-top:8px;color:#64748b;font-size:11px">Full leaderboard: Claude Report tab.</div>${TIPS_HTML}`;
    document.body.appendChild(chip);
    document.body.appendChild(card);
    chip.onclick = () => { card.style.display = card.style.display === 'block' ? 'none' : 'block'; };
  }

  function renderFun() {
    const user = GBSession.userFor(scope) || {};
    if (user.user_type !== 'employee' || !lastStats || !lastStats.me) return;
    const st = lastStats;
    let chip = document.getElementById('cdFun');
    if (!chip) {
      chip = document.createElement('div');
      chip.id = 'cdFun';
      chip.title = 'My streak and this week\'s score';
      document.body.appendChild(chip);
      const card = document.createElement('div');
      card.id = 'cdFunCard';
      document.body.appendChild(card);
      chip.onclick = () => { card.style.display = card.style.display === 'block' ? 'none' : 'block'; };
    }
    chip.innerHTML = `🔥 ${st.update_streak || 0} &nbsp;⭐ ${st.me.points} pts${st.me.rank ? ` &nbsp;#${st.me.rank}` : ''}`;
    document.getElementById('cdFunCard').innerHTML = `<h4>This week's scorecard ⭐</h4>
      <div>🔥 Update streak: <b>${st.update_streak || 0} day(s)</b> &nbsp; 🐦 On time: <b>${st.ontime_streak || 0} day(s)</b></div>
      <div style="margin-top:4px">Updates ${st.me.updates} &middot; Completed ${st.me.completed} &middot; On-time days ${st.me.on_time_days}</div>
      <div style="margin-top:8px">${(st.badges || []).map((b) => `<span class="b" title="${esc(b.why)}">${b.icon} ${esc(b.name)}</span>`).join('') || '<span style="color:#64748b">No badges yet. Update daily and come on time to earn them 😎</span>'}</div>
      ${levelHtml(st.level)}
      ${st.my_month ? `<div style="margin-top:6px">📅 This month: <b>${st.my_month.points} pts</b>${st.my_month.rank ? ` (#${st.my_month.rank})` : ''}</div>` : ''}
      <div style="margin-top:10px;font-weight:700">🏆 Employee of the Week race</div>
      <ol>${(st.top || []).slice(0, 3).map((t) => `<li>${esc(t.name)} &middot; ${t.points} pts</li>`).join('')}</ol>
      ${st.names_hidden ? '<div style="color:#64748b;font-size:11px">Names stay secret until the winner is announced on Saturday at 3 PM 🤫</div>' : ''}
      ${st.last_week_star ? `<div style="margin-top:6px">👑 Last week's star: <b>${esc(st.last_week_star.name)}</b> (${st.last_week_star.points} pts)</div>` : ''}
      ${TIPS_HTML}`;
  }

  function levelHtml(lv, light) {
    if (!lv) return '';
    const w = lv.next ? Math.min(100, Math.round(100 * lv.total / lv.next.at)) : 100;
    return `<div style="margin-top:8px"><b>${lv.icon} ${esc(lv.name)} level</b> &middot; ${lv.total} total pts
      <div style="height:8px;border-radius:5px;background:${light ? 'rgba(255,255,255,.25)' : '#e2e8f0'};margin:4px 0;overflow:hidden"><i style="display:block;height:100%;width:${w}%;background:linear-gradient(90deg,#fde68a,#f59e0b)"></i></div>
      <span style="font-size:11px;opacity:.85">${lv.next ? `${lv.next.need} more points to ${lv.next.icon} ${esc(lv.next.name)}` : 'Top level reached! 👑'}</span></div>`;
  }

  const TIPS_HTML = `<div class="tips"><span class="h">How to increase your points</span><ul>
      <li>✅ <b>+1 to +10</b> for every task you complete yourself, by the effort it takes: quick work like a nil return or challan earns 1, a GSTR-3B 2, a GSTR-1 or TDS return 4, MGT-7/AOC-4 attachments or excel filling 6, a balance sheet or audit 10</li>
      <li>⏱️ <b>+1</b> bonus when you complete a task by its due date</li>
      <li>✍️ <b>+1</b> per task per day for an update with a clear remark</li>
      <li>⏰ <b>+2</b> for every day you mark attendance by 10:20 AM</li>
      <li>🧠 <b>+2</b> for every correct answer in the daily training quiz (11 AM to 5 PM). Skipped it? Take it later from Notifications or the "Today's quiz" button, until 5 PM</li>
      <li>🔥 Update your tasks every day to build your streak and unlock badges</li>
      <li>🥷 Finish work before the due date to earn the Deadline Ninja badge</li>
      <li>🏅 Climb the levels: 🥉 Bronze → 🥈 Silver (100) → 🥇 Gold (300) → 💎 Platinum (700 total points)</li>
    </ul><div style="margin-top:6px;color:#64748b;font-size:11px">The week runs from Saturday 3 PM to the next Saturday 3 PM; the Employee of the Week is announced every Saturday at 3 PM and a new race starts right away. Your level keeps growing. The Employee of the Month is announced on the last working day of the month.</div></div>`;

  // ── Employee of the Week flyer: once a day on the office (client management) site ──
  // viewer = owner / manager (report viewers): same flyer, but the race only (no own rank).
  function showFlyer(st, viewer) {
    if (scope !== 'office' || !st || (!st.me && !viewer) || document.getElementById('cdFlyer')) return;
    const key = 'cdFlyer:' + new Date(Date.now() + 19800000).toISOString().slice(0, 10);
    try { if (localStorage.getItem(key)) return; } catch (e) { /* private mode */ }
    const top = (st.top || []).slice(0, 3);
    const max = Math.max(1, ...top.map((t) => t.points), st.me ? st.me.points || 0 : 0);
    const medals = ['🥇', '🥈', '🥉'];
    const el = document.createElement('div');
    el.id = 'cdFlyer';
    el.innerHTML = `<div class="fl" role="dialog" aria-label="Employee of the Week">
      <button class="x" aria-label="Close">&times;</button>
      <div class="trophy">🏆</div>
      <div class="kicker">Gee Bharat presents</div>
      <h2>Employee of the Week</h2>
      <div class="sub">${viewer ? "Here is who is leading the race this week 👀" : 'Who will take the crown this week? It could be you! ✨'}</div>
      ${st.last_week_star ? `<div class="last">👑 Last week's star: <b>${esc(st.last_week_star.name)}</b> with ${st.last_week_star.points} points</div>` : ''}
      <div class="race">${top.length ? top.map((t, i) => `<div class="r"><span>${medals[i]}</span><span class="n">${esc(t.name)}</span><span class="bar"><i data-w="${Math.round(100 * t.points / max)}"></i></span><b>${t.points}</b></div>`).join('') : '<div style="text-align:center">The race has just begun. Be the first on the board! 🚀</div>'}</div>
      ${st.names_hidden ? '<div style="font-size:12px;opacity:.9;margin-top:6px">Names stay secret until Saturday 3 PM 🤫</div>' : ''}
      ${st.me ? `<div class="me">You: ${st.me.rank ? '#' + st.me.rank + ' &middot; ' : ''}${st.me.points} points 🔥 ${st.update_streak || 0}-day streak</div>` : ''}
      ${st.level ? `<div style="text-align:left;background:rgba(255,255,255,.12);border-radius:12px;padding:6px 12px;margin-top:8px;font-size:13px">${levelHtml(st.level, true)}</div>` : ''}
      ${viewer ? '<div class="me">Full leaderboard: Claude Report tab 📊</div>' : ''}
      ${TIPS_HTML}
      <button class="go">${viewer ? 'Got it 👍' : "Let's go! 🚀"}</button>
    </div>`;
    document.body.appendChild(el);
    const fl = el.querySelector('.fl');
    for (let i = 0; i < 14; i++) {
      const s2 = document.createElement('span');
      s2.className = 'star';
      s2.textContent = ['⭐', '✨', '🌟'][i % 3];
      s2.style.cssText = `left:${Math.random() * 95}%;top:${60 + Math.random() * 60}%;font-size:${12 + Math.random() * 14}px;animation-duration:${5 + Math.random() * 6}s;animation-delay:${-Math.random() * 6}s`;
      fl.appendChild(s2);
    }
    setTimeout(() => el.querySelectorAll('.bar i').forEach((b) => { b.style.width = b.dataset.w + '%'; }), 250);
    const close = () => { try { localStorage.setItem(key, '1'); } catch (e) { /* ignore */ } el.remove(); };
    el.querySelector('.go').onclick = close;
    el.querySelector('.x').onclick = close;
    el.onclick = (e) => { if (e.target === el) close(); };
    confetti();
  }

  // Popup rules (Gupta, 22 Dec 2026):
  // - Before today's IN: only a message left unanswered from an earlier day shows (it must be
  //   answered before marking IN). Today's messages wait until the employee has marked IN.
  // - After IN: today's messages show; "Not now" hides them once for 30 minutes. After that they
  //   must be answered to use the site (and before marking OUT; the server checks that too).
  // - A thank-you (praise) never blocks: if only praise is open, the popup can be closed.
  const SNOOZE_MS = 30 * 60000;
  const snoozeKey = (id) => 'cdSnooze:' + id;
  const snoozedUntil = (id) => { try { return Number(localStorage.getItem(snoozeKey(id))) || 0; } catch (e) { return 0; } };
  const closedKey = (id) => 'cdPraiseClosed:' + id;
  let snoozeTimer = null;
  let lastPopup = null;

  async function loadPopup(force) {
    const user = GBSession.userFor(scope) || {};
    if (!['employee', 'admin'].includes(user.user_type) || !GBSession.tokenFor(scope)) return;
    try {
      const admin = user.user_type === 'admin';
      const [data, stats] = await Promise.all([call('/my'), admin ? Promise.resolve(null) : (lastStats ? Promise.resolve(lastStats) : loadStats())]);
      const got = data.checkins || [];
      pendingTraining = got.filter((c) => c.kind === 'training' && (parsePayload(c).questions || []).length);
      // Skipped training stays out of the popup unless opened on purpose (force: notifications / quiz button).
      const all = force ? got : got.filter((c) => !(c.kind === 'training' && trainSkipped(c.id)));
      showQuizPill();
      // A question (e.g. to the owner) shows at once, is not snoozed and must be answered.
      const questions = all.filter((c) => c.kind === 'question');
      if (admin || questions.length) {
        lastPopup = questions.length ? questions : all;
        renderPopup(lastPopup, stats, {});
        return;
      }
      const today = data.today || new Date(Date.now() + 19800000).toISOString().slice(0, 10);
      const old = all.filter((c) => c.kind !== 'praise' && c.kind !== 'training' && c.checkin_date && c.checkin_date < today);
      let list;
      let opts = {};
      if (!data.punched_in && data.punched_in !== undefined) {
        // Earlier days' answers are due before marking IN. Training (shown only 11 AM-5 PM by the
        // server) does not wait for IN: the manager and staff who do not mark attendance see it too.
        list = old.concat(all.filter((c) => c.kind === 'training' && !(snoozedUntil(c.id) > Date.now())));
        if (list.length && list.every((c) => c.kind === 'training')) opts = { snooze: !force && list.every((c) => !snoozedUntil(c.id)) };
      } else {
        const now = Date.now();
        const work = all.filter((c) => c.kind !== 'praise');
        const praise = all.filter((c) => {
          if (c.kind !== 'praise') return false;
          try { return !sessionStorage.getItem(closedKey(c.id)); } catch (e) { return true; }
        });
        const fresh = work.filter((c) => !old.includes(c));
        const hidden = fresh.filter((c) => snoozedUntil(c.id) > now);
        const canSnooze = !force && !old.length && fresh.length && fresh.every((c) => !snoozedUntil(c.id));
        if (hidden.length && !old.length && !force) {
          // Snoozed: come back when the 30 minutes are up.
          const until = Math.max(...hidden.map((c) => snoozedUntil(c.id)));
          clearTimeout(snoozeTimer);
          snoozeTimer = setTimeout(() => loadPopup(), Math.max(1000, until - now + 500));
          list = praise;
          opts = { closable: true };
        } else {
          list = work.concat(praise);
          opts = { snooze: canSnooze, closable: !work.length };
        }
      }
      lastPopup = list;
      renderPopup(list, stats, opts);
      const ov = document.getElementById('cdOverlay');
      if (!ov || !ov.classList.contains('open')) showFlyer(stats);
    } catch (e) {
      console.warn('[Claude Desk]', e.message);
    }
  }
  window.CDLoadPopup = loadPopup;

  // "Today's quiz" button + notification card while a skipped quiz is still open.
  function skippedTraining() { return pendingTraining.filter((c) => trainSkipped(c.id)); }
  function quizPoints(list) { return list.reduce((n, c) => n + 2 * (parsePayload(c).questions || []).length, 0); }
  function showQuizPill() {
    let pill = document.getElementById('cdQuizPill');
    const sk = skippedTraining();
    if (!sk.length) { if (pill) pill.remove(); return; }
    if (!pill) {
      pill = document.createElement('button');
      pill.id = 'cdQuizPill'; pill.type = 'button';
      pill.style.cssText = 'position:fixed;right:18px;bottom:84px;z-index:9998;border:0;border-radius:24px;padding:10px 16px;font-weight:700;font-size:13px;color:#fff;background:linear-gradient(135deg,#6366f1,#ec4899);box-shadow:0 6px 18px rgba(99,102,241,.35);cursor:pointer';
      pill.addEventListener('click', () => loadPopup(true));
      document.body.appendChild(pill);
    }
    pill.textContent = `📚 Today's quiz · ${quizPoints(sk)} points`;
  }
  window.CDOpenTraining = () => loadPopup(true);
  window.CDTrainingCardHtml = () => {
    const sk = skippedTraining();
    if (!sk.length) return '';
    return `<div onclick="window.CDOpenTraining && window.CDOpenTraining()" style="cursor:pointer;padding:12px 14px;margin-bottom:12px;border-radius:12px;background:linear-gradient(135deg,#eef2ff,#fdf2f8);border:1.5px solid #c7d2fe">
      <div style="font-weight:800;font-size:14px;color:#3730a3">📚 Today's compliance quiz is waiting · ${quizPoints(sk)} points</div>
      <div style="font-size:12px;color:#475569;margin-top:3px">You skipped it earlier. Tap here to read the update and take the quiz (until 5 PM).</div></div>`;
  };

  document.addEventListener('click', (e) => {
    const later = e.target.closest && e.target.closest('[data-cd-later]');
    const close = e.target.closest && e.target.closest('[data-cd-close]');
    if (!later && !close) return;
    const until = Date.now() + SNOOZE_MS;
    (lastPopup || []).forEach((c) => {
      try {
        if (c.kind === 'praise') sessionStorage.setItem(closedKey(c.id), '1');
        else if (later && !snoozedUntil(c.id)) localStorage.setItem(snoozeKey(c.id), String(until));
      } catch (err) { /* ignore */ }
    });
    loadPopup();
  });

  // ── 2. Claude Report tab (office.html only) ─────────────────
  const reportState = { days: 7 };
  async function setupReportTab() {
    const dash = document.getElementById('panel-dashboard');
    const sbAnchor = document.getElementById('sb-chat') || document.getElementById('sb-notifications');
    if (!dash || !sbAnchor) return;
    let access;
    // Retry a failed check (cold start / network blip) so the tab does not vanish for the owner or manager.
    for (let i = 0; i < 4 && !access; i++) {
      try { access = await call('/access'); } catch { await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
    }
    if (!access) return;
    if (!access.can_view_report) return;
    // Owner / manager are not in the race themselves: show them the race chip and flyer.
    if (!(lastStats && lastStats.me)) {
      call('/my/stats').then((st) => { renderViewerFun(st); showFlyer(st, true); }).catch(() => {});
    }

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
      <span><select id="cdrDays" style="margin-right:8px"><option value="1">Today</option><option value="7" selected>Last 7 days</option><option value="30">Last 30 days</option></select>
      <button class="btn-sm btn-view" id="cdrRefresh">Refresh</button></span></div>
      <div class="cdr-grid">
        <div class="cdr-card cdr-ins"><h3>Instructions to Claude</h3>
          <textarea id="cdrInsText" maxlength="4000" placeholder="e.g. Accept this employee's reason and allow 2 days' relaxation. Or: Do not check late arrivals on Saturdays."></textarea>
          <button class="cd-btn" id="cdrInsSend" type="button">Send</button> <span id="cdrInsMsg" style="font-size:12px;color:#64748b"></span>
          <div id="cdrInsList"></div></div>
        <div class="cdr-card"><h3 style="display:flex;justify-content:space-between;align-items:center;gap:8px">🏆 Leaderboard <select id="cdrPeriod"><option value="week">This week</option><option value="lastweek">Last week</option><option value="month">This month</option><option value="lastmonth">Last month</option></select></h3><div style="font-size:11.5px;color:#64748b;margin-bottom:6px">Points: each task completed by the employee earns 1-10 by effort (+1 if done by the due date), +1 per task per day for an update, +2 per day in by 10:20 AM, +2 for each correct answer in the daily training quiz. The manager can change a task's points on the task. Duplicate tasks earn no points (the employee can raise a dispute from the popup). The week runs from Saturday 3 PM to the next Saturday 3 PM (winner announced at 3 PM); the level grows with all points since 14 Dec 2026 (🥉 Bronze 0, 🥈 Silver 100, 🥇 Gold 300, 💎 Platinum 700).</div><div style="overflow:auto"><table class="cdr-tbl"><thead><tr><th>#</th><th>Employee</th><th>Points</th><th>Level</th><th>Work pts</th><th>Updates</th><th>Quiz</th><th>Completed</th><th>On time / days</th></tr></thead><tbody id="cdrBoard"><tr><td colspan="9">Loading...</td></tr></tbody></table></div></div>
        <div class="cdr-card"><h3>Claude's reports</h3><div id="cdrReports">Loading...</div></div>
        <div class="cdr-card"><h3>Employee check-ins</h3><div style="overflow:auto;max-height:60vh"><table class="cdr-tbl">
          <thead><tr><th>Date</th><th>Employee</th><th>Message</th><th>Employee's reply</th><th>Claude's verdict</th></tr></thead>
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

  const VERDICT = { genuine: 'Genuine', not_genuine: 'Not genuine', follow_up: 'Follow-up', pending: 'Pending review' };

  async function loadReport() {
    const repEl = document.getElementById('cdrReports');
    const chkEl = document.getElementById('cdrCheckins');
    const insEl = document.getElementById('cdrInsList');
    try {
      const d = await call(`/report?days=${reportState.days}`);
      repEl.innerHTML = d.reports.length ? d.reports.map((r, i) => `<details class="cdr-report"${i === 0 ? ' open' : ''}>
          <summary>${fmtDate(r.report_date)}: ${esc(r.title)}</summary><pre>${esc(r.body)}</pre></details>`).join('')
        : '<div style="font-size:13px;color:#64748b">No reports yet.</div>';
      chkEl.innerHTML = d.checkins.length ? d.checkins.map((c) => `<tr>
          <td>${fmtDate(c.checkin_date)}</td>
          <td><b>${esc(c.employee_name || c.emp_id)}</b><br><span style="color:#94a3b8">${esc(c.emp_id)}</span></td>
          <td><b>${esc(c.title)}</b><div style="white-space:pre-wrap;color:#475569">${esc(c.message)}</div></td>
          <td>${c.reason ? `<div style="white-space:pre-wrap">${esc(c.reason)}</div><span style="color:#94a3b8">${fmtTime(c.reason_at)}</span>` : '<span style="color:#dc2626">No reply yet</span>'}</td>
          <td><span class="cdr-badge cdr-${esc(c.verdict)}">${esc(VERDICT[c.verdict] || c.verdict)}</span>${c.claude_note ? `<div style="white-space:pre-wrap;margin-top:4px">${esc(c.claude_note)}</div>` : ''}</td>
        </tr>`).join('') : '<tr><td colspan="5">No check-ins in this period.</td></tr>';
      insEl.innerHTML = d.instructions.map((x) => `<div class="cdr-insitem">
          <div class="who">${esc(x.author_name || '')}, ${fmtTime(x.created_at)}</div>
          <div style="white-space:pre-wrap">${esc(x.message)}</div>
          ${x.claude_reply ? `<div class="reply"><b>Claude:</b> ${esc(x.claude_reply)}</div>` : '<div class="who">Claude will review this in the next run.</div>'}
        </div>`).join('');
    } catch (e) {
      repEl.textContent = e.message;
    }
    try {
      const per = document.getElementById('cdrPeriod');
      if (per && !per.dataset.bound) { per.dataset.bound = '1'; per.onchange = () => loadReport(); }
      const b = await call('/leaderboard?period=' + encodeURIComponent(per ? per.value : 'week'));
      document.getElementById('cdrBoard').innerHTML = b.board.map((r, i) => `<tr><td>${i < 3 && r.points ? ['🥇', '🥈', '🥉'][i] : i + 1}</td><td><b>${esc(r.name)}</b></td>
        <td><b>${r.points}</b></td><td>${r.level ? r.level.icon + ' ' + esc(r.level.name) : ''}</td><td>${r.work_points || 0}</td><td>${r.updates}</td><td>${r.quiz_points || 0}</td><td>${r.completed}</td><td>${r.on_time_days}/${r.days}</td></tr>`).join('');
    } catch (e) { document.getElementById('cdrBoard').innerHTML = `<tr><td colspan="9">${esc(e.message)}</td></tr>`; }
  }

  // Points of one task, shown in the task view; owner / manager can change them.
  async function taskPoints(el, taskId) {
    if (!el) return;
    try {
      const d = await call('/task-points/' + encodeURIComponent(taskId));
      const pts = d.override !== null && d.override !== undefined ? d.override : d.points;
      el.innerHTML = `<span style="display:inline-block;background:#fef3c7;color:#92400e;border-radius:10px;padding:2px 9px;font-size:12px;font-weight:700">⭐ ${d.is_job && (d.override === null || d.override === undefined) ? 'Points on each stage' : pts + ' point' + (pts === 1 ? '' : 's') + ' on completion'}</span>`
        + (d.override !== null && d.override !== undefined ? ` <small style="color:#64748b">${d.kind === 'duplicate' ? '<b style="color:#b91c1c">Duplicate work</b> · ' : ''}set by ${esc(d.set_by || 'manager')}${d.reason ? ': ' + esc(d.reason) : ''}</small>` : '')
        + (d.can_edit ? ` <button type="button" class="btn-sm btn-edit" style="padding:1px 8px;font-size:11px">Change</button>` : '');
      const btn = el.querySelector('button');
      if (btn) btn.onclick = () => {
        el.innerHTML = `<input type="number" min="0" max="30" value="${pts}" style="width:64px;padding:3px 6px;border:1px solid #cbd5e1;border-radius:6px">
          <button type="button" class="btn-sm btn-edit" data-a="save">Save</button>
          ${d.override !== null && d.override !== undefined ? '<button type="button" class="btn-sm btn-view" data-a="auto">Use automatic</button>' : ''}
          <small style="color:#64748b">Automatic: ${d.points}</small>`;
        el.querySelectorAll('button').forEach((b) => {
          b.onclick = async () => {
            const v = b.dataset.a === 'auto' ? null : el.querySelector('input').value;
            try {
              await call('/task-points/' + encodeURIComponent(taskId), { method: 'PUT', body: JSON.stringify({ points: v === null ? null : Number(v) }) });
              taskPoints(el, taskId);
            } catch (e) { if (window.showToast) window.showToast(e.message, 'error'); }
          };
        });
      };
    } catch (e) { el.innerHTML = ''; }
  }
  window.CDPoints = taskPoints;

  async function sendInstruction() {
    const box = document.getElementById('cdrInsText');
    const msg = document.getElementById('cdrInsMsg');
    const text = box.value.trim();
    if (!text) { box.focus(); return; }
    try {
      await call('/instructions', { method: 'POST', body: JSON.stringify({ message: text }) });
      box.value = '';
      msg.textContent = 'Sent. Claude will review this in the next run.';
      loadReport();
    } catch (e) {
      msg.textContent = e.message;
    }
  }

  // ── 3. Announcements (Employee of the Week, Saturday 3 PM): an animated card, once per person ──
  const annStyle = document.createElement('style');
  annStyle.textContent = `
    #cdAnn{position:fixed;inset:0;z-index:100002;background:rgba(5,5,20,.86);display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px;animation:cdFade .35s ease}
    #cdAnn .wrap{position:relative;overflow:hidden;border-radius:22px;box-shadow:0 25px 80px rgba(0,0,0,.6)}
    #cdAnn .stg{position:absolute;left:0;top:0;width:1080px;height:1920px;transform-origin:0 0;overflow:hidden;color:#fff;font-family:Inter,'Segoe UI',system-ui,sans-serif;
      background:radial-gradient(ellipse at 50% 30%,#3b1d7a 0%,#1a1047 45%,#0b0a24 100%)}
    #cdAnn .c{position:absolute;left:0;right:0;text-align:center;z-index:5}
    #cdAnn .rays{position:absolute;left:540px;top:640px;width:1800px;height:1800px;margin:-900px 0 0 -900px;border-radius:50%;
      background:repeating-conic-gradient(rgba(255,214,102,.10) 0 6deg,transparent 6deg 18deg);-webkit-mask:radial-gradient(circle,#000 20%,transparent 65%);mask:radial-gradient(circle,#000 20%,transparent 65%)}
    #cdAnn .kick{top:150px;font-size:40px;letter-spacing:14px;font-weight:700;color:#fcd34d}
    #cdAnn .ttl{top:215px;font-size:96px;font-weight:900;line-height:1.02}
    #cdAnn svg.tr{position:absolute;left:340px;top:470px;width:400px;height:400px;z-index:5}
    #cdAnn .nm{top:905px;font-size:104px;font-weight:900;white-space:nowrap;background:linear-gradient(90deg,#fde68a,#f59e0b,#fff7d6,#f59e0b,#fde68a);background-size:300% auto;-webkit-background-clip:text;background-clip:text;color:transparent}
    #cdAnn .wk{top:1045px;font-size:38px;color:#c4b5fd;font-weight:600}
    #cdAnn .cards{position:absolute;top:1130px;left:70px;right:70px;display:flex;gap:28px;z-index:5}
    #cdAnn .card{flex:1;background:rgba(255,255,255,.09);border:2px solid rgba(252,211,77,.35);border-radius:32px;padding:34px 10px;text-align:center}
    #cdAnn .card b{display:block;font-size:92px;font-weight:900;color:#fde68a;line-height:1}
    #cdAnn .card span{display:block;font-size:30px;margin-top:12px;color:#e9d5ff;font-weight:600}
    #cdAnn .hl{top:1420px;font-size:40px;line-height:1.5;font-weight:600}
    #cdAnn .hl i{font-style:normal;color:#fcd34d}
    #cdAnn .ru{top:1600px;font-size:34px;color:#c4b5fd;font-weight:600;padding:0 40px}
    #cdAnn .ru b{color:#fff}
    #cdAnn .cta{top:1720px;font-size:46px;font-weight:800;color:#fde68a;padding:0 30px}
    #cdAnn .cfs{position:absolute;inset:0;z-index:1}
    #cdAnn .cf{position:absolute;width:18px;height:30px;border-radius:4px}
    #cdAnn .btns{display:flex;gap:10px}
    #cdAnn .btns button{border:0;border-radius:22px;padding:10px 22px;font-weight:800;font-size:14px;cursor:pointer;font-family:inherit}
    #cdAnn .btns .rp{background:rgba(255,255,255,.15);color:#fff}
    #cdAnn .btns .ok{background:#fde68a;color:#4c1d95}
  `;
  document.head.appendChild(annStyle);

  function showAnnouncement(a) {
    if (!a || a.kind !== 'eotw' || document.getElementById('cdAnn')) return false;
    const p = a.payload || {};
    const key = 'cdAnn:' + a.id;
    try { if (localStorage.getItem(key)) return false; } catch (e) { /* private mode */ }
    const el = document.createElement('div');
    el.id = 'cdAnn';
    const hl = (p.highlights || []).slice(0, 2).map((h) => esc(h).replace(/^(\d+)/, '<i>$1</i>')).join('<br>');
    const nmSize = String(p.name || '').length > 16 ? Math.max(70, Math.round(104 * 16 / String(p.name).length)) : 104;
    el.innerHTML = `<div class="wrap" role="dialog" aria-label="${esc(a.title)}"><div class="stg">
      <div class="rays"></div><div class="cfs"></div>
      <div class="c kick">THIS WEEK'S STAR</div>
      <div class="c ttl">EMPLOYEE<br>OF THE WEEK</div>
      <svg class="tr" viewBox="0 0 200 200"><defs><linearGradient id="cdAnnG" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#fff1b8"/><stop offset=".45" stop-color="#fbbf24"/><stop offset="1" stop-color="#b45309"/></linearGradient></defs>
        <path d="M60 30h80v40c0 30-18 52-40 52S60 100 60 70z" fill="url(#cdAnnG)"/>
        <path d="M60 40H34c0 28 12 42 30 44M140 40h26c0 28-12 42-30 44" fill="none" stroke="url(#cdAnnG)" stroke-width="10" stroke-linecap="round"/>
        <rect x="90" y="118" width="20" height="26" fill="url(#cdAnnG)"/><rect x="66" y="142" width="68" height="16" rx="4" fill="url(#cdAnnG)"/><rect x="56" y="158" width="88" height="20" rx="5" fill="#7c2d12"/>
        <path d="M100 48l7 14 15 2-11 10 3 15-14-7-14 7 3-15-11-10 15-2z" fill="#fff" opacity=".9"/></svg>
      <div class="c nm" style="font-size:${nmSize}px">${esc(p.name || '')}</div>
      <div class="c wk">${esc(p.week_label || '')}</div>
      <div class="cards"><div class="card"><b data-n="${Number(p.points) || 0}">0</b><span>Points</span></div><div class="card"><b data-n="${Number(p.tasks) || 0}">0</b><span>Tasks completed</span></div><div class="card"><b data-n="${Number(p.on_time) || 0}">0</b><span>On time</span></div></div>
      <div class="c hl">${hl}</div>
      <div class="c ru">${(p.runners_up || []).length ? 'Runners-up: ' + p.runners_up.slice(0, 3).map((n) => `<b>${esc(n)}</b>`).join(' · ') : ''}</div>
      <div class="c cta">${esc(p.cta || 'A new race starts now. Will it be you?')}</div>
    </div></div>
    <div class="btns"><button class="rp" type="button">↻ Replay</button><button class="ok" type="button">Congratulations! 👏</button></div>`;
    document.body.appendChild(el);
    const wrap = el.querySelector('.wrap'), stg = el.querySelector('.stg');
    const fit = () => {
      const k = Math.min((innerHeight - 90) / 1920, (innerWidth - 24) / 1080);
      wrap.style.width = 1080 * k + 'px'; wrap.style.height = 1920 * k + 'px'; stg.style.transform = `scale(${k})`;
    };
    fit(); window.addEventListener('resize', fit);
    const q = (c) => stg.querySelector(c);
    const ease = (x) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
    const back = (x) => { x = Math.min(1, Math.max(0, x)); return 1 + 2.7 * Math.pow(x - 1, 3) + 1.7 * Math.pow(x - 1, 2); };
    const clamp = (x) => Math.min(1, Math.max(0, x));
    const show = (e, t, t0, dy = 60) => { const v = ease((t - t0) / 0.6); e.style.opacity = v; e.style.transform = `translateY(${(1 - v) * dy}px)`; };
    const cols = ['#fbbf24', '#f472b6', '#60a5fa', '#34d399', '#fde68a', '#c084fc', '#fff'];
    const cf = [];
    for (let i = 0; i < 80; i++) {
      const d = document.createElement('div'); d.className = 'cf'; d.style.background = cols[i % 7]; q('.cfs').appendChild(d);
      cf.push({ d, x: Math.random() * 1080, v: 220 + Math.random() * 260, r: Math.random() * 360, w: Math.random() * 400 - 200, s: Math.random() * 4, ph: Math.random() * 6 });
    }
    const nums = [...stg.querySelectorAll('.card b')];
    const render = (t) => {
      const ry = q('.rays'); ry.style.transform = `rotate(${t * 12}deg) scale(${ease(t / 1.2)})`; ry.style.opacity = ease(t / 1.2);
      show(q('.kick'), t, 0.2); show(q('.ttl'), t, 0.5, 80);
      const tr = q('svg.tr'); tr.style.opacity = clamp((t - 1) / 0.3); tr.style.transform = `scale(${back((t - 1) / 0.8)}) rotate(${Math.sin(t * 2) * 4}deg) translateY(${Math.sin(t * 2.4) * 10}px)`;
      const nm = q('.nm'); nm.style.opacity = clamp((t - 2.2) / 0.4); nm.style.transform = `scale(${0.6 + 0.4 * back((t - 2.2) / 0.8)})`; nm.style.backgroundPosition = `${(t * 60) % 300}% center`;
      show(q('.wk'), t, 2.8);
      const cd = q('.cards'); cd.style.opacity = clamp((t - 3.3) / 0.4); cd.style.transform = `translateY(${(1 - clamp((t - 3.3) / 0.5)) * 60}px)`;
      const cp = ease((t - 3.4) / 1.6); nums.forEach((b) => { b.textContent = Math.round(Number(b.dataset.n) * cp); });
      show(q('.hl'), t, 5.4); show(q('.ru'), t, 6.8);
      const ct = q('.cta'); show(ct, t, 8); if (t > 8.6) ct.style.transform = `scale(${1 + Math.sin((t - 8.6) * 5) * 0.04})`;
      for (const c of cf) {
        const tt = t - 2.2 - c.s * 0.25;
        if (tt < 0) { c.d.style.opacity = 0; continue; }
        c.d.style.opacity = 0.9;
        c.d.style.transform = `translate(${c.x + Math.sin(tt * 2 + c.ph) * c.w * 0.3}px,${(-60 + tt * c.v) % 2000}px) rotate(${c.r + tt * 240}deg)`;
      }
    };
    let start = 0, raf = 0;
    const loop = (now) => { if (!start) start = now; render((now - start) / 1000); raf = requestAnimationFrame(loop); };
    const play = () => { cancelAnimationFrame(raf); start = 0; raf = requestAnimationFrame(loop); };
    play();
    const close = () => {
      try { localStorage.setItem(key, '1'); localStorage.setItem('cdFlyer:' + new Date(Date.now() + 19800000).toISOString().slice(0, 10), '1'); } catch (e) { /* ignore */ }
      cancelAnimationFrame(raf); window.removeEventListener('resize', fit); el.remove();
    };
    el.querySelector('.rp').onclick = play;
    el.querySelector('.ok').onclick = close;
    return true;
  }
  async function loadAnnouncement() {
    if (!GBSession.tokenFor(scope)) return false;
    try { const d = await call('/announcement'); return showAnnouncement(d.announcement); } catch (e) { return false; }
  }
  window.CDAnnounce = showAnnouncement;

  if (!/login|forgot-password|signup/.test(location.pathname)) {
    window.addEventListener('load', () => setTimeout(async () => {
      await loadAnnouncement();
      loadPopup();
      setupReportTab();
      setInterval(() => { lastStats = null; loadAnnouncement(); loadPopup(); }, 15 * 60000);
    }, 800));
  }
})();