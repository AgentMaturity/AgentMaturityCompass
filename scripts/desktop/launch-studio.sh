#!/bin/sh
# AMC launcher: launch-studio.sh [info|workspace|account|demo|leave|stop] (default demo). AMC_APP_FOLDER: a folder of the person.
# The macOS app runs it and reads the KEY=value lines it prints on stdout; on Linux amc-studio.sh runs it in a terminal.
# Lines: AMC_STATUS (progress), AMC_ERROR (why it stopped), AMC_INSTANCE (pid and start time for Quit),
# AMC_STUDIO_URL, AMC_SESSION (the owner's console session cookie, macOS only), AMC_TITLE, AMC_STARTED,
# AMC_PACKAGE_DIGEST, AMC_NODE (the Node.js it uses), AMC_STAYS and AMC_FOLDER_NEW (own-folder.sh), AMC_NO_ACCOUNT (Linux) and the info paths.
# No secret goes to the log, to a file or into a process's arguments: secrets move through pipes, the environment of
# amc itself, and the macOS Keychain (security -i reads its command from stdin).
# Every network step has a time limit, and a signal (the app quitting) stops what this run started before it exits.
# The packager fills the __AMC_…__ values (scripts/desktop/files.mjs).
set -eu
FOLDER_UMASK=$(umask)
umask 077
ulimit -c 0
case "$0${HOME:-}${AMC_STUDIO_SUPPORT_DIR:-}${XDG_DATA_HOME:-}${AMC_APP_FOLDER:-}$PATH" in
  *[[:cntrl:]]*) echo "AMC_ERROR=Choose a folder without line breaks or control characters."; exit 1 ;;
esac

if [ -z "${HOME:-}" ] || [ "$HOME" = / ]; then
  echo "AMC_ERROR=AMC could not find your home folder. Sign in to this computer again."
  exit 1
fi
MODE=${1:-demo}
STUDIO_OS=__AMC_STUDIO_OS__
APP_RESOURCES_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PACKAGE="$APP_RESOURCES_DIR/__AMC_PACKAGE_NAME__"
PACKAGE_DIGEST="__AMC_PACKAGE_SHA256__"
# The one Node.js rule, from package.json engines.
NODE_MIN_MAJOR=__AMC_NODE_MIN_MAJOR__
PREVIEW=0
if [ "$STUDIO_OS" = macpreview ]; then
  STUDIO_OS=mac
  PREVIEW=1
  export PATH="$APP_RESOURCES_DIR/runtime/bin:$PATH"
  export AMC_LAUNCHER_FALLBACK_PATH=""
  export AMC_STUDIO_PORT="${AMC_STUDIO_PORT:-33232}" AMC_HOST_PORT="${AMC_HOST_PORT:-33232}"
  export AMC_GATEWAY_PORT="${AMC_GATEWAY_PORT:-33230}" AMC_PROXY_PORT="${AMC_PROXY_PORT:-33231}"
  export AMC_DASHBOARD_PORT="${AMC_DASHBOARD_PORT:-34193}" AMC_METRICS_PORT="${AMC_METRICS_PORT:-39464}"
fi
if [ "$STUDIO_OS" = mac ]; then
  MACHINE="this Mac"
  AGAIN="click Retry"
  SUPPORT_DEFAULT="$HOME/Library/Application Support/Agent Maturity Compass"
  LOG_DIR="$HOME/Library/Logs/Agent Maturity Compass"
  if [ "$PREVIEW" = 1 ]; then
    SUPPORT_DEFAULT="$HOME/Library/Application Support/Agent Maturity Compass Preview"
    LOG_DIR="$SUPPORT_DEFAULT/Logs"
  fi
else
  MACHINE="this computer"
  AGAIN="start AMC again"
  SUPPORT_DEFAULT="${XDG_DATA_HOME:-$HOME/.local/share}/agent-maturity-compass"
  LOG_DIR="$SUPPORT_DEFAULT/Logs"
fi
# AMC_STUDIO_SUPPORT_DIR moves all app data elsewhere (a test, or the dev build); the log then lives beside it.
SUPPORT_DIR="${AMC_STUDIO_SUPPORT_DIR:-$SUPPORT_DEFAULT}"
[ -z "${AMC_STUDIO_SUPPORT_DIR:-}" ] || LOG_DIR="$SUPPORT_DIR/Logs"
LOG_FILE="$LOG_DIR/studio-launcher.log"
RUNTIME_DIR="$SUPPORT_DIR/runtime"
if [ "$PREVIEW" = 1 ]; then
  RUNTIME_DIR="$APP_RESOURCES_DIR/runtime"
  export AMC_STUDIO_DESKTOP=1 AMC_HOME="$SUPPORT_DIR/home" AMC_CONTROL_CHECKPOINT_DIR="$SUPPORT_DIR/checkpoints"
  export AMC_VAULT_REMEMBER=0 AMC_NO_AUTO_REBUILD=1 NODE_DISABLE_COMPILE_CACHE=1
fi
WORKSPACE_DIR="$SUPPORT_DIR/workspace"
DEMO_DIR="$SUPPORT_DIR/studio-workspace"
USER_FILE="$SUPPORT_DIR/console-user"
DIGEST_FILE="$RUNTIME_DIR/package.sha256"
AMC_BIN="$RUNTIME_DIR/node_modules/.bin/amc"
TIMEOUT_MARK="$LOG_DIR/.time-limit-$$"

# Time limits in seconds (a test may shorten them): the whole first install, one amc up, one amc down.
INSTALL_LIMIT=${AMC_LAUNCHER_INSTALL_LIMIT:-900}
START_LIMIT=${AMC_LAUNCHER_START_LIMIT:-300}
STOP_LIMIT=60
case "$INSTALL_LIMIT" in ''|*[!0-9]*) INSTALL_LIMIT=900 ;; esac
case "$START_LIMIT" in ''|*[!0-9]*) START_LIMIT=300 ;; esac

# The app's own ports, away from the defaults a terminal amc up uses (3210-3212, 4173, 9464), so both can run at once.
# A variable already set wins. The demo and your workspace never run together, so they share them.
export AMC_STUDIO_PORT="${AMC_STUDIO_PORT:-3232}" AMC_HOST_PORT="${AMC_HOST_PORT:-3232}" AMC_GATEWAY_PORT="${AMC_GATEWAY_PORT:-3230}"
export AMC_PROXY_PORT="${AMC_PROXY_PORT:-3231}" AMC_DASHBOARD_PORT="${AMC_DASHBOARD_PORT:-4193}" AMC_METRICS_PORT="${AMC_METRICS_PORT:-9484}"

