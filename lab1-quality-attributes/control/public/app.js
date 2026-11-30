// ─────────────────────────── Scenarios ───────────────────────────
const SCENARIOS = [
  {
    id: 1, title: 'Baseline', setup: { n: 1, rate: 30, work: 20, retries: true, discovery: false },
    text: `<p>Instance واحد عليه load هادي (30 من capacity 50).</p>
      <ol><li>بص على <b>p95</b>: هيبقى حوالي 21ms، قريب من الـ work (20ms).</li>
      <li>الـ <b>In-flight</b> قريب من الصفر: مفيش queue.</li></ol>
      <p>ده الـ latency الطبيعي لما السيستم مش مضغوط.</p>`,
  },
  {
    id: 2, title: 'Overload', setup: { n: 1, rate: 60, work: 20, retries: true, discovery: false },
    text: `<p>الـ load (60) أكبر من الـ capacity (50).</p>
      <ol><li>راقب <b>In-flight</b>: بيزيد كل ثانية، والـ queue بتكبر.</li>
      <li><b>p95</b> هيطلع من 20ms لثواني، وبعدين تبدأ <b>timeouts</b>.</li>
      <li>الـ <b>success/s</b> مش هيعدّي 50 مهما زودت الـ rate.</li></ol>
      <p>الـ latency مش هيعدّي 3 ثواني: ده الـ <code>proxy_read_timeout</code>. أي طلب استنى أكتر من كده بيرجع <b>504</b>، يعني الـ timeout بيشتغل كـ load shedding.</p>
      <p>جرّب تحرّك الـ rate لـ 45 وبعدين 55. هتلاقي الـ latency بيتغير فجأة مش بالتدريج (ده الـ knee).</p>`,
  },
  {
    id: 3, title: 'Scale out live', setup: { n: 1, rate: 60, work: 20, retries: true, discovery: false },
    text: `<p>هنبدأ في حالة overload زي السيناريو 2.</p>
      <ol><li>استنى حوالي 15 ثانية لحد ما الـ p95 يبقى ثواني.</li>
      <li>اضغط <b>＋ Add instance</b>.</li>
      <li>راقب الـ queue بتفضى، والـ latency بيرجع لـ 20ms، والـ requests بتتوزع على الـ 2 instances.</li></ol>
      <p>ده <b>horizontal scaling</b>. وجرّب كمان تقلل الـ work لـ 10ms (<b>optimization</b>) بدل ما تضيف instance.</p>`,
  },
  {
    id: 4, title: 'Kill (retries ON)', setup: { n: 3, rate: 60, work: 20, retries: true, discovery: false },
    text: `<p>3 instances والـ LB بيعمل retry.</p>
      <ol><li>اضغط <b>Kill</b> على أي instance (كأن السيرفر اتقطع عنه الكهربا).</li>
      <li>الـ <b>Errors = 0</b> والـ availability 100%.</li>
      <li>بس الـ <b>p99</b> هيقفز لحوالي 1 ثانية: الطلبات اللي راحت للـ instance الميت استنت الـ connect timeout قبل الـ retry.</li></ol>
      <p>trade-off: availability مقابل latency.</p>`,
  },
  {
    id: 5, title: 'Kill (retries OFF)', setup: { n: 3, rate: 60, work: 20, retries: false, discovery: false },
    text: `<p>نفس السيناريو 4، بس من غير retries.</p>
      <ol><li>اضغط <b>Kill</b> على instance.</li>
      <li>هتظهر <b>errors حمرا</b>، والـ availability هتقع تحت الـ SLO.</li>
      <li>الـ errors بتيجي على دفعات كل حوالي 10 ثواني: Nginx بيرجع يجرب الـ instance الميت بعد <code>fail_timeout</code>.</li></ol>
      <p>الدرس: الـ redundancy لوحدها مش كفاية. لازم failure detection و retry.</p>`,
  },
  {
    id: 6, title: 'Gray failure (Pause)', setup: { n: 3, rate: 60, work: 20, retries: true, discovery: false },
    text: `<p><b>Pause</b> بيجمّد الـ process، لكن الـ container لسه "شغال" والـ TCP connection بتتقبل. ده أصعب نوع عطل.</p>
      <ol><li>اضغط <b>Pause</b> على instance.</li>
      <li>الـ <b>p99</b> هيطلع لحوالي 3 ثواني (<code>proxy_read_timeout</code>) مش 1 ثانية زي الـ Kill.</li>
      <li>جرّب تقفل الـ retries: الطلبات هتفشل بـ 504.</li></ol>
      <p>العطل البطيء أخطر من العطل الواضح.</p>`,
  },
  {
    id: 7, title: 'Self-healing (Crash)', setup: { n: 3, rate: 60, work: 20, retries: true, discovery: false },
    text: `<p><b>Crash</b> بيخلي الـ app يعمل <code>exit(1)</code> كأنه bug.</p>
      <ol><li>اضغط <b>Crash</b> على instance.</li>
      <li>هتلاقيه بيرجع لوحده في ثانية، و <b>restarts</b> بيزيد.</li></ol>
      <p>ده الـ <code>restart: unless-stopped</code> في docker-compose (وفي Kubernetes بيتعمل بنفس الفكرة).<br/>
      لاحظ إن <b>Kill</b> و <b>Stop</b> مش بيرجعوا لوحدهم، لأن Docker بيعتبرهم إيقاف مقصود.</p>`,
  },
  {
    id: 8, title: 'LB = single point of failure', setup: { n: 3, rate: 60, work: 20, retries: true, discovery: false },
    text: `<p>عندنا 3 instances سليمين... بس LB واحد.</p>
      <ol><li>اضغط <b>Stop</b> على الـ LB.</li>
      <li>الـ availability كلها وقعت، مع إن كل الـ instances شغالين. لاحظ إن <b>In-flight</b> بيزيد: الطلبات مش بتفشل على طول، بتفضل مستنية.</li>
      <li>بعد 5 ثواني اضغط <b>Start</b> ترجعه.</li>
      <li>راقب اللي بيحصل بعد كده: <b>thundering herd</b>. كل الطلبات اللي كانت مستنية (مئات) بتنزل مرة واحدة، والـ instances تتأخر أكتر من 3 ثواني، فـ Nginx يعتبرهم كلهم واقعين (<code>max_fails=1</code>) ويرجّع <b>502 لمدة 10 ثواني</b> مع إنهم سليمين.</li></ol>
      <p>الحل في سكشن 5: أكتر من LB، و DNS / GSLB. وكمان الـ <b>backoff</b> و <b>rate limiting</b> و <b>circuit breakers</b> عشان العودة بعد العطل متعملش عطل جديد.</p>`,
  },
  {
    id: 9, title: 'Service discovery', setup: { n: 3, rate: 60, work: 20, retries: false, discovery: true },
    text: `<p>زي السيناريو 5 (من غير retries)، بس مع <b>Service discovery</b>: أي instance يقع بيتشال من الـ LB أوتوماتيك.</p>
      <ol><li>اضغط <b>Kill</b>.</li>
      <li>هتظهر errors لثانية أو اتنين بس، وبعدين الـ LB يتعمله reload من غير الـ instance الميت، والـ errors تقف خالص.</li></ol>
      <p>قارنها بالسيناريو 5. ده اللي بيعمله Kubernetes Service و Consul.</p>`,
  },
  {
    id: 10, title: 'Cascading failure', setup: { n: 1, rate: 60, work: 20, retries: true, discovery: false, shed: false },
    text: `<p>زي السيناريو 3 بالظبط، بس <b>Load shedding OFF</b>.</p>
      <ol><li>استنى حوالي 20 ثانية في الـ overload.</li>
      <li>اضغط <b>＋ Add instance</b>.</li>
      <li>المتوقع إن السيستم يتحسن... لكن هتلاقيه <b>يقع خالص</b> (502 لكل الطلبات) لمدة 10 ثواني أو أكتر.</li></ol>
      <p><b>ليه؟</b> الـ instance القديم لسه بيشتغل على طلبات قديمة الـ LB ساب انتظارها (orphaned work)، فبيفضل بطيء. Nginx يشيله، والجديد ياخد كل الـ load لوحده ويقع هو كمان، وتبقى سلسلة.</p>
      <p>الحل: <b>deadlines و load shedding</b> (الـ app يرمي أي طلب محدش مستنيه). ده الـ toggle اللي قفلناه. شغّله وكرر التجربة.</p>`,
  },
];

