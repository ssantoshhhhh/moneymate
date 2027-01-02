/** Admin portal stylesheet, served at /assets/admin.css (kept in TS so `tsc` ships it). */
export const ADMIN_CSS = /* css */ `
:root {
  --bg: #f3f5f9;
  --panel: #ffffff;
  --panel-2: #f8fafc;
  --border: #e3e8ef;
  --text: #0f172a;
  --muted: #64748b;
  --faint: #94a3b8;
  --accent: #4f46e5;
  --accent-soft: #eef2ff;
  --side: #0f172a;
  --side-2: #1e293b;
  --side-text: #cbd5e1;
  --side-muted: #64748b;
  --green: #059669;
  --green-soft: #ecfdf5;
  --red: #dc2626;
  --red-soft: #fef2f2;
  --amber: #b45309;
  --amber-soft: #fffbeb;
  --blue: #2563eb;
  --blue-soft: #eff6ff;
  --gray-soft: #f1f5f9;
  --shadow: 0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 3px rgba(15, 23, 42, 0.06);
  --radius: 10px;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0b1120;
    --panel: #111827;
    --panel-2: #0f172a;
    --border: #1f2a3c;
    --text: #e2e8f0;
    --muted: #94a3b8;
    --faint: #64748b;
    --accent: #818cf8;
    --accent-soft: #1e1b4b;
    --side: #070b16;
    --side-2: #111827;
    --green: #34d399;
    --green-soft: #052e22;
    --red: #f87171;
    --red-soft: #3b0d0d;
    --amber: #fbbf24;
    --amber-soft: #2f2205;
    --blue: #60a5fa;
    --blue-soft: #0b1d3a;
    --gray-soft: #1e293b;
    --shadow: none;
    color-scheme: dark;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; }
body {
  background: var(--bg);
  color: var(--text);
  font: 14px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
h1, h2, h3 { margin: 0; font-weight: 600; letter-spacing: -0.01em; }

/* ---------- account switcher / picker ---------- */
.account-label { margin: 4px 0 6px; padding: 0 10px; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: var(--side-muted); }
.account-box {
  display: flex; align-items: center; gap: 10px; padding: 9px 10px; margin-bottom: 6px;
  border-radius: 9px; background: var(--side-2); color: #fff; border: 1px solid rgba(255,255,255,.06);
}
.account-box:hover { text-decoration: none; border-color: #6366f1; }
.account-box .who { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.account-box .who b { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.account-box .who small { color: var(--side-muted); font-size: 11.5px; font-family: var(--mono); }
.account-box .switch { font-size: 11px; color: #a5b4fc; font-weight: 600; }
.avatar {
  width: 32px; height: 32px; flex: none; border-radius: 50%; display: grid; place-items: center;
  background: linear-gradient(135deg, #6366f1, #0ea5e9); color: #fff; font-size: 12.5px; font-weight: 700;
}
.avatar.all { background: linear-gradient(135deg, #64748b, #334155); font-size: 15px; }
.avatar.lg { width: 44px; height: 44px; font-size: 15px; }
.account-grid { display: grid; gap: 14px; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); }
.account-card {
  display: flex; flex-direction: column; gap: 14px; padding: 16px 18px; color: var(--text);
  background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow);
}
.account-card:hover { text-decoration: none; border-color: var(--accent); }
.account-card.selected { border-color: var(--accent); outline: 2px solid var(--accent-soft); }
.account-card.all { border-style: dashed; }
.account-card .top { display: flex; align-items: center; gap: 12px; }
.account-card .top .who { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.account-card .top b { font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.account-card .top small { color: var(--muted); font-family: var(--mono); font-size: 12px; }
.account-card .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; font-size: 12px; color: var(--muted); }
.account-card .stats b { display: block; color: var(--text); font-size: 14px; font-variant-numeric: tabular-nums; }
.account-card .foot { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: var(--muted); border-top: 1px solid var(--border); padding-top: 10px; }
.account-card .open { color: var(--accent); font-weight: 600; }

/* ---------- shell ---------- */
.shell { display: grid; grid-template-columns: 232px minmax(0, 1fr); min-height: 100vh; }
.side {
  background: var(--side);
  color: var(--side-text);
  padding: 18px 12px;
  position: sticky; top: 0; height: 100vh; overflow-y: auto;
}
.brand { display: flex; align-items: center; gap: 10px; padding: 4px 10px 18px; color: #fff; font-weight: 650; }
.brand-mark {
  width: 30px; height: 30px; border-radius: 8px; display: grid; place-items: center;
  background: linear-gradient(135deg, #6366f1, #22c55e); color: #fff; font-size: 15px; font-weight: 800;
}
.brand small { display: block; color: var(--side-muted); font-weight: 500; font-size: 11px; letter-spacing: .04em; text-transform: uppercase; }
.nav-group { margin: 14px 0 4px; padding: 0 10px; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: var(--side-muted); }
.nav a {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 7px 10px; border-radius: 7px; color: var(--side-text); font-size: 13.5px;
}
.nav a:hover { background: var(--side-2); color: #fff; text-decoration: none; }
.nav a.active { background: #4f46e5; color: #fff; }
.nav .count { font-size: 11px; color: var(--side-muted); font-variant-numeric: tabular-nums; }
.nav a.active .count { color: #e0e7ff; }

.main { min-width: 0; display: flex; flex-direction: column; }
.topbar {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 14px 28px; background: var(--panel); border-bottom: 1px solid var(--border);
  position: sticky; top: 0; z-index: 5;
}
.crumbs { color: var(--muted); font-size: 13px; }
.crumbs b { color: var(--text); font-weight: 600; }
.top-right { display: flex; align-items: center; gap: 14px; color: var(--muted); font-size: 13px; }
.env-pill { padding: 2px 8px; border-radius: 999px; background: var(--amber-soft); color: var(--amber); font-size: 11.5px; font-weight: 600; }
.content { padding: 24px 28px 48px; display: flex; flex-direction: column; gap: 20px; }
.page-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.page-head h1 { font-size: 22px; }
.page-head p { margin: 2px 0 0; color: var(--muted); }

/* ---------- cards ---------- */
.card { background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow); }
.card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 18px; border-bottom: 1px solid var(--border); }
.card-head h2 { font-size: 14.5px; }
.card-head .sub { color: var(--muted); font-size: 12.5px; }
.card-body { padding: 16px 18px; }
.grid { display: grid; gap: 16px; }
.grid > * { min-width: 0; }
.kpis { grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }
.two { grid-template-columns: 2fr 1fr; }
.halves { grid-template-columns: 1fr 1fr; }
.kpi { padding: 16px 18px; }
.kpi .label { color: var(--muted); font-size: 12.5px; font-weight: 500; }
.kpi .value { font-size: 24px; font-weight: 650; margin-top: 4px; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
.kpi .hint { color: var(--faint); font-size: 12px; margin-top: 2px; }
.kpi.green .value { color: var(--green); }
.kpi.red .value { color: var(--red); }

/* ---------- tables ---------- */
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th {
  text-align: left; font-weight: 600; color: var(--muted); font-size: 11.5px; letter-spacing: .04em; text-transform: uppercase;
  background: var(--panel-2); padding: 9px 14px; border-bottom: 1px solid var(--border); white-space: nowrap;
}
td { padding: 9px 14px; border-bottom: 1px solid var(--border); vertical-align: top; }
tbody tr:hover td { background: var(--panel-2); }
tbody tr:last-child td { border-bottom: 0; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
td.nowrap { white-space: nowrap; }
td.muted, .muted { color: var(--muted); }
.mono { font-family: var(--mono); font-size: 12px; }
.clip { max-width: 380px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wrap-text { max-width: 520px; white-space: pre-wrap; word-break: break-word; }
tr.deleted td { opacity: .55; text-decoration: line-through; }
.amount-in { color: var(--green); font-weight: 600; }
.amount-out { color: var(--red); font-weight: 600; }
.empty { padding: 36px; text-align: center; color: var(--muted); }

/* ---------- badges ---------- */
.badge {
  display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600;
  background: var(--gray-soft); color: var(--muted); white-space: nowrap;
}
.badge.green { background: var(--green-soft); color: var(--green); }
.badge.red { background: var(--red-soft); color: var(--red); }
.badge.amber { background: var(--amber-soft); color: var(--amber); }
.badge.blue { background: var(--blue-soft); color: var(--blue); }
.badge.indigo { background: var(--accent-soft); color: var(--accent); }

/* ---------- filters / forms ---------- */
.filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; padding: 14px 18px; }
.field { display: flex; flex-direction: column; gap: 4px; }
.field label { font-size: 11.5px; color: var(--muted); font-weight: 600; letter-spacing: .03em; text-transform: uppercase; }
input, select {
  font: inherit; font-size: 13px; color: var(--text); background: var(--panel);
  border: 1px solid var(--border); border-radius: 7px; padding: 0 10px; height: 34px; min-width: 0;
}
input:focus, select:focus { outline: 2px solid var(--accent); outline-offset: -1px; border-color: transparent; }
.btn {
  display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 13px; font-weight: 600;
  padding: 7px 14px; border-radius: 7px; border: 1px solid var(--border); background: var(--panel); color: var(--text); cursor: pointer;
}
.btn:hover { background: var(--panel-2); text-decoration: none; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
.btn.primary:hover { filter: brightness(1.08); }
.btn.ghost { border-color: transparent; background: transparent; color: var(--muted); }
.link-btn { background: none; border: 0; padding: 0; font: inherit; color: var(--muted); cursor: pointer; }
.link-btn:hover { color: var(--text); }

/* ---------- pagination / summary strip ---------- */
.pager { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 18px; border-top: 1px solid var(--border); color: var(--muted); font-size: 12.5px; }
.pager .pages { display: flex; gap: 6px; }
.strip { display: flex; flex-wrap: wrap; gap: 8px 22px; padding: 12px 18px; border-bottom: 1px solid var(--border); font-size: 13px; }
.strip span { color: var(--muted); }
.alert-bar { display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: center; padding: 11px 16px; border-radius: var(--radius); background: var(--amber-soft); color: var(--amber); font-size: 13px; border: 1px solid var(--border); }
.alert-bar a { color: inherit; font-weight: 600; text-decoration: underline; }
.strip b { font-variant-numeric: tabular-nums; }

/* ---------- detail lists ---------- */
dl.props { display: grid; grid-template-columns: max-content 1fr; gap: 8px 20px; margin: 0; font-size: 13px; }
dl.props dt { color: var(--muted); }
dl.props dd { margin: 0; word-break: break-word; }
pre.json {
  margin: 6px 0 0; padding: 10px 12px; background: var(--panel-2); border: 1px solid var(--border); border-radius: 7px;
  font-family: var(--mono); font-size: 11.5px; max-height: 280px; overflow: auto; white-space: pre-wrap; word-break: break-word;
}
details summary { cursor: pointer; color: var(--accent); font-size: 12.5px; }

/* ---------- charts ---------- */
.chart svg { width: 100%; height: auto; display: block; }
.chart .bar-in { fill: var(--green); }
.chart .bar-out { fill: var(--red); }
.chart .axis { stroke: var(--border); }
.chart .tick { fill: var(--faint); font-size: 10px; font-family: inherit; }
.legend { display: flex; gap: 16px; font-size: 12px; color: var(--muted); }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }
.legend .in { background: var(--green); }
.legend .out { background: var(--red); }
.hbars { display: flex; flex-direction: column; gap: 12px; }
.hbar-row { display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; font-size: 13px; }
.col-bar { min-width: 140px; }
.hbar-track { grid-column: 1 / -1; height: 6px; background: var(--gray-soft); border-radius: 999px; overflow: hidden; }
.hbar-fill { height: 100%; background: var(--accent); border-radius: 999px; }
.w0{width:0}.w5{width:5%}.w10{width:10%}.w15{width:15%}.w20{width:20%}.w25{width:25%}.w30{width:30%}.w35{width:35%}
.w40{width:40%}.w45{width:45%}.w50{width:50%}.w55{width:55%}.w60{width:60%}.w65{width:65%}.w70{width:70%}
.w75{width:75%}.w80{width:80%}.w85{width:85%}.w90{width:90%}.w95{width:95%}.w100{width:100%}

/* ---------- login ---------- */
.login-page { min-height: 100vh; display: grid; place-items: center; padding: 24px; background: var(--side); }
.login-card { width: 100%; max-width: 380px; background: var(--panel); border-radius: 14px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,.35); }
.login-card .brand { color: var(--text); padding: 0 0 18px; }
.login-card h1 { font-size: 18px; margin-bottom: 4px; }
.login-card p { color: var(--muted); margin: 0 0 18px; font-size: 13px; }
.login-card input { width: 100%; height: 42px; padding: 0 12px; font-size: 14px; }
.login-card .btn { width: 100%; justify-content: center; padding: 10px; margin-top: 12px; }
.alert { padding: 9px 12px; border-radius: 7px; font-size: 13px; margin-bottom: 14px; background: var(--red-soft); color: var(--red); }

@media (max-width: 1100px) { .two, .halves { grid-template-columns: 1fr; } }
@media (max-width: 820px) {
  .shell { grid-template-columns: minmax(0, 1fr); }
  .topbar { flex-wrap: wrap; position: static; }
  .kpi .value { font-size: 20px; }
  .side { position: static; height: auto; padding: 12px; }
  .nav { display: flex; flex-wrap: wrap; gap: 4px; }
  .nav-group { display: none; }
  .brand { padding-bottom: 10px; }
  .topbar, .content { padding-left: 16px; padding-right: 16px; }
}
`;
