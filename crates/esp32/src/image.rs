//! Program images: an ELF file, an ESP32 app image (esptool `elf2image`:
//! magic 0xE9, a 24-byte header, then (address, size, data) segments), or
//! a merged `.bin` (bootloader at 0x1000, the app at 0x10000).
//!
//! The second-stage bootloader is not run: its work is done here. RAM
//! segments are copied to RAM; segments in the flash-cache windows (DROM
//! 0x3F400000, IROM 0x400D0000) stay in flash and the cache MMU maps their
//! 64 KB pages, as the bootloader would set it.

/// Data (DROM) and instruction (IROM) flash-cache windows.
pub const DROM: std::ops::Range<u32> = 0x3f40_0000..0x3f80_0000;
/// See [`DROM`].
pub const IROM: std::ops::Range<u32> = 0x400d_0000..0x4040_0000;
/// Where the app image sits in flash.
pub const APP_OFFSET: usize = 0x1_0000;

/// A program to run.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Image {
    /// Segments copied to RAM at boot: (address, bytes).
    pub ram: Vec<(u32, Vec<u8>)>,
    /// Flash contents from offset 0.
    pub flash: Vec<u8>,
    /// Cache MMU: (virtual 64 KB page address, flash offset of that page).
    pub pages: Vec<(u32, u32)>,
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

fn mapped(addr: u32) -> bool {
    DROM.contains(&addr) || IROM.contains(&addr)
}

impl Image {
    /// Read an ELF file, an app image or a merged `.bin`.
    pub fn parse(data: &[u8]) -> Result<Self, String> {
        if data.starts_with(b"\x7fELF") {
            return Self::elf(data);
        }
        if data.first() == Some(&0xe9) {
            return Self::app(data.to_vec(), 0);
        }
        if data.get(0x1000) == Some(&0xe9) && data.get(APP_OFFSET) == Some(&0xe9) {
            return Self::app(data.to_vec(), APP_OFFSET);
        }
        Err("not an ELF file or an ESP32 image (.bin starting with 0xE9)".into())
    }

    /// The app image at `at` in `data`; a bare app goes to flash offset
    /// 0x10000.
    fn app(data: Vec<u8>, at: usize) -> Result<Self, String> {
        let (flash, at) = if at == 0 {
            let mut f = vec![0xff; APP_OFFSET];
            f.extend(&data);
            (f, APP_OFFSET)
        } else {
            (data, at)
        };
        let d = &flash;
        if u16_at(d, at + 12)? != 0 {
            return Err("this image is for another chip (not an ESP32)".into());
        }
        let n = usize::from(d[at + 1]);
        let mut img = Self {
            entry: u32_at(d, at + 4)?,
            ..Self::default()
        };
        let mut o = at + 24;
        for _ in 0..n {
            let addr = u32_at(d, o)?;
            let size = u32_at(d, o + 4)? as usize;
            let bytes = d
                .get(o + 8..o + 8 + size)
                .ok_or("image segment outside the file")?;
            if mapped(addr) {
                img.map(addr, (o + 8) as u32, size as u32);
            } else if addr != 0 && !bytes.is_empty() {
                // (Address 0: esptool's padding.)
                img.ram.push((addr, bytes.to_vec()));
            }
            o += 8 + size;
        }
        img.flash = flash;
        Ok(img)
    }

    fn elf(d: &[u8]) -> Result<Self, String> {
        if d.get(4) != Some(&1) || d.get(5) != Some(&1) || u16_at(d, 0x12)? != 94 {
            return Err("not a 32-bit little-endian Xtensa ELF file".into());
        }
        let phoff = u32_at(d, 0x1c)? as usize;
        let phentsize = usize::from(u16_at(d, 0x2a)?);
        let mut img = Self {
            entry: u32_at(d, 0x18)?,
            flash: vec![0xff; APP_OFFSET],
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
            if mapped(paddr) {
                // Next free 64 KB page, keeping the offset within it.
                let page = img.flash.len().div_ceil(0x1_0000) * 0x1_0000;
                let at = page + (paddr & 0xffff) as usize;
                img.flash.resize(at, 0xff);
                img.flash.extend(bytes);
                img.map(paddr, at as u32, filesz as u32);
            } else if !bytes.is_empty() {
                img.ram.push((paddr, bytes.to_vec()));
            }
        }
        Ok(img)
    }

    /// Map `size` bytes at virtual `addr` to flash offset `at`.
    fn map(&mut self, addr: u32, at: u32, size: u32) {
        let mut page = addr & !0xffff;
        while page < addr + size.max(1) {
            // `at` less how far `addr` lies into the page (later pages: more).
            let flash = at.wrapping_add(page.wrapping_sub(addr));
            self.pages.retain(|p| p.0 != page);
            self.pages.push((page, flash));
            page += 0x1_0000;
        }
    }

    /// The flash offset virtual `addr` maps to.
    pub fn translate(pages: &[(u32, u32)], addr: u32) -> Option<u32> {
        let page = addr & !0xffff;
        pages
            .iter()
            .find(|p| p.0 == page)
            .map(|p| p.1.wrapping_add(addr - page))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_merged_bin_and_maps_flash_pages() {
        let mut d = vec![0xff; APP_OFFSET];
        d[0x1000] = 0xe9;
        let mut app = vec![0xe9, 2, 2, 0x20, 0x04, 0x00, 0x08, 0x40];
        app.extend([0xee, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        // DROM segment at 0x3F400020 (its data at file 0x10020), then IRAM.
        app.extend([0x20, 0x00, 0x40, 0x3f, 2, 0, 0, 0, 0xab, 0xcd]);
        app.extend([0x00, 0x00, 0x08, 0x40, 2, 0, 0, 0, 0x11, 0x22]);
        d.extend(app);
        let img = Image::parse(&d).unwrap();
        assert_eq!(img.entry, 0x4008_0004);
        assert_eq!(img.ram, vec![(0x4008_0000, vec![0x11, 0x22])]);
        let o = Image::translate(&img.pages, 0x3f40_0020).unwrap() as usize;
        assert_eq!(&img.flash[o..o + 2], &[0xab, 0xcd]);
    }
}
