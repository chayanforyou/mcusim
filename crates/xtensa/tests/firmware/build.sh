#!/bin/sh
# Rebuild the test programs with the ESP8266 Arduino core's
# xtensa-lx106-elf-gcc (division and 64-bit helpers from rt.c: the ESP8266
# keeps libgcc's in its ROM), and the expected output from a native build.
set -e
cd "$(dirname "$0")"
GCC=$(ls -d "$HOME"/Library/Arduino15/packages/esp8266/tools/xtensa-lx106-elf-gcc/*/bin | head -1)/xtensa-lx106-elf-gcc
CFLAGS="-Os -ffreestanding -nostdlib -mtext-section-literals -mlongcalls -Wall -Wextra"
"$GCC" $CFLAGS -T link.ld -o selftest.elf start.S selftest.c rt.c -lgcc
clang -O1 -DHOST -o /tmp/mcusim-xtensa-host selftest.c
/tmp/mcusim-xtensa-host > selftest.expected

# ESP32 (LX6, windowed ABI): the same program with -DESP32, built with the
# ESP32 Arduino core's xtensa-esp32-elf-gcc (libgcc has the helpers).
GCC32=$(ls -d "$HOME"/Library/Arduino15/packages/esp32/tools/esp-x32/*/bin | head -1)/xtensa-esp32-elf-gcc
"$GCC32" $CFLAGS -DESP32 -ffp-contract=off -T link32.ld -o selftest32.elf start32.S selftest.c -lgcc
clang -O1 -DHOST -DESP32 -ffp-contract=off -o /tmp/mcusim-xtensa-host32 selftest.c -lm
/tmp/mcusim-xtensa-host32 > selftest32.expected