// ─────────────────────────── Helpers ───────────────────────────
const $ = (id) => document.getElementById(id);
const fmtMs = (v) => (v === null || v === undefined ? '–' : v >= 1000 ? (v / 1000).toFixed(2) + 's' : v.toFixed(v < 10 ? 1 : 0));
const clock = (t) => new Date(t).toLocaleTimeString('en-GB', { hour12: false });
let state = null;
let lastPoint = null;

async function api(path, body) {
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  } catch (e) {
    toast(e.message);
    throw e;
  }
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4000);
}

// ─────────────────────────── Charts ───────────────────────────
const MAX_POINTS = 120;
const points = [];
const COLORS = ['#6ea8ff', '#3ccf91', '#f5b84b', '#b28cff', '#ff8fb1', '#4dd8e6', '#ffa36e', '#a3e05a', '#e879f9', '#94a3b8'];
const EVENT_COLORS = { kill: '#ff5d6c', stop: '#ff5d6c', crash: '#ff5d6c', pause: '#f5b84b', unpause: '#3ccf91', start: '#3ccf91', scale: '#6ea8ff', load: '#8b97b0', lb: '#b28cff' };

Chart.defaults.color = '#8b97b0';
Chart.defaults.borderColor = '#1f2940';
Chart.defaults.font.family = 'Inter, system-ui, sans-serif';
Chart.defaults.animation = false;

