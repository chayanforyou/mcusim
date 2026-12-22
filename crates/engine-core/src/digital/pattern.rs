//! Pattern generator: plays a list of 8-bit words on D0–D7, one per step at
//! `RATE` steps per second, with a step clock on CLK, high for the first half
//! of each step (the word changes with its rising edge, so a chip clocked on
//! the falling edge reads a settled word). Plays once and holds the last
//! word, or loops (`LOOP` = 1).
//!
//! The words come as text (the element's `firmware` field): hex bytes
//! (`3c`, `0x3C`) or binary (`b00111100`), separated by spaces, commas or
//! new lines; `#` starts a comment.

use super::{ChipDef, Io, Logic, PinKind, Timing};
use crate::devices::params::{param, read, ModelParams, Param};

const PARAMS: [Param; 4] = [
    param(&["RATE"], 1e3),
    param(&["LOOP"], 1.0),
    param(&["VCC"], 5.0),
    param(&["ROUT"], 50.0),
];

/// Most words in a pattern.
pub const MAX_WORDS: usize = 4096;

/// Words from pattern text, or what is wrong with it.
pub fn parse(text: &str) -> Result<Vec<u8>, String> {
    let mut words = Vec::new();
    for line in text.lines() {
        let line = line.split('#').next().unwrap_or("");
        for token in line.split(|c: char| c.is_whitespace() || c == ',') {
            if token.is_empty() {
                continue;
            }
            let lower = token.to_ascii_lowercase();
            // One or two hex digits are a hex byte ("0B", "B1"); binary needs its
            // prefix and more digits ("b101", "0b1").
            let short_hex = lower.len() <= 2 && lower.chars().all(|c| c.is_ascii_hexdigit());
            let binary = lower.strip_prefix("0b").or_else(|| lower.strip_prefix('b'));
            let value = match binary {
                Some(bits) if !short_hex => u8::from_str_radix(bits, 2),
                _ => u8::from_str_radix(lower.strip_prefix("0x").unwrap_or(&lower), 16),
            };
            words.push(value.map_err(|_| {
                format!("'{token}' is not a byte (hex like 3C, or binary like b00111100)")
            })?);
        }
    }
    if words.is_empty() {
        return Err("the pattern has no words".into());
    }
    if words.len() > MAX_WORDS {
        return Err(format!("the pattern has more than {MAX_WORDS} words"));
    }
    Ok(words)
}

/// Build the pattern generator from its parameters and pattern text.
pub fn build(given: &ModelParams, text: Option<&str>) -> Result<ChipDef, String> {
    let [rate, looping, vcc, rout] = read("pattern", &PARAMS, given)?;
    if !(rate > 0.0 && vcc > 0.0 && rout > 0.0) {
        return Err("pattern: need RATE, VCC and ROUT > 0".into());
    }
    let words = parse(text.unwrap_or("")).map_err(|e| format!("pattern: {e}"))?;
    let mut pins: Vec<(String, PinKind)> =
        (0..8).map(|k| (format!("D{k}"), PinKind::Out)).collect();
    pins.push(("CLK".into(), PinKind::Out));
    Ok(ChipDef {
        pins,
        logic: Box::new(Pattern {
            words,
            step: 1.0 / rate,
            looping: looping >= 0.5,
            half: 0,
        }),
        timing: Timing {
            vcc,
            vil: 0.3 * vcc,
            vih: 0.7 * vcc,
            delay: 0.0,
            transition: 6e-9,
            rout,
            rin: 1e9,
            rpull: 35e3,
            ron: 100.0,
        },
    })
}

#[derive(Debug)]
struct Pattern {
    words: Vec<u8>,
    step: f64,
    looping: bool,
    /// Half-steps already taken.
    half: u64,
}

impl Logic for Pattern {
    fn eval(&mut self, io: &mut Io<'_>) {
        let half = self.step / 2.0;
        let slack = 1e-9 * self.step;
        #[allow(clippy::cast_precision_loss)]
        while (self.half as f64) * half <= io.time + slack {
            self.half += 1;
        }
        // Now in half-step `half − 1`: step k, first half when even.
        let h = self.half - 1;
        let k = usize::try_from(h / 2).unwrap_or(usize::MAX);
        let n = self.words.len();
        let ended = !self.looping && k >= n;
        let word = self.words[if self.looping { k % n } else { k.min(n - 1) }];
        for (b, out) in io.outputs.iter_mut().take(8).enumerate() {
            *out = Some(word >> b & 1 == 1);
        }
        io.outputs[8] = Some(!ended && h % 2 == 0);
        #[allow(clippy::cast_precision_loss)]
        {
            io.wake = if ended {
                None
            } else {
                Some(self.half as f64 * half)
            };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hex_binary_and_comments() {
        assert_eq!(parse("01 0x02, b100 # three\nFF").unwrap(), [1, 2, 4, 255]);
        assert!(parse("12 zz").unwrap_err().contains("'zz'"));
        assert!(parse("  # nothing").is_err());
        assert!(parse("100").is_err());
        assert_eq!(
            parse("0B B1 b101 0b1 bA").unwrap(),
            [0x0B, 0xB1, 5, 1, 0xBA]
        );
    }
}