# Preserve an explicitly selected Node/npm runtime. Finder/LaunchServices have
# a minimal PATH, so append the common installation locations as fallbacks. A test may replace them with
# AMC_LAUNCHER_FALLBACK_PATH (it starts with a colon; set and empty, none are added).
export PATH="$PATH${AMC_LAUNCHER_FALLBACK_PATH-:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin}"

for PORT_VALUE in "$AMC_STUDIO_PORT" "$AMC_HOST_PORT" "$AMC_GATEWAY_PORT" "$AMC_PROXY_PORT" "$AMC_DASHBOARD_PORT" "$AMC_METRICS_PORT"; do
  case "$PORT_VALUE" in 0*|*[!0-9]*|??????*) PORT_VALUE=0 ;; esac
  if [ "$PORT_VALUE" -lt 1 ] || [ "$PORT_VALUE" -gt 65535 ]; then
    echo "AMC_ERROR=Choose local ports between 1 and 65535 and start AMC again."
    exit 1
  fi
done

refuse_link() {
  for ENTRY do
    if [ -L "$ENTRY" ]; then
      echo "AMC_ERROR=AMC found a link in its saved files. Restore the original folders before trying again."
      exit 1
    fi
  done
}
OWN=""
if [ "$STUDIO_OS" = mac ] && [ -n "${AMC_APP_FOLDER:-}" ]; then . "$APP_RESOURCES_DIR/own-folder.sh"; fi
LOCK="$SUPPORT_DIR/.launcher.lock"
PENDING_USER="$USER_FILE.pending"
refuse_link "$SUPPORT_DIR" "$LOG_DIR" "$LOG_FILE" "$LOCK" "$USER_FILE" "$PENDING_USER" "$RUNTIME_DIR" "$DIGEST_FILE" "$SUPPORT_DIR/preview.sha256"
for ROOT in "$WORKSPACE_DIR" "$SUPPORT_DIR/workspace" "$DEMO_DIR"; do
  refuse_link "$ROOT" "$ROOT/.amc" "$ROOT/.amc/studio" "$ROOT/.amc/studio/state.json" "$ROOT/.amc/users.yaml" "$ROOT/.amc/users.yaml.sig"
done
unset AMC_UPDATE_REVIEW
review_update() {
  if { [ "$MODE" != workspace ] && [ "$MODE" != account ]; } || { [ ! -e "$WORKSPACE_DIR/.amc/evidence.sqlite" ] && [ ! -d "$WORKSPACE_DIR/.amc/keys" ] && [ ! -d "$WORKSPACE_DIR/.amc/studio-native-tasks" ]; }; then return 0; fi
  REVIEW=$(node "$APP_RESOURCES_DIR/update.mjs" "$WORKSPACE_DIR" "$RUNTIME_DIR" 2>/dev/null) || REVIEW=""
  if [ -n "$REVIEW" ]; then
    WORDS=${REVIEW#*|}
    [ "${AMC_AT_LOGIN:-}" != 1 ] || { printf '%s\n' "AMC did not start with the computer. Open AMC and read this first: ${WORDS%%|*}" >>"$LOG_FILE" || true; exit 0; } # nobody reads it at sign-in
    if [ "$STUDIO_OS" = mac ]; then
      printf 'AMC_UPDATE=%s\n' "$WORDS"
      IFS= read -r ANSWER && [ "$ANSWER" = "Go on" ] || exit 42
    else printf '%s\n%s\n' "${WORDS%%|*}" "${WORDS#*|}" >&2; fi
    export AMC_UPDATE_REVIEW="${REVIEW%%|*}"
  fi
}
[ -n "$OWN" ] || review_update # In a folder of the person Node.js may be known to their shell only: own_prepare asks later.
if { [ -e "$LOG_FILE" ] && [ ! -f "$LOG_FILE" ]; } || ! mkdir -p "$LOG_DIR" "$SUPPORT_DIR" || ! printf '%s\n' "Starting the AMC launcher." >>"$LOG_FILE"; then
  echo "AMC_ERROR=AMC cannot write to your home folder. Check free space and folder permissions."
  exit 1
fi

WRITE_ERROR="AMC could not save its files. Check free space and folder permissions."
say() { printf '%s\n' "$1"; }
log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >>"$LOG_FILE"; }
fail() { log "$1" || true; say "AMC_ERROR=$1"; exit 1; }

if [ "$MODE" != info ]; then
  BUSY="AMC could not start another launch. Wait for the other window to finish, then try again. Check free space if this continues."
  if [ -x /usr/bin/shlock ]; then
    if ! /usr/bin/shlock -p "$$" -f "$LOCK"; then
      # shlock defers recovery of a dead lock written in the current second.
      [ -f "$LOCK" ] && ! /usr/bin/shlock -f "$LOCK" || fail "$BUSY"
      sleep 1
      /usr/bin/shlock -p "$$" -f "$LOCK" || fail "$BUSY"
    fi
    trap 'rm -f "$LOCK"' EXIT
  elif command -v flock >/dev/null 2>&1; then
    exec 9>>"$LOCK"
    flock -n 9 || fail "$BUSY"
  fi
fi

read_console_user() {
  [ -f "$USER_FILE" ] && [ ! -L "$USER_FILE" ] || return 1
  CONSOLE_USER=$(head -c 66 "$USER_FILE") || return 1
  case "$CONSOLE_USER" in ''|*[!a-zA-Z0-9._@-]*) return 1 ;; esac
  [ "${#CONSOLE_USER}" -le 64 ] && [ "$(wc -c < "$USER_FILE")" -le 65 ]
}

# ---- Processes: time limits, and nothing left running when this script is stopped ----------------------------------

CHILD="" WATCHDOG="" STARTING_DIR=""

# Stops a process and every process under it (npm starts node, prebuild-install, node-gyp and compilers).
kill_tree() {
  kill -STOP "$1" 2>/dev/null || return 0
  pgrep -P "$1" 2>/dev/null | while IFS= read -r KID; do kill_tree "$KID"; done
  kill "-${STOP_SIGNAL:-TERM}" "$1" 2>/dev/null || true
  kill -CONT "$1" 2>/dev/null || true
}

# A signal (the app quitting, Ctrl+C) stops the running step and its children, and a Studio this run was starting.
on_signal() {
  trap - INT TERM HUP USR1
  if [ -n "$WATCHDOG" ]; then kill_tree "$WATCHDOG"; fi
  if [ -n "$CHILD" ]; then kill_tree "$CHILD"; fi
  CHILD=""
  if [ -n "$STARTING_DIR" ]; then stop_studio "$STARTING_DIR" || true; fi
  rm -f "$TIMEOUT_MARK"
  log "Stopped before it finished."
  exit 143
}
trap on_signal INT TERM HUP

