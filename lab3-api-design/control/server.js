// Dashboard backend for Lab 3 (API design).
//  Tab "proto":  lane A = REST/JSON, lane B = gRPC/Protobuf (continuous load)
//  Tab "paging": lane A = OFFSET pagination, lane B = CURSOR pagination (continuous load)
//                + depth sweep + consistency test (one-shot experiments)
//  Tab "orders": race condition test + idempotency test (one-shot experiments)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const protobuf = require('protobufjs');

const PROJECT = process.env.PROJECT || 'lab3';
const PORT = 8092;
const REST = { host: 'rest-api', port: 8000 };
const TIMEOUT_MS = 30000;

// ───────────────────────── gRPC client ─────────────────────────
const PROTO = path.join(__dirname, 'proto', 'catalog.proto');
const pkg = grpc.loadPackageDefinition(protoLoader.loadSync(PROTO, { keepCase: true, longs: String, defaults: true })).catalog;
const grpcClient = new pkg.Catalog('grpc-api:50051', grpc.credentials.createInsecure(), {
  'grpc.max_receive_message_length': 64 * 1024 * 1024,
});
const root = protobuf.loadSync(PROTO);
const T = { Product: root.lookupType('catalog.Product'), ProductList: root.lookupType('catalog.ProductList') };
const grpcCall = (method, req, compress = false) => new Promise((resolve, reject) => {
  const md = new grpc.Metadata();
  if (compress) md.set('x-compress', '1'); // ask the server for gzip-compressed responses
  grpcClient[method](req, md, { deadline: Date.now() + TIMEOUT_MS }, (err, res) => (err ? reject(err) : resolve(res)));
});
const zlib = require('zlib');

// ───────────────────────── HTTP helpers ─────────────────────────
const restAgent = new http.Agent({ keepAlive: true, maxSockets: Infinity });
const expAgent = new http.Agent({ keepAlive: true, maxSockets: Infinity });

// Returns { status, bytes (on the wire), body (parsed JSON unless gzip) }
function rest(method, p, { body, headers = {}, timeout = TIMEOUT_MS, agent = restAgent, parse = true } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const h = { ...headers };
    if (data) { h['content-type'] = 'application/json'; h['content-length'] = Buffer.byteLength(data); }
    const req = http.request({ ...REST, method, path: p, headers: h, agent }, (res) => {
      let bytes = 0;
      const chunks = [];
      res.on('data', (c) => { bytes += c.length; if (parse) chunks.push(c); });
      res.on('end', () => {
        clearTimeout(timer);
        let parsed = null;
        if (parse && res.headers['content-encoding'] !== 'gzip') { try { parsed = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* not json */ } }
        resolve({ status: res.statusCode, bytes, body: parsed });
      });
      res.on('error', reject);
    });
    const timer = setTimeout(() => req.destroy(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' })), timeout);
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
    if (data) req.write(data);
    req.end();
  });
}
function docker(method, p, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: '/var/run/docker.sock', path: p, method }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve(null); } });
    });
    req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

const events = [];
function logEvent(kind, text) {
  events.push({ ts: Date.now(), kind, text });
  if (events.length > 200) events.shift();
  console.log(`[${kind}] ${text}`);
}

// ───────────────────────── settings + lanes ─────────────────────────
const settings = {
  tab: 'proto',
  running: false,
  rate: 50,
  proto: { op: 'list', size: 100, gzip: false },
  paging: { depth: 500000, size: 20 },
};
let maxId = 1000000;

const LANE_KINDS = { proto: { A: 'rest', B: 'grpc' }, paging: { A: 'offset', B: 'cursor' } };
const newBucket = () => ({ sent: 0, ok: 0, fail: 0, lat: [], bytes: 0 });
const newRun = () => ({ startedAt: Date.now(), total: 0, ok: 0, fail: 0, lat: [], bytes: 0, errors: {} });
const lanes = { A: { inflight: 0, cur: newBucket(), run: newRun(), sent: 0, avgBytes: 0 }, B: { inflight: 0, cur: newBucket(), run: newRun(), sent: 0, avgBytes: 0 } };
let grpcSample = 0;

