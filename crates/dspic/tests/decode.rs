//! The decoder against Microchip's disassembler (`xc16-objdump`): every word
//! of the reference firmware images (when present on this machine) and
//! seeded random words. Skipped when XC16 is not installed.
//!
//! Known, accepted differences on random words (none occur in the images):
//! DSP instructions (not executed), don't-care encodings objdump accepts
//! leniently, negative branch targets.

use dspic::decode::{decode, Form};
use std::{collections::BTreeMap, fs, path::Path, process::Command};

const XC16: &str = "/Applications/microchip/xc16/v2.10/bin/";
const IMAGES: [&str; 2] = [
    "/Users/chayan/Desktop/ips-firmware-reconstruct/source/Pilot.hex",
    "/Users/chayan/Desktop/ips-firmware-reconstruct/reconstructed/build/ips.hex",
];
const LENIENT: &[&str] = &[
    "mac", "msc", "mpy", "mpy.n", "ed", "edac", "clr", "movsac", "lac", "sac", "sac.r", "sftac",
    "add", "sub", "neg", "fbcl", "divf", "bclr.b", "bset.b", "btg.b", "btg", "mov.d", "call",
    "rcall", "bra", "do", "repeat", "goto", "nopr", "mul.su", "mul.uu", "mul.us", "mul.ss",
    "btg.w", "ctxtswp",
];

fn norm(t: &str) -> String {
    let mut s = String::new();
    let mut skip = false;
    for ch in t.chars() {
        match ch {
            '<' => skip = true,
            '>' => skip = false,
            _ if !skip => s.push(ch),
            _ => {}
        }
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Disassemble words placed at PC 0, 2, 4, ...
fn objdump(words: &[u32]) -> BTreeMap<u32, String> {
    let dir = std::env::temp_dir().join(format!("dspic-decode-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let (src, obj) = (dir.join("a.s"), dir.join("a.o"));
    let mut text = String::from("    .section img, code\n");
    for w in words {
        text += &format!("    .pword 0x{w:06X}\n");
    }
    fs::write(&src, text).unwrap();
    let ok = Command::new(format!("{XC16}xc16-as"))
        .args([
            "-p30F2010",
            src.to_str().unwrap(),
            "-o",
            obj.to_str().unwrap(),
        ])
        .status()
        .unwrap();
    assert!(ok.success());
    let out = Command::new(format!("{XC16}xc16-objdump"))
        .arg("-d")
        .arg(&obj)
        .output()
        .unwrap();
    let mut res = BTreeMap::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        // "   1a4:\t00 00 00 \tnop"
        let Some((addr, rest)) = line.split_once(":\t") else {
            continue;
        };
        let Ok(pc) = u32::from_str_radix(addr.trim(), 16) else {
            continue;
        };
        let Some((_, ins)) = rest.split_once('\t') else {
            continue;
        };
        if rest.len() >= 9 {
            res.insert(pc, norm(ins));
        }
    }
    fs::remove_dir_all(&dir).ok();
    res
}

#[test]
fn decoder_matches_xc16_objdump() {
    if !Path::new(&format!("{XC16}xc16-objdump")).exists() {
        eprintln!("xc16-objdump not installed: skipped");
        return;
    }
    let mut words = Vec::new();
    for img in IMAGES.iter().filter(|p| Path::new(p).exists()) {
        let w = dspic::hex::parse(&fs::read_to_string(img).unwrap()).unwrap();
        words.extend(
            (0..0x2000)
                .step_by(2)
                .map(|pc| *w.get(&pc).unwrap_or(&0xFF_FFFF)),
        );
    }
    let n_img = words.len();
    let mut seed = 1u64;
    for _ in 0..20_000 {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        words.push((seed >> 40) as u32 & 0xFF_FFFF);
    }
    // Each word is followed by 0 (the second word of two-word instructions).
    let seq: Vec<u32> = words.iter().flat_map(|&w| [w, 0]).collect();
    let od = objdump(&seq);
    let (mut img_bad, mut rnd_bad, mut checked) = (Vec::new(), 0, 0);
    for (k, &w) in words.iter().enumerate() {
        let pc = 4 * k as u32;
        let Some(t) = od.get(&pc) else { continue };
        checked += 1;
        let mine = decode(w, 0).ok().map(|mut i| {
            if matches!(i.form, Form::BraU | Form::BraCond | Form::Rel) {
                i.target = (pc as i64 + 2 + 2 * i.literal as i64) as u32 & 0x7F_FFFE;
            }
            norm(&i.text(pc))
        });
        let ok = if t.starts_with(".pword") {
            mine.is_none()
                || k >= n_img
                    && mine
                        .as_deref()
                        .is_some_and(|m| m.starts_with("fbcl") || m.starts_with("mov.d"))
        } else {
            mine.as_deref() == Some(t.as_str()) || t.contains("0xffffffff")
        };
        if !ok {
            if k < n_img {
                img_bad.push((w, t.clone(), mine));
            } else if !LENIENT.contains(&t.split_whitespace().next().unwrap_or("")) {
                rnd_bad += 1;
                if rnd_bad < 10 {
                    eprintln!("random {w:06X}: objdump {t:?}, ours {mine:?}");
                }
            }
        }
    }
    eprintln!("{checked} words checked ({n_img} from images)");
    assert!(img_bad.is_empty(), "image words differ: {img_bad:?}");
    assert_eq!(rnd_bad, 0);
}
