import http from "node:http";
import process from "node:process";

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const port = Number(argument("--port", process.env.PHOTOSHOOT_PORT || "3191"));

const sharedStyles = `
  :root{font-family:"Segoe UI Variable","Segoe UI",system-ui,sans-serif;color:#ecf1f5;background:#0b1016;font-synthesis:none}
  *{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden}button{font:inherit}
  body{background:#0b1016}.app{display:grid;grid-template-columns:218px 1fr;width:100vw;height:100vh;background:#0c1117}
  aside{display:flex;flex-direction:column;border-right:1px solid #26303b;background:#11171e}
  .brand{display:flex;align-items:center;gap:10px;height:68px;padding:0 18px;border-bottom:1px solid #26303b}
  .mark{position:relative;display:grid;place-items:center;width:31px;height:31px;border:1px solid #435044;border-radius:9px;color:#d7ff67;background:#1d261e;font-weight:900}
  .brand strong{font-size:13px;letter-spacing:-.02em}.brand small{display:block;margin-top:3px;color:#6d7885;font-size:8px;letter-spacing:.08em;text-transform:uppercase}
  nav{display:grid;gap:4px;padding:14px 10px}.nav-label{padding:9px 9px 5px;color:#596572;font-size:8px;font-weight:800;letter-spacing:.12em;text-transform:uppercase}
  nav a{display:flex;height:39px;align-items:center;gap:10px;padding:0 10px;border-radius:8px;color:#84909c;font-size:10px;font-weight:620;text-decoration:none}
  nav a span{display:grid;place-items:center;width:21px;color:#667482}nav a.active{color:#e6ebef;background:#1b232c;box-shadow:inset 2px 0 #d7ff67}nav a.active span{color:#d7ff67}
  .workspace{margin-top:auto;padding:13px;border-top:1px solid #26303b}.workspace p{margin:0;color:#9ca7b1;font-size:9px;font-weight:650}.workspace small{display:block;margin-top:4px;color:#5e6a77;font-size:8px}
  main{min-width:0;background:#0c1117}.topbar{display:flex;height:68px;align-items:center;justify-content:space-between;padding:0 25px;border-bottom:1px solid #26303b;background:#10161d}
  .title p{margin:0 0 5px;color:#697582;font-size:8px;font-weight:750;letter-spacing:.12em;text-transform:uppercase}.title h1{margin:0;color:#edf1f4;font-size:20px;font-weight:670;letter-spacing:-.03em}
  .top-actions{display:flex;align-items:center;gap:9px}.search{width:200px;height:34px;padding:0 11px;border:1px solid #2b3541;border-radius:8px;color:#64707d;background:#0c1117;font-size:9px;line-height:34px}
  .avatar{display:grid;place-items:center;width:33px;height:33px;border:1px solid #45503f;border-radius:50%;color:#1b210d;background:#d7ff67;font-size:9px;font-weight:800}
  .content{height:calc(100vh - 68px);overflow:hidden;padding:21px 25px 24px}.rangebar{display:flex;align-items:center;justify-content:space-between;margin-bottom:17px}
  .rangebar p{margin:0;color:#77838f;font-size:9px}.rangebar strong{color:#bac3cc;font-weight:650}
  .range-control{position:relative}.range-button{display:flex;height:32px;align-items:center;gap:8px;padding:0 10px;border:1px solid #303b46;border-radius:7px;color:#b9c2cb;background:#171e26;font-size:9px}
  .range-menu{position:absolute;z-index:5;right:0;top:37px;display:none;width:145px;padding:5px;border:1px solid #394550;border-radius:8px;background:#1a222b;box-shadow:0 18px 40px rgba(0,0,0,.4)}
  .range-menu.open{display:grid}.range-menu button{height:29px;border:0;border-radius:5px;color:#9ba6b0;background:transparent;text-align:left;font-size:9px}.range-menu button:hover{color:#edf1f4;background:#252f3a}
  .metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:14px}.metric{min-width:0;padding:14px 15px;border:1px solid #28323d;border-radius:10px;background:#131a22}
  .metric header{display:flex;align-items:center;justify-content:space-between;color:#74808d;font-size:8px;font-weight:700}.metric header i{width:7px;height:7px;border-radius:50%;background:#d7ff67;box-shadow:0 0 8px rgba(215,255,103,.25)}
  .metric strong{display:block;margin-top:11px;color:#eef2f5;font-size:22px;font-weight:670;letter-spacing:-.035em}.metric footer{display:flex;align-items:center;gap:6px;margin-top:7px;color:#6e7a87;font-size:8px}.up{color:#94d6a5}
  .dashboard-grid{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(280px,.8fr);gap:14px;height:calc(100% - 137px)}.panel{min-width:0;min-height:0;border:1px solid #28323d;border-radius:11px;background:#131a22;overflow:hidden}
  .panel-head{display:flex;height:45px;align-items:center;justify-content:space-between;padding:0 14px;border-bottom:1px solid #28323d}.panel-head strong{font-size:10px}.panel-head span{color:#6d7986;font-size:8px}
  .chart-wrap{display:grid;grid-template-rows:minmax(0,1fr) 29px;height:calc(100% - 45px);padding:13px 14px 0}.chart{position:relative;min-height:0;border-bottom:1px solid #2b3540;background:repeating-linear-gradient(to bottom,transparent 0,transparent calc(25% - 1px),#202a34 25%)}
  .chart svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}.axis{display:flex;align-items:center;justify-content:space-between;color:#5f6b78;font-size:7px}
  .side-panels{display:grid;grid-template-rows:1fr 1fr;gap:14px;min-height:0}.breakdown{padding:13px}.breakdown-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;margin-bottom:12px}
  .breakdown-row span{color:#8995a1;font-size:8px}.breakdown-row strong{font-size:9px}.bar{grid-column:1/-1;height:5px;overflow:hidden;border-radius:999px;background:#222c36}.bar i{display:block;height:100%;border-radius:999px;background:#d7ff67}
  .activity{padding:6px 13px}.activity-row{display:grid;grid-template-columns:26px minmax(0,1fr) auto;align-items:center;gap:8px;min-height:37px;border-bottom:1px solid #222c35}
  .activity-row:last-child{border-bottom:0}.activity-icon{display:grid;place-items:center;width:24px;height:24px;border-radius:6px;color:#7fe0d5;background:#1b2a2b;font-size:10px}.activity-row div{display:grid;gap:3px}.activity-row strong{font-size:8px}.activity-row small{color:#66727e;font-size:7px}.activity-row>span:last-child{color:#abb5be;font-size:8px;font-weight:650}
  .report-grid{display:grid;grid-template-columns:1.1fr .9fr;gap:14px;height:100%}.report-main{display:grid;grid-template-rows:45px 1fr}.report-table{padding:0 14px}.report-row{display:grid;grid-template-columns:minmax(0,1fr) 90px 90px 80px;align-items:center;min-height:45px;border-bottom:1px solid #25303a;color:#8f9aa5;font-size:8px}.report-row.head{min-height:34px;color:#5f6c78;font-weight:750;text-transform:uppercase}.report-row strong{color:#c9d1d8}.variance.positive{color:#93d6a4}.variance.negative{color:#e68b8b}
  .summary-card{padding:17px}.summary-card h2{margin:0;font-size:15px}.summary-card>p{margin:6px 0 20px;color:#6f7b87;font-size:8px;line-height:1.55}.summary-stat{display:flex;align-items:center;justify-content:space-between;min-height:43px;border-bottom:1px solid #26313b}.summary-stat span{color:#7b8793;font-size:8px}.summary-stat strong{font-size:11px}.summary-note{margin-top:16px;padding:12px;border:1px solid #3e4b37;border-radius:8px;color:#9db28a;background:#182018;font-size:8px;line-height:1.5}
  .automation-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:13px}.automation{padding:16px;border:1px solid #29333e;border-radius:11px;background:#131a22}.automation>span{display:grid;place-items:center;width:34px;height:34px;border:1px solid #38443d;border-radius:9px;color:#d7ff67;background:#1c241f}.automation h2{margin:15px 0 5px;font-size:11px}.automation p{height:35px;margin:0;color:#707c89;font-size:8px;line-height:1.55}.automation footer{display:flex;align-items:center;justify-content:space-between;margin-top:16px;padding-top:12px;border-top:1px solid #28323d;color:#687582;font-size:8px}.toggle{width:28px;height:15px;border-radius:999px;background:#394923}.toggle:after{content:"";display:block;width:11px;height:11px;margin:2px 0 0 15px;border-radius:50%;background:#d7ff67}
`;