# The watchdog's signal: the time limit has passed, so the running step and its children stop.
on_limit() {
  if [ -n "$CHILD" ]; then kill_tree "$CHILD"; fi
}
trap on_limit USR1

# Runs a command in the background so a signal reaches this script while it waits, stops it after LIMIT seconds, and
# returns its status, or 124 when the limit stopped it. The watchdog is a new sh (exec'd, so it holds none of this
# shell's file descriptors, and never the app's stdout pipe) that marks the timeout and sends USR1 here.
run_limited() {
  LIMIT=$1
  shift
  rm -f "$TIMEOUT_MARK"
  "$@" 9>&- &
  CHILD=$!
  /bin/sh -c 'sleep "$1" && { : >"$2" || true; kill -USR1 "$3"; }' sh "$LIMIT" "$TIMEOUT_MARK" "$$" </dev/null >/dev/null 2>&1 &
  WATCHDOG=$!
  # wait returns early when a trapped signal arrives; the child may still be stopping, so wait for it again.
  STATUS=0
  wait "$CHILD" || STATUS=$?
  while kill -0 "$CHILD" 2>/dev/null; do wait "$CHILD" || STATUS=$?; done
  STOP_SIGNAL=TERM; kill_tree "$WATCHDOG"
  WATCHDOG=""
  CHILD=""
  if [ -f "$TIMEOUT_MARK" ]; then rm -f "$TIMEOUT_MARK"; return 124; fi
  return "$STATUS"
}

# A time limit in words.
limit_words() {
  if [ "$1" -ge 120 ]; then printf '%s minutes' "$(($1 / 60))"; else printf '%s seconds' "$1"; fi
}

# Runs a command in a folder (in the subshell run_limited starts, so this script stays where it is).
in_dir() {
  cd "$1"
  [ "$1" != "$OWN" ] || umask "$FOLDER_UMASK"
  shift
  exec "$@"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum < "$1" | awk '{print $1}'; else shasum -a 256 < "$1" | awk '{print $1}'; fi
}

# ---- Node.js and the runtime ----------------------------------------------------------------------------------------

# Finds node, holds it to the one rule (NODE_MIN_MAJOR or newer) and says which one it picked.
check_node() {
  NODE_FOUND=$(command -v node 2>/dev/null || true)
  if [ -z "$NODE_FOUND" ]; then
    fail "AMC needs Node.js $NODE_MIN_MAJOR or newer, and none was found on $MACHINE. Install Node.js from https://nodejs.org, then $AGAIN."
  fi
  NODE_VERSION=$(node --version 2>/dev/null | LC_ALL=C tr -cd 'A-Za-z0-9.+-' | cut -c1-40)
  NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
  if ! [ "$NODE_MAJOR" -ge "$NODE_MIN_MAJOR" ] 2>/dev/null; then
    fail "AMC needs Node.js $NODE_MIN_MAJOR or newer, and the one found on $MACHINE is Node.js ${NODE_VERSION:-unknown} ($NODE_FOUND). Install a newer Node.js from https://nodejs.org, then $AGAIN."
  fi
  log "Using Node.js $NODE_VERSION at $NODE_FOUND"
  say "AMC_NODE=Node.js $NODE_VERSION ($NODE_FOUND)"
}

# Installs the included package into the version-pinned runtime when its digest changed (first launch or an upgrade).
ensure_runtime() {
  if [ "$PREVIEW" = 1 ]; then
    say "AMC_STATUS=Checking AMC on this computer"
    [ -x "$RUNTIME_DIR/bin/node" ] && [ -x "$AMC_BIN" ] && [ -f "$APP_RESOURCES_DIR/recorder.mjs" ] \
      || fail "This AMC Preview is incomplete. Open the full app from its original location."
    /usr/bin/codesign --verify --strict --deep "$APP_RESOURCES_DIR/../.." >/dev/null 2>&1 \
      || fail "The files inside AMC Preview have changed. Open an intact copy to continue."
    check_node
    # The signed executable seals the resource directory, including the runtime and any optional inference assets.
    # Two builds can legitimately have identical npm packages and different model choices.
    PREVIEW_DIGEST=$(sha256_of "$APP_RESOURCES_DIR/../MacOS/AMC Preview")
    printf '%s\n' "$PREVIEW_DIGEST" | grep -Eq '^[a-f0-9]{64}$' || fail "Cannot verify this preview's identity."
    PREVIEW_DIGEST_FILE="$SUPPORT_DIR/preview.sha256"
    if [ "$(cat "$PREVIEW_DIGEST_FILE" 2>/dev/null || true)" != "$PREVIEW_DIGEST" ]; then
      for DIR in "$WORKSPACE_DIR" "$DEMO_DIR"; do
        if live_daemon "$DIR"; then
          say "AMC_STATUS=Switching to the new preview."
          stop_studio "$DIR"
          if live_daemon "$DIR"; then fail "The previous preview is still running. Stop it before opening this copy."; fi
        fi
      done
      printf '%s\n' "$PREVIEW_DIGEST" > "$PREVIEW_DIGEST_FILE" || fail "Cannot save this preview's identity."
    fi
    say "AMC_PACKAGE_DIGEST=$PREVIEW_DIGEST"
    return
  fi
  [ -f "$PACKAGE" ] || fail "This app is missing its AMC package ($PACKAGE). Download the app again."
  ACTUAL_PACKAGE_DIGEST=$(sha256_of "$PACKAGE")
  if [ "$ACTUAL_PACKAGE_DIGEST" != "$PACKAGE_DIGEST" ]; then
    fail "The AMC package inside this app failed its integrity check, so it was not installed. Download the app again."
  fi
  say "AMC_PACKAGE_DIGEST=$PACKAGE_DIGEST"
  check_node
  CURRENT_DIGEST=$(cat "$DIGEST_FILE" 2>/dev/null || true)
  [ "$CURRENT_DIGEST" != "$PACKAGE_DIGEST" ] || [ ! -x "$AMC_BIN" ] || return 0
  [ "${AMC_AT_LOGIN:-}" != 1 ] || { log "AMC did not start with the computer, because this folder holds another version than the one in use. Open AMC."; exit 0; }
  command -v npm >/dev/null 2>&1 || fail "AMC needs npm, which comes with Node.js, and it was not found on $MACHINE. Reinstall Node.js from https://nodejs.org, then $AGAIN."
  if [ -z "$CURRENT_DIGEST" ]; then say "AMC_STATUS=Installing AMC (first launch only). This takes a minute or two."; else say "AMC_STATUS=Updating AMC to the version in this app."; fi
  # Check for a live Studio even when the previous runtime is incomplete.
  leave_studio; [ -z "$OWN" ] || own_free_runtime
  stop_studio "$DEMO_DIR"
  mkdir -p "$RUNTIME_DIR" || fail "$WRITE_ERROR"
  log "Installing $PACKAGE into $RUNTIME_DIR (time limit $INSTALL_LIMIT s)"
  # npm downloads AMC's dependencies: 30 s per request and two retries, and INSTALL_LIMIT for the whole install.
  if run_limited "$INSTALL_LIMIT" npm install --prefix "$RUNTIME_DIR" --no-audit --no-fund "$PACKAGE" \
    --fetch-timeout=30000 --fetch-retries=2 --fetch-retry-maxtimeout=10000 >>"$LOG_FILE" 2>&1; then
    printf '%s\n' "$PACKAGE_DIGEST" > "$DIGEST_FILE" || fail "$WRITE_ERROR"
    return 0
  else
    STATUS=$?
  fi
  if [ "$STATUS" = 124 ]; then
    fail "Installing AMC took longer than $(limit_words "$INSTALL_LIMIT"), so it was stopped. On first launch AMC downloads its parts from the internet. Check the network connection, then $AGAIN. Details are in $LOG_FILE."
  fi
  fail "Installing AMC failed: npm could not finish, often because $MACHINE is offline. Details are in $LOG_FILE. Check the network connection, then $AGAIN."
}

