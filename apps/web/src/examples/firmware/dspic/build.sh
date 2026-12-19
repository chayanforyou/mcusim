#!/bin/sh
# Assemble the dsPIC example programs, our own assembly, with Microchip
# XC16's assembler and linker: no start-up code (-nostartfiles) and no
# libraries (-nostdlib); the linker script only places the code and the
# reset vector. The .hex files are committed; `firmware.test.ts` checks them.
# OUT=<dir> writes the HEX files there instead of next to the sources.
set -e
X=${XC16_BIN:-/Applications/microchip/xc16/v2.10/bin}
cd "$(dirname "$0")"
out="${OUT:-$PWD}"
tmp=$(mktemp -d)
asm() { # source device
    n=${1%.s}
    "$X/xc16-gcc" -mcpu="$2" -nostartfiles -nostdlib "$1" -o "$tmp/$n.elf" \
        -Wl,--no-isr,-Map="$tmp/$n.map"
    "$X/xc16-bin2hex" "$tmp/$n.elf" > /dev/null
    mv "$tmp/$n.hex" "$out/$n.hex"
}
asm softpwm4013.s 30F4013
asm mcpwm2010.s 30F2010
rm -r "$tmp"
