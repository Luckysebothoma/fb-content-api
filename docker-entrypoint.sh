#!/bin/sh
# PATCH-MARK:phase2-entrypoint:v1
set -e

# Docker/Swarm named volumes are created root-owned on first mount, even
# though the image's default user is non-root (app, uid 1000). Fix
# ownership here (running as root, before dropping privileges) so the
# inbox watcher can actually read/write/move files under /app/inbox.
mkdir -p /app/inbox/processed /app/inbox/failed
chown -R app:app /app/inbox 2>/dev/null || true

exec su-exec app "$@"