// Draws a vertical line on the charts at the moment of each event (kill, pause, scale...).
const eventMarkers = {
  id: 'eventMarkers',
  afterDatasetsDraw(chart) {
    if (!state || !points.length) return;
    const { ctx, chartArea, scales } = chart;
    const t0 = points[0].t;
    for (const ev of state.events) {
      if (ev.ts < t0 || !isMarker(ev)) continue;
      const idx = points.findIndex((p) => p.t >= ev.ts);
      if (idx < 0) continue;
      const x = scales.x.getPixelForValue(idx);
      ctx.save();
      ctx.strokeStyle = EVENT_COLORS[ev.kind] || '#8b97b0';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, chartArea.top);
      ctx.lineTo(x, chartArea.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.font = '600 10px Inter';
      ctx.fillText(markerLabel(ev), x + 3, chartArea.top + 10);
      ctx.restore();
    }
  },
};
Chart.register(eventMarkers);

function isMarker(ev) {
  if (ev.kind === 'lb') return /stopped|started|deregistered/.test(ev.text);
  return ['kill', 'stop', 'crash', 'pause', 'unpause', 'start', 'scale', 'load'].includes(ev.kind) && !/waiting/.test(ev.text);
}
function markerLabel(ev) {
  if (ev.kind === 'load') return /started/.test(ev.text) ? 'load ▶' : /stopped/.test(ev.text) ? 'load ■' : 'load Δ';
  if (ev.kind === 'lb') return /stopped/.test(ev.text) ? 'LB ✕' : /started/.test(ev.text) ? 'LB ✓' : 'deregister';
  const name = (ev.text.match(/app-(\d+)/) || [])[1];
  return `${ev.kind}${name ? ' #' + name : ''}`;
}

