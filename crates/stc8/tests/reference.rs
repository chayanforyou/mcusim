//! The instruction set against uCsim's: every instruction of a random
//! program must leave the same registers (`tools/gen_reference.py`).
//! Set STC8_REFERENCE to a file prefix to check another program.

use stc8::{parse_hex, Stc8};

const ACC: u8 = 0xE0;
const B: u8 = 0xF0;
const PSW: u8 = 0xD0;
const SP: u8 = 0x81;
const DPL: u8 = 0x82;
const DPH: u8 = 0x83;

fn compare(hex: &str, trace: &str) {
    let mut chip = Stc8::new(parse_hex(hex).unwrap(), 24e6).unwrap();
    let mut before = chip.pc();
    for (n, line) in trace.lines().enumerate() {
        if let Some(ram) = line.strip_prefix("ram ") {
            let ours: String = (0..=255).map(|a| format!("{:02x}", chip.ram(a))).collect();
            assert_eq!(ours, ram);
            return;
        }
        chip.step_instruction();
        let r = |a| chip.register_value(a);
        let ours = format!(
            "{:04x} {:02x} {:02x} {:02x} {:02x} {:02x}{:02x}",
            chip.pc(),
            r(ACC),
            r(B),
            r(PSW),
            r(SP),
            r(DPH),
            r(DPL)
        );
        assert_eq!(ours, line, "instruction {n} at {before:04x}");
        before = chip.pc();
    }
    panic!("the trace has no RAM dump");
}

#[test]
fn instructions_match_the_reference() {
    match std::env::var("STC8_REFERENCE") {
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
