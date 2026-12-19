//! Program images: an ELF file, an esptool image (magic 0xE9), or an
//! Arduino `.bin` (the eboot loader at 0 and the sketch image at 0x1000).
//! RAM segments are loaded at their addresses; code that runs from flash
//! (`.irom0.text`, addresses from 0x40200000) stays in the flash contents.

/// Where flash is mapped for execution (the first megabyte).
pub const FLASH_MAP: u32 = 0x4020_0000;

/// A program to run.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Image {
    /// Segments copied to RAM at boot: (address, bytes).
    pub ram: Vec<(u32, Vec<u8>)>,
    /// Flash contents from offset 0.
    pub flash: Vec<u8>,
    /// Entry point.
    pub entry: u32,
}

fn u32_at(d: &[u8], o: usize) -> Result<u32, String> {
    d.get(o..o + 4)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .ok_or_else(|| "file is truncated".to_string())
}

fn u16_at(d: &[u8], o: usize) -> Result<u16, String> {
    d.get(o..o + 2)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .ok_or_else(|| "file is truncated".to_string())
}

impl Image {
    /// Read an ELF file or an esptool / Arduino `.bin`.
    pub fn parse(data: &[u8]) -> Result<Self, String> {
        if data.starts_with(b"\x7fELF") {
            return Self::elf(data);
        }
        if data.first() == Some(&0xe9) {
            // Arduino layout: eboot at 0, the sketch at 0x1000.
            let at = if data.get(0x1000) == Some(&0xe9) {
                0x1000
            } else {
                0
            };
            let mut img = Self::esptool(data, at)?;
            img.flash = data.to_vec();
            return Ok(img);
        }
        Err("not an ELF file or an ESP8266 image (.bin starting with 0xE9)".into())
    }

    fn elf(d: &[u8]) -> Result<Self, String> {
        if d.get(4) != Some(&1) || d.get(5) != Some(&1) || u16_at(d, 0x12)? != 94 {
            return Err("not a 32-bit little-endian Xtensa ELF file".into());
        }
        let entry = u32_at(d, 0x18)?;
        let phoff = u32_at(d, 0x1c)? as usize;
        let phentsize = usize::from(u16_at(d, 0x2a)?);
        let mut img = Self {
            entry,
            ..Self::default()
        };
        for k in 0..usize::from(u16_at(d, 0x2c)?) {
            let p = phoff + k * phentsize;
            if u32_at(d, p)? != 1 {
                continue;
            }
            let off = u32_at(d, p + 4)? as usize;
            let paddr = u32_at(d, p + 12)?;
            let filesz = u32_at(d, p + 16)? as usize;
            let bytes = d
                .get(off..off + filesz)
                .ok_or("ELF segment outside the file")?;
            img.add(paddr, bytes);
        }
        Ok(img)
    }

    /// An esptool image at file offset `at`: 8-byte header (magic, segment
    /// count, flash mode, size/frequency, entry), then (address, size, data)
    /// segments.
    fn esptool(d: &[u8], at: usize) -> Result<Self, String> {
        let n = usize::from(*d.get(at + 1).ok_or("file is truncated")?);
        let mut img = Self {
            entry: u32_at(d, at + 4)?,
            ..Self::default()
        };
        let mut o = at + 8;
        for _ in 0..n {
            let addr = u32_at(d, o)?;
            let size = u32_at(d, o + 4)? as usize;
            let bytes = d
                .get(o + 8..o + 8 + size)
                .ok_or("image segment outside the file")?;
            // Flash-mapped segments run in place.
            if !(FLASH_MAP..FLASH_MAP + 0x10_0000).contains(&addr) {
                img.ram.push((addr, bytes.to_vec()));
            }
            o += 8 + size;
        }
        Ok(img)
    }

    fn add(&mut self, addr: u32, bytes: &[u8]) {
        if (FLASH_MAP..FLASH_MAP + 0x10_0000).contains(&addr) {
            let o = (addr - FLASH_MAP) as usize;
            if self.flash.len() < o + bytes.len() {
                self.flash.resize(o + bytes.len(), 0xff);
            }
            self.flash[o..o + bytes.len()].copy_from_slice(bytes);
        } else if !bytes.is_empty() {
            self.ram.push((addr, bytes.to_vec()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_an_arduino_bin() {
        // eboot image at 0 (one segment), sketch at 0x1000 with an IROM and
        // an IRAM segment.
        let mut d = vec![0xe9, 1, 0, 0, 0x00, 0x00, 0x10, 0x40];
        d.extend([0x00, 0x00, 0x10, 0x40, 4, 0, 0, 0, 1, 2, 3, 4]);
        d.resize(0x1000, 0xaa);
        d.extend([0xe9, 2, 0, 0, 0x04, 0x00, 0x10, 0x40]);
        d.extend([0x10, 0x10, 0x20, 0x40, 2, 0, 0, 0, 0xab, 0xcd]);
        d.extend([0x00, 0x00, 0x10, 0x40, 2, 0, 0, 0, 0x11, 0x22]);
        let img = Image::parse(&d).unwrap();
        assert_eq!(img.entry, 0x4010_0004);
        assert_eq!(img.ram, vec![(0x4010_0000, vec![0x11, 0x22])]);
        // The IROM bytes sit at their flash offset (0x1010).
        assert_eq!(&img.flash[0x1010..0x1012], &[0xab, 0xcd]);
    }
}
