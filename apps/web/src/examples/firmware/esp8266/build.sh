#!/bin/sh
# Build the ESP8266 example program: our own freestanding C and start-up
# code with the xtensa-lx106-elf-gcc of the ESP8266 Arduino core, linked
# with -nostdlib (no C library, no libgcc, no SDK) by our own linker script.
# The NodeMCU part loads the ELF itself; it is stripped and committed as
# echo.elf, and `firmware.test.ts` checks the copy in firmware.ts.
# OUT=<dir> writes the ELF there instead of next to the sources.
set -e
cd "$(dirname "$0")"
out="${OUT:-$PWD}"
GCC=${XTENSA_BIN:-$(ls -d "$HOME"/Library/Arduino15/packages/esp8266/tools/xtensa-lx106-elf-gcc/*/bin | head -1)}
CFLAGS="-Os -ffreestanding -nostdlib -fno-builtin -mtext-section-literals -Wall -Wextra"
"$GCC/xtensa-lx106-elf-gcc" $CFLAGS -T link.ld -Wl,--gc-sections,--nmagic -o "$out/echo.elf" start.S echo.c
"$GCC/xtensa-lx106-elf-strip" "$out/echo.elf"
