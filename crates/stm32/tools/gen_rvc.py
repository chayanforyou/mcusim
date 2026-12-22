#!/usr/bin/env python3
"""What LLVM makes of every 16-bit code of the QingKe V2A (RV32EC with XW).

    tools/gen_rvc.py [path of LLVM's bin]

Disassembles all of them with llvm-mc, rewrites each as the 32-bit
instruction it stands for and assembles that. Prints how many there are and
the checksum that the test in `src/rv.rs` expects. With `-d` before the path
it prints the table instead ("code instruction", in hex).
"""
import re
import subprocess
import sys

args = [a for a in sys.argv[1:] if a != "-d"]
MC = (args[0] + "/" if args else "") + "llvm-mc"
ARCH = ["-triple=riscv32", "-mattr=+e,+c,+xwchc", "-M=no-aliases"]


def run(extra, text):
    return subprocess.run([MC, *ARCH, *extra], input=text, capture_output=True, text=True).stdout


def full(name, ops):
    """`name ops` without compression."""
    o = [x.strip() for x in ops.split(",")] if ops else []
    n = name[2:]
    if n in ("slli64", "srli64", "srai64"):
        return f"{n[:4]} {ops}, {ops}, 0"
    same = {"lw": "lw", "sw": "sw", "lwsp": "lw", "swsp": "sw", "addi4spn": "addi", "lui": "lui"}
    if n in same:
        return f"{same[n]} {ops}"
    if n in ("addi", "slli", "srli", "srai", "andi"):
        return f"{n} {o[0]}, {o[0]}, {o[1]}"
    if n in ("sub", "xor", "or", "and", "add"):
        return f"{n} {o[0]}, {o[0]}, {o[1]}"
    return {
        "nop": f"addi zero, zero, {ops or 0}",
        "addi16sp": f"addi sp, sp, {o[-1] if o else 0}",
        "li": f"addi {o[0] if o else ''}, zero, {o[-1] if o else ''}",
        "mv": f"add {o[0] if o else ''}, zero, {o[-1] if o else ''}",
        "j": f"jal zero, {ops}",
        "jal": f"jal ra, {ops}",
        "jr": f"jalr zero, 0({ops})",
        "jalr": f"jalr ra, 0({ops})",
        "beqz": f"beq {o[0] if o else ''}, zero, {o[-1] if o else ''}",
        "bnez": f"bne {o[0] if o else ''}, zero, {o[-1] if o else ''}",
        "ebreak": "ebreak",
    }[n]


table = {}
# One code at a time: a stream would hide where an invalid one stood.
codes = [h for h in range(0x10000) if h & 3 != 3]
text = "".join(f"0x{h & 255:02x} 0x{h >> 8:02x}\n" for h in codes)
out = subprocess.run(
    [MC, *ARCH, "--disassemble", "-show-encoding"], input=text, capture_output=True, text=True
).stdout
lines = []
for line in out.splitlines():
    m = re.match(r"\s*(\S+)\s*(.*?)\s*# encoding: \[0x(..),0x(..)\]", line)
    if m:
        name, ops = m[1], m[2]
        code = int(m[4] + m[3], 16)
        lines.append((code, name if not name.startswith(("c.", "qk.")) else None, name, ops))
source, order = [], []
for code, plain, name, ops in lines:
    if name == "c.unimp":
        continue
    if name.startswith("qk.c."):
        source.append(f"{name[5:].removesuffix('sp')} {ops}")
    else:
        source.append(f"{name} {ops}" if plain else full(name, ops))
    order.append(code)
asm = subprocess.run(
    [MC, "-triple=riscv32", "-mattr=+e", "-show-encoding"],
    input="\n".join(source),
    capture_output=True,
    text=True,
)
if asm.stderr:
    sys.exit(asm.stderr[:2000])
words = re.findall(r"encoding: \[0x(..),0x(..),0x(..),0x(..)\]", asm.stdout)
assert len(words) == len(order), (len(words), len(order))
for code, w in zip(order, words):
    table[code] = int("".join(reversed(w)), 16)
if "-d" in sys.argv:
    for code in sorted(table):
        print(f"{code:04x} {table[code]:08x}")
else:
    h = 0xCBF29CE484222325
    for code in sorted(table):
        for b in code.to_bytes(2, "little") + table[code].to_bytes(4, "little"):
            h = (h ^ b) * 0x100000001B3 & (1 << 64) - 1
    print(len(table), hex(h))
