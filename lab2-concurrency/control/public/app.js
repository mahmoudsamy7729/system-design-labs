// ─────────────────────────── Scenarios ───────────────────────────
// setup: load settings + lanes + server knobs applied before the load starts.
const SCENARIOS = [
  {
    id: 1, title: 'I/O wait: 1 PHP worker vs async',
    setup: { endpoint: 'db', dbMs: 200, rate: 20, A: 'laravel', B: 'fastapi-async', laravelWorkers: 1, pools: { 'fastapi-async': 20 } },
    text: `<p>الـ DB بترد في 200ms. الاتنين عندهم <b>worker واحد</b>.</p>
      <ol><li><b>Laravel:</b> الـ worker بيستنى الـ DB، فالحد الأقصى 1000 ÷ 200 = <b>5 req/s</b>. الباقي بيقف في الـ queue: الـ Waiting بيزيد والـ latency بينفجر.</li>
      <li><b>FastAPI async:</b> نفس الـ worker الواحد بيخدم الـ 20 req/s كلهم بـ latency حوالي 200ms.</li>
      <li>في <b>Inside the servers</b>: الـ Laravel worker دايماً busy (1/1)، و FastAPI شغال على حوالي 4 طلبات في نفس الوقت (20 × 0.2 = 4، ده Little's Law).</li></ol>`,
  },
  {
    id: 2, title: 'More PHP workers',
    setup: { endpoint: 'db', dbMs: 200, rate: 30, A: 'laravel', B: 'fastapi-async', laravelWorkers: 10, pools: { 'fastapi-async': 20 } },
    text: `<p>الحل التقليدي في Laravel: نزود الـ workers. 10 workers × 5 = حوالي <b>46 req/s</b> (كل طلب 200ms DB + حوالي 16ms CPU للـ framework).</p>
      <ol><li>الاتنين هيعدّوا الـ 30 req/s بنجاح.</li>
      <li>قارن الـ <b>Memory</b>: كل worker زيادة بياخد memory. هنا قليلة (حوالي 3MB لكل worker) عشان الـ app صغير والـ OPcache مشترك، لكن في التطبيقات الحقيقية بتوصل لعشرات الـ MB لكل worker.</li>
      <li>قارن الـ <b>DB connections</b>: كل PHP worker ماسك connection، و FastAPI بيشارك pool واحد.</li></ol>
      <p>جرّب ترفع الـ rate لـ 60: الـ Laravel هيقع تاني، لحد ما تزود الـ workers لـ 15 أو أكتر. وراقب الـ CPU: هيوصل لحد الـ CPU الواحد قبل ما الـ workers تخلص.</p>`,
  },
  {
    id: 3, title: 'The async mistake (blocking call)',
    setup: { endpoint: 'db', dbMs: 200, rate: 20, A: 'fastapi-blocking', B: 'fastapi-async', pools: { 'fastapi-blocking': 10, 'fastapi-async': 20 } },
    text: `<p>الاتنين FastAPI والاتنين <code>async def</code>. الفرق الوحيد إن A بيستخدم <code>psycopg2</code> (blocking) بدل <code>asyncpg</code>.</p>
      <ol><li><b>A</b> هيقف عند <b>5 req/s</b>، زي PHP worker واحد بالظبط: الـ blocking call جمّد الـ event loop كله.</li>
      <li>كارت A في <b>Inside the servers</b> هيبقى أحمر <b>LOOP BLOCKED</b>، والـ <b>Event loop lag</b> بالثواني. يعني الـ loop مش لاحق يصحى.</li>
      <li>جرّب تزود <b>Workers</b> بتوع <b>FA blocking</b> لـ 4: الـ throughput هيزيد 4 مرات (حوالي 20). ده "حل" بيداري الغلطة بس: بقى زي 4 PHP workers بالظبط.</li></ol>
      <p>الدرس: <code>async def</code> لوحدها مش بتخلي الكود non-blocking. لازم كل المكتبات اللي بتستنى (DB, HTTP) تبقى async.</p>`,
  },
  {
    id: 4, title: 'sync def = thread pool',
    setup: { endpoint: 'db', dbMs: 1000, rate: 60, A: 'fastapi-sync', B: 'fastapi-async', pools: { 'fastapi-sync': 100, 'fastapi-async': 100 }, threads: { 'fastapi-sync': 40 } },
    text: `<p>لو كتبت <code>def</code> عادي (مش async)، FastAPI بيشغّل كل طلب في <b>thread</b> من pool فيه 40 thread.</p>
      <ol><li>الـ DB بـ 1000ms، يعني كل thread بيخلص طلب واحد في الثانية: الحد <b>40 req/s</b>. الـ 60 مش هتعدي.</li>
      <li>async مش محتاج threads: بيخدم الـ 60 عادي.</li>
      <li>من <b>Server knobs</b> زوّد <b>threads</b> لـ 100 واضغط Apply: الـ sync هيتعافى.</li></ol>
      <p>الـ threads بتشتغل، لكنها أتقل (memory و context switching)، وعددها محدود.</p>`,
  },
  {
    id: 5, title: 'Bottleneck moves to the DB pool',
    setup: { endpoint: 'db', dbMs: 200, rate: 50, A: 'fastapi-async', B: 'fastapi-async', Boff: true, pools: { 'fastapi-async': 5 } },
    text: `<p>async شال الانتظار من الـ worker، بس الـ DB connections لسه محدودة.</p>
      <ol><li>الـ pool فيه <b>5 connections</b>، والـ query بـ 200ms، يعني الحد 5 ÷ 0.2 = <b>25 req/s</b>. الـ 50 مش هتعدي.</li>
      <li>في الكارت هتلاقي <b>DB pool in use 5/5</b> طول الوقت.</li>
      <li>زوّد الـ <b>DB pool</b> لـ 20 من Server knobs: الحد بقى 100، والسيستم هيتعافى.</li></ol>
      <p>الدرس: async مش بيلغي الحدود، بيوديها لمكان تاني (الـ pool، وبعده <code>max_connections</code> بتاع Postgres).</p>`,
  },
  {
    id: 6, title: 'External API (500ms)',
    setup: { endpoint: 'api', apiMs: 500, apiFail: 0, rate: 20, A: 'laravel', B: 'fastapi-async', laravelWorkers: 4 },
    text: `<p>الاتنين بيكلموا API خارجي بيرد في 500ms.</p>
      <ol><li><b>Laravel</b> بـ 4 workers: كل worker بيقعد مستني الـ API، فالحد 4 ÷ 0.5 = <b>8 req/s</b>.</li>
      <li><b>FastAPI async</b> بيبعت الطلبات وهو بيخدم غيرها: الـ 20 عادي.</li>
      <li>بص على كارت <b>External API</b>: الـ in-flight فيه بيوريك كام طلب كل app بيبعت في نفس الوقت.</li></ol>`,
  },
  {
    id: 7, title: 'Slow & failing external API',
    setup: { endpoint: 'api', apiMs: 2000, apiFail: 20, rate: 10, A: 'laravel', B: 'fastapi-async', laravelWorkers: 4 },
    text: `<p>الـ API الخارجي بقى بطيء (2 ثانية) و <b>20% من الردود فيها errors</b>.</p>
      <ol><li><b>Laravel:</b> الـ 4 workers كلهم مستنيين API بطيء، فالحد 2 req/s، والـ queue بتكبر. dependency بطيئة واحدة شلّت السيستم كله.</li>
      <li><b>FastAPI:</b> بيستحمل الـ load، بس الـ 20% errors بتعدّي للمستخدم (502).</li></ol>
      <p>ده بيمهد لـ <b>timeouts</b> و <b>circuit breakers</b> و <b>bulkheads</b>: إزاي تحمي نفسك من dependency بطيئة.</p>`,
  },
  {
    id: 8, title: 'CPU work: async does not help',
    setup: { endpoint: 'cpu', cpuMs: 20, rate: 25, A: 'laravel', B: 'fastapi-async', laravelWorkers: 4 },
    text: `<p>هنا الطلب بيعمل <b>حسابات</b> (20ms CPU) مش بيستنى I/O. وكل container عنده CPU واحد.</p>
      <ol><li>الحد للاتنين أقل من 1000 ÷ 20 = <b>50 req/s</b>، لأن CPU واحد مش بيعمل أكتر من كده.</li>
      <li>عند 25 الاتنين كويسين. ارفع الـ rate لـ 60: <b>الاتنين هيقعوا</b> والـ CPU عند 100%: Laravel حوالي 34 req/s و FastAPI حوالي 41. الفرق ده من تكلفة تشغيل الـ Laravel framework في كل request (حوالي 12ms)، مش من async.</li>
      <li>لاحظ إن الـ p95 في FastAPI ممكن يبقى أسوأ: الحسابات بتوقف الـ event loop، فالطلبات بتستنى بترتيب مش عادل.</li></ol>
      <p>الدرس: async بيفيد لما الطلب <b>بيستنى</b> (I/O). لو الطلب <b>بيشتغل</b> (CPU)، الحل إنك تزود CPUs أو workers.</p>`,
  },
  {
    id: 9, title: 'DB connection per request',
    setup: { endpoint: 'db', dbMs: 50, rate: 40, A: 'laravel', B: 'fastapi-async', laravelWorkers: 10, persistent: false, pools: { 'fastapi-async': 20 } },
    text: `<p>PHP-FPM بيبدأ كل request من الصفر، وافتراضياً <b>بيفتح connection جديدة للـ DB في كل request</b>. وفتح الـ connection مكلف: TCP، و authentication (SCRAM)، وإعداد الـ session.</p>
      <ol><li>الـ query سريعة (50ms) والـ workers كتير (10)، ومع ذلك <b>Laravel مش هيعدّي الـ 40 req/s</b>: الـ CPU بتاعه هيوصل 100% وأغلبه بيروح في فتح الـ connections.</li>
      <li>FastAPI عنده <b>connection pool</b> مفتوح طول الوقت، فمش بيدفع التكلفة دي.</li>
      <li>من <b>Server knobs</b> شغّل <b>Laravel persistent DB connections</b>: كل worker هيحتفظ بالـ connection بتاعته، والـ Laravel هيتعافى.</li></ol>
      <p>في الـ production الحل ده أو <b>PgBouncer</b> (connection pooler قدام Postgres).</p>`,
  },
  {
    id: 10, title: 'More FastAPI workers on I/O',
    setup: { endpoint: 'db', dbMs: 200, rate: 100, A: 'fastapi-async', B: 'fastapi-async', Boff: true, workers: { 'fastapi-async': 1 }, pools: { 'fastapi-async': 30 } },
    text: `<p>هل زيادة workers الـ async بتزود الأداء لما الشغل <b>I/O</b> (DB أو API)؟</p>
      <ol><li>worker واحد بيخدم 100 req/s والـ <b>CPU قليل</b>. بص على <b>Event loop lag</b>: قريب من الصفر، يعني الـ loop فاضي.</li>
      <li>من <b>Server knobs</b> غيّر <b>Workers</b> بتوع <b>FA async</b> لـ 4.</li>
      <li>الـ throughput والـ latency <b>مش هيتغيروا</b>. اللي هيتغير: <b>DB conns</b> هتبقى 4 أضعاف (كل worker عنده pool لوحده: 4 × 30 = 120)، والـ <b>Memory</b> هتزيد.</li></ol>
      <p>الدرس: في الـ I/O الـ worker الواحد مش هو الحد، فالـ workers الزيادة تكلفة من غير فايدة في الأداء. فايدتهم الوحيدة هنا الـ fault tolerance.</p>`,
  },
  {
    id: 11, title: 'Workers + CPUs for CPU work',
    setup: { endpoint: 'cpu', cpuMs: 20, rate: 120, A: 'fastapi-async', B: 'fastapi-async', Boff: true, workers: { 'fastapi-async': 1 }, cpus: { 'fastapi-async': 1 } },
    text: `<p>الطلب بيعمل 20ms حسابات، والـ load هو 120 req/s.</p>
      <ol><li>worker واحد على CPU واحد: الحد حوالي <b>47 req/s</b>، والـ CPU عند 100%، والـ lag عالي.</li>
      <li>غيّر <b>Workers</b> بتوع <b>FA async</b> لـ 4: <b>مش هيفرق</b>، لأن الـ 4 بيتقاسموا نفس الـ CPU الواحد.</li>
      <li>دلوقتي غيّر <b>CPUs</b> لـ 4: الـ throughput هيوصل <b>120</b>. الـ 4 workers بقى كل واحد على core لوحده. (الـ queue اللي اتراكمت وقت الـ overload محتاجة حوالي 30 ثانية تفضى الأول، ولو مش عايز تستنى اعمل Stop ثم Flush ثم Start.)</li>
      <li>جرّب كمان: CPUs = 4 و Workers = 1. هيفضل حوالي 47، لأن Python بسبب الـ <b>GIL</b> بيستخدم core واحد بس لكل process.</li></ol>
      <p>الدرس: الـ workers بيفيدوا في الـ CPU بس لما يبقى فيه <b>cores</b> تكفيهم. القاعدة: worker لكل core.</p>`,
  },
];