# ---- Studio ---------------------------------------------------------------------------------------------------------

unreadable_process() {
  # A daemon can also exit between the checks. Only a live, unreadable process blocks the switch.
  if kill -0 "$1" 2>/dev/null; then fail "AMC could not check the running process. Check your system permissions and try again."; fi
}

studio_process() {
  case "$2" in ''|0*|*[!0-9]*) return 1 ;; esac
  if [ "$PREVIEW" = 1 ]; then
    if ! DAEMON_LOCATION=$(lsof -a -p "$2" -d cwd -Fn 2>/dev/null) || ! printf '%s\n' "$DAEMON_LOCATION" | grep -q '^n/'; then
      unreadable_process "$2"
      return 1
    fi
    printf '%s\n' "$DAEMON_LOCATION" | grep -Fxq "n$(cd "$1" && pwd -P)" || return 1
  fi
  if ! DAEMON_COMMAND=$(ps -ww -o command= -p "$2" 2>/dev/null) || [ -z "$DAEMON_COMMAND" ]; then
    unreadable_process "$2"
    return 1
  fi
  case "$DAEMON_COMMAND" in
    *" _studio-daemon --workspace "*)
      EXPECTED_DIR=$(cd "$1" && pwd -P) || return 1
      case "$DAEMON_COMMAND " in
        *" _studio-daemon --workspace $EXPECTED_DIR "|*" _studio-daemon --workspace $EXPECTED_DIR --"*) return 0 ;;
        *) fail "AMC found another workspace running. Check the original workspace before trying again." ;;
      esac ;;
  esac
  printf '%s\n' "$DAEMON_COMMAND" | grep -Eq '(^|[[:space:]])_studio-daemon([[:space:]]|$)'
}

# Bind Quit to one launch, including its start time in case the system reuses the pid.
studio_instance() {
  node -e 'try {
    const {pid,startedTs} = JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));
    if ([pid,startedTs].every(n => Number.isSafeInteger(n) && n > 0)) process.stdout.write(pid + ":" + startedTs);
  } catch {}' "$1/.amc/studio/state.json" 2>/dev/null
}

# Only state.json identifies a daemon for down. A stale pid can now be another program's.
daemon_from_state() {
  DAEMON_PID=""
  [ -f "$1/.amc/studio/state.json" ] || return 1
  DAEMON_PID=$(node -e 'try { const pid = JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).pid; console.log(Number.isSafeInteger(pid) && pid > 0 ? pid : "") } catch {}' "$1/.amc/studio/state.json" 2>/dev/null) \
    || fail "AMC could not check whether Studio is running. Check that Node.js is available and try again."
  studio_process "$1" "$DAEMON_PID"
}

# An empty directory bridges the gap after down removes state.json, including a retry
# from a different launcher. Its pid can only postpone a start, never signal a process.
STILL_STOPPING="AMC Studio is still stopping. Wait for it to close before starting AMC again."
check_pending_stop() {
  for PENDING in "$1"/.amc/studio/.launcher-stopping-*; do
    [ -d "$PENDING" ] || continue
    PENDING_PID=${PENDING##*/.launcher-stopping-}
    case "$PENDING_PID" in ''|0*|*[!0-9]*) continue ;; esac
    if studio_process "$1" "$PENDING_PID"; then
      # If down itself was interrupted before it cleared state, Stop may retry the
      # independently verified live daemon. No other operation can pass this point.
      if [ "$MODE" != stop ] || ! daemon_from_state "$1" || [ "$DAEMON_PID" != "$PENDING_PID" ]; then fail "$STILL_STOPPING"; fi
      # The first down can still clear state while this Stop is checking it.
      continue
    fi
    rmdir "$PENDING" 2>/dev/null || true
  done
}

live_daemon() {
  if daemon_from_state "$1"; then return 0; fi
  # Another launcher may have signalled Studio during package verification.
  check_pending_stop "$1"
  return 1
}

# amc down clears state.json as soon as it signals Studio. Wait for the original process to exit
# before replacing a runtime, changing the preview marker, or opening another Studio on its ports.
stop_studio() {
  if live_daemon "$1"; then
    [ -x "$AMC_BIN" ] || fail "AMC cannot stop Studio because the runtime is incomplete. Open an intact copy and try again."
    STOPPING="$1/.amc/studio/.launcher-stopping-$DAEMON_PID"
    # Reuse a pending stop only for the daemon independently identified above.
    if ! mkdir "$STOPPING" 2>/dev/null; then
      if [ "$MODE" != stop ] || [ ! -d "$STOPPING" ] || [ -L "$STOPPING" ]; then
        fail "AMC could not track Studio shutdown. Check the workspace and try again."
      fi
    fi
    if [ -n "${AMC_STOP_INSTANCE:-}" ]; then
      [ "$(studio_instance "$1")" = "$EXPECTED_INSTANCE" ] && [ "$DAEMON_PID" = "${EXPECTED_INSTANCE%%:*}" ] || fail "$CHANGED"
    fi
    run_limited "$STOP_LIMIT" in_dir "$1" env AMC_NO_AUTO_REBUILD=1 "$AMC_BIN" down >>"$LOG_FILE" 2>&1 || true
    WAITED=0
    while kill -0 "$DAEMON_PID" 2>/dev/null; do
      if [ "$WAITED" -ge "$STOP_LIMIT" ]; then
        log "$STILL_STOPPING"
        say "AMC_ERROR=$STILL_STOPPING"
        return 1
      fi
      if [ "$WAITED" -eq 15 ]; then say "AMC_STATUS=Waiting for the previous copy of AMC to close"; fi
      sleep 1
      WAITED=$((WAITED + 1))
    done
    rmdir "$STOPPING" 2>/dev/null || true
  else
    STATE_FILE="$1/.amc/studio/state.json"
    if [ -e "$STATE_FILE" ]; then
      [ -n "$DAEMON_PID" ] || fail "AMC could not check whether Studio stopped. Keep the workspace intact and check the launcher log."
      rm -f "$STATE_FILE"
    fi
  fi
}

