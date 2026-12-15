#!/bin/sh
# Builds PrimJS 4.3.0 for macOS arm64 without its gn toolchain: the source
# list and defines of BUILD.gn / config.gni for target_os=mac,
# target_cpu=arm64 (template interpreter snapshot, tracing GC, virtual stack).
set -e
root=$(cd "$(dirname "$0")/.." && pwd)
src="$root/.vendor/primjs"
out="$root/.vendor/primjs-build"
mkdir -p "$out"
defines="-DPRIMJS_MIN_LOG_LEVEL=5 -DENABLE_BUILTIN_SERIALIZE=1 -DCONFIG_VERSION=\"2019-09-10\" -DLYNX_SIMPLIFY=1 \
 -DENABLE_LEPUSNG -DENABLE_PRIMJS_SNAPSHOT -DENABLE_VIRTUAL_STACK -DENABLE_COMPATIBLE_MM -DENABLE_TRACING_GC \
 -DOS_OSX=1 -DNDEBUG"
includes="-I$src -I$src/src -I$src/src/interpreter -I$src/include"
flags="-O2 -fPIC -fno-rtti -fno-exceptions -fno-strict-aliasing -std=c++17 -w"
files="src/basic/log/logging.cc src/basic/log/primjs_logging.cc
 src/gc/collector.cc src/gc/collector_ms.cc src/gc/global-handles.cc src/gc/logger.cc src/gc/mem_map.cc
 src/gc/mrt_bitmap.cc src/gc/page_group.cc src/gc/page_map.cc src/gc/qjsvaluevalue-space.cc
 src/gc/ros_allocator.cc src/gc/space.cc src/gc/gc_marking.cc src/gc/gc_tracer.cc src/gc/thread_pool.cc
 src/interpreter/quickjs/source/bignum.cc src/interpreter/quickjs/source/cutils.cc
 src/interpreter/quickjs/source/dtoa.cc src/interpreter/quickjs/source/libregexp.cc
 src/interpreter/quickjs/source/libunicode.cc src/interpreter/quickjs/source/primjs_monitor.cc
 src/interpreter/quickjs/source/quickjs-libc.cc src/interpreter/quickjs/source/quickjs.cc
 src/interpreter/quickjs/source/quickjs_gc.cc src/interpreter/quickjs/source/quickjs_version.cc
 src/interpreter/quickjs/source/quickjs-opt-bytecode.cc
 src/interpreter/primjs/interp/call_stub.cc"
export flags defines includes src out
for file in $files; do
  echo "$file"
done | xargs -P 4 -n 1 sh -c 'clang++ $flags $defines $includes -c "$src/$0" -o "$out/$(echo $0 | tr / _).o" || echo FAILED $0'
clang $defines -c "$src/src/interpreter/primjs/interp/mac/embedded.S" -o "$out/embedded.o"
rm -f "$out/libprimjs.a"
ar rcs "$out/libprimjs.a" "$out"/*.o
echo built "$out/libprimjs.a"
