// A fake "external API" (like a payment provider or a weather service).
// GET /delay?ms=500&fail=10  -> answers after 500ms; 10% of calls return HTTP 500.
// Node handles waiting without blocking, so this service itself is never the bottleneck.
const http = require('http');

let inflight = 0;
let peak = 0;
let served = 0;

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://local');
  if (url.pathname === '/health') return res.end('ok');
  if (url.pathname === '/stats') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ inflight, peak, served }));
    peak = inflight;
    return;
  }
  if (url.pathname !== '/delay') { res.writeHead(404); return res.end(); }

  const ms = Math.max(0, parseInt(url.searchParams.get('ms') || '500', 10));
  const fail = Math.max(0, Math.min(100, parseInt(url.searchParams.get('fail') || '0', 10)));
  inflight++;
  peak = Math.max(peak, inflight);
  setTimeout(() => {
    inflight--;
    served++;
    const failed = Math.random() * 100 < fail;
    res.writeHead(failed ? 500 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(failed ? { error: 'upstream failure' } : { ok: true, delayed_ms: ms }));
  }, ms);
}).listen(8000, () => console.log('external API on :8000'));
