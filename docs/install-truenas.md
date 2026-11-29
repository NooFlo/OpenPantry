# OpenPantry on TrueNAS SCALE — step-by-step install

OpenPantry runs as two plain Docker containers and stores everything (SQLite + recipe images) in one folder, which makes it a clean fit for a TrueNAS SCALE home server. Verified requirements:

| Requirement | OpenPantry needs | TrueNAS SCALE (N100) has | OK? |
|---|---|---|---|
| CPU arch | Multi-arch base images (`node:22-slim`, `python:3.12-slim`), no ARM-only code | x86-64 | ✅ |
| Runtime | Docker + Compose | Built in | ✅ |
| Devices | None for the core app (the USB scanner bridge can itself run containerized — Step 7) | `/dev/input` available | ✅ |
| Storage | One volume mounted at `/data` | A ZFS dataset | ✅ |
| Port | 8321/TCP | Any free port | ✅ |

**TrueNAS CORE does not work** — it is FreeBSD with no Docker. Check first: UI shows *SCALE* under the logo, or run `uname -s` over SSH — `Linux` = SCALE (good), `FreeBSD` = CORE (migrate to SCALE or run OpenPantry in a Linux VM).

The steps below use the TrueNAS **shell** (`System → Advanced → Shell` in the UI, or SSH) because it is the only route that can build the image from source. Everything else (datasets, snapshots, scheduled tasks) is done in the UI. Expect ~10 minutes of your time plus a first build of a few minutes on the N100.

---

## Step 0 — Enable SSH

Only needed if you'll work from your laptop instead of the web-shell.

1. **System → Services** → find *SSH* → toggle **Running** and click the pencil to edit.
2. Under *SSH Settings* tick **Login as Root with Password** (or add your key), then **Save**.

## Step 1 — Create the dataset for app data

1. **Datasets** (left menu) → select your pool (here `tank`) → **Add Dataset**.
2. *Name*: `apps` → leave everything default → **Create Dataset**.
3. Select the new `apps` dataset → **Add Dataset** again → *Name*: `openpantry` → **Create Dataset**.

This gives you `/mnt/tank/apps/openpantry` — database, recipe images and (optionally) Ollama models will live here. It's a normal dataset, so TrueNAS snapshot tasks can back it up.

## Step 2 — Get the source code

In the shell:

```bash
cd /mnt/tank/apps/openpantry
git clone https://github.com/NooFlo/OpenPantry.git
cd OpenPantry
```

Fresh from GitHub you get the newest released state. If your laptop has unpushed commits, either push them first or carry them over as a bundle:

```bash
# on the laptop
git bundle create /tmp/openpantry.bundle <base>..matching-catalog
scp /tmp/openpantry.bundle root@<truenas-ip>:/mnt/tank/apps/openpantry/
# on TrueNAS, inside /mnt/tank/apps/openpantry/OpenPantry
git fetch ../openpantry.bundle matching-catalog && git checkout -B matching-catalog FETCH_HEAD
```

## Step 3 — Create the TrueNAS compose file

The repo's `docker-compose.yml` uses named Docker volumes; on TrueNAS you want your dataset instead. Create `docker-compose.truenas.yml` next to it:

```bash
cat > docker-compose.truenas.yml <<'EOF'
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
EOF
```

**LLM choice on an N100:** with the compose above, receipt/recipe extraction runs `qwen2.5:3b-instruct` on the N100's CPU — works, but takes tens of seconds per receipt. Faster: skip local Ollama entirely and use a cloud model (any OpenAI-compatible API, defaults to Mistral) — in the app under *Model settings*. If you go cloud-only, delete the `ollama:` service, the `depends_on:` block and the `OLLAMA_URL` line before the next step.

Optional env vars (see `.env.example`): `HA_URL`, `HA_TOKEN`, `HA_ENTITY` to push the shopping list to Home Assistant.

## Step 4 — (migrating from the Rock 5?) copy your data in

Do this **before** the first start, otherwise skip to Step 5.

```bash
mkdir -p /mnt/tank/apps/openpantry/data
# from the laptop that holds the verified Rock 5 backup:
# scp ~/Downloads/OpenPantry-backups/rock5-2026-11-28/pantry-live-backup.db root@<truenas-ip>:/mnt/tank/apps/openpantry/data/pantry.db
```

Recipe images (if you have any) belong in `/mnt/tank/apps/openpantry/data/recipe_images/`. The schema matches as long as the Rock 5 ran the same git commit.

## Step 5 — Build and start

```bash
cd /mnt/tank/apps/openpantry/OpenPantry
docker compose -f docker-compose.truenas.yml up -d --build
```

If you keep local Ollama, pull the model once (a few GB, one-time):

```bash
docker compose -f docker-compose.truenas.yml exec ollama ollama pull qwen2.5:3b-instruct
```

