#!/bin/sh
# Assemble the PIC example programs with the repository's own assembler
# (crates/pic, no third-party tool). Needs cargo. The .hex files are
# committed; `firmware.test.ts` checks they match.
# OUT=<dir> writes the HEX files there instead of next to the sources.
set -e
cd "$(dirname "$0")"
out="${OUT:-$PWD}"
asm() { # source device
    cargo run -q -p pic --example pictrace -- --device "$2" --asm "$1" \
        --hex-out "$out/${1%.asm}.hex" --steps 1 > /dev/null
}
asm blink675.asm PIC12F675
asm dimmer877.asm PIC16F877A
