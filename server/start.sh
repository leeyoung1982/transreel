#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

export HF_HUB_DISABLE_XET=1
export ASR_MODEL="${ASR_MODEL:-large-v3-turbo}"
export ASR_MODEL_DIR="${ASR_MODEL_DIR:-$HOME/models/whisper}"
export ASR_BACKEND="${ASR_BACKEND:-auto}"
export ASR_HOST="${ASR_HOST:-127.0.0.1}"
export ASR_PORT="${ASR_PORT:-8082}"

# Include locally compiled CTranslate2 libs and venv NVIDIA runtime libs (cuDNN/cuBLAS)
EXTRA_LIBS=""
if [ -d "$DIR/ct2-install/lib" ]; then
  EXTRA_LIBS="$DIR/ct2-install/lib"
fi
for libdir in "$DIR"/.venv/lib/python*/site-packages/nvidia/*/lib; do
  if [ -d "$libdir" ]; then
    EXTRA_LIBS="${EXTRA_LIBS:+$EXTRA_LIBS:}$libdir"
  fi
done
if [ -n "$EXTRA_LIBS" ]; then
  export LD_LIBRARY_PATH="$EXTRA_LIBS${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi

# Wait up to 60s if unified memory is temporarily below 4GiB
for _ in $(seq 1 20); do
  avail_kb=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
  [ "${avail_kb:-0}" -gt 4194304 ] && break
  sleep 3
done

echo "[butea-asr] $(date -Is) launching on ${ASR_HOST}:${ASR_PORT} (backend=$ASR_BACKEND, model=$ASR_MODEL)"
exec "$DIR/.venv/bin/uvicorn" app:app \
  --app-dir "$DIR" \
  --host "$ASR_HOST" \
  --port "$ASR_PORT" \
  --ws-ping-interval 20 \
  --ws-ping-timeout 30