function lineDs(label, color, extra = {}) {
  return { label, data: [], borderColor: color, backgroundColor: color + '33', borderWidth: 2, pointRadius: 0, tension: 0.25, spanGaps: true, ...extra };
}
function baseOpts(extra = {}) {
  return {
    responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
    plugins: { legend: { labels: { boxWidth: 10, boxHeight: 10 } } },
    scales: { x: { ticks: { maxTicksLimit: 8, maxRotation: 0 } }, y: { beginAtZero: true } },
    ...extra,
  };
}

const charts = {
  thr: new Chart($('cThr'), {
    type: 'line',
    data: { labels: [], datasets: [
      lineDs('Offered', '#8b97b0', { borderDash: [5, 4], borderWidth: 1.5 }),
      lineDs('Success', '#3ccf91', { fill: true }),
      lineDs('Failed', '#ff5d6c', { fill: true }),
    ] },
    options: baseOpts(),
  }),
  lat: new Chart($('cLat'), {
    type: 'line',
    data: { labels: [], datasets: [
      lineDs('p50', '#6ea8ff'),
      lineDs('p95', '#f5b84b'),
      lineDs('p99', '#ff5d6c'),
      lineDs('SLO p95', '#f5b84b', { borderDash: [6, 6], borderWidth: 1, tension: 0 }),
    ] },
    options: baseOpts({ scales: { x: { ticks: { maxTicksLimit: 8, maxRotation: 0 } }, y: { type: 'logarithmic', min: 5, ticks: { callback: (v) => ([10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000].includes(v) ? fmtMs(v) : '') } } } }),
  }),
  inst: new Chart($('cInst'), {
    type: 'bar',
    data: { labels: [], datasets: [] },
    options: baseOpts({ scales: { x: { stacked: true, ticks: { maxTicksLimit: 8, maxRotation: 0 } }, y: { stacked: true, beginAtZero: true } } }),
  }),
  inf: new Chart($('cInf'), {
    type: 'line',
    data: { labels: [], datasets: [lineDs('In flight', '#b28cff', { fill: true })] },
    options: baseOpts({ plugins: { legend: { display: false } } }),
  }),
};

const instColor = {};
function colorFor(name) {
  if (!instColor[name]) {
    const n = parseInt((name.match(/(\d+)$/) || [0, Object.keys(instColor).length])[1], 10);
    instColor[name] = COLORS[(n - 1 + COLORS.length) % COLORS.length];
  }
  return instColor[name];
}