// ─────────────────────────── Helpers ───────────────────────────
const $ = (id) => document.getElementById(id);
const fmtMs = (v) => (v === null || v === undefined ? '–' : v >= 1000 ? (v / 1000).toFixed(2) + 's' : v.toFixed(v < 10 ? 1 : 0) + 'ms');
const clock = (t) => new Date(t).toLocaleTimeString('en-GB', { hour12: false });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const LANE_COLOR = { A: '#6ea8ff', B: '#f5b84b' };
let state = null;
let last = null;

async function api(p, body) {
  try {
    const r = await fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  } catch (e) { toast(e.message); throw e; }
}
let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4000);
}

// Keeps English words inside Arabic text in left-to-right order.
function isolateLtr(root) {
  const re = /[A-Za-z0-9][A-Za-z0-9 .,:%=<>()\/_+\-'"~×÷]*[A-Za-z0-9%)]|[A-Za-z0-9]/g;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue;
    re.lastIndex = 0;
    if (!re.test(text)) continue;
    const frag = document.createDocumentFragment();
    let pos = 0;
    for (const m of text.matchAll(re)) {
      if (m.index > pos) frag.append(text.slice(pos, m.index));
      const bdi = document.createElement('bdi');
      bdi.dir = 'ltr';
      bdi.textContent = m[0];
      frag.append(bdi);
      pos = m.index + m[0].length;
    }
    if (pos < text.length) frag.append(text.slice(pos));
    node.replaceWith(frag);
  }
}

