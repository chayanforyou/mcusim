#!/bin/sh
# Compile the test programs with SDCC (sdcc must be on PATH) to HEX files.
set -e
cd "$(dirname "$0")"
out=$(mktemp -d)
for f in *.c; do
  sdcc -mmcs51 --opt-code-size --code-size 8192 --xram-size 1024 -o "$out/" "$f"
  packihx "$out/${f%.c}.ihx" > "${f%.c}.hex"
done
