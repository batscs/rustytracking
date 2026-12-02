#!/bin/sh
# Make mounted folders usable without manual chown, then drop root privileges.
set -e

if [ "$(id -u)" = "0" ]; then
  data_dir="${DATA_DIR:-/app/data}"
  mkdir -p "$data_dir"
  # Only touch what is not owned by the app user yet (fast on restarts).
  find "$data_dir" ! -user rusty -exec chown rusty:rusty {} + 2>/dev/null || true
  exec su-exec rusty "$@"
fi

# Started with an explicit non-root user (e.g. `user:` in compose): run as is.
exec "$@"
