#!/bin/sh
# OpenPantry quick installer for TrueNAS SCALE (and any Docker host).
#
# Pulls the prebuilt image from GitHub Container Registry — no source code,
# no build step. Data lands in <data-dir>/data (one SQLite file + recipe
# images) and survives every update.
#
# Usage:
#   sh install-truenas.sh [data-dir]          # default: current directory
#   sh install-truenas.sh --no-ollama [dir]   # cloud-LLM install, no Ollama container
#
# Fresh from GitHub (from the data directory you want it in):
#   curl -fsSL https://raw.githubusercontent.com/NooFlo/OpenPantry/matching-catalog/scripts/install-truenas.sh | sh
set -eu

IMAGE=ghcr.io/noflo/openpantry:latest
OLLAMA=yes
PRINT_COMPOSE=no
while :; do
  case "${1:-}" in
    -h|--help)
      sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    --print-compose)
      PRINT_COMPOSE=yes
      shift ;;
    --no-ollama)
      OLLAMA=no
      shift ;;
    *)
      break ;;
  esac
done
DATA_DIR="${1:-$PWD}"
if [ "$PRINT_COMPOSE" = yes ]; then DATA_DIR=$(mktemp -d); fi

mkdir -p "$DATA_DIR/data"
cd "$DATA_DIR"

if [ "$OLLAMA" = yes ]; then
  OLLAMA_ENV='      - OLLAMA_URL=http://ollama:11434
      - OLLAMA_MODEL=${OLLAMA_MODEL:-qwen2.5:3b-instruct}'
  OLLAMA_SVC='
  ollama:
    image: ollama/ollama:latest
    volumes:
      - ./ollama:/root/.ollama
    restart: unless-stopped'
else
  OLLAMA_ENV=''
  OLLAMA_SVC=''
fi

cat > docker-compose.yml <<EOF
services:
  openpantry:
    image: $IMAGE
    ports:
      - "8321:8321"
    volumes:
      - ./data:/data
    environment:
$OLLAMA_ENV
      - IMAP_HOST=\${IMAP_HOST:-}
      - IMAP_USER=\${IMAP_USER:-}
      - IMAP_PASSWORD=\${IMAP_PASSWORD:-}
      - IMAP_FOLDER=\${IMAP_FOLDER:-INBOX}
      - IMAP_POLL_SECONDS=\${IMAP_POLL_SECONDS:-60}
    restart: unless-stopped$OLLAMA_SVC
EOF

if [ "$PRINT_COMPOSE" = yes ]; then
  cat docker-compose.yml
  rm -f docker-compose.yml
  exit 0
fi

echo "==> Starting OpenPantry in $DATA_DIR (image pull on first run)..."
docker compose up -d

if [ "$OLLAMA" = yes ]; then
  echo "==> Pulling the local LLM once (a few GB, one time only)..."
  docker compose exec -T ollama ollama pull qwen2.5:3b-instruct >/dev/null &
fi

echo "==> Waiting for the API..."
n=0
until curl -sf http://localhost:8321/api/items >/dev/null 2>&1; do
  n=$((n + 1))
  [ "$n" -gt 60 ] && { echo "API did not come up — check: docker compose logs openpantry"; exit 1; }
  sleep 2
done

echo "==> OpenPantry is up:"
curl -s http://localhost:8321/api/items | python3 -c 'import json,sys; print("    items in pantry:", len(json.load(sys.stdin)))'
echo "    UI: http://$(hostname):8321"
echo "    Data dir: $DATA_DIR/data  (back up pantry.db here)"
echo "    Updates: cd $DATA_DIR && docker compose pull && docker compose up -d"