async function doRequest(kind) {
  const P = settings.proto;
  const G = settings.paging;
  // Random ids stay below 990,000: the consistency test may delete some of the newest rows.
  if (kind === 'rest') {
    const p = P.op === 'get' ? `/products/${rand(1, 990000)}` : `/products?limit=${P.size}`;
    const r = await rest('GET', p, { headers: P.gzip ? { 'accept-encoding': 'gzip' } : {}, parse: false });
    return { ok: r.status === 200, status: r.status, bytes: r.bytes };
  }
  if (kind === 'grpc') {
    const res = P.op === 'get' ? await grpcCall('GetProduct', { id: rand(1, 990000) }, P.gzip) : await grpcCall('ListProducts', { limit: P.size }, P.gzip);
    // Protobuf payload size: encode the response again (sampled, it costs CPU).
    // With compression on, gRPC gzips each message, so we measure the gzipped size.
    let bytes = null;
    if (grpcSample++ % 5 === 0) {
      const type = P.op === 'get' ? T.Product : T.ProductList;
      const buf = type.encode(type.fromObject(res)).finish();
      bytes = P.gzip ? zlib.gzipSync(buf).length : buf.length;
    }
    return { ok: true, status: 200, bytes };
  }
  if (kind === 'offset') {
    const r = await rest('GET', `/pages/offset?offset=${G.depth}&limit=${G.size}`, { parse: false });
    return { ok: r.status === 200, status: r.status, bytes: r.bytes };
  }
  if (kind === 'cursor') {
    const before = Math.max(2, maxId - G.depth + 1); // the same position as the OFFSET lane
    const r = await rest('GET', `/pages/cursor?before=${before}&limit=${G.size}`, { parse: false });
    return { ok: r.status === 200, status: r.status, bytes: r.bytes };
  }
  throw new Error('unknown lane kind');
}

function fire(key) {
  const lane = lanes[key];
  const kind = LANE_KINDS[settings.tab][key];
  const start = performance.now();
  lane.inflight++;
  lane.cur.sent++;
  doRequest(kind).then((r) => {
    const ms = performance.now() - start;
    if (r.bytes !== null && r.bytes !== undefined) lane.avgBytes = lane.avgBytes ? lane.avgBytes * 0.9 + r.bytes * 0.1 : r.bytes;
    const bytes = r.bytes ?? lane.avgBytes;
    for (const b of [lane.cur, lane.run]) {
      if (r.ok) { b.ok++; b.bytes += bytes; } else { b.fail++; }
    }
    if (!r.ok) lane.run.errors[`HTTP ${r.status}`] = (lane.run.errors[`HTTP ${r.status}`] || 0) + 1;
    lane.cur.lat.push(ms);
    if (lane.run.lat.length < 300000) lane.run.lat.push(ms);
    lane.run.total++;
  }).catch((e) => {
    lane.cur.fail++; lane.run.fail++; lane.run.total++;
    const k = e.code !== undefined ? String(e.details || e.code) : e.message;
    lane.run.errors[k] = (lane.run.errors[k] || 0) + 1;
    lane.cur.lat.push(performance.now() - start);
  }).finally(() => { lane.inflight--; });
}

let schedT0 = performance.now();
function resetSchedule() { schedT0 = performance.now(); lanes.A.sent = 0; lanes.B.sent = 0; }
setInterval(() => {
  if (!settings.running || !LANE_KINDS[settings.tab]) return;
  const due = Math.floor(((performance.now() - schedT0) / 1000) * settings.rate);
  for (const k of ['A', 'B']) while (lanes[k].sent < due) { fire(k); lanes[k].sent++; }
}, 10);

function pct(arr, p) {
  if (!arr.length) return null;
  const s = Float64Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}
function summarize(run) {
  return {
    total: run.total, ok: run.ok, fail: run.fail, seconds: Math.round((Date.now() - run.startedAt) / 1000),
    p50: pct(run.lat, 50), p95: pct(run.lat, 95), avgBytes: run.ok ? run.bytes / run.ok : null, errors: run.errors,
  };
}
function resetRuns() { lanes.A.run = newRun(); lanes.B.run = newRun(); lanes.A.avgBytes = 0; lanes.B.avgBytes = 0; }

