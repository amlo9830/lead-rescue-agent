import { loadConfig } from '../../lib/config.js';
import { listLeads } from '../../lib/leads.js';
import { rateLimit, clientIp } from '../../lib/ratelimit.js';

function unauthorized(res) {
  res.setHeader('WWW-Authenticate', 'Basic realm="ALO admin"');
  res.status(401).end('Unauthorized');
}

function getPwd(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return null;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf-8');
  return decoded.includes(':') ? decoded.split(':').slice(1).join(':') : decoded;
}

// Per-client auth: a client's password only opens THEIR dashboard.
// The master DASHBOARD_PASSWORD (env) opens any client (ALO admin access).
function checkAuth(req, cfg) {
  const pwd = getPwd(req);
  if (!pwd) return false;
  const master = process.env.DASHBOARD_PASSWORD;
  if (master && pwd === master) return true;
  const client = cfg && cfg.dashboard_password;
  if (client && pwd === client) return true;
  return false;
}

function escapeHtml(s = '') {
  return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

function csv(leads) {
  const cols = ['created_at','source','urgency','name','phone','address','zip','system_type','summary'];
  const head = cols.join(',');
  const rows = leads.map(l => cols.map(c => {
    const v = (l[c] ?? l.structured?.[c] ?? '').toString().replace(/"/g, '""');
    return `"${v}"`;
  }).join(','));
  return [head, ...rows].join('\n');
}

function renderHtml(cfg, leads) {
  const rows = leads.map(l => `
    <tr class="urgency-${escapeHtml(l.urgency || 'unknown')}">
      <td>${escapeHtml(new Date(l.created_at).toLocaleString())}</td>
      <td>${escapeHtml(l.source || '')}</td>
      <td><b>${escapeHtml((l.urgency || '').toUpperCase())}</b></td>
      <td>${escapeHtml(l.name || '—')}</td>
      <td>${escapeHtml(l.phone || '—')}</td>
      <td>${escapeHtml(l.address || '')} ${escapeHtml(l.zip || '')}</td>
      <td>${escapeHtml(l.summary || '')}</td>
    </tr>`).join('');

  const counts = leads.reduce((a, l) => { a[l.urgency || 'unknown'] = (a[l.urgency || 'unknown'] || 0) + 1; return a; }, {});

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(cfg.shop_name)} — Leads · ALO Intelligence</title>
<link rel="icon" href="https://alointelligence.com/img/logo-full.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  :root {
    --ink: #000; --ink-2: #111; --paper: #fff; --paper-2: #fafafa; --paper-3: #f4f4f4;
    --line: #e5e5e5; --line-2: #d4d4d4; --muted: #525252; --muted-2: #737373;
    --silver-3: #a3a3a3; --silver-4: #737373;
    --font-body: 'Inter', system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    --font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    --radius: 16px; --radius-sm: 10px;
    --grad-dark: linear-gradient(180deg, #000 0%, #0a0a0a 100%);
    --grad-silver: linear-gradient(135deg, #f5f5f5 0%, #a3a3a3 50%, #404040 100%);
    --shadow-md: 0 12px 32px rgba(0,0,0,0.08), 0 2px 8px rgba(0,0,0,0.04);
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: var(--font-body); font-size: 15px; line-height: 1.6; color: var(--ink); background: var(--paper-2); -webkit-font-smoothing: antialiased; }
  .container { width: 100%; max-width: 1100px; margin: 0 auto; padding: 0 24px; }

  /* ---- Dark header ---- */
  .topbar { background: var(--grad-dark); color: #fff; border-bottom: 1px solid #2a2a2a; }
  .topbar-inner { display: flex; align-items: center; justify-content: space-between; padding: 16px 24px; max-width: 1100px; margin: 0 auto; }
  .topbar img { height: 34px; width: auto; display: block; }
  .badge { font-family: var(--font-mono); font-size: .7rem; letter-spacing: .2em; text-transform: uppercase; color: rgba(255,255,255,.7); padding: 6px 14px; border: 1px solid rgba(255,255,255,.18); border-radius: 999px; background: rgba(255,255,255,.04); }

  /* ---- Page head ---- */
  .head { padding: 40px 0 8px; }
  .eyebrow { display: inline-flex; align-items: center; gap: 8px; font-family: var(--font-mono); font-size: .72rem; letter-spacing: .2em; text-transform: uppercase; color: var(--muted); padding: 6px 14px; border: 1px solid var(--line); border-radius: 999px; background: var(--paper); margin-bottom: 18px; }
  .eyebrow::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--ink); }
  h1 { margin: 0 0 6px; font-size: clamp(1.8rem, 4vw, 2.6rem); font-weight: 800; letter-spacing: -0.03em; }
  .sub { color: var(--muted); margin: 0; font-size: .95rem; }

  /* ---- Stats ---- */
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin: 28px 0; }
  .stat { background: var(--paper); border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 18px 20px; position: relative; overflow: hidden; box-shadow: var(--shadow-md); }
  .stat::before { content: ""; position: absolute; top: 0; left: 0; right: 0; height: 3px; background: var(--grad-silver); }
  .stat.emergency::before { background: linear-gradient(135deg, #ef4444, #b91c1c); }
  .stat.same_day::before { background: linear-gradient(135deg, #f59e0b, #d97706); }
  .stat .n { font-size: 30px; font-weight: 800; letter-spacing: -0.02em; line-height: 1; }
  .stat .l { font-family: var(--font-mono); font-size: .68rem; color: var(--muted-2); text-transform: uppercase; letter-spacing: .12em; margin-top: 8px; }

  /* ---- Actions ---- */
  .actions { margin: 0 0 20px; }
  .btn { display: inline-flex; align-items: center; gap: 8px; background: var(--ink); color: #fff; padding: 10px 18px; border-radius: 999px; text-decoration: none; font-size: .85rem; font-weight: 600; transition: opacity .15s ease; }
  .btn:hover { opacity: .85; }

  /* ---- Table ---- */
  .card { background: var(--paper); border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; box-shadow: var(--shadow-md); }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 13px 16px; border-bottom: 1px solid var(--paper-3); vertical-align: top; font-size: .85rem; }
  th { background: var(--paper-3); font-family: var(--font-mono); font-weight: 500; font-size: .66rem; text-transform: uppercase; letter-spacing: .12em; color: var(--muted-2); }
  tr:last-child td { border-bottom: none; }
  tbody tr:hover { background: var(--paper-2); }
  td:nth-child(3) { font-family: var(--font-mono); font-weight: 500; font-size: .72rem; letter-spacing: .04em; }
  tr.urgency-emergency { background: #fff5f5; }
  tr.urgency-emergency:hover { background: #ffecec; }
  tr.urgency-emergency td:nth-child(3) { color: #c00; }
  tr.urgency-same_day td:nth-child(3) { color: #d97706; }
  .empty { padding: 56px 24px; text-align: center; color: var(--muted-2); }

  footer { text-align: center; color: var(--muted-2); font-size: .78rem; padding: 32px 0 48px; }
  footer .mono { font-family: var(--font-mono); letter-spacing: .1em; text-transform: uppercase; font-size: .68rem; }

  @media (max-width: 720px) { .stats { grid-template-columns: repeat(2, 1fr); } .topbar img { height: 28px; } }
</style></head>
<body>
<div class="topbar">
  <div class="topbar-inner">
    <img src="https://alointelligence.com/img/logo-full.png" alt="ALO Intelligence">
    <span class="badge">Client Dashboard</span>
  </div>
</div>

<div class="container">
  <div class="head">
    <span class="eyebrow">Lead Rescue · Live</span>
    <h1>${escapeHtml(cfg.shop_name)}</h1>
    <p class="sub">${leads.length} lead${leads.length === 1 ? '' : 's'} captured and ready to call back.</p>
  </div>

  <div class="stats">
    <div class="stat emergency"><div class="n">${counts.emergency || 0}</div><div class="l">Emergency</div></div>
    <div class="stat same_day"><div class="n">${counts.same_day || 0}</div><div class="l">Same day</div></div>
    <div class="stat"><div class="n">${counts.this_week || 0}</div><div class="l">This week</div></div>
    <div class="stat"><div class="n">${counts.scheduled || 0}</div><div class="l">Scheduled</div></div>
  </div>

  <div class="actions">
    <a class="btn" href="?format=csv">↓ Download CSV</a>
  </div>

  ${leads.length === 0 ? '<div class="card"><div class="empty">No leads captured yet. They\'ll show up here the moment your AI assistant books one.</div></div>' : `
  <div class="card">
    <table>
      <thead><tr><th>When</th><th>Source</th><th>Urgency</th><th>Name</th><th>Phone</th><th>Address</th><th>Summary</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`}

  <footer>
    Powered by <strong>ALO Intelligence</strong><br>
    <span class="mono">Unlock Your Business's Potential</span>
  </footer>
</div>
</body></html>`;
}

export default async function handler(req, res) {
  const { slug, format } = req.query;
  let cfg;
  try { cfg = loadConfig(slug); }
  catch { return res.status(404).json({ error: 'unknown_slug' }); }

  if (!checkAuth(req, cfg)) {
    // Throttle password guessing: 20 failed attempts per IP per 5 minutes.
    const rl = await rateLimit(`auth:${clientIp(req)}`, { limit: 20, windowSec: 300 });
    if (!rl.ok) return res.status(429).end('Too many attempts');
    return unauthorized(res);
  }

  // Per-client dashboard auth: set a unique `dashboard_password` in each client's
  // config/<slug>.json. The env DASHBOARD_PASSWORD is the ALO master key (all clients).
  const leads = await listLeads(slug, { limit: 500 });

  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${slug}-leads.csv"`);
    return res.status(200).end(csv(leads));
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.status(200).end(renderHtml(cfg, leads));
}
