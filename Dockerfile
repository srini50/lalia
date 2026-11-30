# Lalia: Your Voice. Your Local Store
# Starts without any keys: speech then uses the browser's own recognition, translation lines
# are not shown (the app says "key not set"), and the API accepts the app's own pages.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=3000 \
    SEED_DIR=/app/seed

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .
# Demo seed files also live outside the data volume, so a newer image always seeds its own demo.
RUN mkdir -p /app/seed && cp data/catalogue.json data/demo_seed.json /app/seed/ \
    && useradd --create-home lalia && chown -R lalia /app
USER lalia

# The SQLite database (data/lalia.db) lives here; docker-compose mounts a named volume on it.
VOLUME ["/app/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:3000/api/v1/health', timeout=4)" || exit 1

CMD ["gunicorn", "--bind", "0.0.0.0:3000", "--workers", "2", "--threads", "4", "--timeout", "90", "app:app"]