Both services use `restart: unless-stopped`, so they also come back by themselves after a TrueNAS reboot.

## Step 6 — Verify

```bash
curl -s http://localhost:8321/api/items | python3 -c 'import json,sys; print("items:", len(json.load(sys.stdin)))'
docker compose -f docker-compose.truenas.yml ps
docker compose -f docker-compose.truenas.yml logs openpantry | tail -5
```

Expect `items: 0` (fresh) or your migrated count, both containers `Up`, and no tracebacks in the log. Then open the app on any device in the LAN:

> **http://\<truenas-ip\>:8321**

## Step 7 — Connect the USB scanner dongle (two options)

The USB barcode daemon reads the scanner with `evdev`, so it runs on the machine the dongle is plugged into. You have two options:

**Option A — dongle on the TrueNAS server (containerized bridge).** The bridge is pure Python + `evdev`, and TrueNAS exposes USB HID devices as `/dev/input/event*`, so it runs as a third compose service without touching the TrueNAS host:

1. Plug the scanner's USB dongle into a free USB port.
2. Check TrueNAS sees it (wedge scanners enumerate as keyboards):
   ```bash
   ls /dev/input/          # event devices should be listed
   grep -B1 -A4 'N: Name' /proc/bus/input/devices   # the scanner shows up here
   ```
3. Add the service from [`scanner-bridge/Dockerfile`](../scanner-bridge/Dockerfile) to `docker-compose.truenas.yml`:
   ```yaml
     barcode-bridge:
       build: ./scanner-bridge
       environment:
         - PANTRY_URL=http://openpantry:8321
       volumes:
         - /mnt/tank/apps/openpantry/bridge:/var/lib/barcode-bridge
         - /dev/input:/dev/input
       device_cgroup_rules:
         - "c 13:* rmw"
       restart: unless-stopped
   ```
4. `docker compose -f docker-compose.truenas.yml up -d --build barcode-bridge`
5. Scan something and watch it arrive: `docker compose -f docker-compose.truenas.yml logs -f barcode-bridge`

Notes: the container reaches the backend by service name (`http://openpantry:8321` — same compose network). The mode file persists in the dataset (`.../bridge/mode`). The bridge is passive (no input grab), so scans still land as keystrokes wherever a keyboard focus is — on TrueNAS nobody is typing, so this is a non-issue. If the dongle was already plugged in but the container predates it, or it was re-plugged, restart the bridge service; if you see permission errors on `/dev/input/event*`, add `privileged: true` to the service.

**Option B — dongle stays on another Linux box (e.g. the Rock 5).** The bridge there only needs to point at the new server — in its systemd unit:

```ini
Environment=PANTRY_URL=http://<truenas-ip>:8321
```

then `systemctl daemon-reload && systemctl restart barcode-bridge`.

NFC tags, QR stickers and phone links (`/c/<item>`) reach the backend over HTTP directly and work in both options.

## Step 8 — Set up backups

1. **Data Protection → Periodic Snapshot Tasks → Add**:
   - *Dataset*: `tank/apps/openpantry` · *Recursive*: on
   - *Schedule*: daily, keep 14 days
2. Off-box copy (recommended): **Data Protection → Periodic Tasks → Add** — a shell job that rsyncs the dataset (or the consistent in-container backup below) to another machine:

```bash
docker compose -f /mnt/tank/apps/openpantry/OpenPantry/docker-compose.truenas.yml exec openpantry \
  python -c "import sqlite3; s=sqlite3.connect('/data/pantry.db'); d=sqlite3.connect('/data/pantry-backup.db'); s.backup(d); d.close()"
```

ZFS snapshots of an open SQLite database are safe here: db and WAL files sit in the same dataset, so the snapshot is atomic.

---

## Updating

```bash
cd /mnt/tank/apps/openpantry/OpenPantry
git pull            # or fetch from a fresh bundle
docker compose -f docker-compose.truenas.yml up -d --build
```

Rebuilds never touch `/data` — your inventory survives updates untouched.

## Troubleshooting / rollback

- **Port 8321 taken:** change the left side of the `ports:` line (`"8322:8321"`), UI is then on :8322.
- **App down after reboot:** `docker compose -f docker-compose.truenas.yml ps` — if a container shows `Exited`, check its logs; it should start automatically (`restart: unless-stopped`).
- **Move the install elsewhere (back to the Rock 5 or another box):** stop the containers, copy `data/pantry.db` plus `recipe_images/` to the target's `/data`, start there — same schema wherever both run the same commit.

> Note: apps installed from the shell are not managed by (or visible in) the TrueNAS **Apps** UI. That is fine — but if you prefer UI management, TrueNAS 24.10+ (*Apps → Discover → Manage Custom Apps → Install via YAML*) can run the same compose after you build the image once from the shell and swap `build: .` for `image: openpantry-openpantry:latest`.