// ─────────────────────────── Knobs ───────────────────────────
// Knob keys look like "fastapi-async:workers" or "laravel:cpus".
const FASTAPI = ['fastapi-async', 'fastapi-sync', 'fastapi-blocking'];
function knobValue(key) {
  if (!state) return null;
  const [svc, kind] = key.split(':');
  if (kind === 'cpus') return state.cpuLimits ? state.cpuLimits[svc] : null;
  if (svc === 'laravel') { const L = state.internals.laravel; return L && L.ok ? L.total : null; }
  const f = state.internals.fastapi[svc];
  if (!f || f.ok === false) return null;
  return { workers: f.workers, pool: f.pool_size, threads: f.threads }[kind];
}
function setKnob(key, n) {
  const [svc, kind] = key.split(':');
  if (kind === 'cpus') return api('/api/cpus', { service: svc, n });
  if (svc === 'laravel') return api('/api/laravel-workers', { n });
  return api('/api/fastapi', { target: svc, kind, n });
}

// ─────────────────────────── Charts ───────────────────────────
Chart.defaults.color = '#8b97b0';
Chart.defaults.borderColor = '#1f2940';
Chart.defaults.font.family = 'Inter, system-ui, sans-serif';
Chart.defaults.animation = false;

const MAX_POINTS = 120;
const points = [];

