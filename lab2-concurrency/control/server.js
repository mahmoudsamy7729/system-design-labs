// Dashboard backend for Lab 2 (concurrency models).
// - Two load generator "lanes" (A and B) that send the same load to two targets at once.
// - Reads server internals every second: PHP-FPM busy workers, FastAPI in-flight and pool,
//   Postgres connections per service, and container CPU/memory (Docker API).
// - Changes knobs live: PHP-FPM worker count, FastAPI pool size and thread count.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { Pool } = require('pg');

const PROJECT = process.env.PROJECT || 'lab2';
const PORT = 8091;
const REQUEST_TIMEOUT_MS = 30000;

const TARGETS = {
  laravel: { label: 'Laravel (PHP-FPM)', host: 'laravel-web', port: 80, service: 'laravel' },
  'fastapi-async': { label: 'FastAPI async', host: 'fastapi-async', port: 8000, service: 'fastapi-async' },
  'fastapi-sync': { label: 'FastAPI sync (def)', host: 'fastapi-sync', port: 8000, service: 'fastapi-sync' },
  'fastapi-blocking': { label: 'FastAPI async + blocking', host: 'fastapi-blocking', port: 8000, service: 'fastapi-blocking' },
};
const STAT_SERVICES = ['laravel', 'fastapi-async', 'fastapi-sync', 'fastapi-blocking', 'postgres', 'extapi'];

// ───────────────────────── helpers ─────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpJson({ host, port, path: p, method = 'GET', timeout = 1000, socketPath, body }) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      { host, port, path: p, method, socketPath, headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} },
      (res) => {
        let buf = '';
        res.on('data', (c) => (buf += c));
        res.on('end', () => {
          if (res.statusCode >= 400) return reject(new Error(`${p} -> ${res.statusCode} ${buf.trim().slice(0, 200)}`));
          try { resolve(buf ? JSON.parse(buf) : null); } catch { resolve(buf); }
        });
      }
    );
    req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
const docker = (method, p, body, timeout = 10000) => httpJson({ socketPath: '/var/run/docker.sock', path: p, method, body, timeout });

async function execIn(containerId, cmd) {
  const ex = await docker('POST', `/containers/${containerId}/exec`, { Cmd: cmd, AttachStdout: false, AttachStderr: false });
  await docker('POST', `/exec/${ex.Id}/start`, { Detach: true });
}

const events = [];
function logEvent(kind, text) {
  events.push({ ts: Date.now(), kind, text });
  if (events.length > 200) events.shift();
  console.log(`[${kind}] ${text}`);
}

