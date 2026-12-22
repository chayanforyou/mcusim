#!/bin/sh
# Build the test programs with SDCC. Needs sdcc: on PATH, or in SDCC_BIN.
set -e
cd "$(dirname "$0")"
[ -z "$SDCC_BIN" ] || PATH="$SDCC_BIN:$PATH"
tmp=$(mktemp -d)
for n in bus chip power; do
    sdcc -mstm8 --std-c11 --opt-code-size "$n.c" -o "$tmp/$n.ihx"
    packihx "$tmp/$n.ihx" > "$n.hex" 2> /dev/null
done
rm -r "$tmp"
