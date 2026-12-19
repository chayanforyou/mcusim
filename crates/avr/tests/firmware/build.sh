#!/bin/sh
# Rebuild the test firmware (needs avr-gcc and avr-objcopy: Homebrew
# osx-cross/avr, or the toolchain inside the Arduino IDE, e.g.
#   AVR_BIN=~/Library/Arduino15/packages/arduino/tools/avr-gcc/<version>/bin ./build.sh
# ). The .hex files are committed so the tests run without them;
# selftest.expected is simavr's output for selftest.elf (simavr 1.8 from
# PlatformIO's tool-simavr; it colours each UART line and ends it with "."):
#   simavr -m atmega328p -f 16000000 selftest.elf |
#     sed -E $'s/\x1b\\[[0-9;]*m//g; s/\\.$//' > selftest.expected
set -e
cd "$(dirname "$0")"
bin="${AVR_BIN:+$AVR_BIN/}"
for src in *.c; do
    name="${src%.c}"
    "${bin}avr-gcc" -mmcu=atmega328p -DF_CPU=16000000UL -Os -std=gnu11 -Wall -Wextra \
        -Wl,-u,vfprintf -lprintf_flt -lm -o "$name.elf" "$src"
    "${bin}avr-objcopy" -O ihex -R .eeprom "$name.elf" "$name.hex"
done
