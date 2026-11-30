"""
gRPC API (grpcio asyncio + asyncpg): same queries and data as the REST API,
but the contract is catalog.proto and the payload is binary Protobuf over HTTP/2.
"""
import asyncio
import os
import random

import asyncpg
import grpc

import catalog_pb2
import catalog_pb2_grpc

DSN = os.environ.get("DATABASE_URL", "postgresql://lab:lab@postgres:5432/lab")
POOL_SIZE = int(os.environ.get("POOL_SIZE", "30"))
COLS = "id, name, category, description, price::float8 AS price, stock, created_at"


def to_pb(r):
    return catalog_pb2.Product(
        id=r["id"], name=r["name"], category=r["category"], description=r["description"],
        price=r["price"], stock=r["stock"], created_at=int(r["created_at"].timestamp() * 1000),
    )


def maybe_compress(context):
    # The client asks for gzip-compressed responses with the metadata header x-compress: 1
    if dict(context.invocation_metadata()).get("x-compress") == "1":
        context.set_compression(grpc.Compression.Gzip)


class Catalog(catalog_pb2_grpc.CatalogServicer):
    def __init__(self, pool):
        self.pool = pool

    async def GetProduct(self, request, context):
        maybe_compress(context)
        row = await self.pool.fetchrow(f"SELECT {COLS} FROM products WHERE id = $1", request.id)
        if not row:
            await context.abort(grpc.StatusCode.NOT_FOUND, "not found")
        return to_pb(row)

    async def ListProducts(self, request, context):
        maybe_compress(context)
        limit = max(1, min(1000, request.limit or 10))
        start = random.randint(1, 1_000_000 - limit)
        rows = await self.pool.fetch(f"SELECT {COLS} FROM products WHERE id >= $1 ORDER BY id LIMIT $2", start, limit)
        return catalog_pb2.ProductList(items=[to_pb(r) for r in rows])


async def main():
    for _ in range(120):
        try:
            pool = await asyncpg.create_pool(DSN, min_size=POOL_SIZE, max_size=POOL_SIZE)
            break
        except Exception as e:
            print(f"waiting for postgres: {e}", flush=True)
            await asyncio.sleep(1)
    server = grpc.aio.server(options=[
        ("grpc.max_concurrent_streams", 2000),
        ("grpc.max_send_message_length", 64 * 1024 * 1024),
    ])
    catalog_pb2_grpc.add_CatalogServicer_to_server(Catalog(pool), server)
    server.add_insecure_port("[::]:50051")
    await server.start()
    print("gRPC server on :50051", flush=True)
    await server.wait_for_termination()


if __name__ == "__main__":
    asyncio.run(main())
