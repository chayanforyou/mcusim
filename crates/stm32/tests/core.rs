//! The core on a plain bus (flash, RAM and an output port), running test
//! programs built with clang (`tests/firmware`, rebuilt by `build.sh`).

use stm32::{Bus, Core, Cpu, Halt, Image, Rv};

/// Flash at 0x0800_0000 (aliased at 0), RAM at 0x2000_0000 and a byte
/// output port at 0x4000_0000; anything else is a bus error.
struct TestBus {
    flash: Vec<u8>,
    ram: Vec<u8>,
    out: Vec<u8>,
}

impl TestBus {
    fn mem(&mut self, addr: u32) -> Option<(&mut Vec<u8>, usize)> {
        match addr {
            0..=0x0007_ffff => Some((&mut self.flash, addr as usize)),
            0x0800_0000..=0x0807_ffff => Some((&mut self.flash, (addr - 0x0800_0000) as usize)),
            0x2000_0000..=0x2000_ffff => Some((&mut self.ram, (addr - 0x2000_0000) as usize)),
            _ => None,
        }
    }
}

impl Bus for TestBus {
    fn read(&mut self, addr: u32, size: u32) -> Option<u32> {
        let (m, o) = self.mem(addr)?;
        Some((0..size as usize).fold(0, |v, k| v | u32::from(m[o + k]) << (8 * k)))
    }
    fn write(&mut self, addr: u32, size: u32, value: u32) -> Option<()> {
        if addr == 0x4000_0000 {
            self.out.push(value as u8);
            return Some(());
        }
        let (m, o) = self.mem(addr)?;
        if addr >> 24 != 0x20 {
            return None;
        }
        for k in 0..size as usize {
            m[o + k] = (value >> (8 * k)) as u8;
        }
        Some(())
    }
    fn fetch(&mut self, addr: u32) -> Option<u16> {
        self.read(addr, 2).map(|v| v as u16)
    }
    fn irq_lines(&self) -> u128 {
        0
    }
}

fn run(name: &str, m4: bool) -> (String, Cpu) {
    let dir = format!("{}/tests/firmware", env!("CARGO_MANIFEST_DIR"));
    let elf = std::fs::read(format!("{dir}/{name}.elf")).unwrap();
    let image = Image::parse(&elf, 0x0800_0000).unwrap();
    let mut bus = TestBus {
        flash: vec![0xff; 0x8_0000],
        ram: vec![0; 0x1_0000],
        out: Vec::new(),
    };
    image.load_into(0x0800_0000, &mut bus.flash);
    let mut cpu = Cpu::new(if m4 { Core::M4F } else { Core::M3 }, 32, 9000);
    cpu.reset(&mut bus);
    let mut cycles = 0u64;
    while cpu.halted().is_none() && cycles < 50_000_000 {
        cycles += u64::from(cpu.step(&mut bus, u64::MAX));
    }
    (String::from_utf8_lossy(&bus.out).into_owned(), cpu)
}

fn check(name: &str, m4: bool) {
    let (out, cpu) = run(name, m4);
    let expected = std::fs::read_to_string(format!(
        "{}/tests/firmware/{name}.expected",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap();
    assert!(
        matches!(cpu.halted(), Some(Halt::Breakpoint(_))),
        "{:?}\n{out}",
        cpu.halted()
    );
    assert_eq!(out, expected);
}

#[test]
fn cortex_m3_self_test_matches_the_host() {
    check("selftest-m3", false);
}

#[test]
fn cortex_m4f_self_test_matches_the_host() {
    check("selftest-m4", true);
}

/// The RISC-V core against the host: plain RV32EC, with WCH's compressed
/// instructions, and unoptimised (more loads, stores and branches).
#[test]
fn qingke_v2a_self_test_matches_the_host() {
    let dir = format!("{}/tests/firmware", env!("CARGO_MANIFEST_DIR"));
    let expected = std::fs::read_to_string(format!("{dir}/selftest-rv.expected")).unwrap();
    for name in ["selftest-rv", "selftest-rvx", "selftest-rv0"] {
        let elf = std::fs::read(format!("{dir}/{name}.elf")).unwrap();
        let mut bus = TestBus {
            flash: vec![0xff; 0x8_0000],
            ram: vec![0; 0x1_0000],
            out: Vec::new(),
        };
        let image = Image::parse(&elf, 0x0800_0000).unwrap();
        image.load_into(0, &mut bus.flash);
        let mut core = Rv::new();
        while core.halted().is_none() && core.cycles < 50_000_000 && bus.out.len() < expected.len()
        {
            core.step(&mut bus, u64::MAX);
        }
        assert_eq!(core.halted(), None, "{name}");
        assert_eq!(String::from_utf8_lossy(&bus.out), expected, "{name}");
    }
}
