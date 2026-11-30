"""
One FastAPI app, three ways of writing it (chosen by the VARIANT env var):

  async     async def + asyncpg + httpx.AsyncClient  -> correct non-blocking code.
            While a request waits for the DB/API, the event loop serves other requests.

  sync      plain def + psycopg2 + requests           -> FastAPI runs each request in a
            thread pool (40 threads by default), so concurrency = number of threads.

  blocking  async def + psycopg2 + requests           -> THE COMMON MISTAKE.
            The blocking call freezes the event loop, so the worker handles one
            request at a time (like a single PHP-FPM worker).

The app runs under gunicorn with N uvicorn worker processes (default 1, changed live
from the dashboard). Every worker is a separate process with its OWN DB pool.
Each worker writes its numbers to /tmp/lab/worker-<pid>.json; stats_server.py adds them up.
Settings (pool size, threads) come from /tmp/lab/config.json so that every worker applies them.
"""
import asyncio
import json
import os
import random
import threading
import time
from contextlib import asynccontextmanager

import anyio
import asyncpg
import httpx
import requests
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from psycopg2.pool import ThreadedConnectionPool

VARIANT = os.environ.get("VARIANT", "async")
DSN = os.environ.get("DATABASE_URL", "postgresql://lab:lab@postgres:5432/lab")
EXT_API = os.environ.get("EXT_API", "http://extapi:8000")
PRODUCTS = int(os.environ.get("PRODUCTS", "100000"))
LAB_DIR = "/tmp/lab"
CONFIG_FILE = f"{LAB_DIR}/config.json"
PID = os.getpid()

QUERY_PG = "SELECT p.id, p.name, p.price::float8 AS price FROM products p, pg_sleep(%s) WHERE p.id = %s"
QUERY_ASYNCPG = "SELECT p.id, p.name, p.price::float8 AS price FROM products p, pg_sleep($1) WHERE p.id = $2"

stats = {"inflight": 0, "peak": 0, "served": 0, "lag_ms": 0.0}
res = {"pool_size": int(os.environ.get("POOL_SIZE", "10")), "threads": int(os.environ.get("THREADS", "40"))}


def read_config():
    try:
        with open(CONFIG_FILE) as f:
            return json.load(f)
    except Exception:
        return {}


# ───────────── async resources (variant: async) ─────────────
async def make_async_pool(size):
    return await asyncpg.create_pool(DSN, min_size=size, max_size=size)


# ───────────── sync resources (variants: sync, blocking) ─────────────
class BlockingPool:
    """psycopg2 pool that WAITS when all connections are busy (instead of raising)."""

    def __init__(self, size):
        self.size = size
        self.sem = threading.BoundedSemaphore(size)
        self.pool = ThreadedConnectionPool(size, size, DSN)

    def run(self, sql, params):
        with self.sem:
            conn = self.pool.getconn()
            try:
                with conn.cursor() as cur:
                    cur.execute(sql, params)
                    row = cur.fetchone()
                conn.commit()
                return row
            finally:
                self.pool.putconn(conn)

    def in_use(self):
        return self.size - self.sem._value

    def close_later(self, delay=60):
        threading.Timer(delay, self.pool.closeall).start()


http_session = requests.Session()
http_session.mount("http://", requests.adapters.HTTPAdapter(pool_connections=10, pool_maxsize=200))


def db_sync(ms):
    row = res["sync_pool"].run(QUERY_PG, (ms / 1000, random.randint(1, PRODUCTS)))
    return {"id": row[0], "name": row[1], "price": row[2]}


def api_sync(ms, fail):
    r = http_session.get(f"{EXT_API}/delay", params={"ms": ms, "fail": fail}, timeout=30)
    return r.status_code, r.json()


async def db_async(ms):
    async with res["async_pool"].acquire() as conn:
        row = await conn.fetchrow(QUERY_ASYNCPG, ms / 1000, random.randint(1, PRODUCTS))
    return dict(row)


async def api_async(ms, fail):
    r = await res["client"].get(f"{EXT_API}/delay", params={"ms": ms, "fail": fail})
    return r.status_code, r.json()


def burn_cpu(ms):
    # Counts real CPU time of this thread (not wall-clock time), so the amount of work per
    # request stays the same even when several processes share one CPU.
    end = time.thread_time() + ms / 1000
    x = 0.0
    while time.thread_time() < end:
        for _ in range(200):
            x += random.random() ** 0.5
    return ms


async def set_pool_size(size):
    if VARIANT == "async":
        old = res.get("async_pool")
        res["async_pool"] = await make_async_pool(size)
        if old:
            asyncio.create_task(old.close())
    else:
        old = res.get("sync_pool")
        res["sync_pool"] = await anyio.to_thread.run_sync(BlockingPool, size)
        if old:
            old.close_later()
    res["pool_size"] = size


def pool_in_use():
    if VARIANT == "async":
        pool = res.get("async_pool")
        return pool.get_size() - pool.get_idle_size() if pool else 0
    pool = res.get("sync_pool")
    return pool.in_use() if pool else 0


