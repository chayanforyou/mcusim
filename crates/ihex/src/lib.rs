//! Intel HEX records (the format avr-gcc, XC8, XC16 and arm-none-eabi
//! objcopy write), parsed from untrusted text without panicking.
//!
//! The parser only resolves addresses; how bytes map onto a device's memory
//! is left to each microcontroller crate.

use std::fmt;

/// What is wrong with a record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    /// The line does not start with `:`.
    MissingColon,
    /// Odd number of digits, or shorter than a record.
    BadLength,
    /// A character that is not a hexadecimal digit.
    NotHex,
    /// The byte count field does not match the record length.
    CountMismatch,
    /// The bytes do not sum to zero.
    Checksum,
    /// A record type that is unknown, or an address record of the wrong size.
    BadRecord(u8),
    /// Data that runs past the 4 GiB address space.
    AddressOverflow,
}

/// A parse error on one line (counted from 1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Error {
    /// Line number, from 1.
    pub line: usize,
    /// What is wrong.
    pub kind: ErrorKind,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "line {}: ", self.line)?;
        match self.kind {
            ErrorKind::MissingColon => f.write_str("missing ':'"),
            ErrorKind::BadLength => f.write_str("bad length"),
            ErrorKind::NotHex => f.write_str("not hexadecimal"),
            ErrorKind::CountMismatch => f.write_str("byte count does not match"),
            ErrorKind::Checksum => f.write_str("checksum mismatch"),
            ErrorKind::BadRecord(t) => write!(f, "unsupported record type {t:02X}"),
            ErrorKind::AddressOverflow => f.write_str("address beyond 4 GiB"),
        }
    }
}

impl std::error::Error for Error {}

/// Parse HEX text into data records `(absolute byte address, bytes)`, in file
/// order, up to the end-of-file record (01). Extended segment (02) and
/// extended linear (04) address records move the base; start address records
/// (03, 05) are ignored. Blank lines are skipped. Every data byte lies below
/// 2^32: `addr + bytes.len() <= 1 << 32`.
pub fn parse(text: &str) -> Result<Vec<(u32, Vec<u8>)>, Error> {
    let mut out = Vec::new();
    let mut base = 0u64;
    for (n, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let err = |kind| Error { line: n + 1, kind };
        let rec = record(line).map_err(err)?;
        let (count, ty, data) = (usize::from(rec[0]), rec[3], &rec[4..rec.len() - 1]);
        let offset = u64::from(rec[1]) << 8 | u64::from(rec[2]);
        let word = || u64::from(data[0]) << 8 | u64::from(data[1]);
        match ty {
            0 => {
                let addr = base + offset;
                if addr + count as u64 > 1 << 32 {
                    return Err(err(ErrorKind::AddressOverflow));
                }
                out.push((addr as u32, data.to_vec()));
            }
            1 => break,
            2 if count == 2 => base = word() << 4,
            4 if count == 2 => base = word() << 16,
            3 | 5 => {}
            t => return Err(err(ErrorKind::BadRecord(t))),
        }
    }
    Ok(out)
}

/// Decode one `:`-prefixed line into its bytes (count, address, type, data,
/// checksum), checking length, count and checksum.
fn record(line: &str) -> Result<Vec<u8>, ErrorKind> {
    let digits = line
        .strip_prefix(':')
        .ok_or(ErrorKind::MissingColon)?
        .as_bytes();
    if digits.len() % 2 != 0 || digits.len() < 10 {
        return Err(ErrorKind::BadLength);
    }
    let nibble = |c: u8| (c as char).to_digit(16).ok_or(ErrorKind::NotHex);
    let rec = digits
        .chunks(2)
        .map(|p| Ok((nibble(p[0])? << 4 | nibble(p[1])?) as u8))
        .collect::<Result<Vec<u8>, _>>()?;
    if rec.len() != usize::from(rec[0]) + 5 {
        return Err(ErrorKind::CountMismatch);
    }
    if rec.iter().fold(0u8, |s, b| s.wrapping_add(*b)) != 0 {
        return Err(ErrorKind::Checksum);
    }
    Ok(rec)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(text: &str) -> ErrorKind {
        parse(text).unwrap_err().kind
    }

    #[test]
    fn data_with_extended_addresses() {
        let text = ":020000040800F2\n:04000000005000208C\n\n:020000021230BA\n:0100050042B8\n\
                    :00000001FF\n:0100000001FE\n";
        assert_eq!(
            parse(text).unwrap(),
            vec![(0x0800_0000, vec![0, 0x50, 0, 0x20]), (0x12305, vec![0x42])]
        );
    }

    #[test]
    fn malformed_lines_are_errors_not_panics() {
        // Multi-byte UTF-8: even byte length, and the slice at byte 2 would
        // split 'é' if the text were sliced as a string.
        assert_eq!(kind(":0é0000000"), ErrorKind::NotHex);
        assert_eq!(kind(":ééééé"), ErrorKind::NotHex);
        assert_eq!(kind(":00000001F"), ErrorKind::BadLength);
        assert_eq!(kind(":00000000"), ErrorKind::BadLength);
        assert_eq!(kind("00000001FF"), ErrorKind::MissingColon);
        assert_eq!(kind(":0200000001FD"), ErrorKind::CountMismatch);
        assert_eq!(kind(":00000001FE"), ErrorKind::Checksum);
        assert_eq!(kind(":0000000AF6"), ErrorKind::BadRecord(0x0A));
        // Address records without their two data bytes.
        assert_eq!(kind(":00000004FC"), ErrorKind::BadRecord(4));
        assert_eq!(kind(":00000002FE"), ErrorKind::BadRecord(2));
        let e = parse("\n:00000004FC").unwrap_err();
        assert_eq!(e.to_string(), "line 2: unsupported record type 04");
    }

    #[test]
    fn data_past_4_gib_is_rejected() {
        let top = ":02000004FFFFFC\n";
        assert_eq!(
            parse(&format!("{top}:01FFFF0042BF")).unwrap(),
            vec![(0xFFFF_FFFF, vec![0x42])]
        );
        assert_eq!(
            kind(&format!("{top}:02FFFF0042437B")),
            ErrorKind::AddressOverflow
        );
    }
}
