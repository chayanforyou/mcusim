#!/bin/sh
# Rebuild the chip test program with the ESP8266 Arduino core's
# xtensa-lx106-elf-gcc, linked against the ROM addresses of its SDK, and
# the Arduino-style .bin with the core's elf2bin.py (a stub stands in for
# the core's eboot loader at offset 0).
set -e
cd "$(dirname "$0")"
CORE=$(ls -d "$HOME"/Library/Arduino15/packages/esp8266/hardware/esp8266/* | head -1)
GCC=$(ls -d "$HOME"/Library/Arduino15/packages/esp8266/tools/xtensa-lx106-elf-gcc/*/bin | head -1)
CFLAGS="-Os -ffreestanding -nostdlib -mtext-section-literals -mlongcalls -Wall -Wextra -fno-builtin"
"$GCC/xtensa-lx106-elf-gcc" $CFLAGS -T link.ld -o chip.elf start.S chip.c "$CORE/tools/sdk/ld/eagle.rom.addr.v6.ld" -lgcc
"$GCC/xtensa-lx106-elf-gcc" -nostdlib -Ttext=0x4010f000 -o stub.elf stub.S
python3 -I "$CORE/tools/elf2bin.py" --eboot stub.elf --app chip.elf \
  --flash_mode dio --flash_freq 40 --flash_size 4M --path "$GCC" --out chip.bin > /dev/null
rm stub.elf
