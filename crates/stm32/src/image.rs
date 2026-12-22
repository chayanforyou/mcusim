//! Program images: ELF (loadable segments at their load addresses), Intel
//! HEX, or a raw binary placed at the start of flash.

/// Bytes to place in memory, by address.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Image {
    /// (address, bytes) of each contiguous piece.
    pub segments: Vec<(u32, Vec<u8>)>,
    /// Whether an ELF file is for RISC-V (else ARM); `None`: not an ELF file.
    pub riscv: Option<bool>,
}

impl Image {
    /// Read an ELF file, an Intel HEX text or a raw binary (`base` is where
    /// a binary goes: the start of flash).
    pub fn parse(data: &[u8], base: u32) -> Result<Self, String> {
        if data.starts_with(b"\x7fELF") {
            elf(data)
        } else if data.iter().find(|b| !b.is_ascii_whitespace()) == Some(&b':') {
            let text =
                std::str::from_utf8(data).map_err(|_| "Intel HEX is not text".to_string())?;
            hex(text)
        } else if data.is_empty() {
            Err("empty program".into())
        } else {
            Ok(Self {
                segments: vec![(base, data.to_vec())],
                riscv: None,
            })
        }
    }

    /// Copy the parts that fall in `[start, start + mem.len())` into `mem`.
    pub fn load_into(&self, start: u32, mem: &mut [u8]) -> usize {
        let end = u64::from(start) + mem.len() as u64;
        let mut copied = 0;
        for (addr, bytes) in &self.segments {
            for (k, b) in bytes.iter().enumerate() {
                let a = u64::from(*addr) + k as u64;
                if a >= u64::from(start) && a < end {
                    mem[(a - u64::from(start)) as usize] = *b;
                    copied += 1;
                }
            }
        }
        copied
    }

    /// Bytes that fall outside every one of `ranges` (start, length).
    pub fn outside(&self, ranges: &[(u32, u32)]) -> Option<u32> {
        self.segments.iter().find_map(|(addr, bytes)| {
            let a = u64::from(*addr);
            let e = a + bytes.len() as u64;
            let inside = ranges
                .iter()
                .any(|&(s, l)| a >= u64::from(s) && e <= u64::from(s) + u64::from(l));
            (!inside && !bytes.is_empty()).then_some(*addr)
        })
    }
}

fn u16_at(d: &[u8], o: usize) -> Result<u16, String> {
    d.get(o..o + 2)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .ok_or_else(|| "ELF file is cut short".to_string())
}

fn u32_at(d: &[u8], o: usize) -> Result<u32, String> {
    d.get(o..o + 4)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .ok_or_else(|| "ELF file is cut short".to_string())
}

/// 32-bit little-endian ARM or RISC-V ELF: PT_LOAD segments at their physical (load)
/// addresses, so initialised data lands in flash where the startup code
/// copies it from.
fn elf(d: &[u8]) -> Result<Image, String> {
    if d.get(4) != Some(&1) || d.get(5) != Some(&1) {
        return Err("not a 32-bit little-endian ELF file".into());
    }
    let riscv = match u16_at(d, 18)? {
        40 => false,
        243 => true,
        _ => return Err("not an ARM or RISC-V ELF file".into()),
    };
    let phoff = u32_at(d, 28)? as usize;
    let phentsize = usize::from(u16_at(d, 42)?);
    let phnum = usize::from(u16_at(d, 44)?);
    let mut segments = Vec::new();
    for k in 0..phnum {
        let h = phoff + k * phentsize;
        if u32_at(d, h)? != 1 {
            continue;
        }
        let offset = u32_at(d, h + 4)? as usize;
        let paddr = u32_at(d, h + 12)?;
        let filesz = u32_at(d, h + 16)? as usize;
        if filesz == 0 {
            continue;
        }
        let bytes = d
            .get(offset..offset + filesz)
            .ok_or("ELF segment runs past the end of the file")?;
        segments.push((paddr, bytes.to_vec()));
    }
    if segments.is_empty() {
        return Err("ELF file has nothing to load".into());
    }
    Ok(Image {
        segments,
        riscv: Some(riscv),
    })
}

/// Intel HEX with extended segment and linear addresses.
fn hex(text: &str) -> Result<Image, String> {
    let mut segments: Vec<(u32, Vec<u8>)> = Vec::new();
    for (a, data) in ihex::parse(text).map_err(|e| format!("Intel HEX {e}"))? {
        match segments.last_mut() {
            Some((s, v)) if u64::from(*s) + v.len() as u64 == u64::from(a) => {
                v.extend_from_slice(&data)
            }
            _ => segments.push((a, data)),
        }
    }
    if segments.is_empty() {
        return Err("Intel HEX file has no data".into());
    }
    Ok(Image {
        segments,
        riscv: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intel_hex_with_linear_address() {
        let text = ":020000040800F2\n:04000000005000208C\n:0400040009010008E6\n:00000001FF\n";
        let img = Image::parse(text.as_bytes(), 0).unwrap();
        assert_eq!(
            img.segments,
            vec![(0x0800_0000, vec![0, 0x50, 0, 0x20, 9, 1, 0, 8])]
        );
        let mut flash = [0u8; 8];
        assert_eq!(img.load_into(0x0800_0000, &mut flash), 8);
        assert_eq!(img.outside(&[(0x0800_0000, 0x1_0000)]), None);
        assert_eq!(img.outside(&[(0x2000_0000, 0x1_0000)]), Some(0x0800_0000));
    }

    #[test]
    fn raw_binary_goes_to_base() {
        let img = Image::parse(&[1, 2, 3], 0x0800_0000).unwrap();
        assert_eq!(img.segments, vec![(0x0800_0000, vec![1, 2, 3])]);
        assert!(Image::parse(b":0000000AF6\n", 0).is_err());
    }

    #[test]
    fn malformed_intel_hex_is_an_error() {
        for bad in [
            ":0é0000000",
            ":00000004FC",
            ":00000002FE",
            ":0200000001FD",
            ":00000001FE",
            ":00000001F",
        ] {
            assert!(Image::parse(bad.as_bytes(), 0).is_err(), "{bad}");
        }
    }
}
