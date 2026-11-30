"""
REST API (FastAPI + asyncpg) for Lab 3.

  Products (REST vs gRPC comparison)
    GET  /products/{id}                 one product
    GET  /products?limit=100            a list of products (JSON)

  Pagination (newest first)
    GET  /pages/offset?offset=0&limit=20     OFFSET pagination: "skip N rows"
    GET  /pages/cursor?before=ID&limit=20    CURSOR (keyset) pagination: "rows older than this id"

  Orders (race conditions + idempotency)
    POST /orders?mode=naive|atomic|for_update|optimistic&delay_ms=20&payment_ms=0
         header Idempotency-Key: <key>   (optional)
"""
import asyncio
import json
import os
import random
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Optional

import asyncpg
from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

DSN = os.environ.get("DATABASE_URL", "postgresql://lab:lab@postgres:5432/lab")
POOL_SIZE = int(os.environ.get("POOL_SIZE", "30"))
COLS = "id, name, category, description, price::float8 AS price, stock, created_at"

db = {}


class Product(BaseModel):
    id: int
    name: str
    category: str
    description: str
    price: float
    stock: int
    created_at: datetime


class ProductList(BaseModel):
    items: list[Product]


class OffsetPage(BaseModel):
    items: list[Product]
    offset: int
    next_offset: int


class CursorPage(BaseModel):
    items: list[Product]
    next_cursor: Optional[int]


class OrderIn(BaseModel):
    product_id: int
    qty: int = 1
    run_id: Optional[str] = None
    client_ref: Optional[str] = None


@asynccontextmanager
async def lifespan(app):
    for _ in range(120):
        try:
            db["pool"] = await asyncpg.create_pool(DSN, min_size=POOL_SIZE, max_size=POOL_SIZE)
            break
        except Exception as e:  # Postgres still starting / seeding
            print(f"waiting for postgres: {e}", flush=True)
            await asyncio.sleep(1)
    yield
    await db["pool"].close()


app = FastAPI(lifespan=lifespan)
# Compresses responses > 500 bytes when the client sends "Accept-Encoding: gzip".
app.add_middleware(GZipMiddleware, minimum_size=500)


async def max_id():
    return await db["pool"].fetchval("SELECT max(id) FROM products")


@app.get("/health")
async def health():
    return {"status": "ok"}


# ───────────── products ─────────────
@app.get("/products/{product_id}", response_model=Product)
async def get_product(product_id: int):
    row = await db["pool"].fetchrow(f"SELECT {COLS} FROM products WHERE id = $1", product_id)
    if not row:
        raise HTTPException(404, "not found")
    return dict(row)


@app.get("/products", response_model=ProductList)
async def list_products(limit: int = 10):
    limit = max(1, min(1000, limit))
    start = random.randint(1, 1_000_000 - limit)
    rows = await db["pool"].fetch(f"SELECT {COLS} FROM products WHERE id >= $1 ORDER BY id LIMIT $2", start, limit)
    return {"items": [dict(r) for r in rows]}


# ───────────── pagination ─────────────
@app.get("/pages/offset", response_model=OffsetPage)
async def page_offset(offset: int = 0, limit: int = 20):
    # Postgres must walk past `offset` rows and throw them away: slower the deeper you go.
    rows = await db["pool"].fetch(f"SELECT {COLS} FROM products ORDER BY id DESC OFFSET $1 LIMIT $2", offset, limit)
    return {"items": [dict(r) for r in rows], "offset": offset, "next_offset": offset + len(rows)}


@app.get("/pages/cursor", response_model=CursorPage)
async def page_cursor(before: Optional[int] = None, limit: int = 20):
    # Jumps straight to the right place with the primary key index: same speed at any depth.
    if before is None:
        rows = await db["pool"].fetch(f"SELECT {COLS} FROM products ORDER BY id DESC LIMIT $1", limit)
    else:
        rows = await db["pool"].fetch(f"SELECT {COLS} FROM products WHERE id < $1 ORDER BY id DESC LIMIT $2", before, limit)
    return {"items": [dict(r) for r in rows], "next_cursor": rows[-1]["id"] if rows else None}


@app.get("/admin/max-id")
async def get_max_id():
    return {"max_id": await max_id()}


@app.post("/products/insert")
async def insert_products(n: int = 1):
    """Simulates other users adding products (new rows go to the top of a newest-first list)."""
    rows = await db["pool"].fetch(
        "INSERT INTO products (name, category, description, price, stock) "
        "SELECT 'New product ' || g, 'new', 'just added', 9.99, 10 FROM generate_series(1, $1) g RETURNING id",
        max(1, min(1000, n)),
    )
    return {"ids": [r["id"] for r in rows]}


class IdList(BaseModel):
    ids: list[int]


@app.post("/products/delete")
async def delete_products(body: IdList):
    """Simulates other users deleting products."""
    rows = await db["pool"].fetch(
        "DELETE FROM products p WHERE p.id = ANY($1::bigint[]) AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.product_id = p.id) RETURNING id",
        body.ids,
    )
    return {"deleted": [r["id"] for r in rows]}


class IdRange(BaseModel):
    from_id: int
    to_id: int


@app.post("/products/exists")
async def existing_ids(body: IdRange):
    rows = await db["pool"].fetch("SELECT id FROM products WHERE id BETWEEN $1 AND $2", body.from_id, body.to_id)
    return {"ids": [r["id"] for r in rows]}


# ───────────── orders ─────────────
def result(status, **extra):
    return {"status": status, **extra}