function sidebar(active) {
  const links = [
    ["/", "▦", "Overview"],
    ["/reports", "≋", "Reports"],
    ["/automations", "⌁", "Automations"],
    ["/customers", "◫", "Customers"],
    ["/settings", "⚙", "Settings"]
  ];
  return `<aside>
    <div class="brand"><span class="mark">N</span><div><strong>Northstar Ledger</strong><small>Demo company</small></div></div>
    <nav><div class="nav-label">Workspace</div>
      ${links.map(([href,icon,label]) => `<a href="${href}" class="${active===href?"active":""}"><span>${icon}</span>${label}</a>`).join("")}
    </nav>
    <div class="workspace"><p>Northstar Labs, LLC</p><small>Books reconciled · Jun 30</small></div>
  </aside>`;
}

function topbar(title, section) {
  return `<div class="topbar"><div class="title"><p>${section}</p><h1>${title}</h1></div><div class="top-actions"><div class="search">Search accounts, reports, customers…</div><div class="avatar">TJ</div></div></div>`;
}

function dashboard() {
  return `<div class="app">${sidebar("/")}<main>${topbar("Financial command center","Overview")}
    <div class="content" data-testid="dashboard-content">
      <div class="rangebar"><p>Performance for <strong id="range-label">Last 30 days</strong> · compared with prior period</p>
        <div class="range-control"><button class="range-button" data-testid="date-range">Last 30 days <span>⌄</span></button>
          <div class="range-menu" id="range-menu"><button data-testid="range-quarter">Quarter to date</button><button>Year to date</button><button>Custom range</button></div>
        </div>
      </div>
      <div class="metrics">
        <section class="metric"><header><span>Net revenue</span><i></i></header><strong id="revenue">$248,740</strong><footer><span class="up">↗ 12.4%</span><span>from prior period</span></footer></section>
        <section class="metric"><header><span>Operating margin</span><i style="background:#6fe1d5"></i></header><strong id="margin">28.6%</strong><footer><span class="up">↗ 3.1 pts</span><span>above plan</span></footer></section>
        <section class="metric"><header><span>Cash position</span><i style="background:#7ea7ff"></i></header><strong id="cash">$418,205</strong><footer><span class="up">↗ $34,900</span><span>available</span></footer></section>
        <section class="metric"><header><span>Open receivables</span><i style="background:#eab861"></i></header><strong id="ar">$92,184</strong><footer><span>18 invoices</span><span>· 6 overdue</span></footer></section>
      </div>
      <div class="dashboard-grid">
        <section class="panel"><div class="panel-head"><strong>Revenue and operating expense</strong><span>Accrual basis · USD</span></div>
          <div class="chart-wrap"><div class="chart"><svg viewBox="0 0 700 250" preserveAspectRatio="none" aria-label="Revenue chart">
            <defs><linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d7ff67" stop-opacity=".24"/><stop offset="1" stop-color="#d7ff67" stop-opacity="0"/></linearGradient></defs>
            <path d="M0 207 C45 190 67 196 104 174 S173 145 209 156 S273 125 313 133 S374 89 418 103 S485 67 523 79 S590 42 627 57 S667 31 700 38 L700 250 L0 250Z" fill="url(#area)"/>
            <path d="M0 207 C45 190 67 196 104 174 S173 145 209 156 S273 125 313 133 S374 89 418 103 S485 67 523 79 S590 42 627 57 S667 31 700 38" fill="none" stroke="#d7ff67" stroke-width="3"/>
            <path d="M0 222 C55 215 79 220 120 206 S181 192 220 198 S288 175 329 182 S393 157 438 164 S506 143 550 150 S625 124 700 129" fill="none" stroke="#6fe1d5" stroke-width="2" stroke-dasharray="5 5" opacity=".8"/>
          </svg></div><div class="axis"><span>Apr 1</span><span>Apr 15</span><span>May 1</span><span>May 15</span><span>Jun 1</span><span>Jun 30</span></div></div>
        </section>
        <div class="side-panels">
          <section class="panel"><div class="panel-head"><strong>Expense mix</strong><span>Q2</span></div><div class="breakdown">
            <div class="breakdown-row"><span>People & contractors</span><strong>46%</strong><div class="bar"><i style="width:46%"></i></div></div>
            <div class="breakdown-row"><span>Cloud & software</span><strong>24%</strong><div class="bar"><i style="width:24%;background:#6fe1d5"></i></div></div>
            <div class="breakdown-row"><span>Operations</span><strong>18%</strong><div class="bar"><i style="width:18%;background:#7ea7ff"></i></div></div>
          </div></section>
          <section class="panel"><div class="panel-head"><strong>Recent activity</strong><span>Live ledger</span></div><div class="activity">
            <div class="activity-row"><span class="activity-icon">✓</span><div><strong>Stripe settlement</strong><small>Today · 10:42 AM</small></div><span>+$18,420</span></div>
            <div class="activity-row"><span class="activity-icon">↗</span><div><strong>Azure invoice</strong><small>Today · 9:18 AM</small></div><span>−$4,285</span></div>
            <div class="activity-row"><span class="activity-icon">≋</span><div><strong>Payroll journal</strong><small>Yesterday · 4:05 PM</small></div><span>−$38,910</span></div>
          </div></section>
        </div>
      </div>
    </div></main></div>`;
}

