//! Intel HEX for 24-bit program words (the format XC16 and MPLAB write).
//!
//! A dsPIC HEX file addresses bytes at twice the program counter, four bytes
//! per instruction word (the fourth is a phantom zero). Microchip's writers
//! leave out runs of `0xFF` bytes, even inside one word, so a byte missing
//! from a partly present word reads `0xFF`.

use std::collections::BTreeMap;

/// Program words by program-counter address (even), 24 bits each.
pub type Words = BTreeMap<u32, u32>;

/// Parse HEX text into program words (program memory, data EEPROM and
/// configuration words alike, at their program-space addresses).
pub fn parse(text: &str) -> Result<Words, String> {
    let mut bytes = BTreeMap::<u32, u8>::new();
    for (addr, data) in ihex::parse(text).map_err(|e| format!("HEX {e}"))? {
        // `ihex` keeps every byte below 2^32, so `addr + i` cannot overflow.
        bytes.extend(data.into_iter().zip(0..).map(|(b, i)| (addr + i, b)));
    }
    if bytes.is_empty() {
        return Err("HEX: no data records".into());
    }
    let mut words = Words::new();
    let starts: std::collections::BTreeSet<u32> = bytes.keys().map(|a| a & !3).collect();
    for wa in starts {
        let b = |k: u32| u32::from(*bytes.get(&(wa + k)).unwrap_or(&0xFF));
        words.insert(wa / 2, b(0) | b(1) << 8 | b(2) << 16);
    }
    Ok(words)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_from_bytes() {
        // Two words at PC 0 and 2; the second has its top byte left out.
        let w = parse(":080000000102030004050000E9\n:00000001FF\n").unwrap();
        assert_eq!(w[&0], 0x030201);
        assert_eq!(w[&2], 0x000504);
        let w = parse(":06000000010203000405EB\n:00000001FF\n").unwrap();
        assert_eq!(w[&2], 0xFF0504);
    }

    #[test]
    fn malformed_input_is_an_error() {
        for bad in [
            ":0é0000000",
            ":00000004FC",
            ":00000002FE",
            ":0200000001FD",
            ":00000001FE",
            ":00000001F",
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
    }
}
