#!/bin/sh
# Downloads the engines pinned in engines.lock.json into .vendor/ and checks
# every SHA-256 before extracting.
set -e
root=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$root/.vendor/dl"
node -e '
const lock = require(process.argv[1])
for (const engine of Object.values(lock.engines)) {
  if (engine.url) console.log([engine.url, engine.archive, engine.sha256, engine.destination].join(" "))
}' "$root/engines.lock.json" | while read -r url archive sha destination; do
  file="$root/.vendor/dl/$archive"
  [ -f "$file" ] || curl -sSfL -o "$file" "$url"
  echo "$sha  $file" | shasum -a 256 -c -
  rm -rf "$root/.vendor/$destination"
  mkdir -p "$root/.vendor/$destination"
  case "$archive" in
    *.tar.xz) tar -xJf "$file" -C "$root/.vendor/$destination" --strip-components=1 ;;
    *) tar -xzf "$file" -C "$root/.vendor/$destination" --strip-components=1 ;;
  esac
done
