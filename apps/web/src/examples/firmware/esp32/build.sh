#!/bin/sh
# Build the ESP32 example program: our own freestanding C and start-up code
# with the xtensa-esp32-elf-gcc of the ESP32 Arduino core, linked with
# -nostdlib (no C library, no libgcc, no ESP-IDF) by our own linker script.
# The DevKit part loads the ELF itself; it is stripped and committed as
# tft.elf, and `firmware.test.ts` checks the copy in firmware.ts.
# OUT=<dir> writes the ELF there instead of next to the sources.
set -e
cd "$(dirname "$0")"
out="${OUT:-$PWD}"
GCC=${ESP32_BIN:-$(ls -d "$HOME"/Library/Arduino15/packages/esp32/tools/esp-x32/*/bin | head -1)}
CFLAGS="-Os -ffreestanding -nostdlib -fno-builtin -mlongcalls -Wall -Wextra"
"$GCC/xtensa-esp32-elf-gcc" $CFLAGS -T link.ld -Wl,--gc-sections,--nmagic -o "$out/tft.elf" start.S tft.c
"$GCC/xtensa-esp32-elf-strip" "$out/tft.elf"