// ───────────────────────── containers ─────────────────────────
let containers = {}; // service -> { id, ip, state }
async function refreshContainers() {
  const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${PROJECT}`] }));
  const list = await docker('GET', `/containers/json?all=1&filters=${filters}`);
  const out = {};
  for (const c of list) {
    const svc = c.Labels['com.docker.compose.service'];
    const net = Object.values(c.NetworkSettings.Networks || {})[0] || {};
    out[svc] = { id: c.Id, ip: net.IPAddress, state: c.State, status: c.Status };
  }
  containers = out;
}

// CPU % and memory per container (Docker stats, one-shot; CPU computed from deltas).
const prevCpu = {};
const resources = {};
async function refreshResources() {
  await Promise.all(STAT_SERVICES.map(async (svc) => {
    const c = containers[svc];
    if (!c || c.state !== 'running') { resources[svc] = null; return; }
    try {
      const s = await docker('GET', `/containers/${c.id}/stats?stream=false&one-shot=true`, null, 3000);
      const mem = s.memory_stats.usage - ((s.memory_stats.stats && (s.memory_stats.stats.inactive_file || s.memory_stats.stats.total_inactive_file)) || 0);
      const total = s.cpu_stats.cpu_usage.total_usage;
      const system = s.cpu_stats.system_cpu_usage;
      const cpus = s.cpu_stats.online_cpus || 1;
      let cpu = null;
      const p = prevCpu[svc];
      if (p && system > p.system) cpu = ((total - p.total) / (system - p.system)) * cpus * 100;
      prevCpu[svc] = { total, system };
      resources[svc] = { memMB: mem / 1048576, cpu };
    } catch { /* keep the last value */ }
  }));
}

// ───────────────────────── server internals ─────────────────────────
const pg = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, application_name: 'dashboard' });
pg.on('error', () => {});
const internals = { laravel: null, fastapi: {}, extapi: null, db: {} };

async function refreshInternals() {
  const tasks = [];
  tasks.push(httpJson({ host: 'laravel-web', port: 80, path: '/fpm-status?json', timeout: 900 })
    .then((s) => {
      internals.laravel = {
        ok: true, busy: s['active processes'], idle: s['idle processes'], total: s['total processes'],
        queue: s['listen queue'], maxQueue: s['max listen queue'], maxChildrenReached: s['max children reached'],
      };
    })
    .catch((e) => { internals.laravel = { ok: false, error: e.message }; }));

  for (const key of ['fastapi-async', 'fastapi-sync', 'fastapi-blocking']) {
    // Port 8001 = the stats side process: it sums up all gunicorn workers of this container.
    tasks.push(httpJson({ host: key, port: 8001, path: '/stats', timeout: 900 })
      .then((s) => { internals.fastapi[key] = { ok: true, ...s }; })
      .catch((e) => { internals.fastapi[key] = { ...(internals.fastapi[key] || {}), ok: false, error: e.message }; }));
  }

  tasks.push(httpJson({ host: 'extapi', port: 8000, path: '/stats', timeout: 900 })
    .then((s) => { internals.extapi = s; }).catch(() => {}));

  tasks.push(pg.query(
    `SELECT host(client_addr) AS ip, state, count(*)::int AS n FROM pg_stat_activity
     WHERE datname = 'lab' AND pid <> pg_backend_pid() AND backend_type = 'client backend' GROUP BY 1, 2`
  ).then((r) => {
    const ipToSvc = {};
    for (const [svc, c] of Object.entries(containers)) if (c.ip) ipToSvc[c.ip] = svc;
    const db = {};
    for (const row of r.rows) {
      const svc = ipToSvc[row.ip] || 'other';
      db[svc] = db[svc] || { active: 0, idle: 0 };
      if (row.state === 'active') db[svc].active += row.n; else db[svc].idle += row.n;
    }
    internals.db = db;
  }).catch(() => {}));

  await Promise.all(tasks);
}

// ───────────────────────── load generator (two lanes) ─────────────────────────
const settings = {
  running: false,
  rate: 20,
  endpoint: 'db', // db | api | cpu
  dbMs: 200,
  apiMs: 500,
  apiFail: 0,
  cpuMs: 20,
  lanes: { A: { target: 'laravel', enabled: true }, B: { target: 'fastapi-async', enabled: true } },
};

const newBucket = () => ({ sent: 0, ok: 0, fail: 0, lat: [], errors: {} });
const newRun = () => ({ startedAt: Date.now(), total: 0, ok: 0, fail: 0, lat: [], errors: {} });
const lanes = {};
for (const k of ['A', 'B']) {
  lanes[k] = { agent: new http.Agent({ keepAlive: true, maxSockets: Infinity }), inflight: 0, cur: newBucket(), run: newRun(), sent: 0 };
}
let schedT0 = performance.now();

function endpointPath() {
  if (settings.endpoint === 'db') return `/db?ms=${settings.dbMs}`;
  if (settings.endpoint === 'api') return `/api?ms=${settings.apiMs}&fail=${settings.apiFail}`;
  return `/cpu?ms=${settings.cpuMs}`;
}

function record(lane, ms, status, err) {
  const ok = status >= 200 && status < 400;
  for (const b of [lane.cur, lane.run]) {
    if (ok) b.ok++; else { b.fail++; const k = err || `HTTP ${status}`; b.errors[k] = (b.errors[k] || 0) + 1; }
  }
  lane.cur.lat.push(ms);
  if (lane.run.lat.length < 500000) lane.run.lat.push(ms);
  lane.run.total++;
}

function fire(key) {
  const lane = lanes[key];
  const t = TARGETS[settings.lanes[key].target];
  const start = performance.now();
  lane.inflight++;
  lane.cur.sent++;
  let done = false;
  let timer;
  const finish = (status, err) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    lane.inflight--;
    record(lane, performance.now() - start, status, err);
  };
  const req = http.get({ host: t.host, port: t.port, path: endpointPath(), agent: lane.agent }, (res) => {
    res.resume();
    res.on('end', () => finish(res.statusCode));
    res.on('error', (e) => finish(0, e.code || e.message));
  });
  timer = setTimeout(() => { req.destroy(); finish(0, `TIMEOUT (${REQUEST_TIMEOUT_MS / 1000}s)`); }, REQUEST_TIMEOUT_MS);
  req.on('error', (e) => finish(0, e.code || e.message));
}

function resetSchedule() { schedT0 = performance.now(); for (const k in lanes) lanes[k].sent = 0; }

setInterval(() => {
  if (!settings.running) return;
  const due = Math.floor(((performance.now() - schedT0) / 1000) * settings.rate);
  for (const k of ['A', 'B']) {
    if (!settings.lanes[k].enabled) { lanes[k].sent = due; continue; }
    while (lanes[k].sent < due) { fire(k); lanes[k].sent++; }
  }
}, 10);

function pct(arr, p) {
  if (!arr.length) return null;
  const s = Float64Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}
function summarize(run) {
  return {
    total: run.total, ok: run.ok, fail: run.fail, seconds: Math.round((Date.now() - run.startedAt) / 1000),
    availability: run.total ? (run.ok / run.total) * 100 : null,
    p50: pct(run.lat, 50), p95: pct(run.lat, 95), p99: pct(run.lat, 99), errors: run.errors,
  };
}

// ───────────────────────── knobs ─────────────────────────
let busy = null;
async function setLaravelWorkers(n) {
  n = Math.max(1, Math.min(100, Math.round(n)));
  const c = containers.laravel;
  if (!c) throw new Error('laravel container not found');
  await execIn(c.id, ['sh', '-c', `sed -i 's/^pm.max_children = .*/pm.max_children = ${n}/' /usr/local/etc/php-fpm.d/zz-lab.conf && kill -USR2 1`]);
  logEvent('knob', `Laravel PHP-FPM workers = ${n}`);
  return { workers: n };
}
let laravelPersistent = true; // matches the flag file created in the Laravel image
async function setLaravelPersistent(on) {
  const c = containers.laravel;
  if (!c) throw new Error('laravel container not found');
  const flag = '/var/www/html/storage/app/db-persistent';
  // USR2 restarts the workers, which also closes their old persistent connections.
  await execIn(c.id, ['sh', '-c', `${on ? `touch ${flag} && chown www-data ${flag}` : `rm -f ${flag}`} && kill -USR2 1`]);
  laravelPersistent = !!on;
  logEvent('knob', `Laravel persistent DB connections ${on ? 'ON (connection kept per worker)' : 'OFF (new connection on every request)'}`);
  return { persistent: laravelPersistent };
}

// Restarts app containers that still have queued work from the previous run
// (requests the client already gave up on, but the server would still process).
async function flush() {
  const restarted = [];
  const L = internals.laravel;
  const jobs = [];
  if (!L || !L.ok || L.queue > 0 || L.busy > 0) jobs.push('laravel');
  for (const key of ['fastapi-async', 'fastapi-sync', 'fastapi-blocking']) {
    const f = internals.fastapi[key];
    if (!f || !f.ok || f.inflight > 0) jobs.push(key);
  }
  await Promise.all(jobs.map(async (svc) => {
    const c = containers[svc];
    if (!c) return;
    await docker('POST', `/containers/${c.id}/restart?t=1`, null, 30000);
    restarted.push(svc);
  }));
  // Wait until the restarted apps answer again.
  const end = Date.now() + 30000;
  for (const svc of restarted) {
    while (Date.now() < end) {
      try {
        if (svc === 'laravel') await httpJson({ host: 'laravel-web', port: 80, path: '/health', timeout: 1000 });
        else {
          await httpJson({ host: svc, port: 8000, path: '/health', timeout: 1000 });
          const s = await httpJson({ host: svc, port: 8001, path: '/stats', timeout: 1000 });
          if (s.workers_reporting < s.workers) throw new Error('workers starting');
        }
        break;
      } catch { await sleep(500); }
    }
  }
  if (restarted.includes('laravel')) laravelPersistent = true; // restart keeps the container file system
  if (restarted.length) logEvent('knob', `Flushed queued work: restarted ${restarted.join(', ')}`);
  await refreshContainers();
  await refreshInternals();
  return { restarted };
}

async function setFastapi(target, kind, n) {
  if (!TARGETS[target] || target === 'laravel') throw new Error('unknown FastAPI target');
  n = Math.round(n);
  const routes = { threads: `/admin/threads?n=${n}`, pool: `/admin/pool?size=${n}`, workers: `/admin/workers?n=${n}` };
  if (!routes[kind]) throw new Error('unknown knob');
  const out = await httpJson({ host: target, port: 8001, path: routes[kind], method: 'POST', timeout: 45000 });
  const names = { threads: 'threads per worker', pool: 'DB pool per worker', workers: 'gunicorn workers' };
  logEvent('knob', `${TARGETS[target].label}: ${names[kind]} = ${kind === 'workers' ? out.workers : n}`);
  return out;
}

// CPU limit per container, changed live with the Docker API (like `docker update --cpus`).
const APP_SERVICES = ['laravel', 'fastapi-async', 'fastapi-sync', 'fastapi-blocking'];
const cpuLimits = {};
async function readCpuLimits() {
  await Promise.all(APP_SERVICES.map(async (svc) => {
    const c = containers[svc];
    if (!c) return;
    const d = await docker('GET', `/containers/${c.id}/json`);
    cpuLimits[svc] = d.HostConfig.NanoCpus ? d.HostConfig.NanoCpus / 1e9 : null;
  }));
}
async function setCpus(svc, n) {
  if (!APP_SERVICES.includes(svc)) throw new Error('unknown service');
  n = Math.max(0.25, Math.min(8, Number(n)));
  const c = containers[svc];
  await docker('POST', `/containers/${c.id}/update`, { NanoCpus: Math.round(n * 1e9) });
  cpuLimits[svc] = n;
  logEvent('knob', `${svc}: CPU limit = ${n}`);
  return { cpus: n };
}

// ───────────────────────── HTTP + SSE ─────────────────────────
const clients = new Set();
function snapshot() {
  return {
    settings, busy, laravelPersistent, cpuLimits, targets: Object.fromEntries(Object.entries(TARGETS).map(([k, v]) => [k, v.label])),
    summary: { A: summarize(lanes.A.run), B: summarize(lanes.B.run) },
    internals, resources, events: events.slice(-60),
    containers: Object.fromEntries(Object.entries(containers).map(([k, v]) => [k, v.state])),
  };
}

let ticking = false;
setInterval(async () => {
  const point = { t: Date.now() };
  for (const k of ['A', 'B']) {
    const b = lanes[k].cur;
    lanes[k].cur = newBucket();
    point[k] = { sent: b.sent, ok: b.ok, fail: b.fail, inflight: lanes[k].inflight, p50: pct(b.lat, 50), p95: pct(b.lat, 95), p99: pct(b.lat, 99) };
  }
  if (!ticking) {
    ticking = true;
    try { await refreshContainers(); await refreshInternals(); } catch (e) { console.error('refresh:', e.message); }
    ticking = false;
  }
  const data = `data: ${JSON.stringify({ type: 'tick', point, state: snapshot() })}\n\n`;
  for (const res of clients) res.write(data);
}, 1000);

setInterval(() => refreshResources().catch(() => {}), 2000);

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve({}); } });
  });
}

async function api(method, url, body) {
  const parts = url.split('/').filter(Boolean);
  const what = parts[1];
  if (method === 'GET' && what === 'state') return snapshot();
  if (method !== 'POST') { const e = new Error('not found'); e.status = 404; throw e; }

  if (what === 'settings') {
    const was = settings.running;
    for (const k of ['rate', 'dbMs', 'apiMs', 'apiFail', 'cpuMs']) if (body[k] !== undefined) settings[k] = Math.max(0, Math.round(Number(body[k]) || 0));
    settings.rate = Math.min(5000, settings.rate);
    settings.apiFail = Math.min(100, settings.apiFail);
    for (const k of ['dbMs', 'apiMs', 'cpuMs']) settings[k] = Math.min(60000, settings[k]);
    if (['db', 'api', 'cpu'].includes(body.endpoint)) settings.endpoint = body.endpoint;
    if (body.lanes) {
      for (const k of ['A', 'B']) {
        const l = body.lanes[k];
        if (!l) continue;
        if (l.target && TARGETS[l.target]) settings.lanes[k].target = l.target;
        if (l.enabled !== undefined) settings.lanes[k].enabled = !!l.enabled;
      }
    }
    if (body.running !== undefined) settings.running = !!body.running;
    resetSchedule();
    const desc = `${settings.rate} req/s → /${settings.endpoint} (db ${settings.dbMs}ms, api ${settings.apiMs}ms, cpu ${settings.cpuMs}ms) · A=${settings.lanes.A.enabled ? TARGETS[settings.lanes.A.target].label : 'off'} · B=${settings.lanes.B.enabled ? TARGETS[settings.lanes.B.target].label : 'off'}`;
    if (settings.running && !was) logEvent('load', `Load started: ${desc}`);
    else if (!settings.running && was) logEvent('load', 'Load stopped');
    else if (settings.running) logEvent('load', `Load changed: ${desc}`);
    return settings;
  }
  if (what === 'reset') {
    for (const k in lanes) lanes[k].run = newRun();
    logEvent('load', 'Stats reset');
    return {};
  }
  if (what === 'laravel-workers') return setLaravelWorkers(Number(body.n));
  if (what === 'laravel-persistent') return setLaravelPersistent(!!body.on);
  if (what === 'flush') {
    if (busy) throw new Error(`busy: ${busy}`);
    busy = 'flushing queues';
    try { return await flush(); } finally { busy = null; }
  }
  if (what === 'fastapi') return setFastapi(body.target, body.kind, Number(body.n));
  if (what === 'cpus') return setCpus(body.service, body.n);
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
  for (let i = 0; i < 30; i++) {
    try { await refreshContainers(); await readCpuLimits(); break; } catch (e) { await sleep(1000); }
  }
});
