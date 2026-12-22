#!/bin/sh
# Build the STM32 example programs: our own freestanding C, compiled with
# clang and linked by rust-lld with our own start-up code and linker
# script; no C library, compiler runtime or vendor code is linked (lld is
# given no libraries). HEX files are written by the repository's own
# crates/stm32/tests/firmware/elf2hex.py. Needs clang with ARM targets and
# rustc (for rust-lld). The .hex files are committed; `firmware.test.ts`
# checks them. OUT=<dir> writes them there instead of next to the sources.
set -e
cd "$(dirname "$0")"
out="${OUT:-$PWD}"
LLD=${RUST_LLD:-$(find "$(rustc --print sysroot)" -name rust-lld -type f | head -1)}
[ -n "$LLD" ] || { echo "rust-lld not found: use rustup's rustc, or set RUST_LLD" >&2; exit 1; }
# The Cortex-M3 code runs on the Cortex-M4F of the Nucleo (toggle.c) as it is.
CFLAGS="--target=thumbv7m-none-eabi -mcpu=cortex-m3 -mthumb -mfloat-abi=soft -Os -ffreestanding -fno-builtin -Wall -Wextra"
tmp=$(mktemp -d)
for src in blink.c dimmer.c toggle.c; do
    n=${src%.c}
    clang $CFLAGS -c "$src" -o "$tmp/$n.o"
    clang $CFLAGS -c start.c -o "$tmp/start.o"
    "$LLD" -flavor gnu --nmagic -T link.ld --gc-sections -o "$tmp/$n.elf" "$tmp/start.o" "$tmp/$n.o"
    python3 -I ../../../../../../crates/stm32/tests/firmware/elf2hex.py "$tmp/$n.elf" > "$out/$n.hex"
done
rm -r "$tmp"
