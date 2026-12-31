#!/bin/sh
# Runs rufa/test/journey.ts with the built Linux program in clean containers:
#
#   sh rufa/test/linux.sh linux-x64 [image ...]      (default: Debian 12 and Fedora 43)
#
# On a computer with another processor Docker emulates it; that proves less than a real one, and the last line says so.
set -eu
target=${1:?Usage: sh rufa/test/linux.sh linux-x64|linux-arm64 [image ...]}
shift
[ $# -gt 0 ] || set -- debian:12-slim fedora:43
case $target in linux-x64) platform=linux/amd64 real=x86_64 ;; linux-arm64) platform=linux/arm64 real=arm64 ;; *) echo "Unknown target $target" >&2; exit 1 ;; esac
root=$(cd "$(dirname "$0")/../.." && pwd -P)
[ -x "$root/dist/rufa-coder-$target/rufa" ] || { echo "Build it first: sh rufa/release.sh $target" >&2; exit 1; }
for image in "$@"; do
  echo "== $image ($target)"
  docker run --rm --platform "$platform" --network bridge --memory 4g --cpus 4 \
    -v "$root/rufa:/src/rufa:ro" -v "$root/scripts:/src/scripts:ro" -v "$root/install:/src/install:ro" \
    -v "$root/dist:/dist:ro" \
    -w /src "$image" sh -euc '
      command -v curl >/dev/null || { apt-get update -qq && apt-get install -qq -y --no-install-recommends curl >/dev/null 2>&1; }
      useradd -m customer 2>/dev/null || adduser -D customer
      # The program is also the Bun that runs this test, so the container needs nothing else.
      su customer -c "BUN_BE_BUN=1 /dist/rufa-coder-'"$target"'/rufa /src/rufa/test/journey.ts /dist/release '"$target"'"'
done
machine=$(uname -m)
[ "$machine" = "$real" ] || { [ "$machine" = aarch64 ] && [ "$real" = arm64 ]; } || echo "Note: $real was emulated on $machine."
