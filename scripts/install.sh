#!/bin/sh
# Installs, updates or removes Rufa Coder, the coding agent for the terminal by Rufa Labs.
#
#   curl -fsSL https://rufalabs.ai/install.sh | sh                      # install, or update to the newest version
#   curl -fsSL https://rufalabs.ai/install.sh | sh -s -- --uninstall    # remove the program; settings and sessions stay
#
# It needs no sudo. It puts one file, `rufa`, in ~/.local/bin and adds that folder to your PATH if it is missing there.
#
# Settings, all optional. Set them for `sh`, not for `curl`: curl -fsSL … | RUFA_CODER_VERSION=1.0.0 sh
#   RUFA_CODER_VERSION       version to install, such as 1.0.0 (default: the newest)
#   RUFA_CODER_INSTALL_DIR   where to put `rufa` (default: ~/.local/bin)
#   RUFA_CODER_NO_PATH=1     do not change a shell profile
#   RUFA_CODER_DOWNLOADS     another address with the same files: <address>/latest, <address>/v<version>/SHA256SUMS and
#                            <address>/v<version>/rufa-coder-<version>-<system>.tar.gz
#   RUFA_CODER_FILE and RUFA_CODER_SHA256   install this archive from your disk instead, after checking it against that
#                            checksum
set -eu

downloads=https://rufalabs.ai/coder/download
marker='# Added by the Rufa Coder installer'
work=
staged=

say() { printf '%s\n' "$*"; }

fail() {
  printf 'Rufa Coder was not installed: %s\n' "$*" >&2
  exit 1
}

cleanup() {
  [ -z "$work" ] || rm -rf "$work"
  [ -z "$staged" ] || rm -f "$staged"
}

has() { command -v "$1" >/dev/null 2>&1; }

# download <url> <file>
# Not with curl's --retry: the curl of macOS 26 (8.14.1) then exits with 0 after an HTTP error. For the same reason the
# exit code alone is not trusted.
download() {
  for attempt in 1 2 3; do
    code=0
    if has curl; then
      # A redirect never leaves https, except on this computer (tests).
      case $1 in https://*) only='=https' ;; *) only='=http,https' ;; esac
      curl -fsSL --proto-redir "$only" --connect-timeout 20 -o "$2" "$1" 2>"$work/download-error" || code=$?
    else
      wget -q -O "$2" "$1" 2>"$work/download-error" || code=$?
    fi
    [ "$code" -ne 0 ] || [ ! -s "$2" ] || return 0
    rm -f "$2"
    # 22 (curl) and 8 (wget): the server answered with an error, such as 404.
    [ "$code" -ne 22 ] && [ "$code" -ne 8 ] && [ "$attempt" -ne 3 ] || return 1
    sleep "$attempt"
  done
}

detect_platform() {
  kernel=$(uname -s)
  machine=$(uname -m)
  case $kernel in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    MINGW* | MSYS* | CYGWIN* | Windows*)
      fail "on Windows, Rufa Coder runs inside WSL (Windows Subsystem for Linux). Open PowerShell, run \`wsl --install\`, open Ubuntu from the Start menu, and run this command there."
      ;;
    *) fail "there is no version for $kernel. Rufa Coder runs on macOS and Linux, and on Windows inside WSL." ;;
  esac
  case $machine in
    arm64 | aarch64) arch=arm64 ;;
    x86_64 | amd64) arch=x64 ;;
    *) fail "there is no version for $machine processors. Rufa Coder runs on arm64 and x86_64." ;;
  esac
  # A terminal under Rosetta reports x86_64 on an Apple silicon Mac.
  if [ "$os-$arch" = darwin-x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
    arch=arm64
  fi
  if [ "$os" = linux ] && has ldd && ldd --version 2>&1 | grep -qi musl; then
    fail "this Linux uses musl (Alpine, for example), and Rufa Coder needs glibc. Debian, Ubuntu, Fedora and most others work."
  fi
}

