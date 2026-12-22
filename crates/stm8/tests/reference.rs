//! The instruction set against uCsim's: every instruction of a random
//! program must leave the same registers (`tools/gen_reference.py`).
//! Set STM8_REFERENCE to a file prefix to check another program.

use stm8::{Bus, Cpu};

/// 64 KB of plain memory.
struct Memory(Vec<u8>);

impl Bus for Memory {
    fn read(&mut self, a: u32) -> u8 {
        self.0[a as usize & 0xffff]
    }
    fn write(&mut self, a: u32, v: u8) {
        self.0[a as usize & 0xffff] = v;
    }
}

fn compare(hex: &str, trace: &str) {
    let mut memory = Memory(vec![0; 0x10000]);
    for (at, bytes) in ihex::parse(hex).unwrap() {
        memory.0[at as usize..at as usize + bytes.len()].copy_from_slice(&bytes);
    }
    let mut cpu = Cpu {
        pc: 0x8080,
        sp: 0x17ff,
        ..Cpu::default()
    };
    // The loop that clears the RAM is not in the trace.
    for _ in 0..3 * 0x400 {
        cpu.step(&mut memory);
    }
    for (n, line) in trace.lines().enumerate() {
        if let Some(ram) = line.strip_prefix("ram ") {
            let ours: String = memory.0[..0x400]
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
            assert_eq!(ours, ram);
            return;
        }
        let at = cpu.pc as usize;
        let before = cpu.clone();
        cpu.step(&mut memory);
        assert_eq!(cpu.illegal, None);
        let ours = format!(
            "{:04x} {:02x} {:04x} {:04x} {:04x} {:02x}",
            cpu.pc, cpu.a, cpu.x, cpu.y, cpu.sp, cpu.cc
        );
        assert_eq!(
            ours,
            line,
            "instruction {n}, {:02x?} at {at:04x}, after {before:x?}",
            &memory.0[at..at + 5]
        );
    }
    panic!("the trace has no RAM dump");
}

#[test]
fn instructions_match_the_reference() {
    match std::env::var("STM8_REFERENCE") {
        Ok(prefix) => {
            let read = |ext| std::fs::read_to_string(format!("{prefix}.{ext}")).unwrap();
            compare(&read("hex"), &read("txt"));
        }
        Err(_) => compare(
            include_str!("golden/random.hex"),
            include_str!("golden/random.txt"),
        ),
    }
}

/// Cycles and length of every instruction in PM0044's tables, except the
/// relative jumps and the bit operations (`golden/cycles.txt`: code, cycles,
/// bytes). DIV and DIVW are given at their longest there.
#[test]
fn cycles_and_lengths_match_the_manual() {
    for line in include_str!("golden/cycles.txt").lines() {
        let [code, cycles, length] = line.split(' ').collect::<Vec<_>>()[..] else {
            panic!("{line}");
        };
        let mut memory = Memory(vec![0; 0x10000]);
        let bytes = u16::from_str_radix(code, 16).unwrap().to_be_bytes();
        let bytes = &bytes[2 - code.len() / 2..];
        memory.0[0x8000..][..bytes.len()].copy_from_slice(bytes);
        let mut cpu = Cpu::default();
        let took = cpu.step(&mut memory);
        assert_eq!(cpu.illegal, None, "{code}");
        if code.ends_with("62") || code == "65" {
            continue;
        }
        assert_eq!(took, cycles.parse().unwrap(), "{code}");
        // Everything else is a jump: to 0, or to the vector of TRAP.
        if cpu.pc != 0 && code != "83" {
            assert_eq!(cpu.pc - 0x8000, length.parse().unwrap(), "{code}");
        }
    }
}
