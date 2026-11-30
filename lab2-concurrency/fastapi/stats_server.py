"""
Small side process (port 8001) next to gunicorn, in the same container.
It is a separate process, so it keeps answering even when a worker's event loop is frozen.

  GET  /stats                  -> numbers from all workers added up
  POST /admin/workers?n=4      -> add/remove gunicorn workers live (SIGTTIN / SIGTTOU to the master)
  POST /admin/pool?size=10     -> DB pool size PER WORKER (every worker applies it)
  POST /admin/threads?n=40     -> thread pool size PER WORKER (sync variant)
"""
import glob
import json
import os
import signal
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

LAB_DIR = "/tmp/lab"
CONFIG_FILE = f"{LAB_DIR}/config.json"
MASTER_PID = 1  # gunicorn runs as PID 1 (exec in start.sh)


def read_config():
    try:
        with open(CONFIG_FILE) as f:
            return json.load(f)
    except Exception:
        return {}


def write_config(**changes):
    cfg = read_config()
    cfg.update(changes)
    tmp = CONFIG_FILE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(cfg, f)
    os.replace(tmp, CONFIG_FILE)
    return cfg


def worker_pids():
    """gunicorn worker processes = children of the master whose command line mentions gunicorn."""
    pids = []
    for d in os.listdir("/proc"):
        if not d.isdigit() or int(d) in (MASTER_PID, os.getpid()):
            continue
        try:
            with open(f"/proc/{d}/stat") as f:
                ppid = int(f.read().rsplit(")", 1)[1].split()[1])
            with open(f"/proc/{d}/cmdline", "rb") as f:
                cmd = f.read()
            if ppid == MASTER_PID and b"gunicorn" in cmd:
                pids.append(int(d))
        except (OSError, IndexError, ValueError):
            pass
    return pids


def collect():
    now = time.time()
    alive = set(worker_pids())
    workers = []
    for path in glob.glob(f"{LAB_DIR}/worker-*.json"):
        try:
            with open(path) as f:
                w = json.load(f)
        except Exception:
            continue
        if w["pid"] not in alive:
            try:
                os.remove(path)
            except OSError:
                pass
            continue
        w["age_s"] = round(now - w["ts"], 2)
        workers.append(w)
    cfg = read_config()
    total = lambda k: sum(w.get(k, 0) for w in workers)
    # A worker whose stats file is older than 2s could not even run its reporter: frozen.
    frozen = sum(1 for w in workers if w["age_s"] > 2)
    blocked = sum(1 for w in workers if w["age_s"] > 2 or w.get("lag_ms", 0) > 500)
    return {
        "workers": len(alive),
        "workers_reporting": len(workers),
        "frozen": frozen,
        "blocked": blocked,
        "inflight": total("inflight"),
        "peak": total("peak"),
        "served": total("served"),
        "lag_ms": max([w.get("lag_ms", 0) for w in workers] + [(w["age_s"] * 1000) for w in workers if w["age_s"] > 2] or [0]),
        "pool_size": cfg.get("pool_size"),
        "pool_total": cfg.get("pool_size", 0) * len(alive),
        "pool_in_use": total("pool_in_use"),
        "threads": cfg.get("threads"),
        "threads_busy": total("threads_busy"),
        "per_worker": sorted(workers, key=lambda w: w["pid"]),
    }


def set_workers(n):
    n = max(1, min(32, n))
    current = len(worker_pids())
    sig = signal.SIGTTIN if n > current else signal.SIGTTOU
    for _ in range(abs(n - current)):
        os.kill(MASTER_PID, sig)
        time.sleep(0.3)  # gunicorn queues at most 5 signals at a time
    deadline = time.time() + 30
    while time.time() < deadline and len(worker_pids()) != n:
        time.sleep(0.2)
    return {"workers": len(worker_pids())}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if urlparse(self.path).path == "/stats":
            return self.reply(200, collect())
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        try:
            if u.path == "/admin/workers":
                return self.reply(200, set_workers(int(q["n"])))
            if u.path == "/admin/pool":
                return self.reply(200, write_config(pool_size=max(1, min(200, int(q["size"])))))
            if u.path == "/admin/threads":
                return self.reply(200, write_config(threads=max(1, min(1000, int(q["n"])))))
        except (KeyError, ValueError) as e:
            return self.reply(400, {"error": str(e)})
        self.reply(404, {"error": "not found"})


if __name__ == "__main__":
    os.makedirs(LAB_DIR, exist_ok=True)
    write_config(pool_size=int(os.environ.get("POOL_SIZE", "10")), threads=int(os.environ.get("THREADS", "40")))
    ThreadingHTTPServer(("0.0.0.0", 8001), Handler).serve_forever()