// ───────────────────────── container resources ─────────────────────────
const resources = {};
const prevCpu = {};
async function refreshResources() {
  const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${PROJECT}`] }));
  const list = (await docker('GET', `/containers/json?filters=${filters}`)) || [];
  await Promise.all(list.map(async (c) => {
    const svc = c.Labels['com.docker.compose.service'];
    if (!['rest-api', 'grpc-api', 'postgres'].includes(svc)) return;
    try {
      const s = await docker('GET', `/containers/${c.Id}/stats?stream=false&one-shot=true`);
      const mem = s.memory_stats.usage - ((s.memory_stats.stats && s.memory_stats.stats.inactive_file) || 0);
      const total = s.cpu_stats.cpu_usage.total_usage;
      const system = s.cpu_stats.system_cpu_usage;
      const p = prevCpu[svc];
      const cpu = p && system > p.system ? ((total - p.total) / (system - p.system)) * (s.cpu_stats.online_cpus || 1) * 100 : null;
      prevCpu[svc] = { total, system };
      resources[svc] = { memMB: mem / 1048576, cpu };
    } catch { /* ignore */ }
  }));
}
setInterval(() => refreshResources().catch(() => {}), 2000);

// ───────────────────────── experiments ─────────────────────────
let busy = null;
const results = { sweep: null, consistency: [], race: [], idem: [] };

async function refreshMaxId() {
  const r = await rest('GET', '/admin/max-id', { agent: expAgent });
  if (r.body && r.body.max_id) maxId = Number(r.body.max_id);
  return maxId;
}

// 1) How long does one page take at different depths?
async function depthSweep({ size = 20 }) {
  await refreshMaxId();
  const depths = [0, 10000, 100000, 250000, 500000, 750000, 990000];
  const rows = [];
  for (const depth of depths) {
    const time = async (fn) => {
      const t = [];
      for (let i = 0; i < 7; i++) { const s = performance.now(); await fn(); t.push(performance.now() - s); }
      return pct(t, 50);
    };
    const offset = await time(() => rest('GET', `/pages/offset?offset=${depth}&limit=${size}`, { agent: expAgent, parse: false }));
    const cursor = await time(() => rest('GET', `/pages/cursor?before=${Math.max(2, maxId - depth + 1)}&limit=${size}`, { agent: expAgent, parse: false }));
    rows.push({ depth, offset, cursor });
  }
  results.sweep = { size, rows, ts: Date.now() };
  logEvent('exp', `Depth sweep done (page size ${size})`);
  return results.sweep;
}

// 2) Walk pages while other users insert/delete rows: does the client see duplicates or miss items?
async function consistencyTest({ pages = 20, size = 20, inserts = 3, deletes = 0 }) {
  const out = {};
  for (const mode of ['offset', 'cursor']) {
    const seen = [];
    let cursor = null;
    for (let i = 0; i < pages; i++) {
      const p = mode === 'offset' ? `/pages/offset?offset=${i * size}&limit=${size}` : `/pages/cursor?limit=${size}${cursor ? `&before=${cursor}` : ''}`;
      const r = await rest('GET', p, { agent: expAgent });
      const items = r.body.items;
      seen.push(...items.map((x) => x.id));
      cursor = r.body.next_cursor;
      // Other users change the data while this user reads the next page:
      if (inserts) await rest('POST', `/products/insert?n=${inserts}`, { agent: expAgent });
      if (deletes) {
        // delete some of the rows this user has already seen
        const pick = [];
        const already = seen.slice(0, Math.max(0, seen.length - 1));
        for (let k = 0; k < deletes && already.length; k++) pick.push(already.splice(Math.floor(Math.random() * already.length), 1)[0]);
        if (pick.length) await rest('POST', '/products/delete', { body: { ids: pick }, agent: expAgent });
      }
    }
    const unique = new Set(seen);
    const minId = Math.min(...seen);
    const maxSeen = Math.max(...seen);
    const exist = await rest('POST', '/products/exists', { body: { from_id: minId, to_id: maxSeen }, agent: expAgent });
    const missed = exist.body.ids.filter((id) => !unique.has(id)).length;
    out[mode] = { requested: pages * size, seen: seen.length, unique: unique.size, duplicates: seen.length - unique.size, missed };
  }
  await refreshMaxId();
  const res = { pages, size, inserts, deletes, ...out, ts: Date.now() };
  results.consistency.unshift(res);
  results.consistency = results.consistency.slice(0, 10);
  logEvent('exp', `Consistency test: offset dup=${out.offset.duplicates} missed=${out.offset.missed} · cursor dup=${out.cursor.duplicates} missed=${out.cursor.missed}`);
  return res;
}

// 3) Flash sale: N buyers at the same moment, only `stock` items.
async function raceTest({ mode = 'naive', concurrency = 100, stock = 10, delayMs = 20 }) {
  const productId = 1;
  const runId = `race-${mode}-${Date.now()}`;
  await rest('POST', `/admin/stock/${productId}?stock=${stock}`, { agent: expAgent });
  const lat = [];
  const counts = { ok: 0, sold_out: 0, conflict: 0, error: 0 };
  let retries = 0;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    const s = performance.now();
    try {
      const r = await rest('POST', `/orders?mode=${mode}&delay_ms=${delayMs}`, { body: { product_id: productId, qty: 1, run_id: runId }, agent: expAgent });
      const st = r.body && r.body.status;
      counts[st in counts ? st : 'error']++;
      retries += (r.body && r.body.retries) || 0;
    } catch { counts.error++; }
    lat.push(performance.now() - s);
  }));
  const duration = performance.now() - t0;
  const run = (await rest('GET', `/admin/run/${runId}`, { agent: expAgent })).body;
  const product = (await rest('GET', `/products/${productId}`, { agent: expAgent })).body;
  const orders = Number(run.orders);
  const res = {
    mode, concurrency, stock, delayMs, ...counts, retries, orders, finalStock: product.stock,
    oversold: Math.max(0, orders - stock),
    stockMatches: stock - orders === product.stock,
    p50: pct(lat, 50), p95: pct(lat, 95), duration, ts: Date.now(),
  };
  results.race.unshift(res);
  results.race = results.race.slice(0, 20);
  logEvent('exp', `Race test ${mode}: ${orders} orders for ${stock} items, final stock ${product.stock}`);
  return res;
}

// 4) Client timeouts + retries, with and without an Idempotency-Key.
async function idempotencyTest({ useKeys = false, purchases = 20, timeoutMs = 200, paymentMs = 300, maxRetries = 3, backoffMs = 250 }) {
  const productId = 2;
  const runId = `idem-${useKeys ? 'keys' : 'nokeys'}-${Date.now()}`;
  await rest('POST', `/admin/stock/${productId}?stock=1000000`, { agent: expAgent });
  let requests = 0;
  let timeouts = 0;
  let replays = 0;
  let confirmed = 0;
  await Promise.all(Array.from({ length: purchases }, async (_, i) => {
    const ref = `${runId}-p${i}`;
    const headers = useKeys ? { 'idempotency-key': ref } : {};
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      requests++;
      try {
        const r = await rest('POST', `/orders?mode=atomic&payment_ms=${paymentMs}`, {
          body: { product_id: productId, qty: 1, run_id: runId, client_ref: ref }, headers, timeout: timeoutMs, agent: expAgent,
        });
        if (r.body && r.body.replay) replays++;
        if (r.status === 200) { confirmed++; return; }
      } catch (e) {
        if (e.code === 'TIMEOUT') timeouts++;
      }
      await sleep(backoffMs * (attempt + 1)); // backoff before retrying
    }
  }));
  await sleep(paymentMs + 300); // let the server finish requests the client gave up on
  const run = (await rest('GET', `/admin/run/${runId}`, { agent: expAgent })).body;
  const perRef = Object.values(run.per_ref || {});
  const orders = Number(run.orders);
  const res = {
    useKeys, purchases, timeoutMs, paymentMs, maxRetries, requests, timeouts, replays, confirmed,
    orders, duplicates: perRef.reduce((a, n) => a + Math.max(0, n - 1), 0),
    lost: purchases - perRef.length, amount: run.amount, ts: Date.now(),
  };
  results.idem.unshift(res);
  results.idem = results.idem.slice(0, 20);
  logEvent('exp', `Idempotency test (keys ${useKeys ? 'ON' : 'OFF'}): ${purchases} purchases -> ${orders} orders`);
  return res;
}

async function runExperiment(name, fn) {
  if (busy) throw new Error(`busy: ${busy}`);
  settings.running = false;
  busy = name;
  try { return await fn(); } finally { busy = null; }
}

// ───────────────────────── HTTP + SSE ─────────────────────────
const clients = new Set();
function snapshot() {
  return {
    settings, busy, maxId, resources, results, events: events.slice(-50),
    summary: { A: summarize(lanes.A.run), B: summarize(lanes.B.run) },
  };
}

setInterval(() => {
  const point = { t: Date.now() };
  for (const k of ['A', 'B']) {
    const b = lanes[k].cur;
    lanes[k].cur = newBucket();
    point[k] = { sent: b.sent, ok: b.ok, fail: b.fail, inflight: lanes[k].inflight, p50: pct(b.lat, 50), p95: pct(b.lat, 95), bytes: b.bytes, avgBytes: b.ok ? b.bytes / b.ok : null };
  }
  const data = `data: ${JSON.stringify({ type: 'tick', point, state: snapshot() })}\n\n`;
  for (const res of clients) res.write(data);
}, 1000);

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve({}); } });
  });
}

async function api(method, url, body) {
  const what = url.split('/').filter(Boolean).slice(1).join('/');
  if (method === 'GET' && what === 'state') return snapshot();
  if (method !== 'POST') { const e = new Error('not found'); e.status = 404; throw e; }
  if (what === 'settings') {
    const was = settings.running;
    if (body.tab && body.tab !== settings.tab) { settings.tab = body.tab; settings.running = false; resetRuns(); }
    if (body.rate !== undefined) settings.rate = Math.max(0, Math.min(5000, Math.round(Number(body.rate) || 0)));
    if (body.proto) {
      if (['get', 'list'].includes(body.proto.op)) settings.proto.op = body.proto.op;
      if (body.proto.size !== undefined) settings.proto.size = Math.max(1, Math.min(1000, Math.round(Number(body.proto.size) || 1)));
      if (body.proto.gzip !== undefined) settings.proto.gzip = !!body.proto.gzip;
      resetRuns();
    }
    if (body.paging) {
      if (body.paging.depth !== undefined) settings.paging.depth = Math.max(0, Math.min(maxId - 1, Math.round(Number(body.paging.depth) || 0)));
      if (body.paging.size !== undefined) settings.paging.size = Math.max(1, Math.min(500, Math.round(Number(body.paging.size) || 1)));
      resetRuns();
    }
    if (body.running !== undefined) {
      if (body.running && busy) throw new Error(`busy: ${busy}`);
      settings.running = !!body.running && !!LANE_KINDS[settings.tab];
    }
    resetSchedule();
    if (settings.running && !was) logEvent('load', `Load started on "${settings.tab}" at ${settings.rate} req/s per lane`);
    if (!settings.running && was) logEvent('load', 'Load stopped');
    return settings;
  }
  if (what === 'reset') { resetRuns(); return {}; }
  if (what === 'exp/sweep') return runExperiment('depth sweep', () => depthSweep(body));
  if (what === 'exp/consistency') return runExperiment('consistency test', () => consistencyTest(body));
  if (what === 'exp/race') return runExperiment(`race test (${body.mode})`, () => raceTest(body));
  if (what === 'exp/idempotency') return runExperiment('idempotency test', () => idempotencyTest(body));
  const e = new Error('not found'); e.status = 404; throw e;
}

const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  try {
    if (url === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify({ type: 'hello', state: snapshot() })}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.startsWith('/api/')) {
      const body = req.method === 'POST' ? await readBody(req) : {};
      const out = await api(req.method, url, body);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(out || {}));
    }
    if (STATIC[url]) {
      const f = path.join(__dirname, 'public', STATIC[url]);
      res.writeHead(200, { 'content-type': MIME[path.extname(f)], 'cache-control': 'no-store' });
      return fs.createReadStream(f).pipe(res);
    }
    res.writeHead(404);
    res.end('not found');
  } catch (e) {
    res.writeHead(e.status || 500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: e.message }));
  }
}).listen(PORT, async () => {
  console.log(`dashboard on http://localhost:${PORT}`);
  for (let i = 0; i < 60; i++) { try { await refreshMaxId(); break; } catch { await sleep(1000); } }
});
