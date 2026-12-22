#!/bin/sh
# Rebuild the RISC-V (CH32V003) test programs with clang and rust-lld, and
# the self-test's expected output from a native build of the same source.
# CC: a clang that knows WCH's compressed instructions (LLVM 19 and later).
set -e
cd "$(dirname "$0")"
CC=${CC:-clang}
LLD=$(find "$(rustc --print sysroot)" -name rust-lld -type f | head -1)
tmp=$(mktemp -d)
build() { # name flash ram flags sources...
  name=$1; flash=$2; ram=$3; flags=$4; shift 4
  objs=""
  for src in "$@"; do
    obj="$tmp/$name-$(basename "$src" .c).o"
    "$CC" --target=riscv32-unknown-elf -mabi=ilp32e -Os -ffreestanding -fno-builtin \
      -ffunction-sections -Wall -Wextra -Wno-unused-function $flags -c "$src" -o "$obj"
    objs="$objs $obj"
  done
  # WCH links programs at the flash alias, address 0.
  sed "s/FLASH_SIZE/$flash/; s/RAM_SIZE/$ram/; s/ORIGIN = 0x08000000/ORIGIN = 0/" link.ld > "$tmp/$name.ld"
  "$LLD" -flavor gnu --nmagic -T "$tmp/$name.ld" --gc-sections -o "$name.elf" $objs
  python3 elf2hex.py "$name.elf" > "$name.hex"
}
RV="-march=rv32ec"
XW="-march=rv32ec_xwchc2p2"
build selftest-rv 64K 20K "$RV" selftest.c rvstart.c
build selftest-rvx 64K 20K "$XW" selftest.c rvstart.c
build selftest-rv0 64K 20K "$XW -O0" selftest.c rvstart.c
build chip-ch32 16K 2K "$XW" ch32.c rvstart.c
"$CC" -O1 -DHOST -DINTEGER_ONLY -Wno-everything -o "$tmp/host" selftest.c -lm
"$tmp/host" > selftest-rv.expected
rm -r "$tmp"
