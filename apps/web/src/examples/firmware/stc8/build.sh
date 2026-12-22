#!/bin/sh
# Build the STC8 example programs: our own C and start-up code, compiled and
# linked by SDCC with --nostdlib, so nothing of SDCC's libraries is in them.
# Needs sdcc: on PATH, or in SDCC_BIN. The .hex files are committed;
# `firmware.test.ts` checks them. OUT=<dir> writes them there instead of
# next to the sources.
set -e
cd "$(dirname "$0")"
out="${OUT:-$PWD}"
[ -z "$SDCC_BIN" ] || PATH="$SDCC_BIN:$PATH"
tmp=$(mktemp -d)
sdas8051 -lo "$tmp/start.rel" start.asm
for src in dimmer.c echo.c face.c; do
    n=${src%.c}
    sdcc -mmcs51 --opt-code-size -c "$src" -o "$tmp/$n.rel"
    sdcc -mmcs51 --nostdlib --code-size 8192 "$tmp/start.rel" "$tmp/$n.rel" -o "$tmp/$n.ihx"
    packihx "$tmp/$n.ihx" > "$out/$n.hex" 2> /dev/null
done
rm -r "$tmp"
