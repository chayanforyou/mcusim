#!/usr/bin/env python3
"""Run the PIC test programs in the MPLAB simulator (mdb) and write golden
files for crates/pic/tests/mdb_golden.rs.

usage: pic_golden.py [case ...]      (default: every case in pic_cases.txt)

Each case's program (crates/pic/tests/programs/<program>.asm) is assembled by
our own assembler (pictrace --hex-out), run for <steps> instructions in mdb,
and summarised as: step count, FNV-1a hash of the "cycle pc" step lines,
end cycle/PC, and the first 128 data bytes. mdb's trace is normalised the
way our model reports it:
  * an instruction executed during interrupt entry is logged by mdb one
    cycle late;
  * while asleep, mdb logs one step per cycle.
"""
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
PIC = os.path.join(ROOT, "crates", "pic")
GOLDEN = os.path.join(PIC, "tests", "golden")
DUMP = 128


def cases():
    for line in open(os.path.join(HERE, "pic_cases.txt")):
        if line.strip() and not line.startswith("#"):
            f = [x.strip() for x in line.split("|")]
            yield {"name": f[0], "device": f[1], "program": f[2], "config": f[3],
                   "steps": int(f[4]), "equ": f[5], "pins": f[6].split()}


def source(c):
    equ = c["equ"].replace("\\n", "\n")
    prog = open(os.path.join(PIC, "tests", "programs", c["program"] + ".asm")).read()
    return (equ + "\n" if equ else "") + prog + f"        org 0x2007\n        dw {c['config']}\n"


def fnv(lines):
    h = 0xCBF29CE484222325
    for b in "".join(lines).encode():
        h = ((h ^ b) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return h


def normalise(steps):
    out = []
    for c, pc in steps:
        if out and pc == out[-1][1] and c == out[-1][0] + 1:
            continue  # asleep
        out.append([c, pc])
    for i in range(len(out) - 1):
        if out[i + 1][1] == 4 and out[i + 1][0] == out[i][0] + 1 and out[i][1] != 3:
            out[i][0] -= 1
    return out


def run(c, tmp):
    asm = os.path.join(tmp, c["name"] + ".asm")
    hexf = os.path.join(tmp, c["name"] + ".hex")
    open(asm, "w").write(source(c))
    subprocess.run(["cargo", "run", "-q", "-p", "pic", "--example", "pictrace", "--", "--device", c["device"],
                    "--asm", asm, "--hex-out", hexf, "--steps", "1"], cwd=ROOT, check=True,
                   stdout=subprocess.DEVNULL)
    cfg = os.path.join(tmp, c["name"] + ".cfg")
    with open(cfg, "w") as f:
        f.write(f"device {c['device']}\nhex {hexf}\nfosc 4\nsteps {c['steps']}\ndump {DUMP}\n")
        if c["pins"]:
            scl = os.path.join(tmp, c["name"] + ".scl")
            with open(scl, "w") as s:
                s.write(f'testbench for "{c["device"].lower()}" is\nbegin\n  stage: process is\n  begin\n')
                for p in c["pins"]:
                    n, v = p.split("=")
                    s.write(f"    {n} <= {round(float(v) * 1000)} mV;\n")
                s.write("    wait;\n  end process stage;\nend testbench;\n")
            f.write(f"scl {scl}\n")
    out = subprocess.run([os.path.join(HERE, "run.sh"), cfg], capture_output=True, text=True, timeout=600).stdout
    steps, dump, end = [], None, None
    for line in out.splitlines():
        t = line.split()
        if t and t[0] == "S":
            steps.append((int(t[1]), int(t[2], 16)))
        elif t and t[0] == "D":
            dump = t[2:2 + DUMP]
        elif t and t[0] == "E":
            end = (int(t[1]), int(t[2], 16))
    steps = normalise(steps)
    lines = [f"{c} {pc:x}\n" for c, pc in steps]
    with open(os.path.join(GOLDEN, c["name"] + ".txt"), "w") as f:
        f.write(f"# mdb reference for {c['device']} {c['program']}.asm (tools/mdb/pic_golden.py)\n")
        f.write(f"device {c['device']}\nprogram {c['program']}\nconfig {c['config']}\n")
        f.write(f"equ {c['equ']}\npins {' '.join(c['pins'])}\n")
        f.write(f"steps {len(steps)}\ntrace {fnv(lines):016x}\nend {end[0]} {end[1]:x}\n")
        f.write(f"dump {' '.join(dump)}\n")
    print(c["name"], len(steps), "steps")


def main():
    want = set(sys.argv[1:])
    os.makedirs(GOLDEN, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        for c in cases():
            if not want or c["name"] in want:
                run(c, tmp)


if __name__ == "__main__":
    main()
