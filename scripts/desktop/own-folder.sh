# Read by launch-studio.sh when the Mac app opens a folder that the person chose (AMC_APP_FOLDER).
# The launcher was made for a folder that only AMC uses. A project belongs to the person: its files keep their rights,
# what an agent makes there gets the usual ones, and only .amc is closed for others.

# Leaving a folder that is gone or closed has nothing to stop. The next start says when a port is still taken.
own_refuse() { [ "$MODE" != leave ] || exit 0; echo "AMC_ERROR=$1"; exit 1; }
[ "$PREVIEW" = 0 ] || own_refuse "AMC Preview works in a folder of its own. Open AMC to work in this folder."
[ -d "$AMC_APP_FOLDER" ] || own_refuse "This folder is not there any more. Open another one with File, Open Folder."
OWN=$(CDPATH= cd -- "$AMC_APP_FOLDER" 2>/dev/null && pwd -P) || own_refuse "This folder is closed for AMC. Allow it in System Settings, Privacy & Security, Files and Folders, or open another folder."
OWN_HOME=$(CDPATH= cd -- "$HOME" 2>/dev/null && pwd -P) || OWN_HOME=$HOME
OWN_SUPPORT=$(CDPATH= cd -- "$SUPPORT_DIR" 2>/dev/null && pwd -P) || OWN_SUPPORT=$SUPPORT_DIR
OWN_WORDS="AMC needs a folder of its own. Choose a project folder, not your whole home folder."
# The home folder and everything above it, AMC's own folders and what lies above them, and the top of a disk.
case "$OWN_HOME/" in "${OWN%/}"/*) own_refuse "$OWN_WORDS" ;; esac
case "$OWN_SUPPORT/" in "$OWN"/*) own_refuse "$OWN_WORDS" ;; esac
case "$OWN/" in
  "$OWN_SUPPORT"/*|"$OWN_HOME/.amc"/*|*/.amc/*|"$OWN_HOME/Library/Application Support/Agent Maturity Compass"*|"$APP_RESOURCES_DIR"/*) own_refuse "$OWN_WORDS" ;;
esac
# The same folder has a second name on a Mac (/System/Volumes/Data), and a disk may not tell capital letters apart.
[ ! "$OWN" -ef "$HOME" ] && [ ! "$OWN" -ef "$SUPPORT_DIR" ] || own_refuse "$OWN_WORDS"
[ "$(df -P "$OWN" 2>/dev/null | sed -n '$s/^.*[0-9]% *//p')" != "$OWN" ] || own_refuse "$OWN_WORDS"
[ -O "$OWN" ] || own_refuse "This folder belongs to somebody else. Choose a folder of your own."
[ -w "$OWN" ] && [ -x "$OWN" ] || own_refuse "AMC cannot write to this folder. Choose a folder where you can save files."

WORKSPACE_DIR=$OWN
if command -v sha256sum >/dev/null 2>&1; then OWN_MARK=$(printf '%s' "$OWN" | sha256sum); else OWN_MARK=$(printf '%s' "$OWN" | shasum -a 256); fi
OWN_MARK=$(printf '%s' "$OWN_MARK" | cut -c1-32)
[ "${#OWN_MARK}" = 32 ] || own_refuse "AMC could not open this folder. Try again."
USER_FILE="$SUPPORT_DIR/console-user-$OWN_MARK"

# A Mac app knows few places where programs stand, and the commands of an agent get the same few. So ask the person's own
# shell once for its PATH. Many people set it in .zshrc, so the shell reads that too. Nothing else that it prints is used.
own_ask_shell() {
  cd "$HOME" || return 0
  TERM=dumb "$SHELL" -ilc 'printf "\n<amc-path>%s</amc-path>\n" "$PATH"' </dev/null 2>/dev/null \
    | LC_ALL=C sed -n 's/^<amc-path>\(.*\)<\/amc-path>$/\1/p'
}
own_path() {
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

own_prepare() {
  own_path
  case "$MODE" in workspace|account) ;; *) return 0 ;; esac
  review_update
  [ -e "$OWN/.amc" ] || mkdir -m 700 "$OWN/.amc" || fail "AMC cannot write to this folder. Choose a folder where you can save files."
}