function reports() {
  return `<div class="app">${sidebar("/reports")}<main>${topbar("Variance report","Reporting")}
    <div class="content" data-testid="report-panel"><div class="report-grid">
      <section class="panel report-main"><div class="panel-head"><strong>Budget versus actual · Q2 2026</strong><span>Final review</span></div>
        <div class="report-table">
          <div class="report-row head"><span>Account group</span><span>Actual</span><span>Budget</span><span>Variance</span></div>
          <div class="report-row"><strong>Product revenue</strong><span>$602,480</span><span>$565,000</span><span class="variance positive">+$37,480</span></div>
          <div class="report-row"><strong>Services revenue</strong><span>$143,210</span><span>$150,000</span><span class="variance negative">−$6,790</span></div>
          <div class="report-row"><strong>People & contractors</strong><span>$219,640</span><span>$228,000</span><span class="variance positive">+$8,360</span></div>
          <div class="report-row"><strong>Cloud infrastructure</strong><span>$78,900</span><span>$72,000</span><span class="variance negative">−$6,900</span></div>
          <div class="report-row"><strong>Operating expense</strong><span>$112,440</span><span>$119,000</span><span class="variance positive">+$6,560</span></div>
        </div>
      </section>
      <section class="panel summary-card"><h2>Quarter is above plan</h2><p>Revenue outperformance more than offsets cloud infrastructure variance.</p>
        <div class="summary-stat"><span>Net favorable variance</span><strong style="color:#93d6a4">+$38,710</strong></div>
        <div class="summary-stat"><span>Forecast confidence</span><strong>High</strong></div>
        <div class="summary-stat"><span>Unreviewed accounts</span><strong>3</strong></div>
        <div class="summary-stat"><span>Material exceptions</span><strong>1</strong></div>
        <div class="summary-note">Review cloud commitments before the July forecast is locked. No revenue-recognition exceptions were found.</div>
      </section>
    </div></div></main></div>`;
}

