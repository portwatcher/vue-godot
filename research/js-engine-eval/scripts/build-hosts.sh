#!/bin/sh
# Builds every engine host into build/bin. Engines must be in .vendor
# (scripts/fetch-engines.sh) and Hermes / PrimJS built (see README.md).
set -e
cd "$(dirname "$0")/.."
mkdir -p build/bin
CFLAGS="-O2 -DNDEBUG"
Q=.vendor/quickjs-ng
clang $CFLAGS -DQUICKJS_NG_BUILD -D_GNU_SOURCE -I$Q -Iharness -o build/bin/host_qjs \
  harness/host_qjs.c $Q/quickjs.c $Q/libregexp.c $Q/libunicode.c $Q/dtoa.c -lm
clang $CFLAGS -Iharness -o build/bin/host_jsc harness/host_jsc.c -framework JavaScriptCore
cp build/bin/host_jsc build/bin/host_jsc_jit
# System JavaScriptCore only JITs in a process with the allow-jit entitlement.
codesign -s - -f --entitlements harness/jit.entitlements build/bin/host_jsc_jit
NH=.vendor/node-headers/include/node
clang++ -std=c++20 $CFLAGS -fno-rtti -Iharness -I$NH -bundle -undefined dynamic_lookup \
  -o build/bin/host_v8.node harness/host_v8.cc
HS=.vendor/hermes
for variant in hermes-build hermes-build-jit; do
  HB=.vendor/$variant
  out=build/bin/host_hermes
  [ "$variant" = hermes-build-jit ] && out=build/bin/host_hermes_jit
  clang++ -std=c++20 $CFLAGS -Iharness -I$HS/API -I$HS/API/jsi -I$HS/public -I$HS/include -I$HB/include \
    -o $out harness/host_hermes.cpp -L$HB/lib -lhermesvm $HB/jsi/libjsi.a -Wl,-rpath,$PWD/$HB/lib
done
cp build/bin/host_hermes_jit build/bin/host_hermes_jit.unsigned
codesign -s - -f --entitlements harness/jit.entitlements build/bin/host_hermes_jit
HB=.vendor/hermes-build
mkdir -p build/sh
for f in workloads/prelude.js workloads/hello.js workloads/bench-main.js build/outline-bundle.js build/vue-bundle.js build/vue-native-bundle.js; do
  name=$(basename "$f" .js | tr '-' '_')
  $HB/bin/shermes -O -c -script -exported-unit=$name -o build/sh/$name.o "$f"
done
clang++ -std=c++20 $CFLAGS -DSTATIC_HERMES -Iharness -I$HS/API -I$HS/API/jsi -I$HS/public -I$HS/include \
  -I$HB/include -I$HB/lib/config -o build/bin/host_shermes harness/host_hermes.cpp build/sh/*.o \
  -L$HB/lib -lhermesvm $HB/jsi/libjsi.a -Wl,-rpath,$PWD/$HB/lib
PS=.vendor/primjs
PDEFS="-DPRIMJS_MIN_LOG_LEVEL=5 -DENABLE_BUILTIN_SERIALIZE=1 -DLYNX_SIMPLIFY=1 -DENABLE_LEPUSNG \
  -DENABLE_PRIMJS_SNAPSHOT -DENABLE_VIRTUAL_STACK -DENABLE_COMPATIBLE_MM -DENABLE_TRACING_GC -DOS_OSX=1"
clang++ -std=c++20 $CFLAGS -fno-rtti -w $PDEFS -Iharness -I$PS -I$PS/src -I$PS/src/interpreter \
  -I$PS/src/interpreter/quickjs/include -o build/bin/host_primjs harness/host_primjs.cc .vendor/primjs-build/libprimjs.a
ls -la build/bin
# Hermes bytecode of the bundles (the production path: hermesc at build time).
for name in vue-bundle vue-native-bundle outline-bundle; do
  .vendor/hermes-build/bin/hermesc -O -emit-binary -out build/$name.hbc build/$name.js
done
