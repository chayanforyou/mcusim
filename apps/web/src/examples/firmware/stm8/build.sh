#!/bin/sh
# Build the STM8 example program: our own C, compiled and linked by SDCC with
# --nostdlib, so nothing of SDCC's libraries is in it (the few instructions
# from the reset vector to main are written by the compiler). Needs sdcc: on
# PATH, or in SDCC_BIN. The .hex file is committed; `firmware.test.ts` checks
# it. OUT=<dir> writes it there instead of next to the source.
set -e
cd "$(dirname "$0")"
out="${OUT:-$PWD}"
[ -z "$SDCC_BIN" ] || PATH="$SDCC_BIN:$PATH"
tmp=$(mktemp -d)
sdcc -mstm8 --opt-code-size --nostdlib dimmer.c -o "$tmp/dimmer.ihx"
packihx "$tmp/dimmer.ihx" > "$out/dimmer.hex" 2> /dev/null
rm -r "$tmp"