# Before another workspace opens. In a folder of the person, an AMC that a terminal started runs on other ports and stays.
leave_studio() {
  if [ -z "$OWN" ]; then stop_studio "$WORKSPACE_DIR"; return; fi
  stop_studio "$SUPPORT_DIR/workspace"
  if live_daemon "$OWN" && [ "$(studio_port "$OWN" "$AMC_STUDIO_PORT")" != "$AMC_STUDIO_PORT" ]; then return 0; fi
  stop_studio "$OWN"
}

# True when something on this machine accepts connections on the port (2 s at most).
port_taken() {
  node -e 'const s = require("node:net").connect(Number(process.argv[1]), "127.0.0.1"); s.setTimeout(2000, () => process.exit(1)); s.on("connect", () => process.exit(0)).on("error", () => process.exit(1))' "$1" >/dev/null 2>&1
}

# Why a taken port stops AMC, in words: another AMC Studio (told by its _studio-daemon command line), or another
# program named by its process name, or (when no owner can be found) a program that may be either.
port_problem() {
  HOLDER=$(lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true)
  # Minimal Linux installs have no lsof; ss names the owner as users:(("node",pid=1234,fd=20)).
  [ -n "$HOLDER" ] || HOLDER=$(ss -ltnpH "sport = :$1" 2>/dev/null | sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' | head -n 1 || true)
  if [ -z "$HOLDER" ]; then
    printf '%s' "AMC could not start because another program on $MACHINE uses port $1 (it may be another AMC Studio), which AMC needs. Quit that program or stop that Studio, then $AGAIN."
    return 0
  fi
  if ps -ww -o command= -p "$HOLDER" 2>/dev/null | grep -q '_studio-daemon'; then
    if command -v amc >/dev/null 2>&1; then
      HOW="To stop it, type amc down in Terminal in the folder where it was started"
    else
      HOW="Stop that Studio, or quit the program that started it"
    fi
    printf '%s' "AMC could not start because another AMC Studio on $MACHINE already uses port $1, probably one started from a terminal. $HOW, then $AGAIN."
    return 0
  fi
  NAME=$(basename -- "$(ps -o comm= -p "$HOLDER" 2>/dev/null || true)" 2>/dev/null | LC_ALL=C tr -cd 'A-Za-z0-9._ -' | cut -c1-60)
  if [ -n "$NAME" ]; then NAME=" ($NAME)"; fi
  printf '%s' "AMC could not start because another program on $MACHINE uses port $1$NAME, which AMC needs. Quit that program, then $AGAIN."
}

# Starts Studio in one workspace (extra amc up options follow). A Studio it starts stays in STARTING_DIR until the
# mode has finished, so a signal before then stops it again. On failure it explains a port of the app that another
# program holds, otherwise point to the log without copying its contents.
start_studio() {
  DIR=$1
  shift
  say "AMC_STATUS=Starting the record book"
  mkdir -p "$DIR" || fail "$WRITE_ERROR"
  if live_daemon "$DIR"; then STARTED=0; else STARTED=1; STARTING_DIR=$DIR; fi
  LOG_START=$(wc -c <"$LOG_FILE" 2>/dev/null || echo 0)
  if run_limited "$START_LIMIT" in_dir "$DIR" "$AMC_BIN" up --no-open "$@" >>"$LOG_FILE" 2>&1; then
    say "AMC_STARTED=$STARTED"
    if [ "${AMC_TRACK_INSTANCE:-}" = 1 ]; then
      INSTANCE=$(studio_instance "$DIR")
      [ -z "$INSTANCE" ] || say "AMC_INSTANCE=$INSTANCE"
    fi
    return 0
  else
    STATUS=$?
  fi
  if [ "$STARTED" = 1 ]; then stop_studio "$DIR"; fi
  STARTING_DIR=""
  if [ "$STATUS" = 124 ]; then
    fail "AMC did not finish starting within $(limit_words "$START_LIMIT"), so it was stopped. Details are in $LOG_FILE. Then $AGAIN."
  fi
  if [ "$PREVIEW" = 1 ] && [ "$STARTED" = 0 ]; then
    fail "AMC could not verify your running workspace. Quit AMC Preview and reopen it. If this continues, restore the signed workspace settings. Details are in $LOG_FILE."
  fi
  if [ "$STUDIO_OS" = mac ] && [ -f "$DIR/.amc/vault.amcvault" ] && tail -c "+$((LOG_START + 1))" "$LOG_FILE" | grep -q "no passphrase for it was found"; then no_passphrase; fi
  for PORT in "$AMC_STUDIO_PORT" "$AMC_HOST_PORT" "$AMC_GATEWAY_PORT" "$AMC_PROXY_PORT" "$AMC_DASHBOARD_PORT" "$AMC_METRICS_PORT"; do
    if port_taken "$PORT"; then fail "$(port_problem "$PORT")"; fi
  done
  fail "AMC could not start: check the launcher log. Details are in $LOG_FILE."
}

# The port Studio bound (state.json apiPort), else the configured one.
studio_port() {
  PORT=$(node -e 'try { const port = require(process.argv[1]).apiPort; console.log(Number.isInteger(port) && port > 0 && port < 65536 ? port : "") } catch {}' "$1/.amc/studio/state.json" 2>/dev/null || true)
  printf '%s\n' "${PORT:-$2}"
}

# ---- macOS: secrets in the Keychain, and the owner signed in for you --------------------------------------------------

# The account of the remembered-passphrase store (src/vault/passphraseStore.ts workspaceKey): the first 32 hex digits of
# the SHA-256 of the workspace's resolved path, as amc run in that folder computes it.
workspace_key() {
  (cd "$WORKSPACE_DIR" && node -e 'console.log(require("node:crypto").createHash("sha256").update(process.cwd()).digest("hex").slice(0, 32))')
}

keychain_read() {
  security find-generic-password -a "$2" -s "$1" -w 2>/dev/null
}

# security -i reads the command from stdin, so the secret is in no process's arguments; read back to confirm.
keychain_write() {
  printf 'add-generic-password -U -a %s -s %s -w %s\n' "$2" "$1" "$3" | security -i >/dev/null 2>&1 || return 1
  [ "$(keychain_read "$1" "$2")" = "$3" ]
}

# errSecItemNotFound (-25300) exits as 44. A locked or inaccessible Keychain never means an empty one.
preview_require_empty() {
  RESULT=0
  keychain_read "$1" "$KEY" >/dev/null || RESULT=$?
  case "$RESULT" in
    44) return 0 ;;
    0) fail "This workspace already has a $1 entry in Keychain. Restore the matching workspace before continuing." ;;
    *) fail "AMC could not check the original Keychain. Unlock the login keychain and click Retry." ;;
  esac
}

