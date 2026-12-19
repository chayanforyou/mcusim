//! MD5 (RFC 1321) on the ROM's `struct MD5Context` in target memory:
//! `uint32_t buf[4]; uint32_t bits[2]; uint8_t in[64];` (88 bytes), for
//! the ROM's MD5Init / MD5Update / MD5Final.

use xtensa::rt;
use xtensa::Bus;

const S: [u32; 64] = {
    let r = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    let mut s = [0; 64];
    let mut k = 0;
    while k < 64 {
        s[k] = r[k / 16 * 4 + k % 4];
        k += 1;
    }
    s
};

/// floor(|sin(k + 1)| · 2^32).
fn sine(k: usize) -> u32 {
    ((k as f64 + 1.0).sin().abs() * 4_294_967_296.0) as u32
}

fn transform(h: &mut [u32; 4], block: &[u8]) {
    let m: Vec<u32> = block
        .chunks(4)
        .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    let [mut a, mut b, mut c, mut d] = *h;
    for (k, &shift) in S.iter().enumerate() {
        let (f, g) = match k / 16 {
            0 => (b & c | !b & d, k),
            1 => (d & b | !d & c, (5 * k + 1) % 16),
            2 => (b ^ c ^ d, (3 * k + 5) % 16),
            _ => (c ^ (b | !d), 7 * k % 16),
        };
        let t = a.wrapping_add(f).wrapping_add(sine(k)).wrapping_add(m[g]);
        (a, d, c) = (d, c, b);
        b = b.wrapping_add(t.rotate_left(shift));
    }
    for (x, y) in h.iter_mut().zip([a, b, c, d]) {
        *x = x.wrapping_add(y);
    }
}

struct Ctx {
    h: [u32; 4],
    /// Message length in bytes so far.
    len: u64,
    buf: [u8; 64],
}

fn word(bus: &mut dyn Bus, at: u32) -> Result<u32, String> {
    bus.read(at, 4)
        .ok_or_else(|| format!("MD5 context at 0x{at:08x} is not RAM"))
}

fn load(bus: &mut dyn Bus, at: u32) -> Result<Ctx, String> {
    let mut c = Ctx {
        h: [0; 4],
        len: 0,
        buf: [0; 64],
    };
    for (k, h) in c.h.iter_mut().enumerate() {
        *h = word(bus, at + 4 * k as u32)?;
    }
    let bits = u64::from(word(bus, at + 16)?) | u64::from(word(bus, at + 20)?) << 32;
    c.len = bits / 8;
    for (k, b) in c.buf.iter_mut().enumerate() {
        *b = rt::byte(bus, at + 24 + k as u32)?;
    }
    Ok(c)
}

fn store(bus: &mut dyn Bus, at: u32, c: &Ctx) -> Result<(), String> {
    for (k, &h) in c.h.iter().enumerate() {
        bus.write(at + 4 * k as u32, 4, h);
    }
    let bits = c.len * 8;
    bus.write(at + 16, 4, bits as u32);
    bus.write(at + 20, 4, (bits >> 32) as u32);
    for (k, &b) in c.buf.iter().enumerate() {
        rt::set_byte(bus, at + 24 + k as u32, b)?;
    }
    Ok(())
}

fn update(c: &mut Ctx, data: &[u8]) {
    for &b in data {
        c.buf[(c.len % 64) as usize] = b;
        c.len += 1;
        if c.len % 64 == 0 {
            let block = c.buf;
            transform(&mut c.h, &block);
        }
    }
}

/// MD5Init(ctx).
pub fn init(bus: &mut dyn Bus, ctx: u32) -> Result<(), String> {
    let c = Ctx {
        h: [0x6745_2301, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476],
        len: 0,
        buf: [0; 64],
    };
    store(bus, ctx, &c)
}

/// MD5Update(ctx, data, len).
pub fn add(bus: &mut dyn Bus, ctx: u32, data: u32, len: u32) -> Result<(), String> {
    let mut c = load(bus, ctx)?;
    let bytes = (0..len)
        .map(|k| rt::byte(bus, data + k))
        .collect::<Result<Vec<u8>, String>>()?;
    update(&mut c, &bytes);
    store(bus, ctx, &c)
}

/// MD5Final(digest, ctx).
pub fn finish(bus: &mut dyn Bus, digest: u32, ctx: u32) -> Result<(), String> {
    let mut c = load(bus, ctx)?;
    let bits = c.len * 8;
    update(&mut c, &[0x80]);
    while c.len % 64 != 56 {
        update(&mut c, &[0]);
    }
    update(&mut c, &bits.to_le_bytes());
    for (k, b) in c.h.iter().flat_map(|w| w.to_le_bytes()).enumerate() {
        rt::set_byte(bus, digest + k as u32, b)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_digests() {
        let digest = |msg: &[u8]| {
            let mut c = Ctx {
                h: [0x6745_2301, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476],
                len: 0,
                buf: [0; 64],
            };
            update(&mut c, msg);
            let bits = c.len * 8;
            update(&mut c, &[0x80]);
            while c.len % 64 != 56 {
                update(&mut c, &[0]);
            }
            update(&mut c, &bits.to_le_bytes());
            c.h.iter()
                .flat_map(|w| w.to_le_bytes())
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        };
        assert_eq!(digest(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(digest(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(digest(&[b'a'; 1000]), "cabe45dcc9ae5b66ba86600cca6b8ba8");
    }
}
