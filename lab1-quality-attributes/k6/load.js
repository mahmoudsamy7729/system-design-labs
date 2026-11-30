// Sends a fixed number of requests per second (constant arrival rate) for a set time,
// then prints a short report: throughput, latency percentiles, availability, and SLO pass/fail.
//
// Settings (passed with -e):
//   RATE      requests per second              (default 30)
//   DURATION  test length                      (default 30s)
//   TARGET    path to call: / or /noretry/     (default /)
//   SLO_P95   p95 latency limit in ms          (default 200)
//   SLO_AVAIL availability target in percent   (default 99.9)
//
// Example:
//   docker compose run --rm k6 run -e RATE=60 -e DURATION=30s /scripts/load.js
import http from 'k6/http';
import { check } from 'k6';

const BASE = __ENV.BASE_URL || 'http://lb';
const TARGET = __ENV.TARGET || '/';
const RATE = parseInt(__ENV.RATE || '30', 10);
const DURATION = __ENV.DURATION || '30s';
const SLO_P95 = parseFloat(__ENV.SLO_P95 || '200');
const SLO_AVAIL = parseFloat(__ENV.SLO_AVAIL || '99.9');
const MAX_ERROR_RATE = (100 - SLO_AVAIL) / 100;

export const options = {
  scenarios: {
    steady: {
      executor: 'constant-arrival-rate', // requests keep arriving whether or not the server keeps up
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.max(20, RATE),
      maxVUs: Math.max(200, RATE * 10),
    },
  },
  // These thresholds are our SLOs: k6 marks them as passed or failed.
  thresholds: {
    http_req_duration: [`p(95)<${SLO_P95}`],
    http_req_failed: [`rate<${MAX_ERROR_RATE}`],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  noConnectionReuse: false,
};

export default function () {
  const res = http.get(`${BASE}${TARGET}`, { timeout: '10s' });
  check(res, { 'status is 200': (r) => r.status === 200 });
}

function fmt(n, digits = 1) {
  return n === undefined || n === null ? '-' : Number(n).toFixed(digits);
}

export function handleSummary(data) {
  const m = data.metrics;
  const d = m.http_req_duration.values;
  const total = m.http_reqs.values.count;
  const rps = m.http_reqs.values.rate;
  const failRate = m.http_req_failed.values.rate;
  const failed = Math.round(failRate * total);
  const availability = (1 - failRate) * 100;
  const dropped = m.dropped_iterations ? m.dropped_iterations.values.count : 0;

  const ok = (metric) => {
    const t = m[metric].thresholds || {};
    return Object.values(t).every((x) => x.ok);
  };
  const p95ok = ok('http_req_duration');
  const availOk = ok('http_req_failed');

  const line = '='.repeat(58);
  const out = `
${line}
  Target: ${TARGET}   Planned rate: ${RATE} req/s   Duration: ${DURATION}
${line}
  Throughput (actual) : ${fmt(rps)} req/s   (total ${total} requests)
  Dropped by k6       : ${dropped}   (k6 ran out of VUs: the server cannot keep up)

  Latency (ms)        : avg ${fmt(d.avg)} | p50 ${fmt(d.med)} | p90 ${fmt(d['p(90)'])}
                        p95 ${fmt(d['p(95)'])} | p99 ${fmt(d['p(99)'])} | max ${fmt(d.max)}

  Failed requests     : ${failed}
  Availability (SLI)  : ${fmt(availability, 3)} %

  SLO  p95 < ${SLO_P95}ms         : ${p95ok ? 'PASS' : 'FAIL'}
  SLO  availability >= ${SLO_AVAIL}% : ${availOk ? 'PASS' : 'FAIL'}
${line}
`;
  return { stdout: out };
}
