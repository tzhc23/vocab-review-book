FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONUTF8=1 \
    PORT=8000 \
    DB_PATH=/data/vocab.db

WORKDIR /app

COPY app.py database.py dictionary.py essay_grader.py cloud_store.py docker_entrypoint.py ./
COPY static ./static

RUN mkdir -p /data && chown 10001:10001 /data

VOLUME ["/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3)"

ENTRYPOINT ["python", "docker_entrypoint.py"]
