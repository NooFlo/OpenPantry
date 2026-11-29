# Containerized scanner bridge — for running the wedge daemon on a Docker
# host (e.g. TrueNAS) instead of installing it as a systemd service.
# Pair with docker-compose.truenas.yml (see docs/install-truenas.md):
#
#   services:
#     barcode-bridge:
#       build: ./scanner-bridge
#       environment:
#         - PANTRY_URL=http://openpantry:8321
#       volumes:
#         - /mnt/tank/apps/openpantry/bridge:/var/lib/barcode-bridge
#         - /dev/input:/dev/input
#       device_cgroup_rules:
#         - "c 13:* rmw"
#       restart: unless-stopped
#
# The dongle must be plugged in before the container starts (see the guide's
# troubleshooting notes for hotplug).
FROM python:3.12-slim
RUN pip install --no-cache-dir evdev
COPY scanner_bridge.py /usr/local/bin/barcode-bridge.py
CMD ["python3", "/usr/local/bin/barcode-bridge.py"]