const eventMarkers = {
  id: 'eventMarkers',
  afterDatasetsDraw(chart) {
    if (!state || !points.length) return;
    const { ctx, chartArea, scales } = chart;
    for (const ev of state.events) {
      if (ev.ts < points[0].t || !['knob', 'load'].includes(ev.kind) || /reset/i.test(ev.text)) continue;
      const idx = points.findIndex((p) => p.t >= ev.ts);
      if (idx < 0) continue;
      const x = scales.x.getPixelForValue(idx);
      ctx.save();
      ctx.strokeStyle = ev.kind === 'knob' ? '#b28cff' : '#8b97b0';
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(x, chartArea.top); ctx.lineTo(x, chartArea.bottom); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.font = '600 10px Inter';
      ctx.fillText(ev.kind === 'knob' ? 'knob' : /started/.test(ev.text) ? 'load ▶' : /stopped/.test(ev.text) ? 'load ■' : 'load Δ', x + 3, chartArea.top + 10);
      ctx.restore();
    }
  },
};
Chart.register(eventMarkers);

const ds = (label, color, extra = {}) => ({ label, data: [], borderColor: color, backgroundColor: color + '30', borderWidth: 2, pointRadius: 0, tension: 0.25, spanGaps: true, ...extra });
const opts = (extra = {}) => ({
  responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
  plugins: { legend: { labels: { boxWidth: 10, boxHeight: 10 } } },
  scales: { x: { ticks: { maxTicksLimit: 8, maxRotation: 0 } }, y: { beginAtZero: true } }, ...extra,
});

const charts = {
  thr: new Chart($('cThr'), { type: 'line', data: { labels: [], datasets: [ds('A', LANE_COLOR.A), ds('B', LANE_COLOR.B), ds('Offered', '#8b97b0', { borderDash: [5, 4], borderWidth: 1.5 })] }, options: opts() }),
  lat: new Chart($('cLat'), {
    type: 'line',
    data: { labels: [], datasets: [ds('A p95', LANE_COLOR.A), ds('B p95', LANE_COLOR.B), ds('A p50', LANE_COLOR.A, { borderDash: [4, 4], borderWidth: 1.2 }), ds('B p50', LANE_COLOR.B, { borderDash: [4, 4], borderWidth: 1.2 })] },
    options: opts({ scales: { x: { ticks: { maxTicksLimit: 8, maxRotation: 0 } }, y: { type: 'logarithmic', min: 1, ticks: { callback: (v) => ([1, 10, 100, 1000, 10000, 30000].includes(v) ? fmtMs(v) : '') } } } }),
  }),
  inf: new Chart($('cInf'), { type: 'line', data: { labels: [], datasets: [ds('A', LANE_COLOR.A, { fill: true }), ds('B', LANE_COLOR.B, { fill: true })] }, options: opts() }),
  conc: new Chart($('cConc'), {
    type: 'line',
    data: { labels: [], datasets: [ds('A working', LANE_COLOR.A), ds('B working', LANE_COLOR.B), ds('A DB conns active', LANE_COLOR.A, { borderDash: [4, 4], borderWidth: 1.2 }), ds('B DB conns active', LANE_COLOR.B, { borderDash: [4, 4], borderWidth: 1.2 })] },
    options: opts(),
  }),
};

