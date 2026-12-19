#!/bin/sh
# Build the AVR example programs: our own assembly (*.s) and freestanding C
# (every other *.c, linked with start.S and lib.c). Nothing from a C library,
# libgcc or startup files goes in: C is compiled with -ffreestanding and
# linked with -nostdlib -nostartfiles, so a call the toolchain would have to
# supply fails to link.
#
# Needs the AVR GCC toolchain (avr-gcc, avr-as, avr-ld, avr-objcopy), e.g.
# the Arduino IDE's:
#   AVR_BIN=~/Library/Arduino15/packages/arduino/tools/avr-gcc/<version>/bin ./build.sh
# The .hex files are committed; `firmware.test.ts` checks they match.
# OUT=<dir> writes the HEX files there instead of next to the sources, and
# the C programs' link maps (which list every object linked) beside them.
set -e
cd "$(dirname "$0")"
bin="${AVR_BIN:+$AVR_BIN/}"
out="${OUT:-.}"
tmp=$(mktemp -d)
hex() { # elf name: .text and .data as Intel HEX with LF line ends
    "${bin}avr-objcopy" -O ihex -j .text -j .data "$1" "$tmp/$2.hex"
    tr -d '\r' < "$tmp/$2.hex" > "$out/$2.hex"
}
for src in *.s; do
    name="${src%.s}"
    "${bin}avr-as" -mmcu=atmega328p -o "$tmp/$name.o" "$src"
    "${bin}avr-ld" -m avr5 -Ttext=0 -o "$tmp/$name.elf" "$tmp/$name.o"
    hex "$tmp/$name.elf" "$name"
done
CFLAGS="-mmcu=atmega328p -Os -std=gnu11 -ffreestanding -ffunction-sections -fdata-sections -Wall -Wextra"
for src in *.c; do
    name="${src%.c}"
    [ "$name" = lib ] && continue
    "${bin}avr-gcc" $CFLAGS -nostdlib -nostartfiles -Wl,--gc-sections -Wl,-Tdata=0x800100 \
        -Wl,-Map="${OUT:-$tmp}/$name.map" -o "$tmp/$name.elf" start.S "$src" lib.c
    hex "$tmp/$name.elf" "$name"
done
rm -r "$tmp"
