#!/bin/bash
# Railway wrapper for NodeBB: volume, checks, installation, plugins, assets, then NodeBB.
# Runs as root only to take over the volume, then as the image's nodebb user.
set -u
R=/opt/railway
export NODEBB_RUN=/tmp/railway PORT="${PORT:-4567}"
DATA=/data
APP=/usr/src/app
log() { echo "[railway] $*"; }

if [ "$(id -u)" = 0 ]; then
  mkdir -p "$DATA/uploads" "$DATA/plugins"
  for d in "$DATA" "$DATA/uploads" "$DATA/plugins"; do
    [ "$(stat -c %u "$d")" = 1001 ] || chown -R 1001:1001 "$d"
  done
  exec setpriv --reuid 1001 --regid 1001 --clear-groups --no-new-privs env HOME=/tmp "$0" "$@"
fi

mkdir -p "$NODEBB_RUN"
cd "$APP" || exit 1

mem_mb=0
m=$(cat /sys/fs/cgroup/memory.max 2>/dev/null)
[[ "$m" =~ ^[0-9]+$ ]] && mem_mb=$((m / 1048576))
small() { [ "$mem_mb" -gt 0 ] && [ "$mem_mb" -lt "$1" ]; }

notice_pid= child= stopping=
stop_notice() { if [ -n "$notice_pid" ]; then kill "$notice_pid" 2>/dev/null; wait "$notice_pid" 2>/dev/null; notice_pid=; fi; }
show_notice() { # STATUS
  if [ -z "$notice_pid" ] || ! kill -0 "$notice_pid" 2>/dev/null; then
    node --max-old-space-size=24 --max-semi-space-size=1 "$R/notice.js" "$1" &
    notice_pid=$!
  fi
}
on_term() {
  stopping=1
  [ -n "$child" ] && kill -TERM "$child" 2>/dev/null
  [ -n "$notice_pid" ] && kill "$notice_pid" 2>/dev/null
  return 0
}
trap on_term TERM INT

# run CMD...: in the background, so that a stop signal gets through to it
run() {
  "$@" &
  child=$!
  local rc
  wait "$child"; rc=$?
  while kill -0 "$child" 2>/dev/null; do wait "$child"; rc=$?; done
  child=
  [ -n "$stopping" ] && exit 0
  return $rc
}
pause() { run sleep "$1"; }
write_notice() { { echo "$1"; shift; local p; for p in "$@"; do echo "$p"; echo; done; } > "$NODEBB_RUN/notice.txt"; }

if ! mountpoint -q "$DATA" && [ -z "${NODEBB_NO_VOLUME:-}" ]; then
  write_notice "NodeBB has no volume" "Uploads and plugins are kept on a volume mounted at \`$DATA\`, and this service has none, so the next deploy would lose them." "Attach one on Railway (right-click the service, Attach volume, mount path \`$DATA\`) and deploy."
  log "no volume at $DATA"
  show_notice 200
  while :; do pause 3600; done
fi
if small 420; then
  write_notice "NodeBB needs more memory" "This service has a limit of $mem_mb MB; NodeBB needs 0.5 GB." "Raise it in this service's Settings on Railway, under Resource Limits."
  log "only $mem_mb MB of memory"
  show_notice 200
  while :; do pause 3600; done
fi

# Uploads live on the volume. NodeBB keeps a few folders of its own in there.
if [ ! -L public/uploads ]; then
  cp -rn public/uploads/. "$DATA/uploads/" 2>/dev/null
  rm -rf public/uploads
  ln -sfn "$DATA/uploads" public/uploads
fi
if ! touch "$DATA/.write-test" 2>/dev/null; then
  write_notice "NodeBB can't write to its volume" "Nothing can be stored at \`$DATA\`. The volume may be full: make it larger on Railway."
  show_notice 200
  while ! touch "$DATA/.write-test" 2>/dev/null; do pause 30; done
  stop_notice
fi
rm -f "$DATA/.write-test"