// "How many requests is this server working on right now"
function concurrencyOf(target, st) {
  if (!st) return null;
  if (target === 'laravel') return st.internals.laravel && st.internals.laravel.ok ? st.internals.laravel.busy : null;
  const f = st.internals.fastapi[target];
  return f && f.ok ? f.peak : null;
}
const dbActive = (target, st) => (st && st.internals.db[target] ? st.internals.db[target].active : 0);

function pushPoint(p, st) {
  const lanes = st.settings.lanes;
  p.conc = { A: concurrencyOf(lanes.A.target, st), B: concurrencyOf(lanes.B.target, st) };
  p.db = { A: dbActive(lanes.A.target, st), B: dbActive(lanes.B.target, st) };
  p.on = { A: lanes.A.enabled, B: lanes.B.enabled };
  p.rate = st.settings.running ? st.settings.rate : 0;
  points.push(p);
  if (points.length > MAX_POINTS) points.shift();
  const labels = points.map((x) => clock(x.t));
  const v = (lane, f) => points.map((x) => (x.on[lane] ? f(x) : null));

  charts.thr.data.labels = labels;
  charts.thr.data.datasets[0].data = v('A', (x) => x.A.ok);
  charts.thr.data.datasets[1].data = v('B', (x) => x.B.ok);
  charts.thr.data.datasets[2].data = points.map((x) => x.rate);
  charts.lat.data.labels = labels;
  charts.lat.data.datasets[0].data = v('A', (x) => x.A.p95);
  charts.lat.data.datasets[1].data = v('B', (x) => x.B.p95);
  charts.lat.data.datasets[2].data = v('A', (x) => x.A.p50);
  charts.lat.data.datasets[3].data = v('B', (x) => x.B.p50);
  charts.inf.data.labels = labels;
  charts.inf.data.datasets[0].data = v('A', (x) => x.A.inflight);
  charts.inf.data.datasets[1].data = v('B', (x) => x.B.inflight);
  charts.conc.data.labels = labels;
  charts.conc.data.datasets[0].data = v('A', (x) => x.conc.A);
  charts.conc.data.datasets[1].data = v('B', (x) => x.conc.B);
  charts.conc.data.datasets[2].data = v('A', (x) => x.db.A);
  charts.conc.data.datasets[3].data = v('B', (x) => x.db.B);
  for (const k of ['thr', 'lat', 'inf']) {
    charts[k].data.datasets[0].label = (k === 'lat' ? 'A p95 · ' : 'A · ') + st.targets[lanes.A.target];
    charts[k].data.datasets[1].label = (k === 'lat' ? 'B p95 · ' : 'B · ') + st.targets[lanes.B.target];
  }
  Object.values(charts).forEach((c) => c.update());
}

// ─────────────────────────── Rendering ───────────────────────────
function syncInput(id, value) { const el = $(id); if (document.activeElement !== el) el.value = value; }

function render() {
  if (!state) return;
  const s = state.settings;
  const t = $('genToggle');
  t.textContent = s.running ? '■ Stop load' : '▶ Start load';
  t.className = 'btn btn-block ' + (s.running ? 'btn-stop' : 'btn-start');
  syncInput('rate', Math.min(s.rate, 300));
  syncInput('rateNum', s.rate);
  for (const k of ['dbMs', 'apiMs', 'apiFail', 'cpuMs']) syncInput(k, s[k]);
  document.querySelectorAll('#endpointSeg button').forEach((b) => b.classList.toggle('on', b.dataset.ep === s.endpoint));
  document.querySelectorAll('[data-for]').forEach((f) => f.classList.toggle('dim', f.dataset.for !== s.endpoint));
  for (const k of ['A', 'B']) {
    const sel = $('lane' + k);
    if (!sel.options.length) sel.innerHTML = Object.entries(state.targets).map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
    if (document.activeElement !== sel) sel.value = s.lanes[k].target;
    $('lane' + k + 'On').checked = s.lanes[k].enabled;
  }
  $('busy').hidden = !state.busy;
  $('busy').textContent = state.busy ? state.busy + '…' : '';
  $('persistent').checked = state.laravelPersistent;

  // knobs: show the current value of each one (unless the user is typing in it)
  document.querySelectorAll('[data-k]').forEach((input) => {
    if (document.activeElement === input || input.classList.contains('saving')) return;
    const v = knobValue(input.dataset.k);
    input.value = v === null || v === undefined ? '' : v;
  });

  renderLane('A');
  renderLane('B');
  renderServers();
  renderErrors();
  renderEvents();
}