preview_create_secret() {
  # No -U. An entry created between checking and writing wins, even when its value cannot be read.
  printf 'add-generic-password -a %s -s %s -w %s\n' "$KEY" "$1" "$2" | security -i >/dev/null 2>&1 || return 1
  [ "$(keychain_read "$1" "$KEY")" = "$2" ]
}

no_passphrase() {
  LINE="cd '$(printf '%s' "$WORKSPACE_DIR" | sed "s/'/'\\\\''/g")' && '$(printf '%s' "$AMC_BIN" | sed "s/'/'\\\\''/g")' up"
  # --no-baseline: this start always asks about the passphrase. The short start uses the saved one without a word.
  [ -z "$OWN" ] || fail "The app does not have the passphrase of this folder. Did you rename or move it? Give it its old name and place, then open it again. Did you set it up in the terminal yourself? Open Terminal, type $LINE --no-baseline and press Return, say yes to both questions, then click Retry. Did somebody else give you this folder? Then do not open it here."
  fail "Your workspace has a vault, but its passphrase is not in your macOS Keychain, so AMC cannot open it. If you know the passphrase: open Terminal, type $LINE and press Return, enter the passphrase when asked, and say yes when AMC offers to remember it. Then click Retry."
}

new_secret() {
  LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 32
}

console_user_name() {
  NAME=$(id -un | LC_ALL=C tr -cd 'A-Za-z0-9._-' | cut -c1-64)
  printf '%s\n' "${NAME:-owner}"
}

# This helper checks Studio's private challenge before either a link or a password leaves the launcher.
person() {
  (cd "$WORKSPACE_DIR" && node "$APP_RESOURCES_DIR/startLink.mjs" "$1" "$RUNTIME_DIR" "${PORT:-}") 2>/dev/null
}

first_person() {
  person first >/dev/null || fail "AMC could not make your first chat. Check the workspace and try again."
}

# First start of your own workspace: a vault passphrase into the Keychain entry amc up reads (service amc-vault), the
# vault and policies (amc up), then a limited local person. Only account makes the owner (service
# amc-console). amc gets the passphrase in its environment and the password on stdin, never in an argument or a file.
first_run_setup() {
  say "AMC_STATUS=Making your workspace"
  VAULT_PASSPHRASE=$(keychain_read amc-vault "$KEY" || true)
  if [ -z "$VAULT_PASSPHRASE" ]; then
    [ ! -f "$WORKSPACE_DIR/.amc/vault.amcvault" ] || no_passphrase
    preview_require_empty amc-vault
    VAULT_PASSPHRASE=$(new_secret)
    [ "${#VAULT_PASSPHRASE}" = 32 ] || fail "AMC could not make a password. Start AMC again."
    keychain_write amc-vault "$KEY" "$VAULT_PASSPHRASE" \
      || fail "AMC could not save a vault passphrase in your macOS Keychain, so it did not create the vault. Unlock your login keychain, then click Retry."
  fi
  export AMC_VAULT_PASSPHRASE="$VAULT_PASSPHRASE"
  [ ! -e "$USER_FILE" ] && [ ! -e "$WORKSPACE_DIR/.amc/users.yaml.sig" ] || fail "Your owner account is missing. Restore your original workspace to continue."
  start_studio "$WORKSPACE_DIR" ${OWN:+--no-baseline}
  first_person
  unset AMC_VAULT_PASSPHRASE VAULT_PASSPHRASE
}

# A failed save can be retried after confirmation. Keep only a fingerprint of the random
# password here. Never adopt an unrelated Keychain entry or replace a saved password.
owner_mark() {
  printf '%s' "$KEY:$CONSOLE_USER:$CONSOLE_PASSWORD" | node -e '
    const hash = require("node:crypto").createHash("sha256");
    process.stdin.on("data", chunk => hash.update(chunk)).on("end", () => process.stdout.write(hash.digest("hex")))'
}

resume_owner() {
  [ -f "$PENDING_USER" ] && [ ! -L "$PENDING_USER" ] || return 1
  CONSOLE_USER=$(console_user_name)
  CONSOLE_PASSWORD=$(keychain_read amc-console "$KEY") || return 1
  MARK=$(owner_mark) || return 1
  [ "${#MARK}" = 64 ] && [ "${#CONSOLE_PASSWORD}" = 32 ] && [ "$(head -c 66 "$PENDING_USER")" = "$MARK" ]
}

save_owner_name() {
  (set -C; printf '%s\n' "$CONSOLE_USER" > "$USER_FILE.$$") && mv "$USER_FILE.$$" "$USER_FILE" ||
    fail "AMC could not save your account. Check free space and open AMC again."
  rm -f "$PENDING_USER"
}

create_console_owner() {
  say "AMC_STATUS=Creating your owner account."
  if ! resume_owner; then
    preview_require_empty amc-console
    CONSOLE_USER=$(console_user_name)
    CONSOLE_PASSWORD=$(new_secret)
    [ "${#CONSOLE_PASSWORD}" = 32 ] && owner_mark > "$PENDING_USER" || fail "$WRITE_ERROR"
    preview_create_secret amc-console "$CONSOLE_PASSWORD" || fail "AMC could not create your console password in Keychain. Check your original entries."
  fi
  if ! printf '%s' "$CONSOLE_PASSWORD" | (cd "$WORKSPACE_DIR" && "$AMC_BIN" user init --username "$CONSOLE_USER" --password-file /dev/stdin) >/dev/null 2>&1; then
    fail "AMC could not save your account. Check free space, open Chat and choose Keep my work again."
  fi
  unset CONSOLE_PASSWORD
  save_owner_name
}