function automations() {
  const cards = [
    ["↻","Bank reconciliation","Match imported bank activity against open ledger entries.","Runs daily · 6:00 AM"],
    ["◇","Revenue schedule","Generate monthly recognition entries from active contracts.","Runs on close day 2"],
    ["✓","Invoice quality gate","Check required fields and duplicate invoice numbers before posting.","Runs on every draft"],
    ["≋","Variance commentary","Draft account commentary when actuals move outside thresholds.","Runs after refresh"],
    ["⌁","Collections queue","Prioritize receivables by age, value, and customer risk.","Runs weekdays"],
    ["□","Close package","Assemble approved reports and supporting schedules into one export.","Runs on approval"]
  ];
  return `<div class="app">${sidebar("/automations")}<main>${topbar("Automation control room","Operations")}
    <div class="content" data-testid="automation-panel"><div class="rangebar"><p><strong>6 active recipes</strong> · all schedules healthy</p><button class="range-button">New automation ＋</button></div>
      <div class="automation-grid">${cards.map(([icon,title,copy,status])=>`<section class="automation"><span>${icon}</span><h2>${title}</h2><p>${copy}</p><footer><span>${status}</span><i class="toggle"></i></footer></section>`).join("")}</div>
    </div></main></div>`;
}

function page(pathname) {
  if (pathname === "/reports") return reports();
  if (pathname === "/automations") return automations();
  return dashboard();
}

function html(pathname) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Northstar Ledger</title><style>${sharedStyles}</style></head>
  <body>${page(pathname)}<script>
    const rangeButton=document.querySelector('[data-testid="date-range"]');
    const rangeMenu=document.getElementById('range-menu');
    rangeButton?.addEventListener('click',()=>rangeMenu?.classList.toggle('open'));
    document.querySelector('[data-testid="range-quarter"]')?.addEventListener('click',()=>{
      document.getElementById('range-label').textContent='Quarter to date';
      rangeButton.firstChild.textContent='Quarter to date ';
      document.getElementById('revenue').textContent='$745,690';
      document.getElementById('margin').textContent='27.9%';
      document.getElementById('cash').textContent='$418,205';
      document.getElementById('ar').textContent='$92,184';
      rangeMenu.classList.remove('open');
      document.body.dataset.state='ready';
    });
    document.body.dataset.state='ready';
  </script></body></html>`;
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url || "/", `http://127.0.0.1:${port}`);
  if (url.pathname === "/health") {
    response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'self' 'unsafe-inline'; img-src 'self' data:"
  });
  response.end(html(url.pathname));
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`Demo target listening at http://127.0.0.1:${port}\n`);
});

const close = () => server.close(() => process.exit(0));
process.on("SIGINT", close);
process.on("SIGTERM", close);
