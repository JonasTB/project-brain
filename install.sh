#!/bin/sh
# Project Brain installer (Stable v0.1.1, Trusted Local, macOS). Usage:
#   sh install.sh                      install from the folder that contains this script (a checkout of the source)
#   sh install.sh --ref <40-hex-sha>   fetch that exact commit of the repository, verify it, then install from it
# Other options are passed to the installer: --yes --no-color --vault-root DIR --clients auto|both|claude|codex|none --path ask|append|prepend|none
# Nothing is installed from an unverified source: every file is checked against a SHA-256 manifest before and after installation.
set -eu
here=$(cd "$(dirname "$0")" && pwd -P)
ref=""; repo="${PB_REPO_URL:-https://github.com/JonasTB/project-brain.git}"; pass=""
while [ $# -gt 0 ]; do
  case "$1" in
    --ref) [ $# -ge 2 ] || { echo "install: --ref needs a commit SHA" >&2; exit 2; }; ref="$2"; shift 2 ;;
    --repo) [ $# -ge 2 ] || { echo "install: --repo needs a URL" >&2; exit 2; }; repo="$2"; shift 2 ;;
    *) pass="$pass $(printf '%s' "$1" | sed "s/'/'\\\\''/g; s/^/'/; s/\$/'/")"; shift ;;
  esac
done
[ "$(uname -s)" = Darwin ] || { echo "install: macOS is the only validated platform." >&2; exit 1; }
[ -x /usr/bin/python3 ] || { echo "install: /usr/bin/python3 is required (run: xcode-select --install)." >&2; exit 1; }
src="$here"
if [ -n "$ref" ]; then
  case "$ref" in *[!0-9a-f]*|"") echo "install: --ref must be a full 40-character lowercase commit SHA." >&2; exit 2 ;; esac
  [ ${#ref} -eq 40 ] || { echo "install: --ref must be a full 40-character lowercase commit SHA." >&2; exit 2; }
  command -v git >/dev/null 2>&1 || { echo "install: git is required for --ref." >&2; exit 1; }
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/pb-src.XXXXXX"); trap 'rm -rf "$tmp"' EXIT HUP INT TERM
  echo "Fetching commit $ref ..."
  git init -q "$tmp/src" && git -C "$tmp/src" fetch -q --depth 1 "$repo" "$ref" && git -C "$tmp/src" checkout -q --detach FETCH_HEAD \
    || { echo "install: could not fetch that commit from $repo." >&2; exit 1; }
  [ "$(git -C "$tmp/src" rev-parse HEAD)" = "$ref" ] || { echo "install: fetched commit differs from the requested one; stopping." >&2; exit 1; }
  src="$tmp/src"
fi
[ -f "$src/tools/onboarding/pb_install.py" ] || { echo "install: this source does not contain the onboarding installer." >&2; exit 1; }
eval "set -- $pass"
/usr/bin/python3 -B "$src/tools/onboarding/pb_install.py" --source "$src" "$@"
