#!/bin/sh
# Assemble the dsPIC test programs with Microchip XC16 (checked-in HEX
# files are what the tests use).
set -e
X=${XC16_BIN:-/Applications/microchip/xc16/v2.10/bin}
cd "$(dirname "$0")"
for s in *.s; do
    n=${s%.s}
    "$X/xc16-gcc" -mcpu=30F2010 -nostartfiles "$s" -o "$n.elf" -Wl,--no-isr
    "$X/xc16-bin2hex" "$n.elf" >/dev/null
    rm "$n.elf"
done