async def reporter():
    """Every 200ms: measure event-loop lag, apply config changes, write this worker's stats."""
    os.makedirs(LAB_DIR, exist_ok=True)
    path = f"{LAB_DIR}/worker-{PID}.json"
    window_start = time.monotonic()
    while True:
        t0 = time.perf_counter()
        await asyncio.sleep(0.2)
        # If the loop was busy (blocking call or CPU work), the sleep wakes up late.
        stats["lag_ms"] = max(stats["lag_ms"], (time.perf_counter() - t0 - 0.2) * 1000)

        cfg = read_config()
        try:
            if cfg.get("pool_size") and cfg["pool_size"] != res["pool_size"]:
                await set_pool_size(int(cfg["pool_size"]))
            if cfg.get("threads") and cfg["threads"] != res["threads"]:
                res["threads"] = int(cfg["threads"])
                anyio.to_thread.current_default_thread_limiter().total_tokens = res["threads"]
        except Exception as e:
            print(f"[{PID}] config apply failed: {e}", flush=True)

        limiter = anyio.to_thread.current_default_thread_limiter()
        data = {
            "pid": PID, "ts": time.time(), "variant": VARIANT,
            "inflight": stats["inflight"], "peak": stats["peak"], "served": stats["served"],
            "lag_ms": round(stats["lag_ms"], 1),
            "pool_size": res["pool_size"], "pool_in_use": pool_in_use(),
            "threads": limiter.total_tokens, "threads_busy": limiter.borrowed_tokens,
        }
        tmp = f"{path}.tmp"
        with open(tmp, "w") as f:
            json.dump(data, f)
        os.replace(tmp, path)

        if time.monotonic() - window_start >= 1.0:  # peak and lag are "max over the last second"
            window_start = time.monotonic()
            stats["peak"] = stats["inflight"]
            stats["lag_ms"] = 0.0


# ───────────── app ─────────────
@asynccontextmanager
async def lifespan(app):
    cfg = read_config()
    res["pool_size"] = int(cfg.get("pool_size", res["pool_size"]))
    res["threads"] = int(cfg.get("threads", res["threads"]))
    anyio.to_thread.current_default_thread_limiter().total_tokens = res["threads"]
    for attempt in range(60):
        try:
            if VARIANT == "async":
                # A high connection limit, so the HTTP client is not the bottleneck.
                res["client"] = httpx.AsyncClient(timeout=30, limits=httpx.Limits(max_connections=2000, max_keepalive_connections=200))
            await set_pool_size(res["pool_size"])
            break
        except Exception as e:  # DB not ready yet
            print(f"[{PID}] waiting for postgres: {e}", flush=True)
            await asyncio.sleep(1)
    task = asyncio.create_task(reporter())
    yield
    task.cancel()
    try:
        os.remove(f"{LAB_DIR}/worker-{PID}.json")
    except OSError:
        pass


app = FastAPI(lifespan=lifespan)


@app.middleware("http")
async def count_inflight(request: Request, call_next):
    if request.url.path in ("/health", "/stats"):
        return await call_next(request)
    stats["inflight"] += 1
    stats["peak"] = max(stats["peak"], stats["inflight"])
    try:
        return await call_next(request)
    finally:
        stats["inflight"] -= 1
        stats["served"] += 1


def api_response(status, body, ms):
    return JSONResponse({"app": f"fastapi-{VARIANT}", "pid": PID, "api_ms": ms, "upstream_status": status, "upstream": body},
                        status_code=200 if status < 400 else 502)


if VARIANT == "async":
    @app.get("/db")
    async def db(ms: int = 200):
        return {"app": "fastapi-async", "pid": PID, "db_ms": ms, "product": await db_async(ms)}

    @app.get("/api")
    async def api(ms: int = 500, fail: int = 0):
        status, body = await api_async(ms, fail)
        return api_response(status, body, ms)

    @app.get("/cpu")
    async def cpu(ms: int = 20):
        return {"app": "fastapi-async", "pid": PID, "cpu_ms": burn_cpu(ms)}  # CPU work blocks the loop: async cannot help

elif VARIANT == "sync":
    @app.get("/db")
    def db(ms: int = 200):
        return {"app": "fastapi-sync", "pid": PID, "db_ms": ms, "product": db_sync(ms)}

    @app.get("/api")
    def api(ms: int = 500, fail: int = 0):
        status, body = api_sync(ms, fail)
        return api_response(status, body, ms)

    @app.get("/cpu")
    def cpu(ms: int = 20):
        return {"app": "fastapi-sync", "pid": PID, "cpu_ms": burn_cpu(ms)}

else:  # blocking: async def, but calls blocking libraries -> freezes the event loop
    @app.get("/db")
    async def db(ms: int = 200):
        return {"app": "fastapi-blocking", "pid": PID, "db_ms": ms, "product": db_sync(ms)}

    @app.get("/api")
    async def api(ms: int = 500, fail: int = 0):
        status, body = api_sync(ms, fail)
        return api_response(status, body, ms)

    @app.get("/cpu")
    async def cpu(ms: int = 20):
        return {"app": "fastapi-blocking", "pid": PID, "cpu_ms": burn_cpu(ms)}


@app.get("/health")
async def health():
    return {"status": "ok", "variant": VARIANT, "pid": PID}