function renderLane(k) {
  const s = state.settings;
  const lane = s.lanes[k];
  const sum = state.summary[k];
  const p = last ? last[k] : null;
  const el = $('laneCard' + k);
  el.classList.toggle('off', !lane.enabled);
  const tone = (cond) => (cond ? ' bad' : '');
  el.innerHTML = `
    <div class="lane-head"><h2>Lane ${k}</h2><span class="tname" style="color:${LANE_COLOR[k]}">${esc(state.targets[lane.target])}${lane.enabled ? '' : ' (off)'}</span></div>
    <div class="lane-kpis">
      <div class="lk${tone(p && s.running && lane.enabled && p.ok < s.rate * 0.9)}"><span>Success/s</span><b>${p ? p.ok : '–'}</b></div>
      <div class="lk"><span>p50</span><b>${p ? fmtMs(p.p50) : '–'}</b></div>
      <div class="lk${tone(p && p.p95 > 1000)}"><span>p95</span><b>${p ? fmtMs(p.p95) : '–'}</b></div>
      <div class="lk"><span>p99</span><b>${p ? fmtMs(p.p99) : '–'}</b></div>
      <div class="lk${tone(p && p.inflight > Math.max(20, s.rate))}"><span>Waiting</span><b>${p ? p.inflight : '–'}</b></div>
    </div>
    <div class="lane-sum">
      <span>Run: <b>${sum.total.toLocaleString()}</b> req in <b>${sum.seconds}s</b></span>
      <span>Availability <b>${sum.availability === null ? '–' : sum.availability.toFixed(sum.availability === 100 ? 0 : 2) + '%'}</b></span>
      <span>p95 <b>${fmtMs(sum.p95)}</b></span>
      <span>Failed <b style="color:${sum.fail ? 'var(--bad)' : 'inherit'}">${sum.fail}</b></span>
    </div>`;
}

function meter(used, total) {
  if (!total) return '';
  const r = Math.min(1, used / total);
  const color = r < 0.7 ? 'var(--ok)' : r < 1 ? 'var(--warn)' : 'var(--bad)';
  return `<div class="meter"><i style="width:${r * 100}%;background:${color}"></i></div>`;
}
function resRows(svc) {
  const r = state.resources[svc];
  const db = state.internals.db[svc];
  const lim = state.cpuLimits && state.cpuLimits[svc];
  return `<div class="row"><span>CPU${lim ? ` (limit ${lim})` : ''}</span><b>${r && r.cpu !== null ? r.cpu.toFixed(0) + '%' : '–'}</b></div>
    <div class="row"><span>Memory</span><b>${r ? r.memMB.toFixed(0) + ' MB' : '–'}</b></div>
    ${svc === 'postgres' || svc === 'extapi' ? '' : `<div class="row"><span>DB conns (active/idle)</span><b>${db ? db.active + ' / ' + db.idle : '0 / 0'}</b></div>`}`;
}
function laneClass(svc) {
  const l = state.settings.lanes;
  if (l.A.enabled && l.A.target === svc) return ' inlane';
  if (l.B.enabled && l.B.target === svc) return ' inlaneB';
  return '';
}

