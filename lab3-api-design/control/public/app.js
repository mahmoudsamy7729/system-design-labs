// ─────────────────────────── Guides (Arabic) ───────────────────────────
const GUIDES = {
  proto: `<p>نفس الـ products من نفس الـ DB، مرة بـ <b>REST + JSON</b> (lane A) ومرة بـ <b>gRPC + Protobuf</b> (lane B).</p>
    <ol><li>اختار <b>List N products</b> و N = 100، واضغط Start. قارن الـ <b>Payload</b>: الـ JSON بيكرر أسماء الـ fields في كل item (<code>"description":</code>...) والتاريخ نص طويل، و Protobuf بيبعت أرقام الـ fields وبيانات binary. هتلاقي Protobuf حوالي <b>نص الحجم</b>.</li>
    <li>ليه مش أصغر من كده؟ لأن أغلب الداتا هنا <b>نصوص</b> (الاسم والوصف)، والنص بياخد نفس المساحة في الاتنين. Protobuf بيوفر أكتر لما الداتا أغلبها أرقام.</li>
    <li>بص على جدول <b>الشبكة</b>: على link سرعته 10 Mbps، الحجم ده بيحدد أقصى عدد requests ممكن تعدّي.</li>
    <li>شغّل <b>gzip</b> (للاتنين): الـ JSON هيصغر جداً لأنه متكرر، وهيقرّب من Protobuf. بس الـ CPU هيزيد، لأن الضغط ليه تمن.</li>
    <li>قارن الـ <b>latency</b> والـ <b>CPU</b>: في Python، gRPC <b>مش أسرع</b> من FastAPI. الفرق الحقيقي في الحجم والـ contract، مش في السرعة.</li></ol>
    <p>الخلاصة: gRPC بيكسب في <b>حجم البيانات</b>، وفي الـ <b>contract</b> الصارم (ملف الـ .proto)، والـ code generation، والـ streaming، والـ HTTP/2. و REST بيكسب في إنه <b>بسيط</b>، وشغال في أي browser، وسهل تعمله debug بـ curl. عشان كده الشائع: gRPC بين الـ services من جوه، و REST للـ public APIs.</p>`,
  paging: `<p>جدول فيه <b>مليون product</b>، مترتب من الأحدث للأقدم.</p>
    <ol><li><b>Offset:</b> <code>ORDER BY id DESC OFFSET 500000 LIMIT 20</code>. الـ DB لازم تعدّي على 500,000 row وترميهم عشان تجيب الـ 20.</li>
    <li><b>Cursor:</b> <code>WHERE id &lt; 500001 ORDER BY id DESC LIMIT 20</code>. الـ DB بتروح على طول للمكان الصح بالـ index.</li>
    <li>اضغط Start وحرّك الـ <b>Page depth</b> من 0 لـ 999,000. الـ offset هيبطأ كل ما تعمق، والـ cursor ثابت.</li>
    <li><b>Experiment A</b> بيقيس الاتنين عند depths مختلفة ويرسمهم.</li>
    <li><b>Experiment B:</b> مستخدم بيقلّب الصفحات، وفي نفس الوقت ناس تانية بتضيف products. مع الـ offset هيشوف <b>items متكررة</b>، لأن اللي اتضاف فوق زقّ كل حاجة لتحت. خلّي الـ Deletes أكبر من صفر، وهتلاقي الـ offset <b>بيفوّت items</b> كمان. الـ cursor مش بيحصل معاه الكلام ده.</li></ol>
    <p>عيب الـ cursor الوحيد: مش هتقدر تروح لـ "صفحة 5000" مباشرة. وده سبب إن تويتر وإنستجرام بيستخدموا infinite scroll.</p>`,
  orders: `<p><b>Experiment C (Race condition):</b> 100 مشتري في نفس اللحظة، والمخزن فيه 10 بس.</p>
    <ol><li><b>naive:</b> بيقرا الـ stock وبعدين يكتب. كل المشترين بيقروا "10" في نفس الوقت، فهتلاقي <b>orders أكتر من المخزن</b> (oversold)، والـ stock النهائي غلط.</li>
    <li><b>atomic:</b> <code>UPDATE … SET stock = stock - 1 WHERE stock &gt;= 1</code>. الـ check والكتابة في statement واحدة، فبتطلع <b>10 orders بالظبط</b>.</li>
    <li><b>FOR UPDATE:</b> بيقفل الـ row، والباقي يستنى دوره. صح، بس الـ latency بيطول لأن الطلبات بتتنفذ ورا بعض.</li>
    <li><b>optimistic:</b> مفيش قفل. لو حد غيّر الـ row قبلك (الـ version اتغير) بتعيد المحاولة. صح، وهتشوف عدد الـ <b>retries</b>.</li></ol>
    <p><b>Experiment D (Idempotency):</b> الـ client بيستنى 200ms بس، والـ server بياخد 300ms (payment بطيء) بعد ما يسجّل الـ order.</p>
    <ol><li><b>من غير key:</b> الـ client بيعمل timeout ويعيد المحاولة، وكل محاولة بتعمل order جديد. يعني العميل اتحاسب أكتر من مرة، والـ client كمان فاكر إن الطلب فشل.</li>
    <li><b>بالـ Idempotency-Key:</b> كل عملية شراء ليها key ثابت في كل المحاولات. الـ server بيعمل الـ order مرة واحدة بس، والمحاولات التانية بترجع نفس الرد (replay).</li></ol>
    <p>ده اللي بتعمله Stripe و PayPal: الـ retries بتبقى آمنة بس لو الـ API <b>idempotent</b>.</p>`,
};

