// Control plane for the lab dashboard. Uses no dependencies.
// - Talks to the Docker Engine API over /var/run/docker.sock: list, kill, stop, pause, scale, reload Nginx.
// - Has a built-in load generator (constant arrival rate) that calls the load balancer.
// - Streams metrics every second to the browser over Server-Sent Events.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const PROJECT = process.env.PROJECT || 'lab1';
const LB_HOST = process.env.LB_HOST || 'lb';
const PORT = parseInt(process.env.PORT || '8090', 10);
const REQUEST_TIMEOUT_MS = 10000;

// ───────────────────────── Docker Engine API ─────────────────────────
function docker(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        socketPath: '/var/run/docker.sock',
        path: p,
        method,
        headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {},
      },
      (res) => {
        let buf = '';
        res.on('data', (c) => (buf += c));
        res.on('end', () => {
          if (res.statusCode >= 400) return reject(new Error(`docker ${method} ${p} -> ${res.statusCode} ${buf.trim()}`));
          try { resolve(buf ? JSON.parse(buf) : null); } catch { resolve(buf); }
        });
      }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function execIn(containerId, cmd) {
  const ex = await docker('POST', `/containers/${containerId}/exec`, { Cmd: cmd, AttachStdout: false, AttachStderr: false });
  await docker('POST', `/exec/${ex.Id}/start`, { Detach: true });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────────────────────── Cluster state ─────────────────────────
let instances = []; // app containers
let lb = null; // nginx container
let lbKnownIps = new Set(); // IPs Nginx resolved at its last (re)load
let discovery = false; // auto-remove dead instances from the LB
const hostToName = new Map(); // container hostname (x-instance header) -> container name
const events = [];
let refreshing = false;
let busy = null; // name of a long-running action (scaling...), shown in the UI

function logEvent(kind, text) {
  const e = { ts: Date.now(), kind, text };
  events.push(e);
  if (events.length > 200) events.shift();
  console.log(`[${kind}] ${text}`);
}

async function refresh() {
  const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${PROJECT}`] }));
  const list = await docker('GET', `/containers/json?all=1&filters=${filters}`);
  const apps = list.filter((c) => c.Labels['com.docker.compose.service'] === 'app');
  const lbC = list.find((c) => c.Labels['com.docker.compose.service'] === 'lb');

  const detailed = await Promise.all(apps.map((c) => docker('GET', `/containers/${c.Id}/json`).catch(() => null)));
  instances = detailed
    .filter(Boolean)
    .map((d) => {
      const net = Object.values(d.NetworkSettings.Networks || {})[0] || {};
      const name = d.Name.replace(/^\//, '');
      hostToName.set(d.Config.Hostname, name);
      return {
        id: d.Id,
        name,
        num: parseInt(d.Config.Labels['com.docker.compose.container-number'] || '0', 10),
        state: d.State.Status, // running | paused | restarting | exited | created
        health: d.State.Health ? d.State.Health.Status : null,
        restarts: d.RestartCount,
        exitCode: d.State.ExitCode,
        ip: net.IPAddress || '',
        hostname: d.Config.Hostname,
      };
    })
    .sort((a, b) => a.num - b.num);

  const prevLbState = lb && lb.state;
  lb = lbC ? { id: lbC.Id, name: lbC.Names[0].replace(/^\//, ''), state: lbC.State } : null;
  if (lb && lb.state === 'running' && prevLbState && prevLbState !== 'running') {
    // Nginx just started, so it resolved "app" from scratch.
    lbKnownIps = new Set(attachedIps());
  }
  await syncLb();
}

// IPs that Docker DNS returns for "app": containers that are running or paused.
function attachedIps() {
  return instances.filter((i) => (i.state === 'running' || i.state === 'paused') && i.ip).map((i) => i.ip);
}

async function syncLb() {
  if (!lb || lb.state !== 'running' || busy) return;
  const ready = new Set(
    instances
      .filter((i) => i.ip && (i.state === 'paused' || (i.state === 'running' && (i.health === null || i.health === 'healthy'))))
      .map((i) => i.ip)
  );
  const added = [...ready].some((ip) => !lbKnownIps.has(ip));
  const removed = [...lbKnownIps].some((ip) => !attachedIps().includes(ip));
  if (added) await reloadLb('new instance registered');
  else if (discovery && removed) await reloadLb('dead instance deregistered (service discovery)');
}

async function reloadLb(reason) {
  if (!lb || lb.state !== 'running') return;
  await execIn(lb.id, ['nginx', '-s', 'reload']);
  lbKnownIps = new Set(attachedIps());
  logEvent('lb', `LB reloaded: ${reason} (${lbKnownIps.size} upstreams)`);
}

async function waitHealthy(id, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const d = await docker('GET', `/containers/${id}/json`);
    if (!d.State.Health || d.State.Health.Status === 'healthy') return true;
    await sleep(500);
  }
  return false;
}

async function addInstance() {
  const tplInst = instances[0];
  if (!tplInst) throw new Error('no instance to copy from');
  const tpl = await docker('GET', `/containers/${tplInst.id}/json`);
  const n = Math.max(...instances.map((i) => i.num)) + 1;
  const name = `${PROJECT}-app-${n}`;
  const netName = Object.keys(tpl.NetworkSettings.Networks)[0];
  const cfg = { ...tpl.Config };
  delete cfg.Hostname;
  cfg.Labels = { ...cfg.Labels, 'com.docker.compose.container-number': String(n) };
  const created = await docker('POST', `/containers/create?name=${name}`, {
    ...cfg,
    HostConfig: { RestartPolicy: tpl.HostConfig.RestartPolicy, NetworkMode: netName },
    NetworkingConfig: { EndpointsConfig: { [netName]: { Aliases: ['app', name] } } },
  });
  await docker('POST', `/containers/${created.Id}/start`);
  logEvent('scale', `${name} created, waiting for health check...`);
  await waitHealthy(created.Id);
  await refresh();
  await reloadLb(`${name} added`);
}

async function removeInstance() {
  if (instances.length <= 1) throw new Error('keep at least one instance');
  const victim = instances[instances.length - 1];
  await docker('POST', `/containers/${victim.id}/stop?t=5`).catch(() => {});
  await docker('DELETE', `/containers/${victim.id}?force=1`);
  logEvent('scale', `${victim.name} removed (graceful stop)`);
  await refresh();
  await reloadLb(`${victim.name} removed`);
}

async function scaleTo(n) {
  n = Math.max(1, Math.min(10, n));
  while (instances.length < n) await addInstance();
  while (instances.length > n) await removeInstance();
}

// Brings everything back to a clean state: starts stopped containers and unpauses paused ones.
async function heal() {
  if (lb && lb.state !== 'running') {
    await docker('POST', `/containers/${lb.id}/start`);
    logEvent('lb', 'LB started');
  }
  for (const i of instances) {
    if (i.state === 'paused') await docker('POST', `/containers/${i.id}/unpause`);
    else if (i.state === 'exited' || i.state === 'created') await docker('POST', `/containers/${i.id}/start`);
  }
  await sleep(1500);
  await refresh();
  await reloadLb('cluster healed');
}

async function instanceAction(id, action) {
  const inst = instances.find((i) => i.id === id);
  if (!inst) throw new Error('unknown instance');
  const labels = {
    kill: 'killed (SIGKILL, crash of the whole machine)',
    stop: 'stopped gracefully (SIGTERM)',
    start: 'started',
    pause: 'paused (frozen process, gray failure)',
    unpause: 'unpaused',
    crash: 'crashed itself (process exit 1, bug)',
  };
  if (!labels[action]) throw new Error('unknown action');
  if (action === 'crash') {
    await new Promise((resolve) => {
      http.get({ host: inst.ip, port: 3000, path: '/crash', timeout: 2000 }, (r) => { r.resume(); resolve(); }).on('error', resolve);
    });
  } else {
    await docker('POST', `/containers/${id}/${action === 'stop' ? 'stop?t=10' : action}`);
  }
  logEvent(action, `${inst.name} ${labels[action]}`);
}

async function lbAction(action) {
  if (!lb) throw new Error('no LB');
  if (action === 'reload') return reloadLb('manual reload');
  if (!['stop', 'start'].includes(action)) throw new Error('unknown action');
  await docker('POST', `/containers/${lb.id}/${action}`);
  logEvent('lb', `LB ${action === 'stop' ? 'stopped' : 'started'}`);
}

// ───────────────────────── Load generator ─────────────────────────
const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });
const gen = { running: false, rate: 30, work: 20, retries: true, shed: true, sloP95: 200, sloAvail: 99.9 };
const genDesc = () => `${gen.rate} req/s, work ${gen.work}ms, retries ${gen.retries ? 'ON' : 'OFF'}, shedding ${gen.shed ? 'ON' : 'OFF'}`;
let schedT0 = 0;
let schedSent = 0;
let inFlight = 0;
const newBucket = () => ({ sent: 0, ok: 0, fail: 0, lat: [], byInstance: {}, errors: {} });
const newRun = () => ({ startedAt: Date.now(), total: 0, ok: 0, fail: 0, lat: [], errors: {} });
let cur = newBucket();
let run = newRun();

function record(ms, status, host, err) {
  const ok = status >= 200 && status < 400;
  if (ok) { cur.ok++; run.ok++; } else {
    cur.fail++; run.fail++;
    const k = err || `HTTP ${status}`;
    cur.errors[k] = (cur.errors[k] || 0) + 1;
    run.errors[k] = (run.errors[k] || 0) + 1;
  }
  cur.lat.push(ms);
  if (run.lat.length < 500000) run.lat.push(ms);
  run.total++;
  if (host) {
    const name = hostToName.get(host) || host;
    cur.byInstance[name] = (cur.byInstance[name] || 0) + 1;
  }
}

function fire() {
  const p = `${gen.retries ? '/' : '/noretry/'}?work=${gen.work}&shed=${gen.shed ? 1 : 0}`;
  const start = performance.now();
  inFlight++;
  cur.sent++;
  let done = false;
  let timer;
  const finish = (status, host, err) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    inFlight--;
    record(performance.now() - start, status, host, err);
  };
  const req = http.get({ host: LB_HOST, port: 80, path: p, agent }, (res) => {
    res.resume();
    res.on('end', () => finish(res.statusCode, res.headers['x-instance']));
    res.on('error', (e) => finish(0, null, e.code || e.message));
  });
  timer = setTimeout(() => { req.destroy(); finish(0, null, 'TIMEOUT (10s)'); }, REQUEST_TIMEOUT_MS);
  req.on('error', (e) => finish(0, null, e.code || e.message));
}

function resetSchedule() { schedT0 = performance.now(); schedSent = 0; }

setInterval(() => {
  if (!gen.running) return;
  const due = Math.floor(((performance.now() - schedT0) / 1000) * gen.rate) - schedSent;
  for (let i = 0; i < due; i++) { fire(); schedSent++; }
}, 10);

function pct(arr, p) {
  if (!arr.length) return null;
  const s = Float64Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

function summary() {
  const availability = run.total ? (run.ok / run.total) * 100 : null;
  const p95 = pct(run.lat, 95);
  const allowedFails = run.total * (1 - gen.sloAvail / 100);
  return {
    total: run.total, ok: run.ok, fail: run.fail,
    seconds: Math.round((Date.now() - run.startedAt) / 1000),
    availability, p50: pct(run.lat, 50), p95, p99: pct(run.lat, 99),
    sloP95Pass: p95 === null ? null : p95 < gen.sloP95,
    sloAvailPass: availability === null ? null : availability >= gen.sloAvail,
    budgetUsed: run.total ? (allowedFails > 0 ? (run.fail / allowedFails) * 100 : (run.fail ? Infinity : 0)) : null,
    errors: run.errors,
  };
}

function snapshot() {
  return { gen, instances, lb, discovery, busy, summary: summary(), events: events.slice(-60) };
}

// ───────────────────────── HTTP server + SSE ─────────────────────────
const clients = new Set();
function broadcast(msg) {
  const data = `data: ${JSON.stringify(msg)}\n\n`;
  for (const res of clients) res.write(data);
}

setInterval(async () => {
  const b = cur;
  cur = newBucket();
  if (!refreshing) {
    refreshing = true;
    try { await refresh(); } catch (e) { console.error('refresh failed:', e.message); }
    refreshing = false;
  }
  const point = {
    t: Date.now(), sent: b.sent, ok: b.ok, fail: b.fail, inFlight,
    p50: pct(b.lat, 50), p95: pct(b.lat, 95), p99: pct(b.lat, 99),
    byInstance: b.byInstance, errors: b.errors,
  };
  broadcast({ type: 'tick', point, state: snapshot() });
}, 1000);

const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve({}); } });
  });
}

async function withBusy(label, fn) {
  if (busy) throw new Error(`busy: ${busy}`);
  busy = label;
  try { return await fn(); } finally { busy = null; }
}

async function api(method, url, body) {
  const parts = url.split('/').filter(Boolean); // ['api', ...]
  if (method === 'POST' && parts[1] === 'gen') {
    const wasRunning = gen.running;
    for (const k of ['rate', 'work', 'sloP95', 'sloAvail']) if (body[k] !== undefined) gen[k] = Number(body[k]);
    if (body.retries !== undefined) gen.retries = !!body.retries;
    if (body.shed !== undefined) gen.shed = !!body.shed;
    if (body.running !== undefined) gen.running = !!body.running;
    gen.rate = Math.round(Math.max(0, Math.min(5000, gen.rate || 0)));
    gen.work = Math.round(Math.max(0, Math.min(10000, gen.work || 0)));
    resetSchedule();
    if (gen.running && !wasRunning) logEvent('load', `Load started: ${genDesc()}`);
    else if (!gen.running && wasRunning) logEvent('load', 'Load stopped');
    else if (gen.running && ['rate', 'work', 'retries', 'shed'].some((k) => body[k] !== undefined)) logEvent('load', `Load changed: ${genDesc()}`);
    return gen;
  }
  if (method === 'POST' && parts[1] === 'reset') { run = newRun(); logEvent('load', 'Stats reset'); return {}; }
  if (method === 'POST' && parts[1] === 'scale') {
    return withBusy('scaling', async () => {
      if (body.n !== undefined) await scaleTo(Number(body.n));
      else if (body.delta > 0) await addInstance();
      else await removeInstance();
      return {};
    });
  }
  if (method === 'POST' && parts[1] === 'heal') return withBusy('healing', heal);
  if (method === 'POST' && parts[1] === 'instance') return instanceAction(parts[2], parts[3]);
  if (method === 'POST' && parts[1] === 'lb') return lbAction(parts[2]);
  if (method === 'POST' && parts[1] === 'discovery') {
    discovery = !!body.on;
    logEvent('lb', `Service discovery ${discovery ? 'ON: dead instances are removed from the LB automatically' : 'OFF'}`);
    return {};
  }
  if (method === 'GET' && parts[1] === 'state') return snapshot();
  const err = new Error('not found'); err.status = 404; throw err;
}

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
  for (let i = 0; i < 20; i++) {
    try {
      await refresh();
      await reloadLb('dashboard started');
      break;
    } catch (e) {
      console.error('waiting for docker/lb:', e.message);
      await sleep(1000);
    }
  }
});
