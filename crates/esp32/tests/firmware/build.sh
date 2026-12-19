#!/bin/sh
# Rebuild the ESP32 chip test program with the ESP32 Arduino core's
# xtensa-esp32-elf-gcc, and its app image with the core's esptool.
set -e
cd "$(dirname "$0")"
TOOLS="$HOME/Library/Arduino15/packages/esp32/tools"
GCC=$(ls -d "$TOOLS"/esp-x32/*/bin | head -1)/xtensa-esp32-elf-gcc
ESPTOOL=$(ls -d "$TOOLS"/esptool_py/* | head -1)/esptool
CFLAGS="-Os -ffreestanding -nostdlib -mlongcalls -Wall -Wextra -fno-builtin"
"$GCC" $CFLAGS -T link.ld -o chip.elf start.S chip.c
"$ESPTOOL" --chip esp32 elf2image --flash-mode dio --flash-freq 40m --flash-size 4MB \
  -o chip.bin chip.elf > /dev/null
