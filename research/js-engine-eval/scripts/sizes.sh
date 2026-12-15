#!/bin/sh
# Code size of each engine as a stripped arm64 dylib (what it would add to
# one architecture of the add-on's binary, before ZIP compression).
set -e
cd "$(dirname "$0")/.."
out=build/sizes
mkdir -p $out
Q=.vendor/quickjs-ng
clang -O2 -DNDEBUG -DQUICKJS_NG_BUILD -D_GNU_SOURCE -dynamiclib -o $out/libquickjs-ng.dylib \
  $Q/quickjs.c $Q/libregexp.c $Q/libunicode.c $Q/dtoa.c
clang++ -dynamiclib -o $out/libprimjs.dylib -Wl,-all_load .vendor/primjs-build/libprimjs.a
cp .vendor/hermes-build/lib/libhermesvm.dylib $out/libhermesvm.dylib
[ -f .vendor/hermes-build/lib/libhermesvmlean.dylib ] && cp .vendor/hermes-build/lib/libhermesvmlean.dylib $out/libhermesvmlean.dylib
for file in $out/*.dylib; do
  strip -x "$file"
  gzip -9 -c "$file" > "$file.gz"
  printf '%-28s %8.2f MB stripped, %6.2f MB gzip -9\n' "$(basename "$file")" \
    "$(echo "$(stat -f %z "$file") / 1048576" | bc -l)" "$(echo "$(stat -f %z "$file.gz") / 1048576" | bc -l)"
done
