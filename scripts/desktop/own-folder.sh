# Read by launch-studio.sh when the Mac app opens a folder that the person chose (AMC_APP_FOLDER).
# The launcher was made for a folder that only AMC uses. A project belongs to the person: its files keep their rights,
# what an agent makes there gets the usual ones, and only .amc is closed for others.

# A folder can be renamed or deleted while its AMC runs. Nothing can be read there then, so the process on the port of the
# app is asked: only the one that names exactly this folder is stopped.
own_stop_lost() {
  OWN_LOST=$(lsof -nP -iTCP:"$AMC_STUDIO_PORT" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true)
  [ -n "$OWN_LOST" ] || return 1
  case "${AMC_STOP_INSTANCE:-workspace:$OWN_LOST:}" in "workspace:$OWN_LOST:"*) ;; *) return 1 ;; esac
  case "$(ps -ww -o command= -p "$OWN_LOST" 2>/dev/null || true)" in
    *" _studio-daemon --workspace $AMC_APP_FOLDER"|*" _studio-daemon --workspace $AMC_APP_FOLDER --"*) ;;
    *) return 1 ;;
  esac
  kill -TERM "$OWN_LOST" 2>/dev/null || true
  OWN_WAITED=0
  while kill -0 "$OWN_LOST" 2>/dev/null; do
    if [ "$OWN_WAITED" -ge "$STOP_LIMIT" ]; then echo "AMC_ERROR=AMC Studio is still stopping. Wait for it to close before starting AMC again."; exit 1; fi
    sleep 1
    OWN_WAITED=$((OWN_WAITED + 1))
  done
}
# A folder that cannot be opened can always be left. The next start says when a port is still taken.
own_refuse() {
  case "$MODE:${AMC_STOP_INSTANCE:-}" in
    leave:*) own_stop_lost || true; exit 0 ;;
    stop:demo:*) [ -z "${LOCK:-}" ] || rm -f "$LOCK"; AMC_APP_FOLDER="" exec /bin/sh "$0" stop ;;
    stop:*) if own_stop_lost; then exit 0; fi ;;
  esac
  echo "AMC_ERROR=$1"
  exit 1
}
[ "$PREVIEW" = 0 ] || own_refuse "AMC Preview works in a folder of its own. Open AMC to work in this folder."
[ -d "$AMC_APP_FOLDER" ] || own_refuse "This folder is not there any more. Open another one with File, Open Folder."
OWN=$(CDPATH= cd -- "$AMC_APP_FOLDER" 2>/dev/null && pwd -P) || own_refuse "This folder is closed for AMC. Allow it in System Settings, Privacy & Security, Files and Folders, or open another folder."
OWN_HOME=$(CDPATH= cd -- "$HOME" 2>/dev/null && pwd -P) || OWN_HOME=$HOME
OWN_SUPPORT=$(CDPATH= cd -- "$SUPPORT_DIR" 2>/dev/null && pwd -P) || OWN_SUPPORT=$SUPPORT_DIR
OWN_APP=$(CDPATH= cd -- "$APP_RESOURCES_DIR" 2>/dev/null && pwd -P) || OWN_APP=$APP_RESOURCES_DIR
OWN_WORDS="AMC needs a folder of its own. Choose a project folder, not your whole home folder."
# The home folder and everything above it, AMC's own folders and what lies above them, and the top of a disk.
case "$OWN_HOME/" in "${OWN%/}"/*) own_refuse "$OWN_WORDS" ;; esac
case "$OWN_SUPPORT/" in "$OWN"/*) own_refuse "$OWN_WORDS" ;; esac
case "$OWN/" in
  "$OWN_SUPPORT"/*|"$OWN_HOME/.amc"/*|*/.amc/*|"$OWN_HOME/Library/Application Support/Agent Maturity Compass"*|"$OWN_APP"/*) own_refuse "$OWN_WORDS" ;;
esac
# The same folder has a second name on a Mac (/System/Volumes/Data), and a disk may not tell capital letters apart.
[ ! "$OWN" -ef "$HOME" ] && [ ! "$OWN" -ef "$SUPPORT_DIR" ] || own_refuse "$OWN_WORDS"
[ "$(df -P "$OWN" 2>/dev/null | sed -n '$s/^.*[0-9]% *//p')" != "$OWN" ] || own_refuse "$OWN_WORDS"
[ -O "$OWN" ] || own_refuse "This folder belongs to somebody else. Choose a folder of your own."
[ -w "$OWN" ] && [ -x "$OWN" ] || own_refuse "AMC cannot write to this folder. Choose a folder where you can save files."
# AMC makes no links among its records, so one that is there leads somewhere else. A kept copy of an agent can hold some.
[ -z "$(find "$OWN/.amc" -type d -name snapshots -prune -o -type l -print 2>/dev/null | head -n 1)" ] || own_refuse "This folder has links in its .amc folder, and AMC does not follow them. Take them out, or open another folder. Did somebody else give it to you? Then do not open it here."