# Signs the owner in through the console's own POST /auth/login (15 s at most). The password goes from the Keychain to
# node on a pipe. Only a temporary pairing cookie or a signed session comes back. Exit 3: the console refused the password; 1: anything else.
console_session() {
  keychain_read amc-console "$KEY" | (cd "$WORKSPACE_DIR" && node "$APP_RESOURCES_DIR/startLink.mjs" login "$RUNTIME_DIR" "$PORT" "$CONSOLE_USER") 2>>"$LOG_FILE"
}

# A missing Keychain item never grants permission to replace an existing account.
sign_in() {
  read_console_user || fail "AMC could not read your account. Restore the original workspace."
  STATUS=0
  SESSION=$(console_session) || STATUS=$?
  if [ "$STATUS" = 3 ]; then
    fail "AMC started, but could not sign you in. Your password is unchanged. In Keychain Access, update amc-console for this workspace with your current console password, then click Retry."
  fi
  if [ "$STATUS" != 0 ] || [ -z "$SESSION" ]; then
    fail "AMC started, but could not sign you in. Unlock your login keychain if macOS asks, then click Retry. Details are in $LOG_FILE."
  fi
  say "AMC_SESSION=$SESSION"
}

# ---- Linux: the chat opens from the terminal, so its link passes no script and no log -------------------------------
at_terminal() {
  if (: </dev/tty) 2>/dev/null; then (in_dir "$WORKSPACE_DIR" "$@") </dev/tty >/dev/tty 2>&1
  else (in_dir "$WORKSPACE_DIR" "$@") </dev/null >/dev/null 2>>"$LOG_FILE"; fi
}
open_chat() {
  at_terminal node "$APP_RESOURCES_DIR/startLink.mjs" open "$RUNTIME_DIR" "$PORT" && return 0 || STATUS=$?
  [ "$STATUS" = 4 ] && [ -z "${1:-}" ] || fail "AMC could not open your chat. Stop AMC with amc-studio.sh --stop. Then start it from your applications menu or in a terminal."
  CONSOLE_USER=$(console_user_name) # This workspace needs a named owner.
  say "AMC_STATUS=Create the owner account you will sign in with ($CONSOLE_USER). AMC asks for its password now."
  at_terminal "$AMC_BIN" user init --username "$CONSOLE_USER" \
    || fail "AMC could not create your owner account. Open AMC from your applications menu, or run amc-studio.sh in a terminal."
  printf '%s\n' "$CONSOLE_USER" > "$USER_FILE"
  open_chat again
}

# ---- Modes ----------------------------------------------------------------------------------------------------------

# Only the native first launch authorizes a fresh recorder. A workspace alone can never replace the Keychain pin.
preview_workspace() {
  NEW_WORKSPACE=0
  if [ ! -e "$WORKSPACE_DIR/.amc" ]; then
    NEW_WORKSPACE=1
    [ "${AMC_PREVIEW_NEW_WORKSPACE:-}" = 1 ] || fail "Open the AMC app to start your first chat."
    [ -z "$(ls -A "$WORKSPACE_DIR")" ] && [ ! -L "$WORKSPACE_DIR" ] && [ ! -e "$USER_FILE" ] \
      || fail "The new workspace folder contains other files. AMC left them untouched."
    preview_require_empty amc-monitor
    preview_require_empty amc-vault
    preview_require_empty amc-console
    say "AMC_STATUS=Making your workspace"
    VAULT_PASSPHRASE=$(new_secret)
    [ "${#VAULT_PASSPHRASE}" = 32 ] || fail "AMC could not make a password. Start AMC again."
    preview_create_secret amc-vault "$VAULT_PASSPHRASE" || fail "Unlock your login keychain, then click Retry."
    export AMC_VAULT_PASSPHRASE="$VAULT_PASSPHRASE"
    run_limited "$START_LIMIT" in_dir "$WORKSPACE_DIR" "$AMC_BIN" init --minimal >>"$LOG_FILE" 2>&1 \
      || fail "AMC could not create the workspace. Details are in $LOG_FILE."
    say "AMC_STATUS=Preparing your seal"
    PIN=$(cd "$WORKSPACE_DIR" && node "$APP_RESOURCES_DIR/recorder.mjs" new 2>>"$LOG_FILE") \
      || fail "AMC could not verify the new recorder against its private signing key."
    preview_create_secret amc-monitor "$PIN" || fail "AMC could not save the recorder in Keychain. Keep this folder intact."
  else
    PIN=$(keychain_read amc-monitor "$KEY" || true)
    [ -n "$PIN" ] || fail "The trusted recorder is missing from Keychain. Unlock it or restore the original entry. AMC left your records untouched."
    AMC_VAULT_PASSPHRASE=$(keychain_read amc-vault "$KEY" || true)
    [ -n "$AMC_VAULT_PASSPHRASE" ] || fail "Unlock the login keychain that holds your AMC Preview vault passphrase, then click Retry."
    export AMC_VAULT_PASSPHRASE
  fi
  export AMC_EXPECTED_MONITOR_FINGERPRINT="$PIN"
  (cd "$WORKSPACE_DIR" && node "$APP_RESOURCES_DIR/recorder.mjs" check) >>"$LOG_FILE" 2>&1 \
    || fail "This workspace does not match your trusted recorder. Check your Keychain and restore the original workspace."
  say "AMC_RECORDER=$PIN"
  if [ "$NEW_WORKSPACE" = 1 ]; then
    first_person
  elif [ ! -s "$WORKSPACE_DIR/.amc/users.yaml" ]; then
    fail "Your owner account is missing. Restore your original workspace to continue."
  fi
  start_studio "$WORKSPACE_DIR" --no-baseline
  unset AMC_VAULT_PASSPHRASE VAULT_PASSPHRASE
  live_daemon "$WORKSPACE_DIR" && lsof -nP -a -p "$DAEMON_PID" -iTCP:"$AMC_STUDIO_PORT" -sTCP:LISTEN -Fn 2>/dev/null | grep -Fxq "n127.0.0.1:$AMC_STUDIO_PORT" \
    || fail "AMC could not confirm which program opened your local console, so it kept your password in Keychain."
}

