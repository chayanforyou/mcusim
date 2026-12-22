#!/bin/sh
# Build the CH32V003 example programs: our own freestanding C, compiled with
# clang and linked by rust-lld with our own start-up code and linker script;
# no C library, compiler runtime or vendor code is linked (lld is given no
# libraries). Needs a clang with RISC-V targets (LLVM's own, Apple's has
# none; CC names it) and rustc (for rust-lld). The .hex files are committed;
# `firmware.test.ts` checks them. OUT=<dir> writes them there instead of
# next to the sources.
set -e
cd "$(dirname "$0")"
out="${OUT:-$PWD}"
CC=${CC:-clang}
LLD=${RUST_LLD:-$(find "$(rustc --print sysroot)" -name rust-lld -type f | head -1)}
[ -n "$LLD" ] || { echo "rust-lld not found: use rustup's rustc, or set RUST_LLD" >&2; exit 1; }
CFLAGS="--target=riscv32-unknown-elf -march=rv32ec -mabi=ilp32e -Os -ffreestanding -fno-builtin -Wall -Wextra"
tmp=$(mktemp -d)
"$CC" $CFLAGS -c start.c -o "$tmp/start.o"
for src in servo.c; do
    n=${src%.c}
    "$CC" $CFLAGS -c "$src" -o "$tmp/$n.o"
    "$LLD" -flavor gnu --nmagic -T link.ld --gc-sections -o "$tmp/$n.elf" "$tmp/start.o" "$tmp/$n.o"
    python3 -I ../../../../../../crates/stm32/tests/firmware/elf2hex.py "$tmp/$n.elf" > "$out/$n.hex"
done
rm -r "$tmp"