function renderServers() {
  const L = state.internals.laravel;
  const F = state.internals.fastapi;
  const cards = [];

  cards.push(`<div class="srv${laneClass('laravel')}">
    <h4>Laravel <span class="pillx ${L && L.ok ? 'ok' : 'bad'}">${L && L.ok ? 'PHP-FPM' : 'down'}</span></h4>
    <div class="row"><span>Busy workers</span><b>${L && L.ok ? `${L.busy} / ${L.total}` : '–'}</b></div>
    ${L && L.ok ? meter(L.busy, L.total) : ''}
    <div class="row"><span>Queue (waiting)</span><b style="color:${L && L.queue ? 'var(--bad)' : 'inherit'}">${L && L.ok ? L.queue : '–'}</b></div>
    ${resRows('laravel')}
  </div>`);

  const names = { 'fastapi-async': 'FastAPI async', 'fastapi-sync': 'FastAPI sync', 'fastapi-blocking': 'FastAPI blocking' };
  for (const key of ['fastapi-async', 'fastapi-sync', 'fastapi-blocking']) {
    const f = F[key] || {};
    const running = state.containers[key] === 'running';
    const down = !running || f.ok === false;
    const blocked = f.blocked || 0;
    const lagBad = f.lag_ms > 100;
    const status = down ? 'down' : blocked ? `${blocked}/${f.workers} LOOP BLOCKED` : 'responsive';
    cards.push(`<div class="srv${blocked || down ? ' frozen' : ''}${laneClass(key)}">
      <h4>${names[key]} <span class="pillx ${down || blocked ? 'bad' : 'ok'}">${status}</span></h4>
      <div class="row"><span>Workers (processes)</span><b>${f.workers ?? '–'}</b></div>
      <div class="row"><span>Working on (peak/s)</span><b>${f.peak ?? '–'}</b></div>
      <div class="row" title="How late the event loop wakes up. High = something is blocking it."><span>Event loop lag</span><b style="color:${lagBad ? 'var(--bad)' : 'inherit'}">${f.lag_ms !== undefined ? fmtMs(f.lag_ms) : '–'}</b></div>
      <div class="row" title="pool per worker × workers"><span>DB pool in use</span><b>${f.pool_total ? `${f.pool_in_use} / ${f.pool_total}` : '–'}</b></div>
      ${f.pool_total ? meter(f.pool_in_use, f.pool_total) : ''}
      ${key === 'fastapi-sync' ? `<div class="row"><span>Threads busy</span><b>${f.threads ? `${f.threads_busy} / ${f.threads * (f.workers || 1)}` : '–'}</b></div>${f.threads ? meter(f.threads_busy, f.threads * (f.workers || 1)) : ''}` : ''}
      ${resRows(key)}
    </div>`);
  }

  const db = state.internals.db;
  const totals = Object.values(db).reduce((a, x) => ({ active: a.active + x.active, idle: a.idle + x.idle }), { active: 0, idle: 0 });
  cards.push(`<div class="srv">
    <h4>Postgres <span class="pillx">max 300</span></h4>
    <div class="row"><span>Connections active</span><b>${totals.active}</b></div>
    <div class="row"><span>Connections idle</span><b>${totals.idle}</b></div>
    ${meter(totals.active + totals.idle, 300)}
    ${resRows('postgres')}
  </div>`);

  const X = state.internals.extapi;
  cards.push(`<div class="srv">
    <h4>External API <span class="pillx">fake</span></h4>
    <div class="row"><span>Calls in flight (peak/s)</span><b>${X ? X.peak : '–'}</b></div>
    <div class="row"><span>Delay / errors</span><b>${state.settings.apiMs}ms / ${state.settings.apiFail}%</b></div>
    ${resRows('extapi')}
  </div>`);

  $('servers').innerHTML = cards.join('');
}

function renderErrors() {
  const parts = [];
  for (const k of ['A', 'B']) {
    for (const [e, n] of Object.entries(state.summary[k].errors).sort((a, b) => b[1] - a[1])) {
      parts.push(`<div class="err"><span><b style="color:${LANE_COLOR[k]}">${k}</b> ${esc(e)}</span><b>${n}</b></div>`);
    }
  }
  $('errors').innerHTML = parts.join('') || '<span class="muted">No errors yet</span>';
}

let lastEvSig = '';
function renderEvents() {
  const evs = state.events;
  const sig = evs.length ? evs[evs.length - 1].ts + ':' + evs.length : '';
  if (sig === lastEvSig) return;
  lastEvSig = sig;
  const color = { load: '#8b97b0', knob: '#b28cff' };
  $('events').innerHTML = evs.map((e) => `<div class="ev"><time>${clock(e.ts)}</time><span class="k" style="color:${color[e.kind] || '#8b97b0'}">${e.kind}</span><span>${esc(e.text)}</span></div>`).join('');
}

// ─────────────────────────── Scenarios UI ───────────────────────────
let current = null;
$('scenarioList').innerHTML = SCENARIOS.map((s) => `<button class="btn sc-btn" data-sc="${s.id}"><span class="num">${s.id}</span>${s.title}</button>`).join('');
$('scenarioList').onclick = (e) => { const b = e.target.closest('[data-sc]'); if (b) selectScenario(+b.dataset.sc); };

function selectScenario(id) {
  current = SCENARIOS.find((s) => s.id === id);
  document.querySelectorAll('.sc-btn').forEach((b) => b.classList.toggle('active', +b.dataset.sc === id));
  const u = current.setup;
  const label = (t) => (state ? state.targets[t] : t);
  const chips = [`${u.rate} req/s`, `/${u.endpoint}`];
  if (u.endpoint === 'db') chips.push(`DB ${u.dbMs}ms`);
  if (u.endpoint === 'api') chips.push(`API ${u.apiMs}ms`, `errors ${u.apiFail || 0}%`);
  if (u.endpoint === 'cpu') chips.push(`CPU ${u.cpuMs}ms`);
  chips.push(`A: ${label(u.A)}`, u.Boff ? 'B: off' : `B: ${label(u.B)}`);
  if (u.laravelWorkers) chips.push(`PHP workers ${u.laravelWorkers}`);
  if (u.persistent === false) chips.push('PHP persistent conn OFF');
  for (const [t, n] of Object.entries(u.pools || {})) chips.push(`${t.replace('fastapi-', '')} pool ${n}`);
  for (const [t, n] of Object.entries(u.threads || {})) chips.push(`${t.replace('fastapi-', '')} threads ${n}`);
  for (const [t, n] of Object.entries(u.workers || {})) chips.push(`${t.replace('fastapi-', '')} workers ${n}`);
  for (const [t, n] of Object.entries(u.cpus || {})) chips.push(`${t.replace('fastapi-', '')} CPUs ${n}`);
  $('scenarioBox').hidden = false;
  $('scTitle').textContent = `${current.id}. ${current.title}`;
  $('scSetup').innerHTML = chips.map((c) => `<span>${esc(c)}</span>`).join('');
  $('scText').innerHTML = current.text;
  isolateLtr($('scText'));
}

