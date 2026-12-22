#!/bin/sh
# Rebuild the test programs with clang and rust-lld (no GCC needed), and the
# expected self-test output from a native build of the same source.
set -e
cd "$(dirname "$0")"
LLD=$(find "$(rustc --print sysroot)" -name rust-lld -type f | head -1)
CFLAGS="-Os -ffreestanding -fno-builtin-memcpy -fno-math-errno -ffp-contract=off -Wall -Wextra -Wno-unused-function"
build() { # name cpu-flags flash ram sources... (TARGET: clang target)
  name=$1; flags=$2; flash=$3; ram=$4; shift 4
  objs=""
  for src in "$@"; do
    obj="/tmp/mcusim-$name-$(basename "$src" .c).o"
    clang --target="${TARGET:-thumbv7em-none-eabi}" $flags $CFLAGS -c "$src" -o "$obj"
    objs="$objs $obj"
  done
  sed "s/FLASH_SIZE/$flash/; s/RAM_SIZE/$ram/" link.ld > "/tmp/mcusim-$name.ld"
  "$LLD" -flavor gnu --nmagic -T "/tmp/mcusim-$name.ld" --gc-sections -o "$name.elf" $objs
  python3 elf2hex.py "$name.elf" > "$name.hex"
}
M3="-mcpu=cortex-m3 -mthumb -mfloat-abi=soft"
M4="-mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16"
build selftest-m3 "$M3" 64K 20K selftest.c startup.c
build selftest-m4 "$M4" 256K 64K selftest.c startup.c
build chip-f103 "$M3 -DF1" 64K 20K chip.c startup.c
build clock-f103 "$M3" 64K 20K clock.c startup.c
build chip-f401 "$M4 -DF4" 256K 64K chip.c startup.c
build chip-f446 "$M4 -DF4 -DF446" 512K 128K chip.c startup.c
TARGET=thumbv6m-none-eabi build chip-py32 "-mcpu=cortex-m0plus -mthumb -mfloat-abi=soft" 20K 3K py32.c startup.c
clang -O1 -DHOST -ffp-contract=off -o /tmp/mcusim-selftest-host selftest.c -lm
/tmp/mcusim-selftest-host > selftest-m3.expected
clang -O1 -DHOST -DWITH_FLOAT -ffp-contract=off -o /tmp/mcusim-selftest-host selftest.c -lm
/tmp/mcusim-selftest-host > selftest-m4.expected
