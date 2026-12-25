#!/usr/bin/env sh
# Agent Maturity Compass verified release installer for macOS and Linux.
set -eu

# Matches the published GitHub release in install-channel.json, not package.json.
PINNED_AMC_RELEASE_VERSION="1.1.1"
REQUESTED_AMC_RELEASE_VERSION=${AMC_RELEASE_VERSION:-}
REQUESTED_AMC_RELEASE_BASE_URL=${AMC_RELEASE_BASE_URL:-}
AMC_RELEASE_VERSION="$PINNED_AMC_RELEASE_VERSION"
AMC_RELEASE_BASE_URL="https://github.com/AgentMaturity/AgentMaturityCompass/releases/download/v${AMC_RELEASE_VERSION}"

if [ "${AMC_INSTALL_TEST_MODE:-0}" = "1" ]; then
  AMC_RELEASE_VERSION=${REQUESTED_AMC_RELEASE_VERSION:?AMC_RELEASE_VERSION is required in test mode}
  AMC_RELEASE_BASE_URL=${REQUESTED_AMC_RELEASE_BASE_URL:?AMC_RELEASE_BASE_URL is required in test mode}
fi

fail() {
  printf 'AMC install failed: %s\n' "$1" >&2
  exit 1
}

download() {
  source_url=$1
  destination=$2
  if [ "${AMC_INSTALL_TEST_MODE:-0}" = "1" ]; then
    curl -fsSL "$source_url" -o "$destination"
  else
    curl --proto '=https' --tlsv1.2 -fsSL "$source_url" -o "$destination"
  fi
}

sha256_file() {
  target=$1
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$target" | awk '{print $1}'
    return
  fi
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$target" | awk '{print $1}'
    return
  fi
  fail "sha256sum or shasum is required"
}

detect_platform() {
  if [ "${AMC_INSTALL_TEST_MODE:-0}" = "1" ] && [ -n "${AMC_INSTALL_PLATFORM:-}" ]; then
    printf '%s\n' "$AMC_INSTALL_PLATFORM"
    return
  fi
  os=$(uname -s)
  arch=$(uname -m)
  case "$os:$arch" in
    Darwin:arm64|Darwin:x86_64) printf '%s\n' "macos-universal" ;;
    # The linux-x64 archive is an npm tarball and an sh installer, so it is architecture-neutral: the pinned archive
    # installed and ran on node:22-bookworm and node:22-bookworm-slim aarch64 on 2026-11-08 (prebuilt better-sqlite3).
    Linux:x86_64|Linux:amd64|Linux:aarch64|Linux:arm64) printf '%s\n' "linux-x64" ;;
    Linux:*) fail "Linux architecture $arch is not packaged yet; use the source install documented at https://agentmaturity.co/docs/" ;;
    *) fail "unsupported platform $os/$arch; use https://agentmaturity.co/docs/" ;;
  esac
}

printf '\n'
printf 'AMC installer\n'
printf 'Evidence over claims. Verified release %s.\n\n' "$AMC_RELEASE_VERSION"

command -v curl >/dev/null 2>&1 || fail "curl is required"
command -v tar >/dev/null 2>&1 || fail "tar is required"