$('scApply').onclick = async () => {
  if (!current) return;
  const u = current.setup;
  const btn = $('scApply');
  btn.disabled = true;
  btn.textContent = 'Setting up…';
  try {
    await api('/api/settings', { running: false });
    btn.textContent = 'Flushing old queues…';
    await api('/api/flush');
    btn.textContent = 'Setting up…';
    // Every knob goes to the scenario's value, or back to its default, so nothing leaks from the last run.
    const want = {
      'laravel:workers': u.laravelWorkers ?? 4,
      'laravel:cpus': (u.cpus || {}).laravel ?? 1,
    };
    for (const t of FASTAPI) {
      want[`${t}:workers`] = (u.workers || {})[t] ?? 1;
      want[`${t}:pool`] = (u.pools || {})[t] ?? 10;
      want[`${t}:cpus`] = (u.cpus || {})[t] ?? 1;
    }
    want['fastapi-sync:threads'] = (u.threads || {})['fastapi-sync'] ?? 40;
    for (const [k, v] of Object.entries(want)) {
      if (Number(knobValue(k)) !== Number(v)) await setKnob(k, v);
    }
    const wantPersistent = u.persistent !== false;
    if (state.laravelPersistent !== wantPersistent) await api('/api/laravel-persistent', { on: wantPersistent });
    await api('/api/settings', {
      endpoint: u.endpoint, rate: u.rate, dbMs: u.dbMs ?? state.settings.dbMs, apiMs: u.apiMs ?? state.settings.apiMs,
      apiFail: u.apiFail ?? 0, cpuMs: u.cpuMs ?? state.settings.cpuMs,
      lanes: { A: { target: u.A, enabled: true }, B: { target: u.B, enabled: !u.Boff } },
    });
    await new Promise((r) => setTimeout(r, 2500)); // let old requests drain and PHP-FPM reload
    await api('/api/reset');
    await api('/api/settings', { running: true });
  } finally {
    btn.disabled = false;
    btn.textContent = 'Set up & start load';
  }
};

// ─────────────────────────── Wiring ───────────────────────────
$('genToggle').onclick = () => api('/api/settings', { running: !state.settings.running });
$('rate').oninput = () => ($('rateNum').value = $('rate').value);
$('rate').onchange = () => api('/api/settings', { rate: +$('rate').value }).then(() => $('rate').blur());
for (const id of ['rateNum', 'dbMs', 'apiMs', 'apiFail', 'cpuMs']) {
  const el = $(id);
  el.onchange = () => api('/api/settings', { [id === 'rateNum' ? 'rate' : id]: +el.value });
  el.onkeydown = (e) => { if (e.key === 'Enter') el.blur(); };
}
$('endpointSeg').onclick = (e) => { const b = e.target.closest('[data-ep]'); if (b) api('/api/settings', { endpoint: b.dataset.ep }); };
for (const k of ['A', 'B']) {
  $('lane' + k).onchange = (e) => api('/api/settings', { lanes: { [k]: { target: e.target.value } } }).then(() => e.target.blur());
  $('lane' + k + 'On').onchange = (e) => api('/api/settings', { lanes: { [k]: { enabled: e.target.checked } } });
}
$('reset').onclick = () => api('/api/reset');
$('persistent').onchange = (e) => api('/api/laravel-persistent', { on: e.target.checked });
$('flush').onclick = async () => {
  const b = $('flush');
  b.disabled = true;
  try { await api('/api/settings', { running: false }); await api('/api/flush'); } finally { b.disabled = false; }
};
document.querySelectorAll('[data-k]').forEach((input) => {
  input.onkeydown = (e) => { if (e.key === 'Enter') input.blur(); };
  input.onchange = async () => {
    if (input.value === '') return;
    input.classList.add('saving');
    try { await setKnob(input.dataset.k, +input.value); } finally { input.classList.remove('saving'); }
  };
});

function connect() {
  const es = new EventSource('/events');
  es.onopen = () => { $('conn').textContent = '● live'; $('conn').className = 'pill live'; };
  es.onerror = () => { $('conn').textContent = '● disconnected'; $('conn').className = 'pill down'; };
  es.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    state = msg.state;
    if (msg.type === 'tick') { last = msg.point; pushPoint(msg.point, state); }
    render();
  };
}
connect();
