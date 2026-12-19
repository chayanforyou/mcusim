//! The core on a plain bus (IRAM, DRAM and an output port), running the
//! self-test built with the ESP8266 and ESP32 toolchains
//! (`tests/firmware/build.sh`).

use xtensa::{Bus, Config, Cpu, Halt, ESP32, LX106};

struct TestBus {
    iram: Vec<u8>,
    dram: Vec<u8>,
    bases: (u32, u32),
    out: Vec<u8>,
}

impl TestBus {
    fn mem(&mut self, addr: u32) -> Option<(&mut Vec<u8>, usize)> {
        let (iram, dram) = self.bases;
        let (m, base) = if addr >= iram {
            (&mut self.iram, iram)
        } else {
            (&mut self.dram, dram)
        };
        let o = addr.checked_sub(base)? as usize;
        (o < m.len()).then_some((m, o))
    }
}

impl Bus for TestBus {
    fn read(&mut self, addr: u32, size: u32) -> Option<u32> {
        let (m, o) = self.mem(addr)?;
        let b = m.get(o..o + size as usize)?;
        Some(b.iter().rev().fold(0, |v, x| v << 8 | u32::from(*x)))
    }
    fn write(&mut self, addr: u32, size: u32, value: u32) -> Option<()> {
        if addr == 0x6000_0000 {
            self.out.push(value as u8);
            return Some(());
        }
        let (m, o) = self.mem(addr)?;
        for (k, x) in m.get_mut(o..o + size as usize)?.iter_mut().enumerate() {
            *x = (value >> (8 * k)) as u8;
        }
        Some(())
    }
    fn fetch(&mut self, addr: u32) -> Option<u8> {
        let (m, o) = self.mem(addr)?;
        m.get(o).copied()
    }
    fn irq_lines(&self) -> u32 {
        0
    }
}

/// Load the PT_LOAD segments of a 32-bit little-endian ELF; the entry point.
fn load_elf(elf: &[u8], bus: &mut TestBus) -> u32 {
    let u32_at = |o: usize| u32::from_le_bytes(elf[o..o + 4].try_into().unwrap());
    let u16_at = |o: usize| u16::from_le_bytes(elf[o..o + 2].try_into().unwrap());
    assert_eq!(&elf[..4], b"\x7fELF");
    let (phoff, phentsize, phnum) = (u32_at(0x1c) as usize, u16_at(0x2a) as usize, u16_at(0x2c));
    for k in 0..usize::from(phnum) {
        let p = phoff + k * phentsize;
        if u32_at(p) != 1 {
            continue;
        }
        let (off, paddr, filesz) = (
            u32_at(p + 4) as usize,
            u32_at(p + 12),
            u32_at(p + 16) as usize,
        );
        for (i, &b) in elf[off..off + filesz].iter().enumerate() {
            bus.write(paddr + i as u32, 1, u32::from(b)).unwrap();
        }
    }
    u32_at(0x18)
}

/// Run `elf` until BREAK and compare its output with `expected`.
fn self_test(cfg: &'static Config, elf: &str, expected: &str, iram: u32, dram: u32) {
    let dir = format!("{}/tests/firmware", env!("CARGO_MANIFEST_DIR"));
    let elf = std::fs::read(format!("{dir}/{elf}")).unwrap();
    let mut bus = TestBus {
        iram: vec![0; 64 << 10],
        dram: vec![0; 80 << 10],
        bases: (iram, dram),
        out: Vec::new(),
    };
    let entry = load_elf(&elf, &mut bus);
    let mut cpu = Cpu::with_config(cfg, entry, iram);
    let mut cycles = 0;
    while cpu.halted().is_none() && cycles < 200_000_000 {
        cycles += cpu.step(&mut bus, u64::MAX);
    }
    let out = String::from_utf8_lossy(&bus.out).into_owned();
    // `break 1, 0` after main returns.
    assert!(
        matches!(cpu.halted(), Some(Halt::Breakpoint(_))),
        "{:?} pc {:08x}\n{out}",
        cpu.halted(),
        cpu.pc()
    );
    let expected = std::fs::read_to_string(format!("{dir}/{expected}")).unwrap();
    assert_eq!(out, expected, "{:?} pc {:08x}", cpu.halted(), cpu.pc());
}

#[test]
fn lx106_self_test_matches_the_host() {
    self_test(
        &LX106,
        "selftest.elf",
        "selftest.expected",
        0x4010_0000,
        0x3ffe_8000,
    );
}

/// The ESP32 build: windowed calls (deep recursion spills and reloads
/// frames of all sizes), floats and doubles (libgcc's divide and square
/// root on the FPU's helper instructions), divide by zero, a level-3
/// interrupt through INTLEVEL 1, lazy FPU enable, MAC16, booleans, PRID.
#[test]
fn esp32_self_test_matches_the_host() {
    self_test(
        &ESP32,
        "selftest32.elf",
        "selftest32.expected",
        0x4008_0000,
        0x3ffb_0000,
    );
}

/// An exception at the configured double exception vector halts the core;
/// one elsewhere with PS.EXCM set goes to that vector.
#[test]
fn an_exception_in_the_double_exception_handler_halts() {
    for (cfg, double) in [(&LX106, 0x70), (&ESP32, 0x3c0)] {
        let base = 0x4000_0000;
        // Zero bytes: ILL everywhere.
        let mut bus = TestBus {
            iram: vec![0; 0x1000],
            dram: Vec::new(),
            bases: (base, 0x3ff0_0000),
            out: Vec::new(),
        };
        let mut cpu = Cpu::with_config(cfg, base + double, base);
        cpu.set_ps(0x10);
        cpu.step(&mut bus, 0);
        assert!(
            matches!(cpu.halted(), Some(Halt::Stuck { pc, .. }) if *pc == base + double),
            "{:?}",
            cpu.halted()
        );
        // ESP32: 0x70 is inside the window underflow vector.
        let mut cpu = Cpu::with_config(cfg, base + 0x74, base);
        cpu.set_ps(0x10);
        cpu.step(&mut bus, 0);
        if double == 0x70 {
            assert!(cpu.halted().is_some());
        } else {
            assert_eq!(cpu.halted(), None);
            assert_eq!(cpu.pc(), base + double);
        }
    }
}
