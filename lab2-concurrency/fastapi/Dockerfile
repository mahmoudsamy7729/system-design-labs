FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py stats_server.py start.sh ./
RUN sed -i 's/\r$//' start.sh && chmod +x start.sh
EXPOSE 8000 8001
# gunicorn manages N uvicorn workers (WORKERS, default 1; changed live from the dashboard).
CMD ["/app/start.sh"]