// ─────────────────────────── Helpers ───────────────────────────
const $ = (id) => document.getElementById(id);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const fmtMs = (v) => (v === null || v === undefined ? '–' : v >= 1000 ? (v / 1000).toFixed(2) + 's' : v.toFixed(v < 10 ? 1 : 0) + 'ms');
const fmtBytes = (b) => (b === null || b === undefined || isNaN(b) ? '–' : b >= 1048576 ? (b / 1048576).toFixed(2) + ' MB' : b >= 1024 ? (b / 1024).toFixed(1) + ' KB' : Math.round(b) + ' B');
const num = (n) => (n === null || n === undefined ? '–' : Number(n).toLocaleString());
const clock = (t) => new Date(t).toLocaleTimeString('en-GB', { hour12: false });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const COLOR = { A: '#6ea8ff', B: '#f5b84b' };
const LANE_NAMES = { proto: { A: 'REST + JSON', B: 'gRPC + Protobuf' }, paging: { A: 'OFFSET pagination', B: 'CURSOR pagination' } };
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
function isolateLtr(root) {
  const re = /[A-Za-z0-9][A-Za-z0-9 .,:%=<>()\/_+\-'"~×÷#…*]*[A-Za-z0-9%)]|[A-Za-z0-9]/g;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('code')) nodes.push(walker.currentNode);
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
$$('[data-guide]').forEach((el) => { el.innerHTML = GUIDES[el.dataset.guide]; isolateLtr(el); el.querySelectorAll('code').forEach((c) => (c.dir = 'ltr')); });

// ─────────────────────────── Charts ───────────────────────────
Chart.defaults.color = '#8b97b0';
Chart.defaults.borderColor = '#1f2940';
Chart.defaults.font.family = 'Inter, system-ui, sans-serif';
Chart.defaults.animation = false;
const ds = (label, color, extra = {}) => ({ label, data: [], borderColor: color, backgroundColor: color + '30', borderWidth: 2, pointRadius: 0, tension: 0.25, spanGaps: true, ...extra });
const opts = (extra = {}) => ({
  responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
  plugins: { legend: { labels: { boxWidth: 10, boxHeight: 10 } } },
  scales: { x: { ticks: { maxTicksLimit: 8, maxRotation: 0 } }, y: { beginAtZero: true } }, ...extra,
});
const logY = (min = 0.5) => ({ x: { ticks: { maxTicksLimit: 8, maxRotation: 0 } }, y: { type: 'logarithmic', min, ticks: { callback: (v) => ([1, 10, 100, 1000, 10000].includes(v) ? fmtMs(v) : '') } } });
const latDatasets = () => [ds('A p95', COLOR.A), ds('B p95', COLOR.B), ds('A p50', COLOR.A, { borderDash: [4, 4], borderWidth: 1.2 }), ds('B p50', COLOR.B, { borderDash: [4, 4], borderWidth: 1.2 })];

const charts = {
  thrP: new Chart($('cThrP'), { type: 'line', data: { labels: [], datasets: [ds('A', COLOR.A), ds('B', COLOR.B)] }, options: opts() }),
  latP: new Chart($('cLatP'), { type: 'line', data: { labels: [], datasets: latDatasets() }, options: opts({ scales: logY() }) }),
  bytes: new Chart($('cBytes'), { type: 'line', data: { labels: [], datasets: [ds('A', COLOR.A), ds('B', COLOR.B)] }, options: opts({ scales: { x: { ticks: { maxTicksLimit: 8, maxRotation: 0 } }, y: { beginAtZero: true, ticks: { callback: (v) => fmtBytes(v) } } } }) }),
  bw: new Chart($('cBw'), { type: 'line', data: { labels: [], datasets: [ds('A', COLOR.A, { fill: true }), ds('B', COLOR.B, { fill: true })] }, options: opts() }),
  latG: new Chart($('cLatG'), { type: 'line', data: { labels: [], datasets: latDatasets() }, options: opts({ scales: logY() }) }),
  thrG: new Chart($('cThrG'), { type: 'line', data: { labels: [], datasets: [ds('A', COLOR.A), ds('B', COLOR.B)] }, options: opts() }),
  sweep: new Chart($('cSweep'), {
    type: 'line',
    data: { labels: [], datasets: [ds('OFFSET', COLOR.A, { pointRadius: 3 }), ds('CURSOR', COLOR.B, { pointRadius: 3 })] },
    options: opts({ scales: { x: { title: { display: true, text: 'page depth (rows skipped)' } }, y: { beginAtZero: true, title: { display: true, text: 'ms per page' } } } }),
  }),
};

const points = { proto: [], paging: [] };
function pushPoint(p) {
  const tab = state.settings.tab;
  if (!points[tab]) return;
  const arr = points[tab];
  arr.push(p);
  if (arr.length > 120) arr.shift();
  const labels = arr.map((x) => clock(x.t));
  const set = (chart, fns) => { chart.data.labels = labels; fns.forEach((f, i) => (chart.data.datasets[i].data = arr.map(f))); chart.update(); };
  const names = LANE_NAMES[tab];
  if (tab === 'proto') {
    set(charts.thrP, [(x) => x.A.ok, (x) => x.B.ok]);
    set(charts.latP, [(x) => x.A.p95, (x) => x.B.p95, (x) => x.A.p50, (x) => x.B.p50]);
    set(charts.bytes, [(x) => x.A.avgBytes, (x) => x.B.avgBytes]);
    set(charts.bw, [(x) => x.A.bytes / 1048576, (x) => x.B.bytes / 1048576]);
    for (const c of [charts.thrP, charts.bytes, charts.bw]) { c.data.datasets[0].label = 'A · ' + names.A; c.data.datasets[1].label = 'B · ' + names.B; }
  } else {
    set(charts.latG, [(x) => x.A.p95, (x) => x.B.p95, (x) => x.A.p50, (x) => x.B.p50]);
    set(charts.thrG, [(x) => x.A.ok, (x) => x.B.ok]);
    charts.thrG.data.datasets[0].label = 'A · ' + names.A;
    charts.thrG.data.datasets[1].label = 'B · ' + names.B;
  }
}

// ─────────────────────────── Rendering ───────────────────────────
function syncInput(el, value) { if (el && document.activeElement !== el) el.value = value; }

function render() {
  if (!state) return;
  const s = state.settings;
  $$('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === s.tab));
  $$('.view').forEach((v) => (v.hidden = v.id !== `view-${s.tab}`));
  $$('[data-toggle-load]').forEach((b) => { b.textContent = s.running ? '■ Stop load' : '▶ Start load'; b.className = 'btn btn-block ' + (s.running ? 'btn-stop' : 'btn-start'); b.disabled = !!state.busy; });
  $$('[data-rate-slider]').forEach((el) => syncInput(el, Math.min(500, s.rate)));
  $$('[data-rate-num]').forEach((el) => syncInput(el, s.rate));
  $$('#opSeg button').forEach((b) => b.classList.toggle('on', b.dataset.op === s.proto.op));
  $('sizeField').classList.toggle('dim', s.proto.op !== 'list');
  syncInput($('protoSize'), s.proto.size);
  $('gzip').checked = s.proto.gzip;
  syncInput($('depthSlider'), Math.min(999000, s.paging.depth));
  syncInput($('depthNum'), s.paging.depth);
  syncInput($('pageSize'), s.paging.size);
  $('busy').hidden = !state.busy;
  $('busy').textContent = state.busy ? state.busy + '…' : '';
  $$('.exp-actions button').forEach((b) => (b.disabled = !!state.busy));

  if (s.tab === 'proto') { renderLane('proto', 'A'); renderLane('proto', 'B'); renderLinkTable(); renderServers(); }
  if (s.tab === 'paging') { renderLane('paging', 'A'); renderLane('paging', 'B'); renderSweep(); renderConsistency(); }
  if (s.tab === 'orders') { renderRace(); renderIdem(); }
  renderEvents();
}

function renderLane(tab, k) {
  const p = last && state.settings.tab === tab ? last[k] : null;
  const sum = state.summary[k];
  const el = $(`${tab}Lane${k}`);
  let extra = '';
  if (tab === 'proto') extra = `<div class="lk"><span>Payload</span><b>${fmtBytes(p ? p.avgBytes : sum.avgBytes)}</b></div>`;
  else {
    const g = state.settings.paging;
    extra = `<div class="lk"><span>Depth</span><b>${num(g.depth)}</b></div>`;
  }
  el.innerHTML = `
    <div class="lane-head"><h2>Lane ${k}</h2><span class="tname" style="color:${COLOR[k]}">${LANE_NAMES[tab][k]}</span></div>
    <div class="lane-kpis">
      <div class="lk${p && state.settings.running && p.ok < state.settings.rate * 0.9 ? ' bad' : ''}"><span>Success/s</span><b>${p ? p.ok : '–'}</b></div>
      <div class="lk"><span>p50</span><b>${p ? fmtMs(p.p50) : '–'}</b></div>
      <div class="lk"><span>p95</span><b>${p ? fmtMs(p.p95) : '–'}</b></div>
      <div class="lk"><span>Waiting</span><b>${p ? p.inflight : '–'}</b></div>
      ${extra}
    </div>
    <div class="lane-sum">
      <span>Run: <b>${num(sum.total)}</b> req in <b>${sum.seconds}s</b></span>
      <span>p95 <b>${fmtMs(sum.p95)}</b></span>
      <span>Failed <b style="color:${sum.fail ? 'var(--bad)' : 'inherit'}">${sum.fail}</b></span>
      ${Object.entries(sum.errors).map(([e, n]) => `<span style="color:var(--bad)">${esc(e)} × ${n}</span>`).join('')}
    </div>`;
}

function renderLinkTable() {
  const a = state.summary.A.avgBytes;
  const b = state.summary.B.avgBytes;
  const links = [['1 Mbps (slow mobile)', 1e6], ['10 Mbps', 10e6], ['100 Mbps', 100e6], ['1 Gbps (data center)', 1e9]];
  const max = (bytes, bps) => (bytes ? Math.floor(bps / 8 / bytes).toLocaleString() : '–');
  const month = (bytes) => (bytes ? ((bytes * 1000 * 86400 * 30) / 1e12).toFixed(2) + ' TB' : '–');
  $('linkTable').innerHTML = `
    <tr><th>Network link</th><th style="color:${COLOR.A}">REST + JSON: max req/s</th><th style="color:${COLOR.B}">gRPC + Protobuf: max req/s</th></tr>
    ${links.map(([n, bps]) => `<tr><td>${n}</td><td>${max(a, bps)}</td><td>${max(b, bps)}</td></tr>`).join('')}
    <tr><td>Data per month at 1,000 req/s</td><td>${month(a)}</td><td>${month(b)}</td></tr>
    <tr><td>Size per response (this run)</td><td>${fmtBytes(a)}</td><td>${fmtBytes(b)}${a && b ? ` · <b class="good">${(a / b).toFixed(1)}× smaller</b>` : ''}</td></tr>`;
}

function renderServers() {
  const card = (svc, title) => {
    const r = state.resources[svc];
    return `<div class="srv"><h4>${title}</h4>
      <div class="row"><span>CPU (limit 1)</span><b>${r && r.cpu !== null ? r.cpu.toFixed(0) + '%' : '–'}</b></div>
      ${r && r.cpu !== null ? `<div class="meter"><i style="width:${Math.min(100, r.cpu)}%;background:${r.cpu < 70 ? 'var(--ok)' : r.cpu < 95 ? 'var(--warn)' : 'var(--bad)'}"></i></div>` : ''}
      <div class="row"><span>Memory</span><b>${r ? r.memMB.toFixed(0) + ' MB' : '–'}</b></div></div>`;
  };
  $('protoServers').innerHTML = card('rest-api', 'REST API (FastAPI)') + card('grpc-api', 'gRPC API (grpcio)') + card('postgres', 'Postgres');
}

function renderSweep() {
  const sw = state.results.sweep;
  if (!sw) { $('sweepTable').innerHTML = '<tr><td class="muted">Not run yet</td></tr>'; return; }
  const key = sw.ts;
  if (charts.sweep.$ts !== key) {
    charts.sweep.$ts = key;
    charts.sweep.data.labels = sw.rows.map((r) => num(r.depth));
    charts.sweep.data.datasets[0].data = sw.rows.map((r) => r.offset);
    charts.sweep.data.datasets[1].data = sw.rows.map((r) => r.cursor);
    charts.sweep.update();
  }
  $('sweepTable').innerHTML = `<tr><th>Depth</th><th style="color:${COLOR.A}">OFFSET</th><th style="color:${COLOR.B}">CURSOR</th><th>OFFSET is</th></tr>` +
    sw.rows.map((r) => `<tr><td>${num(r.depth)}</td><td>${fmtMs(r.offset)}</td><td>${fmtMs(r.cursor)}</td><td class="${r.offset / r.cursor > 3 ? 'bad' : ''}">${(r.offset / r.cursor).toFixed(1)}× slower</td></tr>`).join('');
}

function renderConsistency() {
  const rows = state.results.consistency;
  if (!rows.length) { $('consTable').innerHTML = '<tr><td class="muted">Not run yet</td></tr>'; return; }
  $('consTable').innerHTML = `<tr><th>Run</th><th>Mode</th><th>Items read</th><th>Unique</th><th>Duplicates</th><th>Missed</th></tr>` +
    rows.map((r, i) => ['offset', 'cursor'].map((m) => {
      const x = r[m];
      return `<tr><td>${i === 0 ? '<b>latest</b>' : clock(r.ts)} · ${r.pages}×${r.size}, +${r.inserts}/−${r.deletes}</td><td style="color:${m === 'offset' ? COLOR.A : COLOR.B}">${m.toUpperCase()}</td>
        <td>${x.seen}</td><td>${x.unique}</td><td class="${x.duplicates ? 'bad' : 'good'}">${x.duplicates}</td><td class="${x.missed ? 'bad' : 'good'}">${x.missed}</td></tr>`;
    }).join('')).join('');
}

const MODE_LABEL = { naive: 'naive', atomic: 'atomic UPDATE', for_update: 'FOR UPDATE', optimistic: 'optimistic' };
function renderRace() {
  const rows = state.results.race;
  if (!rows.length) { $('raceTable').innerHTML = '<tr><td class="muted">Not run yet</td></tr>'; return; }
  $('raceTable').innerHTML = `<tr><th>Mode</th><th>Buyers</th><th>Stock</th><th>Orders created</th><th>Final stock</th><th>Oversold</th><th>Sold out</th><th>Retries</th><th>p95</th><th>Total time</th><th>Correct?</th></tr>` +
    rows.map((r) => {
      const correct = r.oversold === 0 && r.stockMatches && r.orders === Math.min(r.stock, r.concurrency);
      return `<tr><td>${MODE_LABEL[r.mode]}</td><td>${r.concurrency}</td><td>${r.stock}</td><td class="${r.orders > r.stock ? 'bad' : ''}">${r.orders}</td>
        <td class="${r.stockMatches ? '' : 'bad'}">${r.finalStock}</td><td class="${r.oversold ? 'bad' : 'good'}">${r.oversold}</td><td>${r.sold_out}</td><td>${r.retries}</td>
        <td>${fmtMs(r.p95)}</td><td>${fmtMs(r.duration)}</td><td class="${correct ? 'good' : 'bad'}">${correct ? '✅ yes' : '❌ no'}</td></tr>`;
    }).join('');
}

function renderIdem() {
  const rows = state.results.idem;
  if (!rows.length) { $('idemTable').innerHTML = '<tr><td class="muted">Not run yet</td></tr>'; return; }
  $('idemTable').innerHTML = `<tr><th>Idempotency-Key</th><th>Purchases</th><th>Requests sent</th><th>Client timeouts</th><th>Replays</th><th>Client saw success</th><th>Orders created</th><th>Duplicates</th><th>Charged</th><th>Correct?</th></tr>` +
    rows.map((r) => {
      const correct = r.duplicates === 0 && r.lost === 0;
      const perOrder = r.orders ? r.amount / r.orders : 0;
      return `<tr><td>${r.useKeys ? '<b class="good">ON</b>' : '<b class="bad">OFF</b>'}</td><td>${r.purchases}</td><td>${r.requests}</td><td>${r.timeouts}</td><td>${r.replays}</td>
        <td class="${r.confirmed < r.purchases ? 'bad' : 'good'}">${r.confirmed} / ${r.purchases}</td><td class="${r.orders !== r.purchases ? 'bad' : 'good'}">${r.orders}</td>
        <td class="${r.duplicates ? 'bad' : 'good'}">${r.duplicates}</td><td>$${r.amount.toFixed(2)}${r.duplicates ? ` <span class="bad">(+$${(perOrder * r.duplicates).toFixed(2)} extra)</span>` : ''}</td>
        <td class="${correct ? 'good' : 'bad'}">${correct ? '✅ yes' : '❌ no'}</td></tr>`;
    }).join('');
}

let lastEvSig = '';
function renderEvents() {
  const evs = state.events;
  const sig = evs.length ? evs[evs.length - 1].ts + ':' + evs.length : '';
  if (sig === lastEvSig) return;
  lastEvSig = sig;
  $('events').innerHTML = evs.map((e) => `<div class="ev"><time>${clock(e.ts)}</time><span class="k" style="color:${e.kind === 'exp' ? '#b28cff' : '#8b97b0'}">${e.kind}</span><span>${esc(e.text)}</span></div>`).join('');
}

// ─────────────────────────── Wiring ───────────────────────────
$$('.tab').forEach((t) => (t.onclick = () => api('/api/settings', { tab: t.dataset.tab })));
$$('[data-toggle-load]').forEach((b) => (b.onclick = () => api('/api/settings', { running: !state.settings.running })));
$$('[data-reset]').forEach((b) => (b.onclick = () => api('/api/reset')));
$$('[data-rate-slider]').forEach((el) => {
  el.oninput = () => $$('[data-rate-num]').forEach((n) => (n.value = el.value));
  el.onchange = () => api('/api/settings', { rate: +el.value }).then(() => el.blur());
});
const onEnter = (el, fn) => { el.onchange = fn; el.onkeydown = (e) => { if (e.key === 'Enter') el.blur(); }; };
$$('[data-rate-num]').forEach((el) => onEnter(el, () => api('/api/settings', { rate: +el.value })));
$('opSeg').onclick = (e) => { const b = e.target.closest('[data-op]'); if (b) api('/api/settings', { proto: { op: b.dataset.op } }); };
onEnter($('protoSize'), () => api('/api/settings', { proto: { size: +$('protoSize').value } }));
$('gzip').onchange = (e) => api('/api/settings', { proto: { gzip: e.target.checked } });
$('depthSlider').oninput = () => ($('depthNum').value = $('depthSlider').value);
$('depthSlider').onchange = () => api('/api/settings', { paging: { depth: +$('depthSlider').value } }).then(() => $('depthSlider').blur());
onEnter($('depthNum'), () => api('/api/settings', { paging: { depth: +$('depthNum').value } }));
onEnter($('pageSize'), () => api('/api/settings', { paging: { size: +$('pageSize').value } }));

$('runSweep').onclick = () => api('/api/exp/sweep', { size: state.settings.paging.size });
$('runCons').onclick = () => api('/api/exp/consistency', { pages: +$('cPages').value, size: +$('cSize').value, inserts: +$('cIns').value, deletes: +$('cDel').value });
const raceBody = (mode) => ({ mode, concurrency: +$('rConc').value, stock: +$('rStock').value, delayMs: +$('rDelay').value });
$('runRace').onclick = () => api('/api/exp/race', raceBody($('rMode').value));
$('runRaceAll').onclick = async () => { for (const m of ['naive', 'atomic', 'for_update', 'optimistic']) await api('/api/exp/race', raceBody(m)); };
const idemBody = (useKeys) => ({ useKeys, purchases: +$('iPurch').value, timeoutMs: +$('iTimeout').value, paymentMs: +$('iPay').value, maxRetries: +$('iRetries').value });
$('runIdemOff').onclick = () => api('/api/exp/idempotency', idemBody(false));
$('runIdemOn').onclick = () => api('/api/exp/idempotency', idemBody(true));

function connect() {
  const es = new EventSource('/events');
  es.onopen = () => { $('conn').textContent = '● live'; $('conn').className = 'pill live'; };
  es.onerror = () => { $('conn').textContent = '● disconnected'; $('conn').className = 'pill down'; };
  es.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    state = msg.state;
    if (msg.type === 'tick') { last = msg.point; pushPoint(msg.point); }
    render();
  };
}
connect();
