//! Program images: an ELF file, an ESP32 app image (esptool `elf2image`:
//! magic 0xE9, a 24-byte header, then (address, size, data) segments), or
//! a merged `.bin` (bootloader at 0x1000, the app at 0x10000).
//!
//! An ELF file is first laid out as the app image esptool would make of it,
//! and an app image goes to flash offset 0x10000 behind a partition table
//! (`partition_table`), since ESP-IDF looks up both at start-up.
//!
//! The second-stage bootloader is not run: its work is done here. RAM
//! segments are copied to RAM; segments in the flash-cache windows (DROM
//! 0x3F400000, IROM 0x400D0000) stay in flash and the cache MMU maps their
//! 64 KB pages, as the bootloader would set it.

use crate::md5;

/// Data (DROM) and instruction (IROM) flash-cache windows.
pub const DROM: std::ops::Range<u32> = 0x3f40_0000..0x3f80_0000;
/// See [`DROM`].
pub const IROM: std::ops::Range<u32> = 0x400d_0000..0x4040_0000;
/// Where the app image sits in flash.
pub const APP_OFFSET: usize = 0x1_0000;

/// Where the partition table sits in flash.
const TABLE_OFFSET: usize = 0x8000;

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

/// The partition table a bare app of `size` bytes gets: Arduino-ESP32's
/// default layout for 4 MB of flash (two app slots), or its "huge app" one
/// (a single 3 MB slot) for an app too big for that. Entries are 32 bytes
/// (magic AA 50, type, subtype, offset, size, name), closed by their MD5.
fn partition_table(size: usize) -> Vec<u8> {
    const SLOT: u32 = 0x14_0000;
    let mut parts = vec![
        (1, 0x02, 0x9000, 0x5000, "nvs"),
        (1, 0x00, 0xe000, 0x2000, "otadata"),
    ];
    if size as u64 <= u64::from(SLOT) {
        parts.extend([
            (0, 0x10, 0x1_0000, SLOT, "app0"),
            (0, 0x11, 0x15_0000, SLOT, "app1"),
            (1, 0x82, 0x29_0000, 0x16_0000, "spiffs"),
        ]);
    } else {
        parts.extend([
            (0, 0x10, 0x1_0000, 0x30_0000, "app0"),
            (1, 0x82, 0x31_0000, 0xe_0000, "spiffs"),
        ]);
    }
    parts.push((1, 0x03, 0x3f_0000, 0x1_0000, "coredump"));
    let mut table = Vec::new();
    for (kind, sub, offset, size, name) in parts {
        let end = table.len() + 32;
        table.extend([0xaa, 0x50, kind, sub]);
        table.extend(u32::to_le_bytes(offset));
        table.extend(u32::to_le_bytes(size));
        table.extend(name.as_bytes());
        table.resize(end, 0);
    }
    let sum = md5::digest(&table);
    table.extend([0xeb, 0xeb]);
    table.extend([0xff; 14]);
    table.extend(sum);
    table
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
            let table = partition_table(data.len());
            let mut f = vec![0xff; APP_OFFSET];
            f[TABLE_OFFSET..TABLE_OFFSET + table.len()].copy_from_slice(&table);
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

    /// Lay an ELF file out as an app image: the flash segments first, each
    /// at a file offset that agrees with its address within a 64 KB page
    /// (padding segments at address 0 fill the gaps), then the RAM segments.
    fn elf(d: &[u8]) -> Result<Self, String> {
        if d.get(4) != Some(&1) || d.get(5) != Some(&1) || u16_at(d, 0x12)? != 94 {
            return Err("not a 32-bit little-endian Xtensa ELF file".into());
        }
        let phoff = u32_at(d, 0x1c)? as usize;
        let phentsize = usize::from(u16_at(d, 0x2a)?);
        let mut segments = Vec::new();
        for k in 0..usize::from(u16_at(d, 0x2c)?) {
            let p = phoff + k * phentsize;
            let (off, size) = (u32_at(d, p + 4)? as usize, u32_at(d, p + 16)? as usize);
            if u32_at(d, p)? != 1 || size == 0 {
                continue;
            }
            let bytes = d
                .get(off..off + size)
                .ok_or("ELF segment outside the file")?;
            segments.push((u32_at(d, p + 12)?, bytes));
        }
        segments.sort_by_key(|s| (!mapped(s.0), s.0));

        // Magic, segment count (below), DIO, 4 MB at 40 MHz, entry; WP
        // pin unused, ESP32, no hash.
        let mut img = vec![0xe9, 0, 2, 0x20];
        img.extend(u32_at(d, 0x18)?.to_le_bytes());
        img.push(0xee);
        img.resize(24, 0);
        let mut count = 0_u8;
        let mut put = |img: &mut Vec<u8>, addr: u32, bytes: &[u8]| {
            let size = bytes.len().next_multiple_of(4);
            img.extend(addr.to_le_bytes());
            img.extend((size as u32).to_le_bytes());
            img.extend(bytes);
            img.resize(img.len() + size - bytes.len(), 0);
            count += 1;
        };
        for (addr, bytes) in segments {
            if mapped(addr) {
                // Bytes from the end of this segment's header to its place.
                let gap = (addr as usize).wrapping_sub(img.len() + 8) & 0xffff;
                if gap != 0 {
                    let pad = if gap < 8 { gap + 0x1_0000 } else { gap } - 8;
                    put(&mut img, 0, &vec![0; pad]);
                }
            }
            put(&mut img, addr, bytes);
        }
        img[1] = count;
        Self::app(img, 0)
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

    #[test]
    fn a_bare_app_gets_a_partition_table() {
        let mut d = vec![0xe9, 0];
        d.resize(24, 0);
        let img = Image::parse(&d).unwrap();
        assert_eq!(img.flash[APP_OFFSET], 0xe9);
        let table = partition_table(d.len());
        assert_eq!(&img.flash[TABLE_OFFSET..TABLE_OFFSET + table.len()], table);
        // The MD5 arduino-cli's gen_esp32part.py gave for the same table.
        assert_eq!(
            table[table.len() - 16..],
            [
                0x97, 0x2d, 0xae, 0x2f, 0xf8, 0x72, 0xa0, 0x14, 0x2d, 0x60, 0xba, 0xd1, 0x24, 0xc0,
                0x66, 0x6b
            ]
        );
        // One 3 MB slot for an app that does not fit in 1.25 MB.
        assert_eq!(
            partition_table(0x20_0000)[2 * 32 + 8..][..4],
            [0, 0, 0x30, 0]
        );
    }

    #[test]
    fn an_elf_becomes_an_app_image_with_its_flash_data_aligned() {
        let (drom, irom, iram) = (0x3f40_0020_u32, 0x400d_0014_u32, 0x4008_0000_u32);
        let segments = [(iram, &b"ram"[..]), (drom, b"data"), (irom, b"code")];
        let mut d = vec![0; 52];
        d[..6].copy_from_slice(b"\x7fELF\x01\x01");
        d[0x12] = 94;
        d[0x18..0x1c].copy_from_slice(&iram.to_le_bytes());
        (d[0x1c], d[0x2a], d[0x2c]) = (52, 32, 3);
        for (k, (addr, bytes)) in segments.iter().enumerate() {
            let at = 52 + 3 * 32 + 4 * k as u32;
            for w in [1, at, *addr, *addr, bytes.len() as u32, 4, 0, 0] {
                d.extend(w.to_le_bytes());
            }
        }
        d.extend(b"ram\0datacode");
        let img = Image::parse(&d).unwrap();
        assert_eq!(img.entry, iram);
        assert_eq!(img.ram, vec![(iram, b"ram\0".to_vec())]);
        for (addr, bytes) in &segments[1..] {
            let o = Image::translate(&img.pages, *addr).unwrap() as usize;
            assert_eq!(&&img.flash[o..o + 4], bytes);
            assert_eq!(o as u32 & 0xffff, addr & 0xffff);
        }
    }
}
