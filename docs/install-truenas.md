# Installing OpenPantry on a TrueNAS SCALE home server (Intel N100)

OpenPantry runs fine on TrueNAS SCALE. Compatibility check:

| Requirement | OpenPantry | TrueNAS SCALE (N100) | OK? |
|---|---|---|---|
| CPU arch | Multi-arch base images (`node:22-slim`, `python:3.12-slim`); no ARM-specific code | x86-64 | ✅ |
| Runtime | Docker / Docker Compose | Built in (Docker + shell `docker compose`) | ✅ |
| Devices | None for the core app — everything is HTTP | — | ✅ |
| Storage | One volume at `/data` (SQLite + recipe images) | A regular ZFS dataset | ✅ |
| Port | 8321 (TCP) | Any free port | ✅ |

**TrueNAS CORE does not work** — it is FreeBSD and has no Docker. Check which you have:
`System > General` shows *SCALE*, or via SSH: `uname -s` → `Linux` (SCALE) or `FreeBSD` (CORE). On CORE, migrate to SCALE first or run OpenPantry in a Linux VM/jail.

The USB barcode-scanner bridge is the only piece that does *not* belong on TrueNAS: it reads the scanner via `evdev` on the machine the scanner is plugged into. Keep it on the Rock 5 (or any Linux box near the scanner) and point it at the TrueNAS IP (see [Scanner bridge](#scanner-bridge)).

## 1. Create a dataset for the app data

In the TrueNAS UI: **Datasets → Add Dataset** on your pool (here: `tank`):

- Name: `apps/openpantry` (parent `apps` created automatically)
- Leave defaults (ZFS, no special ACLs — the container runs as root)

This will hold the SQLite database, recipe images, and Ollama models if you run it. Snapshots of this dataset are your backups (ZFS snapshots are atomic, so a snapshot of an open SQLite database is consistent as long as db and WAL live in the same dataset — they do).

Via shell this is `/mnt/tank/apps/openpantry`.

## 2. Get the source onto the server

SSH into TrueNAS, then either clone the GitHub repo:

```bash
cd /mnt/tank/apps/openpantry
git clone https://github.com/NooFlo/OpenPantry.git
cd OpenPantry
```

…or, if you want the exact state of a working checkout (e.g. unpushed local commits), copy it from that machine:

```bash
# on the other machine
git bundle create /tmp/openpantry.bundle <base>..matching-catalog
scp /tmp/openpantry.bundle root@<truenas-ip>:/mnt/tank/apps/openpantry/
# on TrueNAS
cd /mnt/tank/apps/openpantry/OpenPantry
git fetch ../openpantry.bundle matching-catalog && git checkout -B matching-catalog FETCH_HEAD
```

The image is built on the server itself (the N100 handles it; the `npm ci` + Vite build takes a few minutes on first run).

## 3. Compose file with host paths

The repo's `docker-compose.yml` uses named volumes. For TrueNAS you want your dataset instead, so create `docker-compose.truenas.yml` in the repo root:

```yaml
services:
  openpantry:
    build: .
    ports:
      - "8321:8321"
    volumes:
      - /mnt/tank/apps/openpantry/data:/data
    environment:
      - OLLAMA_URL=http://ollama:11434
      - OLLAMA_MODEL=${OLLAMA_MODEL:-qwen2.5:3b-instruct}
      - IMAP_HOST=${IMAP_HOST:-}
      - IMAP_USER=${IMAP_USER:-}
      - IMAP_PASSWORD=${IMAP_PASSWORD:-}
      - IMAP_FOLDER=${IMAP_FOLDER:-INBOX}
      - IMAP_POLL_SECONDS=${IMAP_POLL_SECONDS:-60}
    depends_on:
      - ollama
    restart: unless-stopped

  ollama:
    image: ollama/ollama:latest
    volumes:
      - /mnt/tank/apps/openpantry/ollama:/root/.ollama
    restart: unless-stopped
```

Optional env vars (see `.env.example`): `HA_URL`, `HA_TOKEN`, `HA_ENTITY` to push the shopping list to Home Assistant.

If you prefer the TrueNAS **Apps UI** (Electric Eel 24.10+): *Apps → Discover → Manage Custom Apps → Install via YAML*. The UI cannot run `build:` — build the image once from the shell (`docker compose -f docker-compose.truenas.yml build`), then reference `image: openpantry-openpantry:latest` in the YAML instead of `build: .`. The shell route below is simpler and keeps updates one command.

### LLM choice on an N100

The N100 can run `qwen2.5:3b-instruct` on CPU via the bundled Ollama container, but extraction (receipts/recipes) will be slow (tens of seconds per receipt). Two alternatives:

- **Cloud model (no Ollama container needed):** in the app's *Model settings*, pick the cloud provider — any OpenAI-compatible API, defaults to Mistral's — and enter an API key. Then drop the `ollama` service and `OLLAMA_URL` from the compose file.
- **Keep Ollama elsewhere:** point `OLLAMA_URL` at any Ollama on your LAN.

## 4. (Optional) migrate your existing data

If you are moving from the Rock 5, copy its database in before the first start:

```bash
mkdir -p /mnt/tank/apps/openpantry/data
# from the laptop backup (verified 2026-11-28):
scp ~/Downloads/OpenPantry-backups/rock5-2026-11-28/pantry-live-backup.db root@<truenas-ip>:/mnt/tank/apps/openpantry/data/pantry.db
```

Recipe images (if any exist) go to `/mnt/tank/apps/openpantry/data/recipe_images/`. Start with an empty `data/` dir for a fresh install.

## 5. Start it

```bash
cd /mnt/tank/apps/openpantry/OpenPantry
docker compose -f docker-compose.truenas.yml up -d --build
```

First run only, if you use local Ollama, pull the model once:

```bash
docker compose -f docker-compose.truenas.yml exec ollama ollama pull qwen2.5:3b-instruct
```

The UI is on `http://<truenas-ip>:8321`. Both containers have `restart: unless-stopped`, so they come back after a reboot on their own.

## 6. Verify

```bash
curl -s http://localhost:8321/api/items | python3 -c 'import json,sys; print("items:", len(json.load(sys.stdin)))'
docker compose -f docker-compose.truenas.yml logs openpantry | tail
```

## Scanner bridge

The bridge daemon reads the USB scanner and talks plain HTTP to the backend, so it runs wherever the scanner is plugged in (e.g. leave it on the Rock 5):

```ini
# in the systemd unit on the scanner machine
Environment=PANTRY_URL=http://<truenas-ip>:8321
```

NFC tags, QR stickers and phone links (`http://<truenas-ip>:8321/c/<item>`) work without the bridge.

## Updates

```bash
cd /mnt/tank/apps/openpantry/OpenPantry
git pull            # or fetch from a fresh bundle of the latest local commits
docker compose -f docker-compose.truenas.yml up -d --build
```

Your data never leaves the dataset; rebuilds don't touch it.

## Backups

The database is a single file in `data/`. In TrueNAS:

1. **ZFS snapshots:** *Data Protection → Periodic Snapshot Tasks* on the `apps/openpantry` dataset (daily, 2-week retention is plenty).
2. **Off-box copy:** a *Periodic Task* (rsync or `scp`) that copies `data/pantry.db` somewhere else, or run an online backup first for a guaranteed-consistent copy:
   ```bash
   docker compose -f docker-compose.truenas.yml exec openpantry python -c \
     "import sqlite3; s=sqlite3.connect('/data/pantry.db'); d=sqlite3.connect('/data/pantry-backup.db'); s.backup(d); d.close()"
   ```

## Rollback / moving back to the Rock 5

Stop the container, copy `data/pantry.db` (plus `recipe_images/`) to the target machine's `/data`, start there. The schema is the same everywhere as long as both run the same git commit.
