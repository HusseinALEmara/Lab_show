#!/bin/sh
# Runs any command pinned to ONE CPU core, so experiments on a shared server (for example a
# Kaggle notebook machine) cannot take CPU time from other people's projects.
#
#   sh tools/dev/run-on-one-core.sh npm test          # core 0
#   CORE=3 sh tools/dev/run-on-one-core.sh npm run e2e
#
# Pick a core nobody else is using (see `nproc` and `top`, press 1). This limits CPU only:
# memory and disk are shared, so keep big jobs small (see docs/ONE-CORE.md).
set -eu
CORE="${CORE:-0}"
if [ "$#" -eq 0 ]; then
    echo "usage: [CORE=n] sh tools/dev/run-on-one-core.sh <command> [args...]" >&2
    exit 2
fi
if ! command -v taskset >/dev/null 2>&1; then
    echo "taskset not found (install util-linux), or use: docker run --cpuset-cpus=$CORE ..." >&2
    exit 1
fi
# Node's own helper threads and libuv's pool stay on the same core because affinity is
# inherited by every thread the process starts.
export UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-2}"
exec taskset -c "$CORE" "$@"
