#!/bin/sh
# Clean state on every (re)start, then: stats side process + gunicorn as PID 1.
rm -rf /tmp/lab && mkdir -p /tmp/lab
python /app/stats_server.py &
sleep 0.3
# gunicorn = process manager; each worker is a uvicorn event loop in its own process.
# Workers are added/removed live with SIGTTIN / SIGTTOU (see stats_server.py).
exec gunicorn main:app \
  --worker-class uvicorn.workers.UvicornWorker \
  --workers "${WORKERS:-1}" \
  --bind 0.0.0.0:8000 \
  --backlog 4096 \
  --timeout 600 \
  --graceful-timeout 5 \
  --keep-alive 5