sha256() {
  if has sha256sum; then
    sha256sum "$1" | cut -d ' ' -f 1
  else
    shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

# The profile that a new terminal reads. Empty for a shell we do not know.
profile() {
  case ${SHELL##*/} in
    zsh) printf '%s' "${ZDOTDIR:-$HOME}/.zshrc" ;;
    bash) if [ "$(uname -s)" = Darwin ]; then printf '%s' "$HOME/.bash_profile"; else printf '%s' "$HOME/.bashrc"; fi ;;
    fish) printf '%s' "${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/rufa-coder.fish" ;;
    sh | dash | ksh) printf '%s' "$HOME/.profile" ;;
  esac
}

# Adds the folder to the PATH of new terminals, once. Says what it did.
add_to_path() {
  case ":${PATH:-}:" in *":$directory:"*) return ;; esac
  file=$(profile)
  if [ -n "${RUFA_CODER_NO_PATH:-}" ] || [ -z "$file" ]; then
    say "Add this line to your shell profile: export PATH=\"$directory:\$PATH\""
    return
  fi
  if [ ! -f "$file" ] || ! grep -qF "$marker" "$file"; then
    mkdir -p "$(dirname "$file")" 2>/dev/null || true
    case $file in
      *.fish) line="fish_add_path \"$directory\"" ;;
      *) line="export PATH=\"$directory:\$PATH\"" ;;
    esac
    if ! printf '\n%s\n%s\n' "$marker" "$line" >>"$file" 2>/dev/null; then
      say "Add this line to your shell profile: $line"
      return
    fi
    say "Added $directory to your PATH in $file"
  fi
  new_terminal=yes
}

# Takes exactly our two lines out of a profile again.
remove_from_path() {
  file=$(profile)
  [ -n "$file" ] && [ -f "$file" ] && grep -qF "$marker" "$file" || return 0
  copy=$(mktemp) || return 0
  awk -v marker="$marker" '
    $0 == marker { skip = 1; if (blank) blank = 0; next }
    skip { skip = 0; next }
    blank { print ""; blank = 0 }
    $0 == "" { blank = 1; next }
    { print }
    END { if (blank) print "" }' "$file" >"$copy" && cat "$copy" >"$file" && say "Took $directory out of your PATH in $file"
  rm -f "$copy"
}

is_ours() { "$1" --version </dev/null 2>/dev/null | grep -q '^rufa-code'; }

uninstall() {
  program=$directory/rufa
  if [ ! -e "$program" ] && [ ! -L "$program" ]; then
    say "Rufa Coder is not installed in $directory."
    remove_from_path
    return
  fi
  is_ours "$program" || fail "$program is another program. Nothing was removed."
  say "Run \`rufa logout\` first if you also want to remove the key of this computer. Continuing in 3 seconds…"
  [ -n "${RUFA_CODER_NO_WAIT:-}" ] || sleep 3
  "$program" uninstall --force </dev/null >/dev/null 2>&1 || say "The background service could not be stopped; it ends with your next restart."
  rm -f "$program"
  remove_from_path
  say "Removed $program."
  say "Your settings and sessions are still there: ~/.config/rufa-coder and ~/.local/share/rufa-coder"
}

