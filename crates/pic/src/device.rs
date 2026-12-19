//! What a device has, derived from the generated [`DeviceData`]: ports,
//! pins, SFR and field lookups.

use crate::devices::{self, DeviceData};

/// Supported devices.
pub static DEVICES: [&DeviceData; 11] = [
    &devices::PIC12F629,
    &devices::PIC12F675,
    &devices::PIC12F683,
    &devices::PIC16F72,
    &devices::PIC16F73,
    &devices::PIC16F84A,
    &devices::PIC16F628,
    &devices::PIC16F628A,
    &devices::PIC16F676,
    &devices::PIC16F877A,
    &devices::PIC16F887,
];

/// Device data by part name (case ignored).
pub fn by_name(name: &str) -> Option<&'static DeviceData> {
    DEVICES
        .iter()
        .copied()
        .find(|d| d.name.eq_ignore_ascii_case(name))
}

/// An I/O port.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Port {
    /// Pin name prefix: "RA".."RE" or "GP".
    pub prefix: &'static str,
    /// PORTx / GPIO address.
    pub port: u16,
    /// TRISx / TRISIO address.
    pub tris: u16,
    /// Implemented pins.
    pub pins: u8,
    /// Pins that can only be inputs.
    pub input_only: u8,
    /// Open-drain outputs (drive low or float).
    pub open_drain: u8,
}

/// A bit field of an SFR.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Field {
    /// SFR address.
    pub addr: u16,
    /// Lowest bit.
    pub bit: u8,
    /// Width in bits.
    pub width: u8,
}

/// A device with its derived facts.
#[derive(Debug)]
pub struct Device {
    /// Generated data.
    pub data: &'static DeviceData,
    /// Ports in pin order.
    pub ports: Vec<Port>,
}

/// Parts whose RA4 output is open-drain.
const RA4_OPEN_DRAIN: [&str; 6] = [
    "PIC16F84A",
    "PIC16F628",
    "PIC16F628A",
    "PIC16F72",
    "PIC16F73",
    "PIC16F877A",
];

impl Device {
    /// Derive the facts of `data`.
    pub fn new(data: &'static DeviceData) -> Self {
        let mut d = Self {
            data,
            ports: Vec::new(),
        };
        let has_pin = |name: &str| data.pins.iter().any(|p| p.split('/').any(|f| f == name));
        let mut list: Vec<(&'static str, &str, &str)> = ["A", "B", "C", "D", "E"]
            .iter()
            .map(|&x| {
                (
                    ["RA", "RB", "RC", "RD", "RE"]["ABCDE".find(x).unwrap()],
                    x,
                    x,
                )
            })
            .collect();
        list.push(("GP", "GPIO", "IO"));
        for (prefix, port, tris) in list {
            let (pname, tname) = if prefix == "GP" {
                (port.to_string(), "TRISIO".to_string())
            } else {
                (format!("PORT{port}"), format!("TRIS{tris}"))
            };
            let (Some(pa), Some(ta)) = (d.sfr(&pname), d.sfr(&tname)) else {
                continue;
            };
            let pins = (0..8)
                .filter(|b| has_pin(&format!("{prefix}{b}")))
                .fold(0u8, |m, b| m | 1 << b);
            if pins == 0 {
                continue;
            }
            let twm = data.sfrs.iter().find(|s| s.0 == ta).map_or(0xFF, |s| s.2);
            let od = if prefix == "RA" && RA4_OPEN_DRAIN.contains(&data.name) {
                0x10
            } else {
                0
            };
            d.ports.push(Port {
                prefix,
                port: pa,
                tris: ta,
                pins,
                input_only: pins & !twm,
                open_drain: od,
            });
        }
        d
    }

    /// Address of SFR `name`.
    pub fn sfr(&self, name: &str) -> Option<u16> {
        self.data.sfrs.iter().find(|s| s.1 == name).map(|s| s.0)
    }

    /// Field `name` (the first of the alternatives found).
    pub fn field(&self, names: &[&str]) -> Option<Field> {
        names.iter().find_map(|n| {
            self.data.fields.iter().find(|f| f.0 == *n).map(|f| Field {
                addr: f.1,
                bit: f.2,
                width: f.3,
            })
        })
    }

    /// Port pins in pin order: (port index, bit).
    pub fn pins(&self) -> Vec<(usize, u8)> {
        self.ports
            .iter()
            .enumerate()
            .flat_map(|(k, p)| {
                (0..8)
                    .filter(move |b| p.pins >> b & 1 == 1)
                    .map(move |b| (k, b))
            })
            .collect()
    }

    /// Pin names in pin order ("RA0", "GP2", ...).
    pub fn pin_names(&self) -> Vec<String> {
        self.pins()
            .iter()
            .map(|&(k, b)| format!("{}{b}", self.ports[k].prefix))
            .collect()
    }

    /// The port pin with function `func` (e.g. "AN3", "T0CKI", "CCP1").
    pub fn pin_of(&self, func: &str) -> Option<(usize, u8)> {
        let full = self
            .data
            .pins
            .iter()
            .find(|p| p.split('/').any(|f| f == func))?;
        self.pins().into_iter().find(|&(k, b)| {
            full.split('/')
                .any(|f| f == format!("{}{b}", self.ports[k].prefix))
        })
    }
}
