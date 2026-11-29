# OpenPantry on TrueNAS SCALE

OpenPantry runs as two plain Docker containers and stores everything (SQLite + recipe images) in one folder, which makes it a clean fit for a TrueNAS SCALE home server.

**TrueNAS CORE does not work** — it is FreeBSD with no Docker. Check first: the UI shows *SCALE* under the logo, or `uname -s` over SSH gives `Linux` (good) vs `FreeBSD` (CORE → migrate to SCALE or use a Linux VM).

| Requirement | OpenPantry needs | TrueNAS SCALE (N100) has | OK? |
|---|---|---|---|
| CPU arch | Multi-arch image on GHCR (amd64 + arm64) | x86-64 | ✅ |
| Runtime | Docker + Compose | Built in | ✅ |
| Devices | None for the core app (USB scanner bridge itself can run containerized — [Step 4](#step-4--connect-the-usb-scanner-dongle-two-options)) | `/dev/input` available | ✅ |
| Storage | One folder mounted at `/data` | A ZFS dataset | ✅ |
| Port | 8321/TCP | Any free port | ✅ |

There are two install routes:

- **Quick install** (recommended) — pulls the prebuilt image from GitHub Container Registry. No source code on the server, no build, two commands. Covered in [Quick install](#quick-install) below.
- **From source** — clone the repo and build the image on the server ([Appendix: build from source](#appendix-build-from-source-on-the-server)). Only needed if you want to run code that hasn't been pushed, or don't want to use the registry.

The USB barcode-scanner bridge is the only piece with a hardware dependency; it runs either on the TrueNAS box itself (containerized) or on any other Linux box on the LAN — [Step 4](#step-4--connect-the-usb-scanner-dongle-two-options).

> If your GitHub repo is **private**, the image on GHCR is private by default too and `docker pull` fails with a 401/403. One-time fix: GitHub → your profile → *Packages* → *openpantry* → *Package settings* → change visibility to Public (the code stays private; the image contains only the built app).

---

## Quick install

Prerequisite: a dataset (or any folder) for the app data. In the UI: **Datasets → Add Dataset** → `apps/openpantry` on your pool — or just `mkdir -p /mnt/tank/apps/openpantry`.

Then in the TrueNAS shell — the **web shell** (`System → Advanced → Shell`) runs as root, or SSH in as your admin user and prefix commands with `sudo` (TrueNAS: the pool under `/mnt/tank` is root-owned and Docker needs root too, so a plain non-root SSH session hits `Permission denied` on `mkdir`):

```bash
cd /mnt/tank/apps/openpantry
curl -fsSL https://raw.githubusercontent.com/NooFlo/OpenPantry/matching-catalog/scripts/install-truenas.sh | sudo sh -s -- --no-ollama
```

(Over SSH, `sudo sh` matters; in the root web shell the `sudo` is unnecessary. Drop `--no-ollama` if you do want the local Ollama container.)

That's it — the script writes a `docker-compose.yml` next to the data, pulls `ghcr.io/noflo/openpantry:latest`, starts the containers (app + Ollama) and waits until the API answers. The UI is then on `http://<truenas-ip>:8321`.

Variants:

- **Cloud LLM instead of local Ollama** (faster on an N100; you pick the API key later in *Model settings*): append `--no-ollama`, i.e. `… | sh -s -- --no-ollama`
- **See what it does first:** the script is short — [scripts/install-truenas.sh](../scripts/install-truenas.sh). `--print-compose` outputs just the compose file (handy for the TrueNAS **Apps UI**: *Apps → Discover → Manage Custom Apps → Install via YAML* — since the image is prebuilt, that fully-GUI route works now too).
- Data lives in `/mnt/tank/apps/openpantry/data` — `pantry.db` plus `recipe_images/`. It survives updates untouched; snapshots of the dataset are your backups.

**Migrating from the Rock 5?** Copy the database in before (or after — the app picks up either way, just not while both boxes scan simultaneously). Your SSH user can't write into the root-owned dataset, so scp to a staging spot and move the files with sudo:

```bash
# on the laptop
scp ~/Downloads/OpenPantry-backups/rock5-2026-11-28/pantry-with-local-images.db \
    truenas_admin@<truenas-ip>:/tmp/pantry.db
scp -r ~/Downloads/OpenPantry-backups/rock5-2026-11-28/recipe_images \
    truenas_admin@<truenas-ip>:/tmp/recipe_images
# on the server (sudo not needed in the root web shell)
sudo mkdir -p /mnt/tank/apps/openpantry/data
sudo mv /tmp/pantry.db /mnt/tank/apps/openpantry/data/pantry.db
sudo mv /tmp/recipe_images /mnt/tank/apps/openpantry/data/recipe_images
```

`pantry-with-local-images.db` is the Rock 5 snapshot with all 56 recipe photos already downloaded into `recipe_images/` — the pictures render fully offline. (The plain `pantry-live-backup.db` works too: ingestion now stores photos locally by itself, and one call to the backend — `curl -X POST http://<truenas-ip>:8321/api/recipes/localize-images` — pulls down whatever is still a web URL.) Same schema everywhere as long as both sides run the same version.

**Updates** are two commands — no rebuild, the image is already built:

```bash
cd /mnt/tank/apps/openpantry
sudo docker compose pull && sudo docker compose up -d   # no sudo in the root web shell
```

**Rollback to a specific version:** the registry also carries per-commit tags — `docker compose` file → set `image: ghcr.io/noflo/openpantry:<branch>` or pin a short sha tag — then `docker compose up -d`.

**Backups:** *Data Protection → Periodic Snapshot Tasks* on the `apps/openpantry` dataset (daily, 2 weeks retention is plenty). ZFS snapshots of the open SQLite database are safe here — db and WAL sit in the same dataset, so the snapshot is atomic. For an off-box copy, a *Periodic Task* rsyncs `data/` (or runs the in-container consistent backup first):

```bash
docker compose exec openpantry python -c \
  "import sqlite3; s=sqlite3.connect('/data/pantry.db'); d=sqlite3.connect('/data/pantry-backup.db'); s.backup(d); d.close()"
```

---

## Step-by-step detail

### Step 1 — (optional) enable SSH

Only if you'll work from your laptop instead of the web-shell.

1. **System → Services** → *SSH* → toggle **Running**, click the pencil to edit.
2. Under *SSH Settings* tick **Login as Root with Password** (or add your key), then **Save**.

Two permission facts to know either way: the pool under `/mnt/tank` is owned by root — a non-root SSH user gets `Permission denied` on `mkdir` there and can't scp into the dataset — and Docker commands need root. So over SSH as an admin user, prefix server-side commands with `sudo`; alternatively use the **web shell** (*System → Advanced → Shell*), which runs as root from the start.

### Step 2 — dataset for app data

1. **Datasets** → select your pool (here `tank`) → **Add Dataset** → *Name*: `apps` → **Create Dataset**.
2. Select `apps` → **Add Dataset** → *Name*: `openpantry` → **Create Dataset**.

This gives you `/mnt/tank/apps/openpantry`. It's a normal dataset, so TrueNAS snapshot tasks can back it up.

### Step 3 — run the installer

Same as the Quick install section above: `cd` into the dataset and pipe the script to `sh`. If you prefer to see every file by hand instead of a script:

```bash
sudo mkdir -p data                      # sudo only needed over non-root SSH
sudo sh install-truenas.sh --print-compose > docker-compose.yml   # script fetched, or copied over
sudo docker compose up -d
docker compose exec ollama ollama pull qwen2.5:3b-instruct   # local-LLM installs only
```

Optional env vars (see `.env.example`): `OLLAMA_MODEL`, `IMAP_*` (receipt mailbox), `HA_URL`/`HA_TOKEN`/`HA_ENTITY` (Home Assistant shopping-list push).

**LLM choice on an N100:** local `qwen2.5:3b-instruct` on CPU works but takes tens of seconds per receipt. Faster alternative: `--no-ollama` and a cloud model (any OpenAI-compatible API, defaults to Mistral) configured in the app's *Model settings*. A third option is pointing `OLLAMA_URL` at any existing Ollama on your LAN.

### Step 4 — Connect the USB scanner dongle (two options)

The USB barcode daemon reads the scanner with `evdev`, so it runs on the machine the dongle is plugged into. You have two options:

**Option A — dongle on the TrueNAS server (containerized bridge).** The bridge is pure Python + `evdev`, and TrueNAS exposes USB HID devices as `/dev/input/event*`, so it runs as a compose service without touching the TrueNAS host:

1. Plug the scanner's USB dongle into a free USB port.
2. Check TrueNAS sees it (wedge scanners enumerate as keyboards):
   ```bash
   ls /dev/input/          # event devices should be listed
   grep -B1 -A4 'N: Name' /proc/bus/input/devices   # the scanner shows up here
   ```
3. Add the service from [`scanner-bridge/Dockerfile`](../scanner-bridge/Dockerfile) to the `docker-compose.yml` the installer wrote:
   ```yaml
     barcode-bridge:
       build: ./scanner-bridge
       environment:
         - PANTRY_URL=http://openpantry:8321
       volumes:
         - ./bridge:/var/lib/barcode-bridge
         - /dev/input:/dev/input
       device_cgroup_rules:
         - "c 13:* rmw"
       restart: unless-stopped
   ```
   This one service does build from source (`scanner-bridge/` is tiny — a single Python file), so it needs the repo: `git clone https://github.com/NooFlo/OpenPantry.git` next to the compose file, or copy the `scanner-bridge/` folder over.
4. `docker compose up -d --build barcode-bridge`
5. Scan something and watch it arrive: `docker compose logs -f barcode-bridge`

Notes: the container reaches the backend by service name (`http://openpantry:8321` — same compose network). The mode file persists in your dataset (`./bridge/mode`). The bridge is passive (no input grab), so scans also land as keystrokes wherever a keyboard focus is — on TrueNAS nobody is typing, so this is a non-issue. If the dongle was re-plugged, restart the bridge service; on permission errors on `/dev/input/event*`, add `privileged: true`.

**Option B — dongle stays on another Linux box (e.g. the Rock 5).** The bridge there only needs to point at the new server — in its systemd unit:

```ini
Environment=PANTRY_URL=http://<truenas-ip>:8321
```

then `systemctl daemon-reload && systemctl restart barcode-bridge`.

NFC tags, QR stickers and phone links (`/c/<item>`) reach the backend over HTTP directly and work in both options.

### Step 5 — Verify

```bash
curl -s http://localhost:8321/api/items | python3 -c 'import json,sys; print("items:", len(json.load(sys.stdin)))'
docker compose ps
docker compose logs openpantry | tail -5
```

Expect `items: 0` (fresh) or your migrated count, all containers `Up`, no tracebacks in the log. Then open `http://<truenas-ip>:8321` on any device in the LAN.

---

## Troubleshooting

- **`docker pull` 401/403 for the OpenPantry image:** the GHCR package is private (private repo) — make the package public once (see note at the top) or `docker login ghcr.io` on the server.
- **Port 8321 taken:** change the left side of the `ports:` line (`"8322:8321"`), UI is then on :8322.
- **App down after reboot:** `docker compose ps` — if a container shows `Exited`, check its logs; it should start automatically (`restart: unless-stopped`).
- **Move the install elsewhere (back to the Rock 5 or another box):** stop the containers, copy `data/pantry.db` plus `recipe_images/` to the target's `/data`, start there — same schema wherever both run the same version.
- **Apps UI doesn't show the containers:** shell-installed apps are not managed by (or visible in) the TrueNAS **Apps** UI. That is fine. If you want UI management, use *Apps → Discover → Manage Custom Apps → Install via YAML* with the output of `install-truenas.sh --print-compose` (host paths must be absolute there — replace `./data` with `/mnt/tank/apps/openpantry/data`).

## Appendix: build from source on the server

Only needed for code that hasn't been pushed (otherwise prefer the registry image — same result, no build time).

```bash
cd /mnt/tank/apps/openpantry
git clone https://github.com/NooFlo/OpenPantry.git
cd OpenPantry
```

Unpushed local commits can travel as a bundle:

```bash
# on the laptop
git bundle create /tmp/openpantry.bundle <base>..matching-catalog
scp /tmp/openpantry.bundle root@<truenas-ip>:/mnt/tank/apps/openpantry/
# on TrueNAS, inside the clone
git fetch ../openpantry.bundle matching-catalog && git checkout -B matching-catalog FETCH_HEAD
```

Then build with the repo's compose (named volumes → dataset host paths):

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
docker compose -f docker-compose.truenas.yml up -d --build
```

The N100 handles the build (frontend `npm ci` + Vite takes a few minutes on first run). Updates are `git pull && docker compose -f docker-compose.truenas.yml up -d --build`; rebuilds never touch `/data`.
