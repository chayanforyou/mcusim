//! Reads a serial line's waveform.

/// The bytes in `edges`, the times an idle-high line changes level: 8N1, `bit` seconds a bit.
pub fn uart(edges: &[f64], bit: f64) -> String {
    let high = |t: f64| edges.iter().filter(|&&e| e < t).count() % 2 == 0;
    let mut out = String::new();
    let mut free = 0.0;
    for &start in edges {
        if start < free || high(start + bit / 2.0) {
            continue;
        }
        let byte = (0..8).fold(0u8, |b, k| {
            b | u8::from(high(start + (1.5 + f64::from(k)) * bit)) << k
        });
        out.push(char::from(byte));
        free = start + 9.5 * bit;
    }
    out
}