main() {
  directory=${RUFA_CODER_INSTALL_DIR:-}
  if [ -z "$directory" ]; then
    [ -n "${HOME:-}" ] || fail "HOME is not set. Set RUFA_CODER_INSTALL_DIR."
    directory=$HOME/.local/bin
  fi
  new_terminal=no
  case ${1:-} in
    '') ;;
    --uninstall)
      uninstall
      return
      ;;
    *) fail "unknown option $1. The only one is --uninstall." ;;
  esac

  has curl || has wget || fail "it needs curl or wget."
  if ! has tar || ! has gzip; then fail "it needs tar and gzip."; fi
  has sha256sum || has shasum || fail "it needs sha256sum or shasum to check the download."
  detect_platform

  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  work=$(mktemp -d)

  if [ -n "${RUFA_CODER_FILE:-}" ]; then
    [ -f "$RUFA_CODER_FILE" ] || fail "there is no file $RUFA_CODER_FILE."
    expected=${RUFA_CODER_SHA256:-}
    [ -n "$expected" ] || fail "set RUFA_CODER_SHA256 to the checksum of that file, too."
    archive=$(basename "$RUFA_CODER_FILE")
    cp "$RUFA_CODER_FILE" "$work/$archive"
  else
    base=${RUFA_CODER_DOWNLOADS:-$downloads}
    base=${base%/}
    case $base in
      https://* | http://127.0.0.1:* | http://localhost:*) ;;
      *) fail "downloads must come over https." ;;
    esac
    version=${RUFA_CODER_VERSION:-}
    if [ -z "$version" ]; then
      download "$base/latest" "$work/latest" || fail "$base does not answer. Check your internet connection and try again."
      version=$(tr -d ' \r\n' <"$work/latest")
    fi
    version=${version#v}
    case $version in
      [0-9]*) ;;
      *) fail "the server did not name a version. Try again later." ;;
    esac
    case $version in
      *[!0-9A-Za-z.+-]*) fail "\"$version\" is not a version." ;;
    esac
    archive=rufa-coder-$version-$os-$arch.tar.gz
    download "$base/v$version/SHA256SUMS" "$work/SHA256SUMS" || fail "version $version was not found at $base."
    expected=$(awk -v file="$archive" '$2 == file || $2 == "*" file { print $1; exit }' "$work/SHA256SUMS")
    [ -n "$expected" ] || fail "version $version is not available for $os-$arch yet."
    say "Downloading Rufa Coder $version for $os-$arch (about 100 MB)…"
    download "$base/v$version/$archive" "$work/$archive" ||
      fail "the download stopped. Check your internet connection and run the command again."
  fi

  # Nothing is written to the install directory before this check passes.
  actual=$(sha256 "$work/$archive")
  [ "$actual" = "$expected" ] ||
    fail "the file is damaged or was changed on the way (its checksum is $actual, not $expected). Run the command again."

  mkdir "$work/files"
  tar -xzf "$work/$archive" -C "$work/files" rufa 2>/dev/null || fail "the archive does not hold Rufa Coder."

  # Staged beside its destination, so that the last step is a rename: a running or half-written copy is never replaced
  # in place.
  mkdir -p "$directory" 2>/dev/null || fail "the folder $directory cannot be created."
  directory=$(cd "$directory" && pwd)
  program=$directory/rufa
  [ ! -d "$program" ] || fail "$program is a folder. Move it away first."
  if [ -L "$program" ]; then
    say "Replacing the link $program → $(readlink "$program"). The program it leads to stays where it is."
  elif [ -e "$program" ] && ! is_ours "$program"; then
    fail "$program is another program. Choose another folder with RUFA_CODER_INSTALL_DIR."
  fi
  staged=$(mktemp "$directory/.rufa.XXXXXX") || fail "you may not write to $directory."
  cp "$work/files/rufa" "$staged" || fail "there is not enough space in $directory."
  chmod 755 "$staged"
  installed=$("$staged" --version </dev/null 2>"$work/error") || {
    head -5 "$work/error" >&2
    fail "the program does not start on this computer. Your old version, if you had one, is unchanged."
  }
  mv -f "$staged" "$program"
  staged=

  say "Installed $installed in $directory"
  add_to_path
  first=$(command -v rufa 2>/dev/null || true)
  if [ -n "$first" ] && [ "$first" != "$program" ]; then
    say ""
    say "Note: your terminal finds another \`rufa\` first: $first"
    if [ -L "$first" ] && [ "$(basename "$(dirname "$(readlink "$first")")")" = bin ]; then
      say "That is the earlier Rufa Coder. Remove the link with: rm $first"
    else
      say "Start this one with $program, or put $directory first in your PATH."
    fi
  fi
  say ""
  say "Next:"
  [ "$new_terminal" = no ] || say "  open a new terminal"
  say "  rufa login      # opens your browser"
  say "  cd my-project && rufa"
}

# Last line, so that an interrupted download of this script runs nothing.
main "$@"
