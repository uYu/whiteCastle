#!/bin/sh
# Run from project root. Each argument is a match folder.
set -eu
train=0
if [ "${1:-}" = --train ]; then
  train=1
  shift
fi
if [ "$#" -eq 0 ]; then
  echo "Usage: sh scripts/hybrid-data.sh [--train] MATCH_DIR ..." >&2
  exit 2
fi
out=outputs/hybrid-training
mkdir -p "$out"
if [ "$(uname)" = Darwin ]; then
  "${CXX:-c++}" -std=c++20 -O3 -isystem "$(xcrun --show-sdk-path)/usr/include/c++/v1" scripts/hybrid-examples.cpp -o "$out/extract"
else
  "${CXX:-c++}" -std=c++20 -O3 scripts/hybrid-examples.cpp -o "$out/extract"
fi
node --experimental-strip-types scripts/hybrid-examples.mjs "$@" > "$out/states"
"$out/extract" < "$out/states" > "$out/examples"
wc -l "$out/examples"
if [ "$train" = 1 ]; then
  python3 scripts/train-hybrid-guide.py
fi
