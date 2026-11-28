# Hyduo — one container: the engine (FastAPI + uvicorn) serves the API, the pages (web/) and the one-click modules (oneclick/).
# Secrets (PRIVY_APP_ID, PRIVY_APP_SECRET, FT_TG_TOKEN) come from the platform's variables, never from a file in the image (.dockerignore
# drops .env). FT_DEV_AUTH is never set here (engine/guard.py refuses to start with it). The SQLite base lives on a volume at /data;
# guard.py refuses to start when /data is not a mounted, writable volume.
# The base is pinned by digest: the multi-arch index of python:3.12.12-slim-bookworm, resolved 13.11.2026 with
# `docker buildx imagetools inspect python:3.12.12-slim-bookworm`. To move to a newer base: inspect again and replace both tag and digest.
FROM python:3.12.12-slim-bookworm@sha256:593bd06efe90efa80dc4eee3948be7c0fde4134606dd40d8dd8dbcade98e669c
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1 FT_DB=/data/hyduo.db FT_ENV=prod PORT=8080
WORKDIR /app
RUN useradd --uid 10001 --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin app
COPY requirements-lock.txt .
RUN pip install --no-cache-dir --require-hashes --no-deps -r requirements-lock.txt
COPY engine/ engine/
COPY web/ web/
COPY oneclick/ oneclick/
RUN rm -rf oneclick/test oneclick/node_modules engine/__pycache__ && mkdir -p /data && chown app:app /data
WORKDIR /app/engine
EXPOSE 8080
# start.py: chown the volume, drop to uid 10001, exec uvicorn (one process, no --workers).
CMD ["python", "start.py"]