WORKSPACE_DIR=$OWN
if command -v sha256sum >/dev/null 2>&1; then OWN_MARK=$(printf '%s' "$OWN" | sha256sum); else OWN_MARK=$(printf '%s' "$OWN" | shasum -a 256); fi
OWN_MARK=$(printf '%s' "$OWN_MARK" | cut -c1-32)
[ "${#OWN_MARK}" = 32 ] || own_refuse "AMC could not open this folder. Try again."
USER_FILE="$SUPPORT_DIR/console-user-$OWN_MARK"
[ -e "$OWN/.amc" ] || [ ! -e "$USER_FILE" ] || own_refuse "This folder had an account, and its .amc folder is gone. Put the old .amc folder back, or give the folder another name to start again."
# Whether this Mac made the records there: then the Keychain holds their passphrase. Only the entry is looked for, not its value.
own_known() { security find-generic-password -a "$OWN_MARK" -s amc-vault >/dev/null 2>&1; }

# A Mac app knows few places where programs stand, and the commands of an agent get the same few. So ask the person's own
# shell once for its PATH. Many people set it in .zshrc, so the shell reads that too. Nothing else that it prints is used.
own_ask_shell() {
  cd "$HOME" || return 0
  TERM=dumb "$SHELL" -ilc 'printf "\n<amc-path>%s</amc-path>\n" "$PATH"' </dev/null 2>/dev/null \
    | LC_ALL=C sed -n 's/^<amc-path>\(.*\)<\/amc-path>$/\1/p'
}
own_ask_path() {
  case "${SHELL:-}" in /*) [ -x "$SHELL" ] || return 0 ;; *) return 0 ;; esac
  OWN_PATH_FILE="$LOG_DIR/.path-$$"
  rm -f "$OWN_PATH_FILE"
  # A shell that a person types into does not listen to a polite stop.
  STOP_SIGNAL=KILL
  run_limited "${AMC_LAUNCHER_SHELL_LIMIT:-5}" own_ask_shell >"$OWN_PATH_FILE" || log "The shell did not say where programs stand."
  OWN_MORE=$(tail -n 1 "$OWN_PATH_FILE" 2>/dev/null || true)
  rm -f "$OWN_PATH_FILE"
  case "$OWN_MORE" in *[[:cntrl:]]*) return 0 ;; esac
  while [ -n "$OWN_MORE" ]; do
    OWN_ONE=${OWN_MORE%%:*}
    case "$OWN_MORE" in *:*) OWN_MORE=${OWN_MORE#*:} ;; *) OWN_MORE="" ;; esac
    # Only whole places, and none inside the folder: a project must not say which node or git runs.
    case "$OWN_ONE/" in "$OWN"/*) continue ;; esac
    case ":$PATH:" in *":$OWN_ONE:"*) continue ;; esac
    case "$OWN_ONE" in /*) PATH="$PATH:$OWN_ONE" ;; esac
  done
  export PATH
}
# Some programs named node look into the current folder to choose the real one. So ask once in the home folder, and take
# the program itself from then on.
own_path() {
  case "$MODE" in leave|stop) command -v node >/dev/null 2>&1 || own_ask_path ;; *) own_ask_path ;; esac
  command -v node >/dev/null 2>&1 || return 0
  OWN_NODE=$(cd "$HOME" && node -p process.execPath 2>/dev/null) || OWN_NODE=""
  case "$OWN_NODE" in
    "$OWN"/*) own_refuse "AMC needs Node.js from outside this folder. Install Node.js from https://nodejs.org, then $AGAIN." ;;
    /*/node) PATH="${OWN_NODE%/node}:$PATH"; export PATH ;;
    *) own_refuse "AMC needs Node.js $NODE_MIN_MAJOR or newer, and the one found on this Mac does not start ($(command -v node)). Install Node.js from https://nodejs.org, then $AGAIN." ;;
  esac
}

own_prepare() {
  own_path
  case "$MODE" in workspace|account) ;; *) return 0 ;; esac
  review_update
  [ -e "$OWN/.amc" ] || mkdir -m 700 "$OWN/.amc" || fail "AMC cannot write to this folder. Choose a folder where you can save files."
  chmod 700 "$OWN/.amc" || fail "AMC cannot write to this folder. Choose a folder where you can save files."
}

# An AMC that a terminal started stays, but not while the files under it are exchanged.
own_free_runtime() {
  if live_daemon "$OWN"; then case "$DAEMON_COMMAND" in *" $RUNTIME_DIR/"*" _studio-daemon --workspace "*) stop_studio "$OWN" ;; esac; fi
}
# state.json came with the folder, so it cannot say alone whose page this is.
own_confirm() {
  live_daemon "$OWN" && lsof -nP -a -p "$DAEMON_PID" -iTCP:"$PORT" -sTCP:LISTEN -Fn 2>/dev/null | grep -Eq "^n.*:$PORT\$" \
    || fail "AMC could not confirm which program answers for this folder, so it did not open the page."
  [ "$PORT" = "$AMC_STUDIO_PORT" ] || say "AMC_STAYS=1"
}
