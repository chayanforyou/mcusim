//! Intel HEX parsing (the format avr-gcc / Arduino builds produce).

/// Largest image accepted: the 24-bit AVR byte address space (16 MiB). The
/// device then checks its own flash size; this bound only keeps a stray
/// extended address record from allocating gigabytes first.
const MAX_IMAGE: u64 = 1 << 24;

/// Parse Intel HEX text into a flat image starting at address 0; gaps are
/// filled with `0xFF` (erased flash). Record types 00 (data), 01 (end),
/// 02 (extended segment address) and 04 (extended linear address) are
/// understood; 03 and 05 (start addresses) are ignored.
pub fn parse(text: &str) -> Result<Vec<u8>, String> {
    let records = ihex::parse(text).map_err(|e| format!("HEX {e}"))?;
    let end = records
        .iter()
        .map(|(a, d)| u64::from(*a) + d.len() as u64)
        .max()
        .unwrap_or(0);
    if end == 0 {
        return Err("HEX file has no data".into());
    }
    if end > MAX_IMAGE {
        return Err(format!(
            "HEX data ends at {end:#X}, past the 16 MiB AVR address space"
        ));
    }
    let mut image = vec![0xFF; end as usize];
    for (a, d) in records {
        let a = a as usize;
        image[a..a + d.len()].copy_from_slice(&d);
    }
    Ok(image)
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn parses_data_and_checks_sums() {
        let hex = ":100000000C9434000C943E000C943E000C943E0082\n:00000001FF\n";
        let image = parse(hex).unwrap();
        assert_eq!(image.len(), 16);
        assert_eq!(&image[..4], &[0x0C, 0x94, 0x34, 0x00]);
        assert!(parse(":100000000C9434000C943E000C943E000C943E0083").is_err());
        assert!(parse("garbage").is_err());
    }

    #[test]
    fn fills_gaps_and_follows_extended_addresses() {
        let hex = ":020000040001F9\n:020010001234A8\n:00000001FF";
        let image = parse(hex).unwrap();
        assert_eq!(image.len(), 0x10012);
        assert_eq!(image[0x10010], 0x12);
        assert_eq!(image[0], 0xFF);
    }

    #[test]
    fn malformed_or_oversized_input_is_an_error() {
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
        // Data at 0xFFFF0000 is refused before an image that large is allocated.
        assert!(parse(":02000004FFFFFC\n:0100000042BD").is_err());
    }
}
