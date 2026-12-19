//! Differential test against the original Python model (ips-firmware-
//! reconstruct/simulation/dspic): the firmware runs 4 simulated seconds with
//! the inverter switch closed (the inverter starts at about 3 s), and every
//! pin change, interrupt, EEPROM write, PWM state, the final RAM / SFR /
//! EEPROM contents and the PWM edges of the last 100 000 cycles must be
//! identical. Local only and slow (the Python model takes ~25 s):
//!
//!     cargo test -p dspic --release --test python_model -- --ignored

use std::{path::Path, process::Command};

const ROOT: &str = "/Users/chayan/Desktop/ips-firmware-reconstruct";
const CYCLES: &str = "98304000";
const CODES: [(&str, &str); 6] = [
    ("0", "505"),
    ("1", "505"),
    ("2", "508"),
    ("3", "142"),
    ("4", "700"),
    ("5", "898"),
];

#[test]
#[ignore = "local only: needs the ips project's Python model; slow"]
fn identical_to_the_python_model() {
    let hex = format!("{ROOT}/source/Pilot.hex");
    if !Path::new(&hex).exists() || !Path::new(&format!("{ROOT}/simulation/dspic/sim.py")).exists()
    {
        eprintln!("Python model not present: skipped");
        return;
    }
    let tools = concat!(env!("CARGO_MANIFEST_DIR"), "/tools/pydump.py");
    let mut py = Command::new("python3");
    py.env("PYTHONDONTWRITEBYTECODE", "1")
        .current_dir(std::env::temp_dir())
        .args([tools, &hex, CYCLES]);
    for (k, v) in CODES {
        if k == "5" {
            py.arg(format!("{k}={v}"));
        }
    }
    let py = py.output().unwrap();
    assert!(
        py.status.success(),
        "{}",
        String::from_utf8_lossy(&py.stderr)
    );

    let mut rs = Command::new(env!("CARGO"));
    rs.args([
        "run",
        "-q",
        "--release",
        "-p",
        "dspic",
        "--example",
        "dspicrun",
        "--",
        &hex,
        "--cycles",
        CYCLES,
        "--dump",
    ])
    .args(["--in", "RD0=1"]);
    for (k, v) in CODES {
        rs.args(["--an", &format!("{k}={v}")]);
    }
    let rs = rs.output().unwrap();
    assert!(
        rs.status.success(),
        "{}",
        String::from_utf8_lossy(&rs.stderr)
    );

    let (a, b) = (
        String::from_utf8(py.stdout).unwrap(),
        String::from_utf8(rs.stdout).unwrap(),
    );
    let (a, b): (Vec<&str>, Vec<&str>) = (a.lines().collect(), b.lines().collect());
    if let Some(k) = a.iter().zip(&b).position(|(x, y)| x != y) {
        panic!(
            "line {k} differs:\n python: {:.200}\n rust:   {:.200}",
            a[k], b[k]
        );
    }
    assert_eq!(a.len(), b.len());
    assert!(
        a.iter()
            .any(|l| l.starts_with("pwm") && l.contains(" f00 ")),
        "inverter never started"
    );
    eprintln!("{} records identical", a.len());
}
