// A tiny HTTP service with no dependencies, used to measure quality attributes.
// Each request to "/" does WORK_MS of CPU work on Node's single thread, so one
// instance can serve at most about 1000 / WORK_MS requests per second.
// That gives a known capacity per instance, which makes the scaling numbers easy to read.
const http = require('http');
const os = require('os');

const HOST = os.hostname();
const WORK_MS = parseInt(process.env.WORK_MS || '20', 10);
const DEADLINE_MS = parseInt(process.env.DEADLINE_MS || '3000', 10); // equal to the LB's proxy_read_timeout
let served = 0;
let dropped = 0;

function burnCpu(ms) {
  const end = Date.now() + ms;
  let x = 0;
  while (Date.now() < end) x += Math.sqrt(Math.random());
  return x;
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'x-instance': HOST });
  res.end(JSON.stringify(body) + '\n');
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://local');

  switch (url.pathname) {
    case '/health':
      return json(res, 200, { status: 'ok', host: HOST });

    case '/crash':
      // Simulates a bug that kills the process (exit code 1).
      // The restart policy in docker-compose.yml should bring the container back.
      console.log(`[${HOST}] crash requested, exiting with code 1`);
      json(res, 500, { host: HOST, msg: 'crashing' });
      return setTimeout(() => process.exit(1), 100);

    case '/slow': {
      // Waits without using the CPU (like waiting on a slow DB or a slow external API).
      const ms = parseInt(url.searchParams.get('ms') || '1000', 10);
      return setTimeout(() => json(res, 200, { host: HOST, slept_ms: ms }), ms);
    }

    default: {
      // Load shedding with a deadline: if the request waited in the queue longer than the
      // LB's timeout, the LB already returned an error to the client, so nobody is waiting
      // for this answer. Drop it right away instead of burning CPU on it (orphaned work).
      // Turn it off with ?shed=0 to see what happens without it.
      const startedAt = parseFloat(req.headers['x-request-start'] || '0') * 1000;
      const shed = url.searchParams.get('shed') !== '0';
      if (shed && DEADLINE_MS > 0 && startedAt && Date.now() - startedAt > DEADLINE_MS) {
        dropped++;
        return json(res, 503, { host: HOST, dropped: true, waited_ms: Date.now() - startedAt });
      }
      const ms = url.searchParams.has('work') ? parseInt(url.searchParams.get('work'), 10) : WORK_MS;
      burnCpu(ms);
      served++;
      return json(res, 200, { host: HOST, work_ms: ms, served, dropped });
    }
  }
});

server.listen(3000, () => console.log(`[${HOST}] listening on :3000 (WORK_MS=${WORK_MS})`));

// Graceful shutdown: on docker stop, finish in-flight requests before exiting.
process.on('SIGTERM', () => {
  console.log(`[${HOST}] SIGTERM received, shutting down gracefully`);
  server.close(() => process.exit(0));
});
