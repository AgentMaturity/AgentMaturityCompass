#!/bin/sh
# AMC for Linux: sh amc-studio.sh [--demo | --stop | --account | --add-to-menu | --start-with-computer | --not-with-computer]
# Starts AMC Studio in your own workspace (or the view-only demo), then opens AMC in your browser.
# --account makes your account. --add-to-menu adds AMC, with its icon, to your applications menu.
# --at-login is what the computer runs after --start-with-computer: it starts AMC, opens nothing and asks nothing.
# Built and unit-tested on macOS only; not yet run on a Linux desktop (docs/DESKTOP_PACKAGES.md).
set -eu

case "$0${HOME:-}${XDG_DATA_HOME:-}${XDG_CONFIG_HOME:-}" in
  *[[:cntrl:]]*) echo "Choose a folder without line breaks or control characters." >&2; exit 1 ;;
esac
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ -z "${HOME:-}" ] || [ "$HOME" = / ]; then
  echo "AMC could not find your home folder. Sign in to this computer again."
  exit 1
fi
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
ICON_NAME=agent-maturity-compass-studio
AUTOSTART="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/$ICON_NAME.desktop"
usage() { echo "Usage: sh amc-studio.sh [--demo | --stop | --account | --add-to-menu | --start-with-computer | --not-with-computer]" >&2; exit 2; }

# write_entry FILE WORD TERMINAL: a .desktop file that runs this launcher.
write_entry() {
  # A .desktop Exec value is quoted; these characters would need escapes that differ between desktops.
  case "$HERE" in
    *'"'*|*'`'*|*'$'*|*'\'*|*'%'*)
      echo "This folder's path has a character a menu entry cannot hold (\" \` \$ \\ %). Move the folder, then try again." >&2
      exit 1 ;;
  esac
  mkdir -p "$(dirname -- "$1")"
  {
    printf '%s\n' '[Desktop Entry]' 'Type=Application' 'Version=1.0' 'Name=AMC'
    printf '%s\n' 'Comment=Build, run and check AI agents for regulated work.'
    printf 'Exec="%s/amc-studio.sh"%s\n' "$HERE" "$2"
    printf 'Icon=%s\n' "$ICON_NAME"
    printf '%s\n' "Terminal=$3" 'Categories=Development;' 'StartupNotify=false'
  } >"$1"
  chmod 644 "$1"
}

add_to_menu() {
  ENTRY="$DATA_HOME/applications/$ICON_NAME.desktop"
  write_entry "$ENTRY" "" true
  for SIZE in 48 128 256 512; do
    mkdir -p "$DATA_HOME/icons/hicolor/${SIZE}x${SIZE}/apps"
    cp "$HERE/icons/hicolor/${SIZE}x${SIZE}/apps/$ICON_NAME.png" "$DATA_HOME/icons/hicolor/${SIZE}x${SIZE}/apps/$ICON_NAME.png"
  done
  if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$DATA_HOME/applications" >/dev/null 2>&1 || true; fi
  echo "Added AMC to your applications menu ($ENTRY)."
  echo "It starts AMC from this folder, so keep the folder where it is."
}

# The first start makes the workspace and the first person, in front of the person. Later ones need nobody.
was_opened() { sh "$HERE/launch-studio.sh" info | grep -qx 'AMC_SETUP_DONE=1'; }

start_with_computer() {
  was_opened || { echo "Open AMC once. Then it can start with this computer." >&2; exit 1; }
  write_entry "$AUTOSTART" " --at-login" false
  echo "AMC starts with this computer from now on ($AUTOSTART)."
  echo "It opens no window. It starts from this folder, so keep the folder where it is."
}

[ "$#" -le 1 ] || usage
case "${1:-}" in
  "") MODE=workspace ;;
  --demo) MODE=demo ;;
  --stop) MODE=stop ;;
  --account) MODE=account ;;
  --add-to-menu) add_to_menu; exit 0 ;;
  --start-with-computer) start_with_computer; exit 0 ;;
  --not-with-computer) rm -f "$AUTOSTART"; echo "AMC does not start with this computer."; exit 0 ;;
  --at-login) was_opened || exit 0; AMC_AT_LOGIN=1 exec sh "$HERE/launch-studio.sh" workspace >/dev/null 2>&1 </dev/null ;;
  *) usage ;;
esac

WORK=$(mktemp -d)
# Ctrl+C reaches launch-studio.sh too (same terminal), which stops what it started; this script then reports and exits.
trap 'rm -rf "$WORK"' EXIT
trap 'INTERRUPTED=1' INT TERM HUP
INTERRUPTED=0

if [ "$MODE" = stop ]; then
  echo "Stopping AMC"
else
  echo "Starting AMC"
  echo "Checking AMC on this computer"
fi
{ sh "$HERE/launch-studio.sh" "$MODE"; echo "$?" >"$WORK/status"; } | while IFS= read -r LINE; do
  case "$LINE" in
    AMC_STATUS=*) printf '%s\n' "${LINE#AMC_STATUS=}" ;;
    AMC_ERROR=*) printf '%s\n' "${LINE#AMC_ERROR=}" ;;
    AMC_NO_ACCOUNT=1) : >"$WORK/no-account" ;;
    AMC_STUDIO_URL=*) printf '%s\n' "${LINE#AMC_STUDIO_URL=}" >"$WORK/url" ;;
  esac
done

STATUS=$(cat "$WORK/status" 2>/dev/null || echo 1)
if [ "$INTERRUPTED" = 1 ]; then echo "Stopped."; exit 130; fi
if [ "$MODE" = stop ]; then
  if [ "$STATUS" = 0 ]; then echo "AMC is stopped. Your records stay on this computer."; fi
  exit "$STATUS"
fi
if [ "$STATUS" != 0 ] || [ ! -s "$WORK/url" ]; then
  printf '%s' "Press Enter to close this window. "
  read -r _ || true
  exit 1
fi
URL=$(cat "$WORK/url")
# Only the local address of this launch mode. launch-studio.sh opens your workspace itself, so a private link never comes here. It may
# go to xdg-open, where other programs of this computer can read it: it works once, for ten minutes, and only for this user.
PAGE=console
[ "$MODE" != demo ] || PAGE=w/demo/console
PORT=${URL#http://127.0.0.1:}
PORT=${PORT%%/*}
case "$PORT" in ''|*[!0-9]*|??????*) PORT=0 ;; esac
if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ] || [ "$URL" != "http://127.0.0.1:$PORT/$PAGE/" ]; then
  echo "AMC could not check the local address. Start AMC again."
  exit 1
fi
echo "AMC is running at $URL"
if [ -e "$WORK/no-account" ]; then echo "To make an account and keep your chats, open a terminal in the app folder and run sh ./amc-studio.sh --account"; fi
echo "AMC keeps running after you close this window. To stop it, open a terminal in the app folder and run sh ./amc-studio.sh --stop"
[ "$MODE" = demo ] || exit 0
if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" >/dev/null 2>&1 || echo "Open that address in your browser."
else
  echo "Open that address in your browser."
fi
