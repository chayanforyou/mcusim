#!/usr/bin/env python3
"""Random STM8 programs and their traces from uCsim, for tests/reference.rs.

Usage: gen_reference.py <path to ucsim_stm8> <seed> <output prefix>

Writes <prefix>.hex, the program, and <prefix>.txt: one line per executed
instruction with PC, A, X, Y, SP and CC after it, then the 1 KB of RAM.
uCsim (the simulator that comes with SDCC) runs as a separate program; only
its results are used. JRM and JRNM are left out: uCsim takes I1 = 1, I0 = 0
for masked, PM0044 only I1 = I0 = 1.
"""

import random
import re
import subprocess
import sys

START = 0x8080
SIZE = 0x1E00
RAM = 0x300  # Operands stay below; the stack above.
BYTE = [0x0, 0x1, 0x2, 0x4, 0x5, 0x6, 0x8, 0x9, 0xA, 0xB]
UNARY = [0x0, 0x3, 0x4, 0x6, 0x7, 0x8, 0x9, 0xA, 0xC, 0xD, 0xE, 0xF]


def word(v):
    return [v >> 8 & 255, v & 255]


def ldw(reg, v):
    return ([0x90] if reg == "y" else []) + [0xAE] + word(v)


def pointer(at, v):
    """Two MOVs that store the pointer `v` at `at`."""
    out = []
    for k, b in enumerate(word(v)):
        out += [0x35, b] + word(at + k)
    return out


def operand(rng, row, low, forms):
    """An instruction of rows A to F (or 3 to 7) with its address in RAM."""
    pre = rng.choice(forms)
    a, x = rng.randrange(RAM - 0x110), rng.randrange(0x100)
    off = rng.randrange(0x100)
    index = "y" if pre in (0x90, 0x91) else "x"
    head = [pre] if pre else []
    op = row << 4 | low
    return pre, a, x, off, index, head, op


def high(rng):
    """Codes Ax to Fx on A, X and Y."""
    row = rng.choice([0xA, 0xB, 0xC, 0xD, 0xE, 0xF])
    low = rng.choice(BYTE + [0x7, 0x3, 0xE, 0xF])
    wide = low in (0x3, 0xE, 0xF)
    forms = {
        0xA: [0, 0x90] if wide else [0],
        0xB: [0, 0x90] if wide else [0],
        0xC: [0, 0x90, 0x91, 0x92, 0x72] if wide else [0, 0x92, 0x72],
        0xD: [0, 0x90, 0x91, 0x92, 0x72],
        0xE: [0, 0x90],
        0xF: [0, 0x90],
    }[row]
    if row == 0xA and low in (0x7, 0xF):
        return high(rng)
    pre, a, x, off, index, head, op = operand(rng, row, low, forms)
    if row == 0xA:
        return head + [op] + (word(rng.randrange(0x10000)) if wide else [off])
    if row == 0xB:
        return head + [op, off]
    if row == 0xF:
        return ldw(index, a) + head + [op]
    if row == 0xE:
        return ldw(index, x) + head + [op, off]
    set_index = ldw(index, x) if row == 0xD else []
    if pre in (0, 0x90):
        return set_index + head + [op] + word(a)
    if pre == 0x72:
        at = rng.randrange(RAM)
        return pointer(at, a) + set_index + head + [op] + word(at)
    at = rng.randrange(0xFE)
    return pointer(at, a) + set_index + head + [op, at]


def unary(rng):
    """Codes 3x to 7x on memory, A and the index registers."""
    row, low = rng.choice([3, 4, 5, 6, 7]), rng.choice(UNARY)
    forms = {
        3: [0, 0x92, 0x72],
        4: [0, 0x72, 0x90],
        5: [0, 0x90, 0x72],
        6: [0, 0x90, 0x91, 0x92, 0x72],
        7: [0, 0x90],
    }[row]
    pre, a, x, off, index, head, op = operand(rng, row, low, forms)
    if row == 3 and pre == 0:
        return [op, off]
    if row == 5 and pre == 0x72:
        return head + [op] + word(a)
    if row == 4 and pre:
        return ldw(index, x) + head + [op] + word(a)
    if row in (4, 5):
        return head + [op]
    if row == 7:
        return ldw(index, a) + head + [op]
    if row == 6 and pre in (0, 0x90):
        return ldw(index, x) + head + [op, off]
    set_index = ldw(index, x) if row == 6 else []
    if pre == 0x72:
        at = rng.randrange(RAM)
        return pointer(at, a) + set_index + head + [op] + word(at)
    at = rng.randrange(0xFE)
    return pointer(at, a) + set_index + head + [op, at]


