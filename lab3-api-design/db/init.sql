-- Runs once, the first time the Postgres volume is created.

CREATE TABLE products (
  id          BIGSERIAL PRIMARY KEY,
  name        TEXT        NOT NULL,
  category    TEXT        NOT NULL,
  description TEXT        NOT NULL,
  price       NUMERIC(10,2) NOT NULL,
  stock       INT         NOT NULL,
  version     INT         NOT NULL DEFAULT 0,   -- for optimistic locking
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 1,000,000 products, generated inside Postgres (much faster than inserting from an app).
INSERT INTO products (name, category, description, price, stock, created_at)
SELECT 'Product #' || g,
       (ARRAY['books','electronics','home','toys','sports','beauty','garden','food'])[1 + g % 8],
       'High quality item ' || md5(g::text) || ' with fast shipping',
       round((random() * 1000)::numeric, 2),
       (random() * 500)::int,
       now() - (1000000 - g) * interval '1 second'
FROM generate_series(1, 1000000) AS g;

CREATE TABLE orders (
  id              BIGSERIAL PRIMARY KEY,
  product_id      BIGINT      NOT NULL REFERENCES products(id),
  qty             INT         NOT NULL,
  amount          NUMERIC(12,2) NOT NULL,
  run_id          TEXT,          -- which experiment run created it
  client_ref      TEXT,          -- which "purchase" on the client side it belongs to
  idempotency_key TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX orders_run_idx ON orders (run_id);

-- Idempotency: the first request with a key stores its response; repeats get the same response.
CREATE TABLE idempotency_keys (
  key        TEXT PRIMARY KEY,
  response   JSONB,              -- NULL while the first request is still being processed
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ANALYZE products;
