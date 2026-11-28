#!/bin/sh
# LOCAL run only: ./run.sh -> http://127.0.0.1:8780
# Loads ./.env (Privy keys etc., chmod 600, never committed or copied into an image — .dockerignore) into the environment.
# FT_DEV_AUTH=1 lets requests from 127.0.0.1 sign in with an X-Dev-Wallet header (testing the cabinet without Privy). Never on a server:
# the Dockerfile starts uvicorn itself and never sets it.
cd "$(dirname "$0")"
if [ -f .env ]; then set -a; . ./.env; set +a; fi
cd engine && FT_DEV_AUTH="${FT_DEV_AUTH:-1}" exec ../.venv/bin/uvicorn server:app --host 127.0.0.1 --port "${PORT:-8780}" --log-level warning
