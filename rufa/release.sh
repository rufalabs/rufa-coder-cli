#!/bin/sh
# Builds what people download: the program for each target, its archive, SHA256SUMS, install.sh and the file `latest`, in
# dist/release/.
#
#   sh rufa/release.sh darwin-arm64 linux-x64
#
# It builds from the committed files in a folder with a neutral name, because the program remembers where it was built.
# It stops when a program holds a folder, a name or a key of this machine (rufa/leaks.ts).
set -eu
root=$(cd "$(dirname "$0")/.." && pwd -P)
neutral=${RUFA_CODER_BUILD_DIR:-/tmp/rufa-coder-build}
[ $# -gt 0 ] || { echo "Usage: sh rufa/release.sh <os-arch> ..." >&2; exit 1; }
cd "$root"
[ -z "$(git status --porcelain)" ] || { echo "Commit first: a build must come from a commit." >&2; exit 1; }
[ ! -e "$neutral" ] || { echo "$neutral exists already. Remove it first." >&2; exit 1; }
trap 'rm -rf "$neutral"' EXIT
mkdir -p "$neutral"
git archive HEAD | tar -x -C "$neutral"
# -c: a copy that shares its blocks (macOS); --reflink does the same on Linux.
copy() { cp -c -R "$1" "$2" 2>/dev/null || cp -a --reflink=auto "$1" "$2"; }
for modules in node_modules packages/*/node_modules; do [ ! -d "$modules" ] || copy "$modules" "$neutral/$modules"; done

version=$(cat rufa/VERSION)
mkdir -p dist/release
cd "$neutral"
for target in "$@"; do
  HOME="$neutral/home" bun run rufa/build.ts "$target"
  program=dist/rufa-coder-$target/rufa
  bun rufa/leaks.ts "$program" "dist/rufa-coder-$target/THIRD_PARTY_NOTICES"
  bun run rufa/pack.ts "$target"
  archive=rufa-coder-$version-$target.tar.gz
  bun rufa/leaks.ts "dist/release/$archive"
  cp "dist/release/$archive" "$root/dist/release/$archive"
  rm -rf "$root/dist/rufa-coder-$target"
  cp -R "dist/rufa-coder-$target" "$root/dist/rufa-coder-$target"
done
cd "$root/dist/release"
if command -v sha256sum >/dev/null 2>&1; then sum="sha256sum"; else sum="shasum -a 256"; fi
cp "$root/scripts/install.sh" install.sh
$sum rufa-coder-"$version"-*.tar.gz install.sh >SHA256SUMS
printf '%s\n' "$version" >latest
echo "commit $(git -C "$root" rev-parse HEAD)"
cat SHA256SUMS
