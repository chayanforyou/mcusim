#!/usr/bin/env python3
"""Random 8051 programs and their traces from uCsim, for tests/reference.rs.

Usage: gen_reference.py <path to s51> <seed> <output prefix>

Writes <prefix>.hex, the program, and <prefix>.txt: one line per executed
instruction with PC, ACC, B, PSW, SP and DPTR after it, then the internal RAM.
uCsim (the simulator that comes with SDCC) runs as a separate program; only
its results are used.
"""

import random
import re
import subprocess
import sys

SIZE = 0x1F00
PSW = 0xD0
# ACC, B, SP, DPL and DPH: registers without a peripheral behind them.
SFRS = [0xE0, 0xF0, 0x81, 0x82, 0x83]


def direct(rng, read=False):
    """A direct address. PSW is only read as a whole: uCsim then keeps the
    parity bit that was written, while the hardware always shows ACC's."""
    if rng.random() < 0.2:
        return rng.choice(SFRS + [PSW] if read else SFRS)
    return rng.randrange(0x80)


def bit(rng, read=False):
    """A bit address. Of PSW only CY is written: uCsim does not follow a
    register bank chosen bit by bit."""
    if rng.random() < 0.3:
        a = rng.choice([0xE0, 0xF0, PSW])
        return PSW + 7 if a == PSW and not read else a + rng.randrange(8)
    return rng.randrange(0x80)


def simple(rng):
    """One instruction that does not change the program flow."""
    while True:
        op = rng.randrange(256)
        low = op & 15
        if low == 1 or op in (
            0x02, 0x12, 0x22, 0x32, 0x73, 0x80, 0xA5, 0x10, 0x20, 0x30,
            0x40, 0x50, 0x60, 0x70, 0xE0, 0xE2, 0xE3, 0xF0, 0xF2, 0xF3,
        ) or op >> 4 == 0xB and low >= 4 or op == 0xD5 or op >= 0xD8 and op <= 0xDF:
            continue
        byte = rng.randrange(256)
        if op == 0x84:  # DIV: B is undefined after division by zero.
            return [0x75, 0xF0, rng.randrange(1, 256), op]
        if op == 0x90:
            return [op, rng.randrange(256), byte]
        if op in (0x72, 0x82, 0x92, 0xA0, 0xA2, 0xB0, 0xB2, 0xC2, 0xD2):
            return [op, bit(rng, op in (0x72, 0x82, 0xA0, 0xA2, 0xB0))]
        if op in (0x42, 0x52, 0x62, 0xC0, 0xD0):
            return [op, direct(rng, op == 0xC0)]
        if op in (0x43, 0x53, 0x63, 0x75):
            return [op, direct(rng), byte]
        if op == 0x85:
            return [op, direct(rng, True), direct(rng)]
        if low == 4 and 2 <= op >> 4 <= 9:
            return [op, byte]
        if low == 5:
            return [op, direct(rng, op >> 4 in (2, 3, 4, 5, 6, 9, 0xE))]
        if low >= 6 and op >> 4 == 7:
            return [op, byte]
        if low >= 6 and op >> 4 in (8, 0xA):
            return [op, direct(rng, op >> 4 == 0xA)]
        return [op]


def step(rng, at):
    """A piece of program at address `at`."""
    kind = rng.random()
    if kind < 0.75:
        return simple(rng)
    if kind < 0.8:  # MOVX within the 1 KB of internal RAM.
        a = rng.randrange(0x400)
        write = [0x90, a >> 8, a & 255, 0xF0]
        return write + simple(rng) + [0x90, a >> 8, a & 255, 0xE0]
    if kind < 0.84:  # Call a RET, then jump over it.
        ret = at + 5
        return [0x12, ret >> 8, ret & 255, 0x80, 1, 0x22]
    if kind < 0.85:  # Another register bank, with the parity bit right.
        a = rng.randrange(256)
        psw = rng.randrange(256) & 0xFE | bin(a).count("1") & 1
        return [0x74, a, 0x75, PSW, psw]
    if kind < 0.87:  # JMP @A+DPTR to the next piece.
        to = at + 6
        return [0xE4, 0x90, to >> 8, to & 255, 0x73, 0x00]
    skipped = simple(rng)
    rel = len(skipped)
    op = rng.choice([0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0xD5]
                    + list(range(0xB4, 0xC0)) + list(range(0xD8, 0xE0)))
    if op in (0x10, 0x20, 0x30):
        branch = [op, bit(rng, op != 0x10), rel]
    elif op in (0xB5, 0xD5):
        branch = [op, direct(rng, op == 0xB5), rel]
    elif op >> 4 == 0xB:
        branch = [op, rng.randrange(256), rel]
    else:
        branch = [op, rel]
    return branch + skipped


def program(seed):
    rng = random.Random(seed)
    # Clear the internal RAM: MOV R0,#FF; CLR A; MOV @R0,A; DJNZ R0,-3.
    code = [0x78, 0xFF, 0xE4, 0xF6, 0xD8, 0xFD]
    while len(code) < SIZE:
        code += step(rng, len(code))
    return bytes(code + [0x80, 0xFE])


def hex_text(code):
    lines = []
    for at in range(0, len(code), 16):
        row = code[at:at + 16]
        rec = bytes([len(row), at >> 8, at & 255, 0]) + row
        lines.append(":" + (rec + bytes([-sum(rec) & 255])).hex().upper())
    return "\n".join(lines + [":00000001FF"]) + "\n"


def main():
    s51, seed, prefix = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    code = program(seed)
    with open(prefix + ".hex", "w") as f:
        f.write(hex_text(code))
    steps = 9000
    commands = "step\ninfo reg\n" * steps + "dump iram 0 0xff\nquit\n"
    out = subprocess.run([s51, "-q", "-t", "52", "-c", "-", prefix + ".hex"],
                         input=commands, capture_output=True, text=True, check=True).stdout
    fields = [
        r"ACC= 0x(\w\w)", r"B= 0x(\w\w)", r"PSW= 0x(\w\w)",
        r"SP 0x(\w\w)", r"DPTR= 0x(\w{4})",
    ]
    end = len(code) - 2
    lines = []
    parts = re.split(r"Stop at 0x(\w+):", out)[1:]
    for pc, text in zip(parts[::2], parts[1::2]):
        lines.append(" ".join([pc[-4:]] + [re.search(f, text)[1] for f in fields]))
        if int(pc, 16) == end:
            break
    else:
        sys.exit("the program did not reach its end")
    ram = re.findall(r"^0x(\w\w)\s+((?:\w\w ){8})", out[out.rindex("0x00  "):], re.M)
    lines.append("ram " + "".join(r[1].replace(" ", "") for r in ram))
    with open(prefix + ".txt", "w") as f:
        f.write("\n".join(lines) + "\n")


main()