async def place_order(o: OrderIn, mode: str, delay: float, idem_key: Optional[str]):
    pool = db["pool"]
    async with pool.acquire() as c:
        if mode == "naive":
            # READ ... (app logic) ... WRITE the value we read. Two requests can read the same stock.
            row = await c.fetchrow("SELECT stock, price::float8 AS price FROM products WHERE id = $1", o.product_id)
            await asyncio.sleep(delay)
            if row["stock"] < o.qty:
                return result("sold_out")
            await c.execute("UPDATE products SET stock = $2 WHERE id = $1", o.product_id, row["stock"] - o.qty)
            oid = await c.fetchval(
                "INSERT INTO orders (product_id, qty, amount, run_id, client_ref, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
                o.product_id, o.qty, row["price"] * o.qty, o.run_id, o.client_ref, idem_key)
            return result("ok", order_id=oid)

        if mode == "atomic":
            # The check and the write are ONE statement: the DB does it safely.
            await asyncio.sleep(delay)
            async with c.transaction():
                row = await c.fetchrow(
                    "UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock >= $2 RETURNING price::float8 AS price",
                    o.product_id, o.qty)
                if not row:
                    return result("sold_out")
                oid = await c.fetchval(
                    "INSERT INTO orders (product_id, qty, amount, run_id, client_ref, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
                    o.product_id, o.qty, row["price"] * o.qty, o.run_id, o.client_ref, idem_key)
            return result("ok", order_id=oid)

        if mode == "for_update":
            # Pessimistic lock: lock the row, others WAIT until we commit.
            async with c.transaction():
                row = await c.fetchrow("SELECT stock, price::float8 AS price FROM products WHERE id = $1 FOR UPDATE", o.product_id)
                await asyncio.sleep(delay)
                if row["stock"] < o.qty:
                    return result("sold_out")
                await c.execute("UPDATE products SET stock = stock - $2 WHERE id = $1", o.product_id, o.qty)
                oid = await c.fetchval(
                    "INSERT INTO orders (product_id, qty, amount, run_id, client_ref, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
                    o.product_id, o.qty, row["price"] * o.qty, o.run_id, o.client_ref, idem_key)
            return result("ok", order_id=oid)

        if mode == "optimistic":
            # Optimistic lock: no waiting. Write only if nobody changed the row (same version), else retry.
            for attempt in range(30):
                row = await c.fetchrow("SELECT stock, version, price::float8 AS price FROM products WHERE id = $1", o.product_id)
                if row["stock"] < o.qty:
                    return result("sold_out", retries=attempt)
                await asyncio.sleep(delay)
                async with c.transaction():
                    ok = await c.fetchval(
                        "UPDATE products SET stock = stock - $2, version = version + 1 WHERE id = $1 AND version = $3 RETURNING id",
                        o.product_id, o.qty, row["version"])
                    if ok:
                        oid = await c.fetchval(
                            "INSERT INTO orders (product_id, qty, amount, run_id, client_ref, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
                            o.product_id, o.qty, row["price"] * o.qty, o.run_id, o.client_ref, idem_key)
                        return result("ok", order_id=oid, retries=attempt)
                await asyncio.sleep(random.uniform(0, 0.01))  # small jitter before retrying
            return result("conflict", retries=30)

    raise HTTPException(400, f"unknown mode {mode}")


@app.post("/orders")
async def create_order(o: OrderIn, mode: str = "atomic", delay_ms: int = 0, payment_ms: int = 0,
                       idempotency_key: Optional[str] = Header(None)):
    pool = db["pool"]
    if idempotency_key:
        # Claim the key. Only the first request with this key gets to create the order.
        claimed = await pool.fetchval(
            "INSERT INTO idempotency_keys (key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING key", idempotency_key)
        if not claimed:
            stored = await pool.fetchval("SELECT response FROM idempotency_keys WHERE key = $1", idempotency_key)
            if stored is None:  # the first request is still running
                return JSONResponse({"status": "in_progress", "replay": True}, status_code=409)
            body = json.loads(stored)
            body["replay"] = True  # same answer as the first time, no new order
            return JSONResponse(body, status_code=200 if body["status"] == "ok" else 409)

    res = await place_order(o, mode, delay_ms / 1000, idempotency_key)

    if payment_ms:
        # A slow payment provider AFTER the order is saved. If the client times out here,
        # the order exists, but the client does not know it.
        await asyncio.sleep(payment_ms / 1000)

    if idempotency_key:
        await pool.execute("UPDATE idempotency_keys SET response = $2 WHERE key = $1", idempotency_key, json.dumps(res))
    return JSONResponse(res, status_code=200 if res["status"] == "ok" else 409)


@app.post("/admin/stock/{product_id}")
async def set_stock(product_id: int, stock: int):
    await db["pool"].execute("UPDATE products SET stock = $2, version = 0 WHERE id = $1", product_id, stock)
    return {"product_id": product_id, "stock": stock}


@app.get("/admin/run/{run_id}")
async def run_summary(run_id: str):
    row = await db["pool"].fetchrow(
        "SELECT count(*) AS orders, coalesce(sum(qty),0) AS qty, coalesce(sum(amount),0)::float8 AS amount, "
        "count(DISTINCT client_ref) AS refs FROM orders WHERE run_id = $1", run_id)
    per_ref = await db["pool"].fetch(
        "SELECT client_ref, count(*) AS n FROM orders WHERE run_id = $1 AND client_ref IS NOT NULL GROUP BY client_ref", run_id)
    return {**dict(row), "per_ref": {r["client_ref"]: r["n"] for r in per_ref}}