if [ "${AMC_INSTALL_TEST_MODE:-0}" != "1" ]; then
  command -v node >/dev/null 2>&1 || fail "Node.js is required; use Node 22 or 24 for production: https://nodejs.org"
  command -v npm >/dev/null 2>&1 || fail "npm is required"
  node_major=$(node -p 'Number(process.versions.node.split(".")[0])')
  [ "$node_major" -ge 20 ] || fail "Node.js 20 or newer is required; found $(node --version)"
  [ "$node_major" -ne 20 ] || printf 'Node 20 reached end of life on 2026-04-30; use Node 22 or 24 LTS.\n' >&2
  # Checked before any download: npm install -g into a folder this user cannot write fails late, with EACCES and no hint.
  if [ -z "${AMC_INSTALL_PREFIX:-}" ]; then
    global_lib="$(npm prefix -g)/lib/node_modules"
    [ -d "$global_lib" ] || global_lib="$(npm prefix -g)/lib"
    if [ ! -w "$global_lib" ]; then
      printf 'The global npm folder %s is not writable by %s.\n' "$global_lib" "$(id -un)" >&2
      printf 'Rerun as: AMC_INSTALL_PREFIX="$HOME/.local" sh -c "$(curl -fsSL https://agentmaturity.co/install.sh)"   (then add $HOME/.local/bin to PATH)\n' >&2
      printf 'Last resort: rerun it with sudo. That runs the package postinstall and the native build as root.\n' >&2
      fail "the global npm folder is not writable"
    fi
  fi
  if [ "$(uname -s)" = "Linux" ]; then
    missing_tools=""
    for tool in python3 make g++; do
      command -v "$tool" >/dev/null 2>&1 || missing_tools="${missing_tools:+$missing_tools }$tool"
    done
    [ -z "$missing_tools" ] || printf 'Note: if prebuilt native binaries (better-sqlite3) cannot be downloaded, npm builds them and needs python3, make and g++ (missing: %s).\n' "$missing_tools"
  fi
fi

platform=$(detect_platform)
archive_name="amc-${AMC_RELEASE_VERSION}-${platform}.tar.gz"
package_root="amc-${AMC_RELEASE_VERSION}-${platform}"
tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/amc-install.XXXXXX")
trap 'rm -rf "$tmp_dir"' 0 HUP INT TERM

download "${AMC_RELEASE_BASE_URL}/SHA256SUMS" "$tmp_dir/SHA256SUMS" || fail "published release ${AMC_RELEASE_VERSION} checksum manifest is unavailable at ${AMC_RELEASE_BASE_URL}/SHA256SUMS; no installation attempted"

expected=$(awk -v asset="$archive_name" '$2 == asset { print $1 }' "$tmp_dir/SHA256SUMS")
[ -n "$expected" ] || fail "SHA256SUMS does not contain ${archive_name}"
printf '%s' "$expected" | grep -Eq '^[0-9a-fA-F]{64}$' || fail "invalid SHA-256 entry for ${archive_name}"
download "${AMC_RELEASE_BASE_URL}/${archive_name}" "$tmp_dir/${archive_name}" || fail "published release archive ${archive_name} is unavailable; no installation attempted"
actual=$(sha256_file "$tmp_dir/${archive_name}")
[ "$actual" = "$expected" ] || fail "checksum mismatch for ${archive_name}"

if tar -tzf "$tmp_dir/${archive_name}" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
  fail "unsafe archive path in ${archive_name}"
fi
if ! tar -tzf "$tmp_dir/${archive_name}" | awk -v prefix="${package_root}/" 'index($0, prefix) != 1 { bad = 1 } END { exit bad }'; then
  fail "archive contains files outside ${package_root}"
fi

mkdir -p "$tmp_dir/unpacked"
tar -xzf "$tmp_dir/${archive_name}" -C "$tmp_dir/unpacked"
installer="$tmp_dir/unpacked/${package_root}/install.sh"
[ -f "$installer" ] || fail "release archive is missing install.sh"
[ ! -L "$installer" ] || fail "release installer must not be a symbolic link"

sh "$installer"

printf '\nAMC %s installed from a verified GitHub release.\n' "$AMC_RELEASE_VERSION"
# The archive's installer printed the PATH line already; repeat it only while amc is not on PATH, next to the next step.
if [ -n "${AMC_INSTALL_PREFIX:-}" ] && ! command -v amc >/dev/null 2>&1; then
  printf 'First add it to PATH: export PATH="%s/bin:$PATH"\n' "$AMC_INSTALL_PREFIX"
fi
printf 'Next step: type amc   (to check this machine first: amc --version && amc doctor)\n'
printf 'Docs: https://agentmaturity.co/docs/\n'