# Asset build: one part after the other, each in a fresh process, so it fits a 0.5 GB plan.
build_assets() {
  local step heap=260
  small 900 || heap=700
  log "building assets (about a minute)"
  for step in "plugin static dirs,requirejs modules,client js bundle,admin js bundle,templates,languages" \
    "client side styles" "admin control panel styles" "skin:${1:-active}" webpack; do
    run env threads=2 GOMAXPROCS=2 GOGC=50 UV_THREADPOOL_SIZE=4 NODE_OPTIONS="--max-old-space-size=$heap --max-semi-space-size=8" \
      node "$R/assets.js" step "$step" > "$NODEBB_RUN/build.log" 2>&1 || { tail -n 40 "$NODEBB_RUN/build.log"; log "asset build failed at: $step"; return 1; }
  done
  run node "$R/assets.js" 'done' ${2:-} || return 1
  log "assets are built"
}

# For the Dockerfile: install into a throwaway database and leave the finished build behind.
if [ "${1:-}" = bake ]; then
  node "$R/bootstrap.js" && build_assets all image
  exit $?
fi

# NodeBB's heap: what the plan has minus what Node needs beside it.
heap=1536
if small 900; then heap=260; elif small 1900; then heap=560; elif small 3900; then heap=1024; fi
export UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-4}"
# give the memory of a processed photo back straight away instead of keeping it for the next
export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-2}" MALLOC_MMAP_THRESHOLD_="${MALLOC_MMAP_THRESHOLD_:-131072}"

fails=0
rm -f "$NODEBB_RUN/rebuild" "$NODEBB_RUN/restart"
while :; do
  rc=0
  run env NODE_OPTIONS=--max-old-space-size=200 node "$R/bootstrap.js" || rc=$?
  if [ $rc -eq 10 ]; then
    show_notice 200
    while :; do pause 3600; done
  elif [ $rc -ne 0 ]; then
    [ $rc -eq 11 ] || write_notice "NodeBB could not start" "The deploy logs have the reason. It is tried again in a moment."
    show_notice 200
    pause 15
    continue
  fi

  rc=0
  if [ -e "$NODEBB_RUN/rebuild" ]; then rc=3; else run node "$R/assets.js" check || rc=$?; fi
  if [ $rc -ne 0 ]; then
    stop_notice
    write_notice "The forum is being updated" "Plugins or settings changed, and NodeBB is putting its pages together again. This takes about a minute."
    show_notice 503
    if ! build_assets active; then
      write_notice "NodeBB could not build its pages" "Usually a plugin or theme is the reason; the deploy logs name it." "Set the variable \`NODEBB_DISABLE_PLUGINS\` to its name (or to \`all\`, for every plugin that did not come with NodeBB) and deploy."
      stop_notice
      show_notice 200
      while :; do pause 3600; done
    fi
    rm -f "$NODEBB_RUN/rebuild"
  fi
  stop_notice

  rm -f "$NODEBB_RUN/restart" "$NODEBB_RUN/listening"
  began=$SECONDS
  # NODE_PATH: plugins on the volume may lean on packages NodeBB brings
  run env -u NODEBB_ADMIN_PASSWORD -u DATABASE_URL PATH="$R/bin:$PATH" NODE_PATH="$APP/node_modules" \
    node --max-old-space-size=$heap --max-semi-space-size=8 --require "$R/preload.js" app.js
  rc=$?
  if [ -e "$NODEBB_RUN/restart" ]; then
    log "restarting NodeBB"
    fails=0
    continue
  fi
  log "NodeBB stopped (exit code $rc)"
  if [ -e "$NODEBB_RUN/listening" ] && [ $((SECONDS - began)) -gt 120 ]; then fails=0; fi
  fails=$((fails + 1))
  if [ $fails -ge 3 ]; then
    write_notice "NodeBB keeps stopping" "It stopped $fails times in a row; the deploy logs have the reason." "If a plugin is named there, set the variable \`NODEBB_DISABLE_PLUGINS\` to its name (or to \`all\`, for every plugin that did not come with NodeBB) and deploy. Otherwise it is tried again every few minutes."
    show_notice 200
    pause 180
    stop_notice
  else
    pause 3
  fi
done
