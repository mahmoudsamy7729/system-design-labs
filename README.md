# System Design Labs

Hands-on labs for learning software architecture and system design **by measuring things yourself**,
not only reading about them. Each lab is a small system that runs on your machine with Docker,
with a live dashboard to break it, scale it, and watch what happens.

Built alongside the course *Software Architecture & Design of Modern Large Scale Systems* (Udemy),
one lab per course section.

> 🇪🇬 لابات عملية لكورس الـ System Design: كل lab سيستم صغير بيشتغل على Docker، ومعاه dashboard
> تكسّره وتعمله scale وتشوف اللي بيحصل بعينك. الشرح جوه كل lab بالعربي.

## Labs

| Lab | Course section | What you test | Dashboard |
|---|---|---|---|
| [Lab 1 · Quality Attributes](lab1-quality-attributes/) | 3. Quality Attributes | Performance, scalability, availability, fault tolerance, SLO/SLI, retries, load shedding, cascading failures | http://localhost:8090 |
| [Lab 2 · Concurrency Models](lab2-concurrency/) | 3 → 4 (bonus) | Laravel (PHP-FPM, blocking) vs FastAPI (async): workers, threads, DB pools, event loop blocking, CPU vs I/O | http://localhost:8091 |
| [Lab 3 · API Design](lab3-api-design/) | 4. API Design | REST vs gRPC, offset vs cursor pagination, race conditions (locking), idempotency keys | http://localhost:8092 |

Each lab has its own README (Arabic) with the scenarios, how to run them, and the results measured on a real machine.

## Requirements

- Docker Desktop (Windows / macOS / Linux) with **~6–8 GB RAM** available
- Nothing else: every service, load generator, and dashboard runs in containers

## Run a lab

```bash
cd lab1-quality-attributes
docker compose up -d --build --wait
# open the dashboard (see the table above)
docker compose down        # when you are done
```

Running all labs at the same time works, but it is heavier. Stop the ones you are not using.

## How the labs are built

- **Apps:** Node.js, Laravel (PHP-FPM), FastAPI (Python), gRPC, Nginx, Postgres
- **Dashboards:** a small Node.js control service per lab. It generates load (constant arrival rate),
  reads server internals (PHP-FPM status, event-loop lag, DB pools, `pg_stat_activity`, Docker stats),
  changes knobs live (workers, pools, CPUs, retries...), and streams everything to the browser with Server-Sent Events.
- **No real secrets:** passwords and keys in the compose files are local lab values only.
