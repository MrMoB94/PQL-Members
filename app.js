/* PQL Collection App - front end (no build step). Data lives in your Google Sheet via the Apps Script API. */
(function () {
  'use strict';

  var MONTHS = [
    { n: 7, name: 'July', short: 'Jul', hijri: 'Muharram' }, { n: 8, name: 'August', short: 'Aug', hijri: 'Safar' },
    { n: 9, name: 'September', short: 'Sep', hijri: "Rabi' al-Awwal" }, { n: 10, name: 'October', short: 'Oct', hijri: "Rabi' al-Thani" },
    { n: 11, name: 'November', short: 'Nov', hijri: 'Jumada al-Awwal' }, { n: 12, name: 'December', short: 'Dec', hijri: 'Jumada al-Thani' },
    { n: 1, name: 'January', short: 'Jan', hijri: 'Rajab' }, { n: 2, name: 'February', short: 'Feb', hijri: "Sha'ban" },
    { n: 3, name: 'March', short: 'Mar', hijri: 'Ramadan' }, { n: 4, name: 'April', short: 'Apr', hijri: 'Shawwal' },
    { n: 5, name: 'May', short: 'May', hijri: "Dhul Qi'dah" }, { n: 6, name: 'June', short: 'Jun', hijri: 'Dhul Hijjah' }
  ];
  var TABS = [
    { id: 'dashboard', label: 'Dashboard' }, { id: 'months', label: 'Months' }, { id: 'members', label: 'Members' },
    { id: 'single', label: 'Single Payment' }, { id: 'cattle', label: 'Full Cattle' }, { id: 'users', label: 'Users', admin: true }
  ];

  var S = { token: null, user: null, data: null, tab: 'dashboard', month: null, filter: 'all', q: '', q2: '', offline: false, users: null, busy: false };
  var $app = document.getElementById('app'), $toast = document.getElementById('toast'), $sheet = document.getElementById('sheet-root');

  /* ---------- tiny helpers ---------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) { return Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 }); }
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { } return null; }
  function initials(n) { var p = String(n).replace(/\(.*?\)/g, '').trim().split(/\s+/); return ((p[0] || '?')[0] + ((p.length > 1 ? p[p.length - 1][0] : '') || '')).toUpperCase(); }
  function fmtDate(d) { if (!d) return ''; var p = d.split('-'); return p[2] + ' ' + MONTHS.filter(function (m) { return m.n === +p[1]; })[0].short + ' ' + p[0]; }
  function fmtTime(t) { if (!t) return ''; var p = t.split(':'), h = +p[0]; return ((h % 12) || 12) + ':' + p[1] + ' ' + (h >= 12 ? 'PM' : 'AM'); }
  function toast(msg, bad) { $toast.textContent = msg; $toast.className = 'show' + (bad ? ' bad' : ''); clearTimeout(toast.t); toast.t = setTimeout(function () { $toast.className = ''; }, 2800); }
  function todayISO() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function nowHM() { var d = new Date(); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function isAdmin() { return S.user && S.user.role === 'admin'; }
  function monthOf(date) { return date ? +date.slice(5, 7) : 0; }

  /* ---------- API ---------- */
  function api(action, payload) {
    var url = (window.PQL_CONFIG || {}).API_URL;
    if (!url || /PASTE_YOUR/.test(url)) return Promise.reject(new Error('App not configured: set API_URL in config.js'));
    var body = Object.assign({ action: action, token: S.token }, payload || {});
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j.ok) {
          var e = new Error(j.error || 'Request failed'); e.code = j.code;
          if (j.code === 'AUTH') { signOut(true); }
          throw e;
        }
        return j;
      }, function (err) { if (err instanceof TypeError) { throw Object.assign(new Error('No connection. Check your internet.'), { code: 'NET' }); } throw err; });
  }

  /* ---------- password rules (UX mirror of the server rules) ---------- */
  function pwChecks(pw, username, role) {
    var admin = role === 'admin', min = admin ? 12 : 8, low = pw.toLowerCase();
    var c = [
      { ok: pw.length >= min, t: min + '+ characters' },
      { ok: /[A-Z]/.test(pw), t: 'Uppercase letter' },
      { ok: /[a-z]/.test(pw), t: 'Lowercase letter' },
      { ok: /[0-9]/.test(pw), t: 'Number' }
    ];
    if (admin) { c.push({ ok: /[^A-Za-z0-9]/.test(pw) && !/\s/.test(pw), t: 'Special character, no spaces' }); }
    c.push({ ok: !!pw && !(username && username.length >= 3 && low.indexOf(username.toLowerCase()) > -1) && !/(.)\1{3,}/.test(pw) && !/password|qwerty|123456|admin|welcome|letmein|pql|abcdef/.test(low), t: 'No username, repeats or common words' });
    return c;
  }

  /* ---------- session ---------- */
  function saveSession() { if (S.user && S.user.mustChange) return; ls('pql_session', JSON.stringify({ token: S.token, user: S.user, at: Date.now() })); }
  function signOut(expired) {
    S.token = null; S.user = null; S.data = null; S.users = null; ls('pql_session', null); ls('pql_cache', null);
    closeSheet(); render();
    if (expired === true) toast('Session ended. Please sign in again.', true);
  }
  function restore() {
    try {
      var s = JSON.parse(ls('pql_session') || 'null');
      if (s && s.token && Date.now() - s.at < 8 * 3600 * 1000) { S.token = s.token; S.user = s.user; }
    } catch (e) { }
  }

  /* ---------- data ---------- */
  function load(silent) {
    if (!silent) { S.data = null; render(); }
    return api('data').then(function (j) {
      S.data = j.data; S.offline = false; ls('pql_cache', JSON.stringify(j.data)); render();
    }).catch(function (e) {
      if (e.code === 'NET') {
        try { var c = JSON.parse(ls('pql_cache') || 'null'); if (c) { S.data = c; S.offline = true; render(); return; } } catch (x) { }
      }
      if (e.code !== 'AUTH') { toast(e.message, true); S.data = S.data || { members: [], payments: [], single: [], cattle: [] }; render(); }
    });
  }
  function mutate(action, payload, okMsg) {
    if (S.busy) return Promise.resolve();
    S.busy = true;
    return api(action, payload).then(function (j) {
      if (j.data) { S.data = j.data; ls('pql_cache', JSON.stringify(j.data)); }
      closeSheet(); render(); toast(okMsg || 'Saved'); return j;
    }).catch(function (e) { toast(e.message, true); throw e; }).then(function (r) { S.busy = false; return r; }, function () { S.busy = false; });
  }

  // Month tabs = what the app shows as "paid for that month". Data Entry = editable records behind them.
  function entryFor(monthN) { return S.data.payments.filter(function (p) { return monthOf(p.date) === monthN; }); }
  function tabPays(monthN) { var t = (S.data.months || []).filter(function (m) { return m.n === monthN; })[0]; return t ? t.rows.map(function (r) { return Object.assign({ m: monthN }, r); }) : []; }
  function allPays() { var o = []; MLIST().forEach(function (m) { o = o.concat(tabPays(m.n)); }); return o; }
  function MLIST() { var have = {}; ((S.data && S.data.months) || []).forEach(function (m) { have[m.n] = 1; }); var l = MONTHS.filter(function (m) { return have[m.n]; }); return l.length ? l : MONTHS; }
  function monthRows(monthN) {
    var by = {}, ent = {};
    tabPays(monthN).forEach(function (p) { (by[p.id] = by[p.id] || []).push(p); });
    entryFor(monthN).forEach(function (p) { (ent[p.id] = ent[p.id] || []).push(p); });
    var rows = S.data.members.map(function (m) { return build(m.id, m.name, by[m.id] || [], ent[m.id] || []); });
    var known = {}; S.data.members.forEach(function (m) { known[m.id] = 1; });
    Object.keys(by).forEach(function (id) { if (!known[id]) rows.push(build(id, by[id][0].name, by[id], ent[id] || [])); });
    return rows;
    function build(id, name, ps, es) {
      ps = ps.slice().sort(function (a, b) { return (a.date + a.time) < (b.date + b.time) ? 1 : -1; });
      return { id: id, name: name, payments: ps, entries: es, amount: ps.reduce(function (s, p) { return s + p.amount; }, 0), date: ps[0] && ps[0].date, time: ps[0] && ps[0].time, paid: ps.length > 0 };
    }
  }
  function currentFiscalMonth() { var n = new Date().getMonth() + 1, l = MLIST(); return l.some(function (m) { return m.n === n; }) ? n : (l.length ? l[l.length - 1].n : n); }

  /* ================== RENDER ================== */
  function render() {
    if (!S.token) return renderLogin();
    if (S.user && S.user.mustChange) { renderLogin(); return openChangePw(true); }
    renderShell();
  }

  function renderLogin() {
    $app.innerHTML =
      '<div class="login"><img class="logo" src="icons/logo-big.png" alt="PQL logo">' +
      '<h1>Pallegama Qurban League</h1><p class="sub">Seettu Members &middot; Collection Tracker</p>' +
      '<form class="login-card" id="lf" autocomplete="on"><h2>Sign in</h2><div id="lerr"></div>' +
      '<label class="field"><span>Username</span><input class="inp" id="lu" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>' +
      '<label class="field"><span>Password</span><div class="pw"><input class="inp" id="lp" type="password" autocomplete="current-password" required><button type="button" id="lt">Show</button></div></label>' +
      '<button class="btn block" id="lb" type="submit">Sign in</button>' +
      '<p class="note">Admins can edit. Other users can view only.</p></form></div>';
    document.getElementById('lt').onclick = function () { var p = document.getElementById('lp'); var s = p.type === 'password'; p.type = s ? 'text' : 'password'; this.textContent = s ? 'Hide' : 'Show'; };
    document.getElementById('lf').onsubmit = function (e) {
      e.preventDefault();
      var b = document.getElementById('lb'), er = document.getElementById('lerr');
      b.disabled = true; b.innerHTML = '<span class="spin"></span>'; er.innerHTML = '';
      api('login', { username: document.getElementById('lu').value, password: document.getElementById('lp').value })
        .then(function (j) {
          S.token = j.token; S.user = j.user;
          if (j.user.mustChange) { S.tmpPw = document.getElementById('lp').value; render(); } else { saveSession(); load(); }
        })
        .catch(function (err) { er.innerHTML = '<div class="err">' + esc(err.message) + '</div>'; b.disabled = false; b.textContent = 'Sign in'; });
    };
  }

  function renderShell() {
    var tabs = TABS.filter(function (t) { return !t.admin || isAdmin(); });
    $app.innerHTML =
      '<div class="top"><div class="bar"><img src="icons/logo-128.png" alt="">' +
      '<div class="t"><b>PQL Collection</b><small>Hijri 1448 &middot; 2026&ndash;27</small></div>' +
      '<button class="iconbtn" id="rf" title="Refresh">&#8635;</button><button class="iconbtn" id="um">' + esc(S.user.name.split(' ')[0]) + '<span class="role ' + (isAdmin() ? '' : 'user') + '">' + (isAdmin() ? 'ADMIN' : 'VIEW') + '</span></button></div>' +
      '<div class="tabs">' + tabs.map(function (t) { return '<button class="tab ' + (S.tab === t.id ? 'on' : '') + '" data-t="' + t.id + '">' + t.label + '</button>'; }).join('') + '</div></div>' +
      '<main id="main"></main>';
    document.getElementById('rf').onclick = function () { load(true).then(function () { toast('Updated'); }); };
    document.getElementById('um').onclick = openAccount;
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.onclick = function () { S.tab = b.dataset.t; S.q = ''; S.q2 = ''; S.filter = 'all'; window.scrollTo(0, 0); renderShell(); };
    });
    var on = document.querySelector('.tab.on'); if (on && on.scrollIntoView) on.scrollIntoView({ inline: 'center', block: 'nearest' });
    var main = document.getElementById('main');
    if (!S.data && S.tab !== 'users') { main.innerHTML = '<div class="loading"><div class="spin"></div></div>'; return; }
    main.innerHTML = (S.offline ? '<div class="offline">Offline &ndash; showing last saved data.</div>' : '');
    var fn = { dashboard: viewDashboard, months: viewMonths, members: viewMembers, single: function () { return viewList('single'); }, cattle: function () { return viewList('cattle'); }, users: viewUsers }[S.tab];
    fn(main);
  }

  /* ---------- Dashboard ---------- */
  function viewDashboard(main) {
    var P = allPays(), total = P.reduce(function (s, p) { return s + p.amount; }, 0);
    var cur = currentFiscalMonth(), curTotal = tabPays(cur).reduce(function (s, p) { return s + p.amount; }, 0);
    var per = MLIST().map(function (m) { var ps = tabPays(m.n); return { m: m, amt: ps.reduce(function (s, p) { return s + p.amount; }, 0), cnt: ps.length }; });
    var max = Math.max.apply(null, per.map(function (x) { return x.amt; }).concat([1]));
    var curName = MONTHS.filter(function (m) { return m.n === cur; })[0].name;
    var h = '<div class="kpis">' +
      '<div class="kpi k1"><small>Total collected (LKR)</small><b>' + money(total) + '</b></div>' +
      '<div class="kpi k2"><small>Payments</small><b>' + P.length + '</b></div>' +
      '<div class="kpi k3"><small>' + curName + '</small><b>' + money(curTotal) + '</b></div>' +
      '<div class="kpi k5"><small>Members</small><b>' + S.data.members.length + '</b></div>' +
      '<div class="kpi k4"><small>Average (LKR)</small><b>' + money(P.length ? total / P.length : 0) + '</b></div></div>';
    h += '<div class="card"><h3>Monthly collection</h3><div class="chart">' + per.map(function (x) {
      return '<div class="c ' + (x.amt ? '' : 'zero ') + (x.m.n === cur ? 'cur' : '') + '" title="' + x.m.name + ': ' + money(x.amt) + '"><div class="bar2" style="height:' + Math.max(3, Math.round(x.amt / max * 100)) + '%"></div><span>' + x.m.short + '</span></div>';
    }).join('') + '</div></div>';
    h += '<div class="card"><h3>Monthly summary</h3><table class="t"><tr><th>Month</th><th class="r">Amount</th><th class="r">Records</th></tr>' + per.map(function (x) {
      return '<tr class="link" data-m="' + x.m.n + '"><td>' + x.m.name + '<span class="hijri">' + esc(x.m.hijri) + '</span></td><td class="r">' + money(x.amt) + '</td><td class="r">' + x.cnt + '</td></tr>';
    }).join('') + '<tr class="tot"><td>Year total</td><td class="r">' + money(total) + '</td><td class="r">' + P.length + '</td></tr></table></div>';
    h += '<div class="card"><h3>Search records</h3><input class="inp" id="sq" placeholder="User ID or name" value="' + esc(S.q) + '" autocomplete="off"><div id="sres" style="margin-top:10px"></div></div>';
    main.insertAdjacentHTML('beforeend', h);
    Array.prototype.forEach.call(main.querySelectorAll('tr.link'), function (tr) { tr.onclick = function () { S.month = +tr.dataset.m; S.tab = 'months'; S.filter = 'all'; renderShell(); }; });
    var sq = document.getElementById('sq'), sres = document.getElementById('sres');
    function doSearch() {
      S.q = sq.value; var q = S.q.trim().toLowerCase();
      if (!q) { sres.innerHTML = ''; return; }
      var r = P.filter(function (p) { return p.id.toLowerCase().indexOf(q) > -1 || p.name.toLowerCase().indexOf(q) > -1; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; });
      sres.innerHTML = r.length ? '<table class="t"><tr><th>Member</th><th class="r">Amount</th><th class="r">Date</th></tr>' + r.slice(0, 60).map(function (p) {
        return '<tr><td>' + esc(p.name) + '<span class="hijri">' + esc(p.id) + '</span></td><td class="r">' + money(p.amount) + '</td><td class="r">' + fmtDate(p.date) + '<span class="hijri">' + fmtTime(p.time) + '</span></td></tr>';
      }).join('') + '</table>' : '<div class="empty">No records found</div>';
    }
    sq.oninput = doSearch; doSearch();
  }

  /* ---------- Months (dropdown) ---------- */
  function viewMonths(main) {
    if (!MLIST().some(function (m) { return m.n === S.month; })) S.month = currentFiscalMonth();
    var rows = monthRows(S.month), paidRows = rows.filter(function (r) { return r.paid; });
    var total = paidRows.reduce(function (s, r) { return s + r.amount; }, 0);
    var pct = rows.length ? Math.round(paidRows.length / rows.length * 100) : 0;
    var h = '<div class="monthpick"><label for="ms">Select month</label><select class="sel" id="ms">' + MLIST().map(function (m) {
      return '<option value="' + m.n + '"' + (m.n === S.month ? ' selected' : '') + '>' + m.name + ' — ' + m.hijri + '</option>';
    }).join('') + '</select></div>' +
      '<div class="stats"><div class="stat"><b>' + money(total) + '</b><small>Collected</small></div><div class="stat g"><b>' + paidRows.length + '</b><small>Paid</small></div><div class="stat r"><b>' + (rows.length - paidRows.length) + '</b><small>Not paid</small></div></div>' +
      '<div class="prog"><i style="width:' + pct + '%"></i></div>' +
      '<div class="seg" id="sg">' + [['all', 'All'], ['paid', 'Paid'], ['unpaid', 'Not paid']].map(function (f) { return '<button data-f="' + f[0] + '" class="' + (S.filter === f[0] ? 'on' : '') + '">' + f[1] + '</button>'; }).join('') + '</div>' +
      '<div class="toolbar"><input class="inp" id="mq" placeholder="Search ID or name" value="' + esc(S.q) + '" autocomplete="off"></div><div id="ml"></div>' +
      (isAdmin() ? '<button class="fab" id="addp">+ Payment</button>' : '');
    main.insertAdjacentHTML('beforeend', h);
    document.getElementById('ms').onchange = function () { S.month = +this.value; renderShell(); };
    Array.prototype.forEach.call(document.querySelectorAll('#sg button'), function (b) { b.onclick = function () { S.filter = b.dataset.f; renderShell(); }; });
    var mq = document.getElementById('mq'), ml = document.getElementById('ml');
    function list() {
      S.q = mq.value; var q = S.q.trim().toLowerCase();
      var r = rows.filter(function (x) { return (S.filter === 'all' || (S.filter === 'paid') === x.paid) && (!q || x.id.toLowerCase().indexOf(q) > -1 || x.name.toLowerCase().indexOf(q) > -1); });
      ml.innerHTML = r.length ? r.map(function (x) {
        return '<div class="row ' + (x.paid ? 'paid' : 'unpaid') + (isAdmin() ? ' tap' : '') + '" data-id="' + esc(x.id) + '"><div class="av">' + esc(initials(x.name)) + '</div><div class="m"><b>' + esc(x.name) + '</b><small>' + esc(x.id) + (x.paid ? ' &middot; ' + fmtDate(x.date) + ' ' + fmtTime(x.time) : '') + (x.payments.length > 1 ? ' &middot; ' + x.payments.length + ' payments' : '') + '</small></div><div class="a"><b>' + (x.paid ? money(x.amount) : '&ndash;') + '</b><span class="badge ' + (x.paid ? 'ok' : 'no') + '">' + (x.paid ? 'PAID' : 'NOT PAID') + '</span></div></div>';
      }).join('') : '<div class="empty">Nothing to show</div>';
      if (isAdmin()) Array.prototype.forEach.call(ml.querySelectorAll('.row'), function (el) { el.onclick = function () { openMemberMonth(el.dataset.id); }; });
    }
    mq.oninput = list; list();
    if (isAdmin()) document.getElementById('addp').onclick = function () { openPayment(null, null); };
  }

  /* ---------- Members ---------- */
  function viewMembers(main) {
    var tot = {}, mon = {};
    allPays().forEach(function (p) { tot[p.id] = (tot[p.id] || 0) + p.amount; (mon[p.id] = mon[p.id] || {})[p.m] = 1; });
    main.insertAdjacentHTML('beforeend', '<div class="toolbar"><input class="inp" id="q" placeholder="Search ' + S.data.members.length + ' members" value="' + esc(S.q) + '" autocomplete="off"></div><div id="l"></div>' + (isAdmin() ? '<button class="fab" id="addm">+ Member</button>' : ''));
    var q = document.getElementById('q'), l = document.getElementById('l');
    function list() {
      S.q = q.value; var s = S.q.trim().toLowerCase();
      var r = S.data.members.filter(function (m) { return !s || m.id.toLowerCase().indexOf(s) > -1 || m.name.toLowerCase().indexOf(s) > -1; });
      l.innerHTML = r.length ? r.map(function (m) {
        var dots = MLIST().map(function (x) { return '<i class="' + ((mon[m.id] || {})[x.n] ? 'on' : '') + '" title="' + x.short + '"></i>'; }).join('');
        return '<div class="row ' + (isAdmin() ? 'tap' : '') + '" data-id="' + esc(m.id) + '"><div class="av">' + esc(initials(m.name)) + '</div><div class="m"><b>' + esc(m.name) + '</b><small>' + esc(m.id) + '</small><div class="dots">' + dots + '</div></div><div class="a"><b>' + money(tot[m.id] || 0) + '</b><small style="color:var(--muted)">LKR paid</small></div></div>';
      }).join('') : '<div class="empty">No members found</div>';
      if (isAdmin()) Array.prototype.forEach.call(l.querySelectorAll('.row'), function (el) { el.onclick = function () { openMember(S.data.members.filter(function (m) { return m.id === el.dataset.id; })[0]); }; });
    }
    q.oninput = list; list();
    if (isAdmin()) document.getElementById('addm').onclick = function () { openMember(null); };
  }

  /* ---------- Single payment / Full cattle ---------- */
  function viewList(key) {
    var title = key === 'single' ? 'Single Payment Members' : 'Full Cattle Members';
    var tot = {}; allPays().forEach(function (p) { tot[p.id] = (tot[p.id] || 0) + p.amount; });
    var items = S.data[key];
    main_(title, items.length);
    function main_(t, n) {
      var main = document.getElementById('main');
      main.insertAdjacentHTML('beforeend', '<div class="card" style="display:flex;justify-content:space-between;align-items:center"><b>' + t + '</b><span class="badge nv">' + n + ' members</span></div><div class="toolbar"><input class="inp" id="q" placeholder="Search" value="' + esc(S.q) + '" autocomplete="off"></div><div id="l"></div>' + (isAdmin() ? '<button class="fab" id="addl">+ Add</button>' : ''));
      var q = document.getElementById('q'), l = document.getElementById('l');
      function list() {
        S.q = q.value; var s = S.q.trim().toLowerCase();
        var r = items.filter(function (m) { return !s || m.id.toLowerCase().indexOf(s) > -1 || m.name.toLowerCase().indexOf(s) > -1; });
        l.innerHTML = r.length ? r.map(function (m) {
          return '<div class="row ' + (isAdmin() ? 'tap' : '') + '" data-id="' + esc(m.id) + '"><div class="av">' + esc(initials(m.name)) + '</div><div class="m"><b>' + esc(m.name) + '</b><small>' + esc(m.id) + '</small></div>' + (key === 'single' ? '<div class="a"><b>' + money(tot[m.id] || 0) + '</b><small style="color:var(--muted)">LKR paid</small></div>' : '') + '</div>';
        }).join('') : '<div class="empty">Nothing to show</div>';
        if (isAdmin()) Array.prototype.forEach.call(l.querySelectorAll('.row'), function (el) { el.onclick = function () { openListItem(key, items.filter(function (m) { return m.id === el.dataset.id; })[0]); }; });
      }
      q.oninput = list; list();
      if (isAdmin()) document.getElementById('addl').onclick = function () { openListItem(key, null); };
    }
  }

  /* ---------- Users (admin) ---------- */
  function viewUsers(main) {
    main.innerHTML = '<div class="loading"><div class="spin"></div></div>';
    api('listUsers').then(function (j) { S.users = j.users; drawUsers(); }).catch(function (e) { main.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
    function drawUsers() {
      main.innerHTML = '<div class="card"><b>App users</b><p class="note" style="text-align:left;margin:4px 0 0">Admins can edit data. Users can only view. Passwords are stored hashed &ndash; nobody can read them.</p></div>' + S.users.map(function (u) {
        return '<div class="row tap" data-u="' + esc(u.username) + '"><div class="av">' + esc(initials(u.name)) + '</div><div class="m"><b>' + esc(u.name) + '</b><small>@' + esc(u.username) + (u.lastLogin ? ' &middot; last ' + esc(u.lastLogin.slice(0, 10)) : ' &middot; never signed in') + '</small></div><div class="a"><span class="badge ' + (u.role === 'admin' ? 'gd' : 'nv') + '">' + u.role.toUpperCase() + '</span>' + (u.active ? '' : '<br><span class="badge no">DISABLED</span>') + '</div></div>';
      }).join('') + '<button class="fab" id="addu">+ User</button>';
      Array.prototype.forEach.call(main.querySelectorAll('.row'), function (el) { el.onclick = function () { openUser(S.users.filter(function (u) { return u.username === el.dataset.u; })[0]); }; });
      document.getElementById('addu').onclick = function () { openNewUser(); };
    }
  }

  /* ================== SHEETS (modals) ================== */
  function openSheet(html) {
    $sheet.innerHTML = '<div class="scrim" id="scrim"><div class="sheet"><div class="grab"></div>' + html + '</div></div>';
    document.getElementById('scrim').addEventListener('mousedown', function (e) { if (e.target.id === 'scrim') closeSheet(); });
    return $sheet;
  }
  function closeSheet() { $sheet.innerHTML = ''; }
  function $(id) { return document.getElementById(id); }
  function confirmSheet(title, msg, label, fn) {
    openSheet('<h2>' + esc(title) + '</h2><p class="s">' + esc(msg) + '</p><div class="actions"><button class="btn ghost" id="cn">Cancel</button><button class="btn danger" id="cy">' + esc(label) + '</button></div>');
    $('cn').onclick = closeSheet; $('cy').onclick = fn;
  }

  function openMemberMonth(id) {
    var m = MONTHS.filter(function (x) { return x.n === S.month; })[0];
    var row = monthRows(S.month).filter(function (r) { return r.id === id; })[0];
    var h = '<h2>' + esc(row.name) + '</h2><p class="s">' + esc(id) + ' &middot; ' + m.name + ' (from the ' + m.short + ' sheet)</p>';
    h += row.payments.length ? row.payments.map(function (p) { return '<div class="pay"><div><b>' + money(p.amount) + ' LKR</b><br><small style="color:var(--muted)">' + fmtDate(p.date) + ' ' + fmtTime(p.time) + '</small></div><span class="badge ok">PAID</span></div>'; }).join('') : '<div class="empty">Not paid for this month.</div>';
    if (row.entries.length) h += '<p class="s" style="margin-top:12px">Data Entry records you can edit:</p>' + row.entries.map(function (p, i) { return '<div class="pay"><div><b>' + money(p.amount) + ' LKR</b><br><small style="color:var(--muted)">' + fmtDate(p.date) + ' ' + fmtTime(p.time) + '</small></div><button class="btn sm ghost" data-i="' + i + '">Edit</button></div>'; }).join('');
    else if (row.payments.length) h += '<p class="s" style="margin-top:12px">This amount was typed directly in the month sheet, so change it there.</p>';
    h += '<div class="actions" style="margin-top:14px"><button class="btn ghost" id="cl">Close</button><button class="btn" id="np">+ Add payment</button></div>';
    openSheet(h);
    $('cl').onclick = closeSheet; $('np').onclick = function () { openPayment(null, id); };
    Array.prototype.forEach.call($sheet.querySelectorAll('[data-i]'), function (b) { b.onclick = function () { openPayment(row.entries[+b.dataset.i], id); }; });
  }

  function openPayment(p, memberId) {
    var m = MONTHS.filter(function (x) { return x.n === S.month; })[0];
    var defDate = todayISO();
    if (!p && monthOf(defDate) !== S.month) { var yr = S.month >= 7 ? 2026 : 2027; defDate = yr + '-' + ('0' + S.month).slice(-2) + '-01'; }
    openSheet('<h2>' + (p ? 'Edit payment' : 'Add payment') + '</h2><p class="s">Saved straight into your Google Sheet (Data Entry tab).</p><div id="pe"></div>' +
      '<label class="field"><span>Member</span><select class="sel" id="pm"' + (p ? ' disabled' : '') + '>' + (memberId || p ? '' : '<option value="">Select member...</option>') + S.data.members.map(function (x) { return '<option value="' + esc(x.id) + '"' + (x.id === (p ? p.id : memberId) ? ' selected' : '') + '>' + esc(x.id) + ' — ' + esc(x.name) + '</option>'; }).join('') + '</select></label>' +
      '<label class="field"><span>Amount (LKR)</span><input class="inp" id="pa" type="number" inputmode="decimal" min="1" step="any" value="' + (p ? p.amount : 5000) + '"></label>' +
      '<div class="two"><label class="field"><span>Date</span><input class="inp" id="pd" type="date" value="' + (p ? p.date : defDate) + '"></label><label class="field"><span>Time</span><input class="inp" id="pt" type="time" value="' + (p ? p.time : nowHM()) + '"></label></div>' +
      '<p class="s" id="dh" style="margin-top:-4px"></p><div class="actions">' + (p ? '<button class="btn danger" id="pdl">Delete</button>' : '<button class="btn ghost" id="pc">Cancel</button>') + '<button class="btn" id="ps">Save</button></div>');
    if ($('pc')) $('pc').onclick = closeSheet;
    function hint() { var dm = monthOf($('pd').value); $('dh').textContent = dm && dm !== S.month ? 'Note: month sheets follow the date, so this will show under ' + MONTHS.filter(function (x) { return x.n === dm; })[0].name + ', not ' + m.name + '.' : ''; }
    $('pd').onchange = hint; hint();
    $('ps').onclick = function () {
      var mid = $('pm').value, amt = parseFloat($('pa').value), d = $('pd').value;
      if (!mid) return err('Choose a member.');
      if (!(amt > 0)) return err('Enter a valid amount.');
      if (!d) return err('Choose a date.');
      var dup = !p && tabPays(monthOf(d)).some(function (x) { return x.id === mid; });
      var go = function () { mutate('savePayment', { row: p ? p.row : 0, expectId: p ? p.id : '', memberId: mid, amount: amt, date: d, time: $('pt') ? $('pt').value : '12:00' }, 'Payment saved').catch(function () { }); };
      if (dup) { confirmSheet('Already paid this month', 'This member already has a payment in ' + MONTHS.filter(function (x) { return x.n === monthOf(d); })[0].name + '. Add another one?', 'Add anyway', go); } else go();
      function err(t) { $('pe').innerHTML = '<div class="err">' + t + '</div>'; }
    };
    if (p) $('pdl').onclick = function () { confirmSheet('Delete this payment?', money(p.amount) + ' LKR for ' + p.name + ' on ' + fmtDate(p.date) + '. This removes it from the Google Sheet.', 'Delete', function () { mutate('deletePayment', { row: p.row, expectId: p.id }, 'Payment deleted').catch(function () { }); }); };
  }

  function openMember(m) {
    openSheet('<h2>' + (m ? 'Edit member' : 'New member') + '</h2><p class="s">' + (m ? 'The Member ID cannot be changed (it links the payments).' : 'Added to the Members Details tab.') + '</p><div id="pe"></div>' +
      '<label class="field"><span>Member ID</span><input class="inp" id="mi" value="' + esc(m ? m.id : nextMemberId()) + '"' + (m ? ' disabled' : '') + '></label>' +
      '<label class="field"><span>Name</span><input class="inp" id="mn" value="' + esc(m ? m.name : '') + '" maxlength="80"></label>' +
      '<div class="actions">' + (m ? '<button class="btn danger" id="md">Delete</button>' : '<button class="btn ghost" id="mc">Cancel</button>') + '<button class="btn" id="mS">Save</button></div>');
    if ($('mc')) $('mc').onclick = closeSheet;
    $('mS').onclick = function () {
      var name = $('mn').value.trim(); if (!name) { $('pe').innerHTML = '<div class="err">Name is required.</div>'; return; }
      mutate('saveMember', { row: m ? m.row : 0, expectId: m ? m.id : '', id: $('mi').value.trim(), name: name }, 'Member saved').catch(function () { });
    };
    if (m) $('md').onclick = function () { confirmSheet('Delete ' + m.name + '?', 'Only possible if the member has no payments.', 'Delete', function () { mutate('deleteMember', { row: m.row, expectId: m.id }, 'Member deleted').catch(function () { }); }); };
  }
  function nextMemberId() {
    var max = 0, pre = 'PQL-27-'; S.data.members.forEach(function (m) { var x = m.id.match(/^(.*?)(\d+)$/); if (x && +x[2] > max) { max = +x[2]; pre = x[1]; } });
    return pre + ('00' + (max + 1)).slice(-3);
  }

  function openListItem(key, it) {
    var single = key === 'single';
    openSheet('<h2>' + (it ? 'Edit entry' : 'Add to ' + (single ? 'Single Payment' : 'Full Cattle')) + '</h2><div id="pe"></div>' +
      (single && !it ? '<label class="field"><span>Pick existing member</span><select class="sel" id="lp2"><option value="">Select...</option>' + S.data.members.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.id) + ' — ' + esc(x.name) + '</option>'; }).join('') + '</select></label>' : '') +
      '<label class="field"><span>ID</span><input class="inp" id="li" value="' + esc(it ? it.id : (single ? '' : 'PQL-27-FP-')) + '"></label>' +
      '<label class="field"><span>Name</span><input class="inp" id="ln" value="' + esc(it ? it.name : '') + '" maxlength="80"></label>' +
      '<div class="actions">' + (it ? '<button class="btn danger" id="ld">Remove</button>' : '<button class="btn ghost" id="lc">Cancel</button>') + '<button class="btn" id="ls">Save</button></div>');
    if ($('lc')) $('lc').onclick = closeSheet;
    if ($('lp2')) $('lp2').onchange = function () { var m = S.data.members.filter(function (x) { return x.id === $('lp2').value; })[0]; if (m) { $('li').value = m.id; $('ln').value = m.name; } };
    $('ls').onclick = function () { mutate('saveListItem', { list: key, row: it ? it.row : 0, expectId: it ? it.id : '', id: $('li').value.trim(), name: $('ln').value.trim() }, 'Saved').catch(function () { }); };
    if (it) $('ld').onclick = function () { confirmSheet('Remove ' + it.name + '?', 'Removed from this list only.', 'Remove', function () { mutate('deleteListItem', { list: key, row: it.row, expectId: it.id }, 'Removed').catch(function () { }); }); };
  }

  /* ---------- account / password ---------- */
  function openAccount() {
    openSheet('<h2>' + esc(S.user.name) + '</h2><p class="s">@' + esc(S.user.username) + ' &middot; ' + (isAdmin() ? 'Administrator (can edit)' : 'Viewer (read only)') + '</p>' +
      '<div class="actions" style="flex-direction:column"><button class="btn ghost" id="cp">Change password</button><button class="btn danger" id="so">Sign out</button></div>');
    $('cp').onclick = function () { openChangePw(false); }; $('so').onclick = function () { signOut(); };
  }
  function pwForm(forced, username, role) {
    return '<div id="pe"></div>' +
      (forced ? '' : '<label class="field"><span>Current password</span><input class="inp" id="op" type="password" autocomplete="current-password"></label>') +
      '<label class="field"><span>New password</span><input class="inp" id="np1" type="password" autocomplete="new-password"></label><div class="meter"><i id="mt"></i></div>' +
      '<ul class="rules" id="rl"></ul><label class="field"><span>Confirm new password</span><input class="inp" id="np2" type="password" autocomplete="new-password"></label>';
  }
  function bindPw(username, role) {
    function upd() {
      var c = pwChecks($('np1').value, username, role), ok = c.filter(function (x) { return x.ok; }).length;
      $('rl').innerHTML = c.map(function (x) { return '<li class="' + (x.ok ? 'ok' : '') + '">' + x.t + '</li>'; }).join('');
      $('mt').style.width = Math.round(ok / c.length * 100) + '%'; $('mt').style.background = ok === c.length ? 'var(--ok)' : ok > c.length / 2 ? 'var(--gold)' : 'var(--bad)';
    }
    $('np1').oninput = upd; upd();
  }
  function openChangePw(forced) {
    openSheet('<h2>' + (forced ? 'Set a new password' : 'Change password') + '</h2><p class="s">' + (forced ? 'Your password was set by an admin. Choose your own to continue.' : (isAdmin() ? 'Admin passwords need 12+ characters with upper, lower, number and symbol.' : 'Use 8+ characters with upper, lower and a number.')) + '</p>' + pwForm(forced) +
      '<div class="actions">' + (forced ? '<button class="btn ghost" id="x1">Sign out</button>' : '<button class="btn ghost" id="x1">Cancel</button>') + '<button class="btn" id="sv">Save</button></div>');
    bindPw(S.user.username, S.user.role);
    $('x1').onclick = function () { forced ? signOut() : closeSheet(); };
    $('sv').onclick = function () {
      var n1 = $('np1').value;
      if (pwChecks(n1, S.user.username, S.user.role).some(function (x) { return !x.ok; })) { $('pe').innerHTML = '<div class="err">Password does not meet all rules.</div>'; return; }
      if (n1 !== $('np2').value) { $('pe').innerHTML = '<div class="err">Passwords do not match.</div>'; return; }
      $('sv').disabled = true;
      api('changePassword', { oldPassword: forced ? (S.tmpPw || '') : $('op').value, newPassword: n1 }).then(function (j) {
        S.token = j.token; S.user = j.user; S.tmpPw = ''; saveSession(); closeSheet(); toast('Password updated'); load();
      }).catch(function (e) { $('pe').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; $('sv').disabled = false; });
    };
  }

  /* ---------- user management ---------- */
  function showTemp(title, name, pw) {
    openSheet('<h2>' + esc(title) + '</h2><p class="s">Give this temporary password to <b>' + esc(name) + '</b>. It is shown only once; they must change it at first sign-in.</p><div class="temp" id="tp">' + esc(pw) + '</div><div class="actions"><button class="btn ghost" id="cc">Copy</button><button class="btn" id="dn">Done</button></div>');
    $('dn').onclick = function () { closeSheet(); render(); };
    $('cc').onclick = function () { try { navigator.clipboard.writeText(pw); toast('Copied'); } catch (e) { toast('Select and copy manually', true); } };
  }
  function openNewUser() {
    openSheet('<h2>New user</h2><p class="s">A temporary password is generated for them.</p><div id="pe"></div>' +
      '<label class="field"><span>Full name</span><input class="inp" id="un" maxlength="60"></label>' +
      '<label class="field"><span>Username</span><input class="inp" id="uu" autocapitalize="none" spellcheck="false" maxlength="30" placeholder="e.g. farhan"></label>' +
      '<label class="field"><span>Role</span><select class="sel" id="ur"><option value="user">User &ndash; view only</option><option value="admin">Admin &ndash; can edit</option></select></label>' +
      '<div class="actions"><button class="btn ghost" id="uc">Cancel</button><button class="btn" id="us">Create</button></div>');
    $('uc').onclick = closeSheet;
    $('us').onclick = function () {
      $('us').disabled = true;
      api('createUser', { name: $('un').value, username: $('uu').value, role: $('ur').value }).then(function (j) { S.users = j.users; showTemp('User created', $('un').value, j.tempPassword); })
        .catch(function (e) { $('pe').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; $('us').disabled = false; });
    };
  }
  function openUser(u) {
    var self = u.username === S.user.username;
    openSheet('<h2>' + esc(u.name) + '</h2><p class="s">@' + esc(u.username) + '</p><div id="pe"></div>' +
      '<label class="field"><span>Role</span><select class="sel" id="ur"' + (self ? ' disabled' : '') + '><option value="user"' + (u.role === 'user' ? ' selected' : '') + '>User &ndash; view only</option><option value="admin"' + (u.role === 'admin' ? ' selected' : '') + '>Admin &ndash; can edit</option></select></label>' +
      '<label class="field"><span>Status</span><select class="sel" id="ua"' + (self ? ' disabled' : '') + '><option value="1"' + (u.active ? ' selected' : '') + '>Active</option><option value="0"' + (!u.active ? ' selected' : '') + '>Disabled</option></select></label>' +
      '<div class="actions" style="flex-direction:column"><button class="btn" id="usv"' + (self ? ' disabled' : '') + '>Save changes</button><button class="btn ghost" id="urs">Reset password</button>' + (self ? '' : '<button class="btn danger" id="udl">Delete user</button>') + '<button class="btn ghost" id="ux">Close</button></div>');
    $('ux').onclick = closeSheet;
    function run(action, extra, after) { return api(action, Object.assign({ username: u.username }, extra || {})).then(after).catch(function (e) { $('pe').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; }); }
    $('usv').onclick = function () { run('updateUser', { role: $('ur').value, active: $('ua').value === '1' }, function (j) { S.users = j.users; closeSheet(); render(); toast('User updated'); }); };
    $('urs').onclick = function () { confirmSheet('Reset password?', u.name + ' will be signed out and must use a new temporary password.', 'Reset', function () { run('resetPassword', {}, function (j) { S.users = j.users; showTemp('Password reset', u.name, j.tempPassword); }); }); };
    if (!self) $('udl').onclick = function () { confirmSheet('Delete ' + u.name + '?', 'They will no longer be able to sign in.', 'Delete', function () { run('deleteUser', {}, function (j) { S.users = j.users; closeSheet(); render(); toast('User deleted'); }); }); };
  }

  /* ---------- boot ---------- */
  if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) navigator.serviceWorker.register('sw.js').catch(function () { });
  restore();
  render();
  if (S.token && S.user && !S.user.mustChange) load();
})();