def on_stack(rng):
    """SP-relative operands, within the RAM."""
    sp = ldw("x", 0x300 + rng.randrange(0xE0)) + [0x94]
    off = rng.randrange(1, 0x20)
    kind = rng.randrange(4)
    if kind == 0:
        return sp + [rng.choice(UNARY), off]
    if kind == 1:
        ops = [0x10 | n for n in BYTE if n != 6] + [0x13, 0x16, 0x17, 0x1E, 0x1F]
        return sp + [rng.choice(ops), off]
    if kind == 2:
        return sp + [rng.choice([0x6B, 0x7B, 0x52, 0x5B]), off]
    return sp + [0x72, rng.choice([0xF0, 0xF2, 0xF9, 0xFB]), off]


def other(rng):
    """Everything else that does not change the program flow."""
    a, b, v = rng.randrange(RAM), rng.randrange(RAM), rng.randrange(256)
    w = word(rng.randrange(0x10000))
    y = rng.choice([[], [0x90]])
    far = [0] + word(rng.randrange(RAM - 0x100))
    short = rng.randrange(0xFC)
    return rng.choice([
        y + [rng.choice([0x01, 0x02, 0x42, 0x93, 0x95, 0x97, 0x9E, 0x9F])],
        [0x31] + word(a), [0x35, v] + word(a), [0x45, v, a & 255],
        [0x55] + word(a) + word(b), [0x41], [0x61], [0x51],
        [0x4B, v, 0x84],
        [0x3B] + word(a) + [0x32] + word(b),
        y + [0x89] + rng.choice([[], [0x90]]) + [0x85],
        [0x88, 0x84], [0x8A, 0x84], [0x4B, v & 0xBF, 0x86],
        [0xA6, v | 1] + y + [0x62], ldw("y", rng.randrange(1, 0x10000)) + [0x65],
        [0x1C] + w, [0x1D] + w, [0x72, 0xA2] + w, [0x72, 0xA9] + w,
        [0x72, rng.choice([0xB0, 0xB2, 0xB9, 0xBB])] + word(a),
        [rng.choice([0x8C, 0x98, 0x99, 0x9A, 0x9B, 0x9C, 0x9D])],
        [0x72, 0x10 | rng.randrange(16)] + word(a),
        [0x90, 0x10 | rng.randrange(16)] + word(a),
        [rng.choice([0xBC, 0xBD])] + far,
        ldw("x", v) + [rng.choice([0xA7, 0xAF])] + far,
        ldw("y", v) + [0x90, rng.choice([0xA7, 0xAF])] + far,
        [0x35, 0] + word(b) + pointer(b + 1, a)
        + [0x92, rng.choice([0xBC, 0xBD])] + word(b),
        [0x35, 0] + word(b) + pointer(b + 1, a // 2) + ldw("x", v)
        + [0x92, rng.choice([0xA7, 0xAF])] + word(b),
        [0x35, 0] + word(b) + pointer(b + 1, a // 2) + ldw("y", v)
        + [0x91, rng.choice([0xA7, 0xAF])] + word(b),
        [0x35, w[0]] + word(short) + y + [0x96],
    ])


def simple(rng):
    return rng.choices([high, unary, on_stack, other], [5, 4, 2, 5])[0](rng)


def step(rng, at):
    """A piece of program at address `at`."""
    kind = rng.random()
    if kind < 0.78:
        return simple(rng)
    if kind < 0.9:  # A branch over an instruction.
        skipped = simple(rng)
        rel = len(skipped)
        if rng.random() < 0.3:
            test = [0x72, rng.randrange(16)] + word(rng.randrange(RAM))
            return test + [rel] + skipped
        if rng.random() < 0.2:
            return [0x90, rng.choice([0x28, 0x29]), rel] + skipped
        return [0x20 | rng.randrange(16), rel] + skipped
    # Calls and jumps to the end of the piece, over a RET or RETF.
    form = rng.randrange(12)
    sp = ldw("x", 0x3E0) + [0x94]

    def call(length, code):
        """`code(to)`, `length` bytes, calls `to`: a RET past a jump."""
        to = at + len(sp) + length + 2
        return sp + code(to) + [0x20, 1, 0x81]

    def jump(length, code):
        return code(at + length)

    p = rng.randrange(0xF0)
    off = rng.randrange(256)
    return [
        lambda: call(3, lambda t: [0xCD] + word(t)),
        lambda: call(2, lambda t: [0xAD, 2]),
        lambda: call(4, lambda t: ldw("x", t) + [0xFD]),
        lambda: call(7, lambda t: ldw("y", t - off) + [0x90, 0xED, off]),
        lambda: call(11, lambda t: pointer(p, t) + [0x92, 0xCD, p]),
        lambda: sp + [0x8D, 0] + word(at + len(sp) + 6) + [0x20, 1, 0x87],
        lambda: jump(3, lambda t: [0xCC] + word(t)),
        lambda: jump(5, lambda t: ldw("x", t - off) + [0xEC, off]),
        lambda: jump(8, lambda t: ldw("y", t - 0x1234)
                     + [0x90, 0xDC] + word(0x1234)),
        lambda: jump(12, lambda t: pointer(p, t) + [0x72, 0xCC] + word(p)),
        lambda: jump(14, lambda t: pointer(p, t - off) + ldw("x", off)
                     + [0x92, 0xDC, p]),
        lambda: jump(4, lambda t: [0xAC, 0] + word(t)),
    ][form]()


def program(seed):
    rng = random.Random(seed)
    # Clear the RAM: LDW X,#$3FF; loop: CLR (X); DECW X; JRPL loop.
    code = ldw("x", 0x3FF) + [0x7F, 0x5A, 0x2A, 0xFC] + ldw("x", 0x3E0) + [0x94]
    while len(code) < SIZE:
        code += step(rng, START + len(code))
    return bytes(code + [0x20, 0xFE])


def hex_text(code):
    lines = []
    for k in range(0, len(code), 16):
        row, at = code[k:k + 16], START + k
        rec = bytes([len(row), at >> 8, at & 255, 0]) + row
        lines.append(":" + (rec + bytes([-sum(rec) & 255])).hex().upper())
    return "\n".join(lines + [":00000001FF"]) + "\n"


def main():
    sim, seed, prefix = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    code = program(seed)
    with open(prefix + ".hex", "w") as f:
        f.write(hex_text(code))
    commands = f"pc {START}\n" + "step\ninfo registers\n" * 7000 + "dump rom 0 0x3ff\nquit\n"
    out = subprocess.run([sim, "-q", "-P", "-t", "STM8S003", "-c", "-", prefix + ".hex"],
                         input=commands, capture_output=True, text=True, check=True).stdout
    end = START + len(code) - 2
    fields = [r"A= 0x(\w\w)", r"X= 0x(\w{4})", r"Y= 0x(\w{4})",
              r"SP= 0x(\w{4})", r"Flags= 0x(\w\w)"]
    lines = []
    parts = re.split(r"Stop at 0x(\w+):", out)[1:]
    for pc, text in zip(parts[::2], parts[1::2]):
        # After a call uCsim shows the registers only when asked.
        lines.append(" ".join([pc[-4:]] + [re.findall(f, text)[-1] for f in fields]))
        if int(pc, 16) == end:
            break
    else:
        sys.exit("the program did not reach its end")
    # The clearing loop is long and always the same.
    lines = lines[3 * 0x400:]
    ram = re.findall(r"^0x(\w+)\s+((?:\w\w ){8})", out[out.rindex("0x00000 "):], re.M)
    lines.append("ram " + "".join(r[1].replace(" ", "") for r in ram))
    with open(prefix + ".txt", "w") as f:
        f.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