run_workspace() {
  ensure_runtime
  stop_studio "$DEMO_DIR"
  [ -z "$OWN" ] || stop_studio "$SUPPORT_DIR/workspace"
  if [ "$MODE" = account ] && [ ! -s "$WORKSPACE_DIR/.amc/users.yaml" ]; then
    fail "AMC could not find your chat. Open the app again."
  fi
  [ -n "$OWN" ] || { mkdir -p "$WORKSPACE_DIR" && chmod 700 "$WORKSPACE_DIR"; } || fail "$WRITE_ERROR"
  if [ "$STUDIO_OS" = mac ]; then
    KEY=$(workspace_key)
    if [ "$PREVIEW" = 1 ]; then preview_workspace
    elif [ -f "$WORKSPACE_DIR/.amc/users.yaml" ]; then start_studio "$WORKSPACE_DIR" ${OWN:+--no-baseline}; else first_run_setup; fi
  else start_studio "$WORKSPACE_DIR"; fi
  PORT=$(studio_port "$WORKSPACE_DIR" "$AMC_STUDIO_PORT")
  [ "$PREVIEW" != 1 ] || [ "$PORT" = "$AMC_STUDIO_PORT" ] || fail "The console address changed. Please restart AMC Preview."
  [ -z "$OWN" ] || own_confirm
  PAGE="" TERMINAL_OWNER=0
  if [ "$STUDIO_OS" = mac ]; then
    STATE=$(person state) || fail "AMC could not check your account. Restore your original workspace to continue."
    if [ "$STATE" = first ] && [ ! -e "$USER_FILE" ] && [ ! -L "$USER_FILE" ]; then
      if [ "$MODE" = account ]; then
        person verify || fail "AMC could not confirm which program opened your workspace. Open AMC again."
        AMC_VAULT_PASSPHRASE=$(keychain_read amc-vault "$KEY" || true)
        [ -n "$AMC_VAULT_PASSPHRASE" ] || fail "Unlock your login keychain, then click Retry."
        export AMC_VAULT_PASSPHRASE
        create_console_owner
        unset AMC_VAULT_PASSPHRASE
      else
        CODE=$(person chat) || fail "AMC could not open a private chat on this computer. Check your settings and open AMC again."
        case "$CODE" in *[!A-Za-z0-9_-]*) fail "AMC could not open your chat. Open AMC again." ;; esac
        [ "${#CODE}" = 32 ] || fail "AMC could not open your chat. Open AMC again."
        PAGE="chat#start=$CODE"
      fi
    elif [ "$STATE" = owner ] && [ ! -e "$USER_FILE" ] && resume_owner; then
      unset CONSOLE_PASSWORD
      save_owner_name
    elif [ "$STATE" = owner ] && [ -n "$OWN" ] && [ ! -e "$USER_FILE" ] && [ ! -L "$USER_FILE" ]; then
      TERMINAL_OWNER=1 # The page asks for the password, because only the person knows it.
    elif [ "$STATE" != owner ] || [ ! -s "$USER_FILE" ] || [ -L "$USER_FILE" ]; then
      fail "AMC could not identify the owner of this workspace. Restore your account information before continuing."
    fi
    if [ -z "$PAGE" ]; then
      person verify || fail "AMC could not confirm which program opened your local console, so it kept your password in Keychain."
      [ "$TERMINAL_OWNER" = 1 ] || sign_in
    fi
  fi
  if [ "$STUDIO_OS" = linux ] && [ "${AMC_AT_LOGIN:-}" != 1 ]; then
    if [ "$MODE" = account ]; then at_terminal "$AMC_BIN" account || fail "AMC did not make your account. Run amc-studio.sh --account in a terminal to try again."
    else open_chat; [ "$(person state)" != first ] || say "AMC_NO_ACCOUNT=1"; fi
  fi
  STARTING_DIR=""
  if [ -n "$OWN" ]; then say "AMC_TITLE=${OWN##*/}"; else say "AMC_TITLE=My workspace"; fi
  say "AMC_STUDIO_URL=http://127.0.0.1:$PORT/console/$PAGE"
}

run_demo() {
  ensure_runtime
  leave_studio
  start_studio "$DEMO_DIR" --demo
  PORT=$(studio_port "$DEMO_DIR" "$AMC_HOST_PORT")
  STARTING_DIR=""
  say "AMC_TITLE=Demo workspace (view only)"
  say "AMC_STUDIO_URL=http://127.0.0.1:$PORT/w/demo/console/"
}

if [ "$MODE" != info ]; then
  [ -z "$OWN" ] || own_prepare
  check_pending_stop "$WORKSPACE_DIR"
  check_pending_stop "$DEMO_DIR"
fi

case "$MODE" in
  info)
    say "AMC_LOG_FILE=$LOG_FILE"
    say "AMC_RUNTIME_DIR=$RUNTIME_DIR"
    say "AMC_WORKSPACE_DIR=$WORKSPACE_DIR"
    CONSOLE_USER=""
    if [ -e "$USER_FILE" ]; then read_console_user || fail "AMC could not read your account. Restore the original workspace."; fi
    say "AMC_CONSOLE_USER=$CONSOLE_USER"
    if command -v node >/dev/null 2>&1; then say "AMC_NODE=Node.js $(node --version 2>/dev/null | LC_ALL=C tr -cd 'A-Za-z0-9.+-' | cut -c1-40) ($(command -v node))"; fi
    if [ -f "$WORKSPACE_DIR/.amc/users.yaml" ]; then say "AMC_SETUP_DONE=1"; else say "AMC_SETUP_DONE=0"; fi
    [ -z "$OWN" ] || { [ -e "$OWN/.amc" ] && own_known; } || { [ ! -e "$OWN/.amc" ] && say "AMC_FOLDER_NEW=1"; } || say "AMC_FOLDER_NEW=records"
    ;;
  workspace|account) run_workspace ;;
  demo) run_demo ;;
  leave) leave_studio; stop_studio "$DEMO_DIR" ;;
  stop)
    if [ -n "${AMC_STOP_INSTANCE:-}" ]; then
      CHANGED="AMC changed while you were using it. Check the running copy before stopping it."
      case "$AMC_STOP_INSTANCE" in
        workspace:*) TARGET="$WORKSPACE_DIR" ;;
        demo:*) TARGET="$DEMO_DIR" ;;
        *) fail "$CHANGED" ;;
      esac
      EXPECTED_INSTANCE=${AMC_STOP_INSTANCE#*:}
      [ -n "$EXPECTED_INSTANCE" ] && [ "$(studio_instance "$TARGET")" = "$EXPECTED_INSTANCE" ] || fail "$CHANGED"
      stop_studio "$TARGET"
    else
      stop_studio "$WORKSPACE_DIR"
      stop_studio "$DEMO_DIR"
    fi
    ;;
  *) fail "Unknown launcher mode: $MODE" ;;
esac