function pushPoint(p) {
  points.push(p);
  if (points.length > MAX_POINTS) points.shift();
  const labels = points.map((x) => clock(x.t));

  const thr = charts.thr;
  thr.data.labels = labels;
  thr.data.datasets[0].data = points.map((x) => x.sent);
  thr.data.datasets[1].data = points.map((x) => x.ok);
  thr.data.datasets[2].data = points.map((x) => x.fail);

  const lat = charts.lat;
  lat.data.labels = labels;
  lat.data.datasets[0].data = points.map((x) => x.p50);
  lat.data.datasets[1].data = points.map((x) => x.p95);
  lat.data.datasets[2].data = points.map((x) => x.p99);
  lat.data.datasets[3].data = points.map(() => (state ? state.gen.sloP95 : null));

  const names = [...new Set(points.flatMap((x) => Object.keys(x.byInstance)))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const inst = charts.inst;
  inst.data.labels = labels;
  inst.data.datasets = names.map((name) => ({
    label: name.replace(/^.*?-app-/, 'app-'), data: points.map((x) => x.byInstance[name] || 0),
    backgroundColor: colorFor(name), borderWidth: 0, barPercentage: 1, categoryPercentage: 1,
  }));

  charts.inf.data.labels = labels;
  charts.inf.data.datasets[0].data = points.map((x) => x.inFlight);

  Object.values(charts).forEach((c) => c.update());
}

// ─────────────────────────── Rendering ───────────────────────────
function render() {
  if (!state) return;
  const { gen, summary: s, instances, lb } = state;

  // Load generator controls (do not override while the user is dragging)
  const toggle = $('genToggle');
  toggle.textContent = gen.running ? '■ Stop load' : '▶ Start load';
  toggle.className = 'btn btn-block ' + (gen.running ? 'btn-stop' : 'btn-start');
  syncPair('rate', gen.rate);
  syncPair('work', gen.work);
  $('retries').checked = gen.retries;
  $('shed').checked = gen.shed;
  $('discovery').checked = state.discovery;
  if (document.activeElement !== $('sloP95')) $('sloP95').value = gen.sloP95;
  $('sloAvail').value = String(gen.sloAvail);
  $('busy').hidden = !state.busy;
  $('busy').textContent = state.busy ? state.busy + '…' : '';
  $('clientRate').textContent = gen.running ? `${gen.rate} req/s` : 'idle';

  // Capacity estimate
  const healthy = instances.filter((i) => i.state === 'running' && (i.health === 'healthy' || i.health === null)).length;
  const perInst = gen.work > 0 ? 1000 / gen.work : Infinity;
  const cap = healthy === 0 ? 0 : healthy * perInst;
  const util = cap ? gen.rate / cap : gen.rate ? Infinity : 0;
  $('capVal').textContent = isFinite(cap) ? `${cap >= 10 ? Math.round(cap) : cap.toFixed(1)} req/s` : '∞ (no CPU work)';
  const bar = $('capBar');
  bar.style.width = Math.min(100, util * 100) + '%';
  bar.style.background = util < 0.8 ? 'var(--ok)' : util <= 1 ? 'var(--warn)' : 'var(--bad)';
  const perInstText = perInst >= 10 ? Math.round(perInst) : perInst.toFixed(perInst >= 1 ? 1 : 2);
  let capHtml = `${healthy} healthy × ${perInstText} req/s each · utilization <b style="color:${util < 0.8 ? 'var(--ok)' : util <= 1 ? 'var(--warn)' : 'var(--bad)'}">${isFinite(util) ? Math.round(util * 100) + '%' : '∞'}</b>`;
  if (gen.work >= 3000) capHtml += `<br><span class="warn-text">⚠ Work ≥ 3000ms is longer than the LB timeout (proxy_read_timeout 3s): every request will fail with 504.</span>`;
  else if (gen.work === 0) capHtml += `<br><span class="warn-text">Work 0ms: the bottleneck moves to Node, Nginx, or the load generator itself.</span>`;
  $('capText').innerHTML = capHtml;

  // KPIs (current second)
  const p = lastPoint;
  if (p) {
    $('kThr').textContent = p.ok;
    $('kP95').textContent = fmtMs(p.p95);
    $('kP99').textContent = fmtMs(p.p99);
    $('kErr').textContent = p.fail;
    $('kInf').textContent = p.inFlight;
    setKpiTone('kP95', p.p95 !== null && p.p95 > gen.sloP95 ? 'bad' : '');
    setKpiTone('kP99', p.p99 !== null && p.p99 > gen.sloP95 * 2 ? 'warn' : '');
    setKpiTone('kErr', p.fail > 0 ? 'bad' : '');
    setKpiTone('kInf', p.inFlight > Math.max(10, gen.rate * 0.5) ? 'bad' : '');
  }
  $('kP95s').textContent = `ms · SLO < ${gen.sloP95}`;

  // Run summary
  $('kRunTime').textContent = s.total ? `· ${s.total.toLocaleString()} requests in ${s.seconds}s` : '';
  $('kAvail').textContent = s.availability === null ? '–' : s.availability.toFixed(s.availability === 100 ? 1 : 3) + '%';
  $('kRunP95').textContent = s.p95 === null ? '–' : fmtMs(s.p95) + (s.p95 < 1000 ? 'ms' : '');
  badge('kAvailSlo', s.sloAvailPass, `≥ ${gen.sloAvail}%`);
  badge('kP95Slo', s.sloP95Pass, `< ${gen.sloP95}ms`);
  const used = s.budgetUsed;
  $('kBudget').textContent = used === null ? '–' : !isFinite(used) ? '∞' : Math.round(used) + '%';
  const bb = $('kBudgetBar');
  bb.style.width = used === null ? '0' : Math.min(100, used) + '%';
  bb.style.background = used < 50 ? 'var(--ok)' : used < 100 ? 'var(--warn)' : 'var(--bad)';

  renderLb(lb);
  renderInstances(instances);
  renderErrors(s.errors);
  renderEvents(state.events);
  $('scaleDown').disabled = !!state.busy || instances.length <= 1;
  $('scaleUp').disabled = !!state.busy || instances.length >= 10;
  $('heal').disabled = !!state.busy;
}

function setKpiTone(id, tone) { const card = $(id).parentElement; card.classList.toggle('bad', tone === 'bad'); card.classList.toggle('warn', tone === 'warn'); }
function badge(id, pass, label) {
  const el = $(id);
  el.className = 'badge' + (pass === null ? '' : pass ? ' pass' : ' fail');
  el.textContent = pass === null ? label : (pass ? 'PASS ' : 'FAIL ');
  el.title = 'SLO ' + label;
}

function renderLb(lb) {
  const el = $('lbCard');
  const running = lb && lb.state === 'running';
  const sig = lb ? lb.state : 'none';
  if (el.dataset.sig !== sig) {
    el.dataset.sig = sig;
    el.className = 'node lb-node inst ' + (running ? 's-running' : 's-exited');
    el.innerHTML = lb
      ? `<div class="row"><span class="node-title">Nginx LB</span><span class="state st-${running ? 'running' : 'exited'}">${lb.state}</span></div>
         <div class="meta">round robin · :8080</div>
         <div class="actions">
           ${running ? `<button class="btn btn-xs btn-danger" data-lb="stop">Stop</button><button class="btn btn-xs" data-lb="reload">Reload</button>`
                     : `<button class="btn btn-xs" data-lb="start">Start</button>`}
         </div>`
      : '<div class="node-title">LB not found</div>';
  }
}

function instanceSig(i) { return `${i.id}|${i.state}|${i.health}`; }
function renderInstances(list) {
  const wrap = $('instances');
  const sig = list.map(instanceSig).join(',') + '|' + !!(state && state.busy);
  const totalRps = lastPoint ? Object.values(lastPoint.byInstance).reduce((a, b) => a + b, 0) : 0;
  if (wrap.dataset.sig !== sig) {
    wrap.dataset.sig = sig;
    wrap.innerHTML = list.map((i) => {
      const st = i.state === 'running' && i.health === 'starting' ? 'starting' : i.state;
      const short = i.name.replace(/^.*?-app-/, 'app-');
      let actions = '';
      if (i.state === 'running') actions = `
        <button class="btn btn-xs btn-danger" data-act="kill" data-id="${i.id}" title="SIGKILL: sudden death, like a power cut">Kill</button>
        <button class="btn btn-xs" data-act="stop" data-id="${i.id}" title="SIGTERM: graceful shutdown">Stop</button>
        <button class="btn btn-xs btn-warn" data-act="pause" data-id="${i.id}" title="Freeze the process (hang)">Pause</button>
        <button class="btn btn-xs btn-danger" data-act="crash" data-id="${i.id}" title="Process exits with code 1 (bug), Docker restarts it">Crash</button>`;
      else if (i.state === 'paused') actions = `<button class="btn btn-xs" data-act="unpause" data-id="${i.id}">Unpause</button>`;
      else if (i.state === 'exited' || i.state === 'created' || i.state === 'dead') actions = `<button class="btn btn-xs" data-act="start" data-id="${i.id}">Start</button>`;
      return `<div class="node inst s-${st}" data-inst="${i.id}">
        <div class="row"><span class="node-title" style="color:${colorFor(i.name)}">● ${short}</span><span class="state st-${st}">${st}</span></div>
        <div class="row"><span class="rps" data-rps>–</span><span class="meta" data-restarts></span></div>
        <div class="meta">${i.ip || 'no ip'}</div>
        <div class="actions">${actions}</div>
        <div class="share" data-share></div>
      </div>`;
    }).join('');
  }
  for (const i of list) {
    const card = wrap.querySelector(`[data-inst="${i.id}"]`);
    if (!card) continue;
    const rps = lastPoint ? lastPoint.byInstance[i.name] || 0 : 0;
    card.querySelector('[data-rps]').textContent = `${rps} req/s`;
    card.querySelector('[data-restarts]').textContent = `restarts ${i.restarts}`;
    card.querySelector('[data-share]').style.width = totalRps ? (rps / totalRps) * 100 + '%' : '0';
  }
}

function renderErrors(errors) {
  const el = $('errors');
  const entries = Object.entries(errors || {}).sort((a, b) => b[1] - a[1]);
  el.innerHTML = entries.length
    ? entries.map(([k, v]) => `<div class="err"><span>${escapeHtml(k)}</span><b>${v}</b></div>`).join('')
    : '<span class="muted">No errors yet</span>';
}

let lastEventsSig = '';
function renderEvents(evs) {
  const sig = evs.length ? evs[evs.length - 1].ts + ':' + evs.length : '';
  if (sig === lastEventsSig) return;
  lastEventsSig = sig;
  $('events').innerHTML = evs.map((e) =>
    `<div class="ev"><time>${clock(e.ts)}</time><span class="k" style="color:${EVENT_COLORS[e.kind] || '#8b97b0'}">${e.kind}</span><span>${escapeHtml(e.text)}</span></div>`
  ).join('');
}

function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ─────────────────────────── Scenarios UI ───────────────────────────
let currentScenario = null;
function renderScenarioList() {
  $('scenarioList').innerHTML = SCENARIOS.map((s) =>
    `<button class="btn sc-btn" data-sc="${s.id}"><span class="num">${s.id}</span>${s.title}</button>`
  ).join('');
}
function selectScenario(id) {
  currentScenario = SCENARIOS.find((s) => s.id === id);
  document.querySelectorAll('.sc-btn').forEach((b) => b.classList.toggle('active', +b.dataset.sc === id));
  const s = currentScenario;
  $('scenarioBox').hidden = false;
  $('scTitle').textContent = `${s.id}. ${s.title}`;
  $('scSetup').innerHTML = [
    `${s.setup.n} instance${s.setup.n > 1 ? 's' : ''}`, `${s.setup.rate} req/s`, `work ${s.setup.work}ms`,
    `retries ${s.setup.retries ? 'ON' : 'OFF'}`, `discovery ${s.setup.discovery ? 'ON' : 'OFF'}`,
    `shedding ${s.setup.shed === false ? 'OFF' : 'ON'}`,
  ].map((x) => `<span>${x}</span>`).join('');
  $('scText').innerHTML = s.text;
  isolateLtr($('scText'));
}

// Wraps English words and numbers inside Arabic text in <bdi> so they keep left-to-right order
// (otherwise "3 instances" at the start of an RTL line shows up as "instances 3").
function isolateLtr(root) {
  const re = /[A-Za-z0-9][A-Za-z0-9 .,:%=<>()\/_+\-'"~×]*[A-Za-z0-9%)]|[A-Za-z0-9]/g;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue;
    if (!re.test(text)) continue;
    re.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of text.matchAll(re)) {
      if (m.index > last) frag.append(text.slice(last, m.index));
      const bdi = document.createElement('bdi');
      bdi.dir = 'ltr';
      bdi.textContent = m[0];
      frag.append(bdi);
      last = m.index + m[0].length;
    }
    if (last < text.length) frag.append(text.slice(last));
    node.replaceWith(frag);
  }
}

async function applyScenario() {
  const s = currentScenario;
  if (!s) return;
  const btn = $('scApply');
  btn.disabled = true;
  btn.textContent = 'Setting up…';
  try {
    await api('/api/gen', { running: false });
    await api('/api/heal');
    await api('/api/scale', { n: s.setup.n });
    await api('/api/discovery', { on: s.setup.discovery });
    await api('/api/gen', { rate: s.setup.rate, work: s.setup.work, retries: s.setup.retries, shed: s.setup.shed !== false });
    await api('/api/reset');
    await api('/api/gen', { running: true });
  } finally {
    btn.disabled = false;
    btn.textContent = 'Set up & start load';
  }
}

// ─────────────────────────── Wiring ───────────────────────────
$('genToggle').onclick = () => api('/api/gen', { running: !state.gen.running });
// Each setting has a slider (quick) and a number box (exact value, beyond the slider's range).
const LIMITS = { rate: [0, 5000], work: [0, 10000] };
function syncPair(key, value) {
  const slider = $(key);
  const box = $(key + 'Num');
  if (document.activeElement !== slider) slider.value = Math.min(value, +slider.max);
  if (document.activeElement !== box) box.value = value;
}
function wirePair(key) {
  const slider = $(key);
  const box = $(key + 'Num');
  const send = (v) => {
    const [lo, hi] = LIMITS[key];
    v = Math.round(Number(v));
    if (!Number.isFinite(v)) return toast('Enter a number');
    if (v < lo || v > hi) toast(`${key === 'rate' ? 'Rate' : 'Work'} must be between ${lo} and ${hi}, clamped to ${Math.min(hi, Math.max(lo, v))}`);
    v = Math.min(hi, Math.max(lo, v));
    box.value = v;
    return api('/api/gen', { [key]: v });
  };
  slider.oninput = () => (box.value = slider.value);
  slider.onchange = () => send(slider.value).then(() => slider.blur());
  box.onchange = () => send(box.value);
  box.onkeydown = (e) => { if (e.key === 'Enter') box.blur(); };
}
wirePair('rate');
wirePair('work');
$('retries').onchange = (e) => api('/api/gen', { retries: e.target.checked });
$('shed').onchange = (e) => api('/api/gen', { shed: e.target.checked });
$('sloP95').onchange = (e) => api('/api/gen', { sloP95: +e.target.value }).then(() => e.target.blur());
$('sloAvail').onchange = (e) => api('/api/gen', { sloAvail: +e.target.value });
$('reset').onclick = () => api('/api/reset');
$('discovery').onchange = (e) => api('/api/discovery', { on: e.target.checked });
$('heal').onclick = () => api('/api/heal');
$('scaleUp').onclick = () => api('/api/scale', { delta: 1 });
$('scaleDown').onclick = () => api('/api/scale', { delta: -1 });
$('scApply').onclick = applyScenario;
$('scenarioList').onclick = (e) => { const b = e.target.closest('[data-sc]'); if (b) selectScenario(+b.dataset.sc); };
$('instances').onclick = (e) => {
  const b = e.target.closest('[data-act]');
  if (b) { b.disabled = true; api(`/api/instance/${b.dataset.id}/${b.dataset.act}`).catch(() => (b.disabled = false)); }
};
$('lbCard').onclick = (e) => { const b = e.target.closest('[data-lb]'); if (b) api(`/api/lb/${b.dataset.lb}`); };

renderScenarioList();

function connect() {
  const es = new EventSource('/events');
  es.onopen = () => { $('conn').textContent = '● live'; $('conn').className = 'pill live'; };
  es.onerror = () => { $('conn').textContent = '● disconnected'; $('conn').className = 'pill down'; };
  es.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    state = msg.state;
    if (msg.type === 'tick') { lastPoint = msg.point; pushPoint(msg.point); }
    render();
  };
}
connect();
