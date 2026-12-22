//! Real-time clocks on I2C (address 0x68): DS1307 and DS3231.
//!
//! Pins: SCL (input), SDA (open drain), SQW (open drain; on the DS3231
//! INT/SQW) and, on the DS3231, 32K (open drain). The clock starts at
//! `START` (seconds since 1970-01-01, local time: the UI passes the
//! computer's time) and runs with simulated time.
//!
//! Registers (BCD): seconds (DS1307 bit 7 = clock halt), minutes, hours
//! (bit 6 = 12-hour mode, bit 5 = PM), day of week 1–7, date, month (DS3231
//! bit 7 = century), year 00–99. DS1307: control 0x07 (OUT, SQWE, RS1:0) and
//! 56 bytes of RAM 0x08–0x3F. DS3231: alarms 0x07–0x0D, control 0x0E,
//! status 0x0F (OSF, EN32kHz, A2F, A1F), aging 0x10 and the temperature
//! 0x11–0x12 (`TEMP`, °C). Reads see the time as it was at the START
//! condition (the chips' read buffer); writing the seconds restarts the
//! second. The register pointer wraps after the last register.
//!
//! With VCC wired (`PowerPins`) the input thresholds follow it, and below
//! [`MIN_SUPPLY`] the chip leaves the bus and its registers cannot be reached.
//!
//! Verified against the DS1307 and DS3231 datasheets. Assumed: the square
//! wave is high in the first half of each period; the time stands still while
//! VCC is off (the coin cell that keeps it running is not modelled); its temperature
//! conversion, aging and the module's AT24C32 EEPROM are not modelled.
//! DS3231 alarm flags are brought up to date at each evaluation for every
//! second since the last one (the chip sets them whatever A1IE/A2IE say, so
//! a polling program sees them); the chip wakes itself each second only
//! while an alarm interrupt is enabled.

use super::{ChipDef, Io, IoDrive, Logic, PinKind, Timing};
use crate::devices::params::{param, read, ModelParams, Param};

const PARAMS: [Param; 3] = [
    param(&["START"], 1.7e9),
    param(&["TEMP"], 25.0),
    param(&["VCC"], 5.0),
];

/// Lowest VCC (V) for I2C, of the DS1307 (1.25 × V_BAT, typical, with the
/// module's 3 V cell) and the DS3231.
const MIN_SUPPLY: [f64; 2] = [3.75, 2.3];

const ADDRESS: u8 = 0x68;
const SCL: usize = 0;
const SDA: usize = 1;
/// Io pins: SDA 0, SQW 1, 32K 2.
const IO_SDA: usize = 0;
const IO_SQW: usize = 1;
const IO_32K: usize = 2;

/// Build a DS1307 (`ds3231` false) or DS3231.
pub fn build(ds3231: bool, given: &ModelParams) -> Result<ChipDef, String> {
    let [start, temp, vcc] = read(if ds3231 { "ds3231" } else { "ds1307" }, &PARAMS, given)?;
    if !(start.is_finite() && start >= 0.0 && vcc > 0.0 && (-40.0..=85.0).contains(&temp)) {
        return Err("rtc: need START >= 0, VCC > 0 and TEMP −40…85 °C".into());
    }
    let mut pins = vec![
        ("SCL".to_owned(), PinKind::In),
        ("SDA".to_owned(), PinKind::Io),
        ("SQW".to_owned(), PinKind::Io),
    ];
    if ds3231 {
        pins.push(("32K".to_owned(), PinKind::Io));
    }
    Ok(ChipDef {
        pins,
        logic: Box::new(Rtc::new(ds3231, start, temp)),
        timing: Timing {
            vcc,
            vil: 0.3 * vcc,
            vih: 0.7 * vcc,
            delay: 300e-9,
            transition: 20e-9,
            rout: 30.0,
            rin: 1e9,
            rpull: 1e9,
            ron: 100.0,
        },
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Bus {
    Idle,
    /// Receiving the address byte.
    Address,
    /// Acknowledging, then `next`.
    Ack {
        next: Phase,
    },
    /// Receiving a byte from the master (first = register pointer).
    Write {
        first: bool,
    },
    /// Sending a byte to the master.
    Read,
    /// Waiting for the master's acknowledge after a sent byte.
    MasterAck,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Write { first: bool },
    Read,
}

#[derive(Debug)]
struct Rtc {
    ds3231: bool,
    regs: Vec<u8>,
    /// Time registers as last written (or at start), as the chip holds them.
    set: [u8; 7],
    /// Simulated time the clock last (re)started counting from `set`.
    since: f64,
    /// Seconds counted from `set` before `since` (fraction of a second included).
    carried: f64,
    /// DS1307 clock halt (CH) or DS3231 oscillator stopped (EOSC).
    halted: bool,
    bus: Bus,
    bits: u8,
    byte: u8,
    pointer: usize,
    snapshot: [u8; 7],
    sda_low: bool,
    use_32k: bool,
    /// Last whole second checked for DS3231 alarms.
    last_second: i64,
    /// Levels last forecast on SDA, SQW and 32K (high = released), and
    /// when that forecast takes effect.
    sent: [bool; 3],
    due: f64,
}

/// Whether DS3231 alarm registers `alarm` (for time fields `fields`) match
/// the time registers `now`.
fn alarm_matches(alarm: &[u8], fields: &[usize], now: &[u8; 7]) -> bool {
    // Mask bits (bit 7) from the lowest field up: the first set mask
    // ends the comparison ("once per ..." modes).
    fields.iter().zip(alarm).all(|(&f, &a)| {
        if a & 0x80 != 0 {
            return true;
        }
        if f == 3 {
            // Day or date (bit 6 = day of week).
            return if a & 0x40 != 0 {
                a & 0x0F == now[3]
            } else {
                a & 0x3F == now[4]
            };
        }
        a & 0x7F == now[f] & 0x7F
    })
}

/// Days since 1970-01-01 → (year, month 1–12, day 1–31) (Hinnant's algorithm).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// (year, month, day) → days since 1970-01-01.
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let m = i64::from(m);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Seconds since 1970 of time registers `r`, and its day number.
fn seconds_of(r: &[u8; 7], ds3231: bool) -> (i64, i64) {
    let sec = from_bcd(r[0] & 0x7F).min(59);
    let min = from_bcd(r[1] & 0x7F).min(59);
    let hour = if r[2] & 0x40 != 0 {
        from_bcd(r[2] & 0x1F) % 12 + if r[2] & 0x20 != 0 { 12 } else { 0 }
    } else {
        from_bcd(r[2] & 0x3F).min(23)
    };
    let century = if ds3231 && r[5] & 0x80 != 0 {
        2100
    } else {
        2000
    };
    let days = days_from_civil(
        century + i64::from(from_bcd(r[6])),
        from_bcd(r[5] & 0x1F).clamp(1, 12),
        from_bcd(r[4] & 0x3F).clamp(1, 31),
    );
    (
        days * 86_400 + i64::from(hour * 3600 + min * 60 + sec),
        days,
    )
}

/// Time registers for `secs` since 1970 (day of week left 0).
fn regs_from(secs: i64, twelve: bool, ds3231: bool) -> [u8; 7] {
    let days = secs.div_euclid(86_400);
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let s = secs.rem_euclid(86_400) as u32;
    let (y, mo, d) = civil(days);
    let (h, mi, sec) = (s / 3600, s / 60 % 60, s % 60);
    let hours = if twelve {
        let h12 = if h % 12 == 0 { 12 } else { h % 12 };
        0x40 | u8::from(h >= 12) << 5 | to_bcd(h12)
    } else {
        to_bcd(h)
    };
    let century = if ds3231 && y >= 2100 { 0x80 } else { 0 };
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    [
        to_bcd(sec),
        to_bcd(mi),
        hours,
        0,
        to_bcd(d),
        century | to_bcd(mo),
        to_bcd(y.rem_euclid(100) as u32),
    ]
}

/// Registers at `start` (s since 1970), 24-hour mode, day of week 1 = Sunday.
fn regs_at(start: f64, ds3231: bool) -> [u8; 7] {
    #[allow(clippy::cast_possible_truncation)]
    let secs = start.floor() as i64;
    let mut r = regs_from(secs, false, ds3231);
    // 1970-01-01 was a Thursday (5).
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    {
        r[3] = ((secs.div_euclid(86_400) + 4).rem_euclid(7) + 1) as u8;
    }
    r
}

const fn to_bcd(v: u32) -> u8 {
    (((v / 10) << 4) | (v % 10)) as u8
}

const fn from_bcd(b: u8) -> u32 {
    (b >> 4) as u32 * 10 + (b & 0x0F) as u32
}

impl Rtc {
    /// A clock at `start` (s since 1970), registers at their power-up values.
    fn new(ds3231: bool, start: f64, temp: f64) -> Self {
        let mut regs = vec![0u8; if ds3231 { 0x13 } else { 0x40 }];
        if ds3231 {
            regs[0x0E] = 0x1C; // INTCN, RS2:1 = 8.192 kHz
            regs[0x0F] = 0x88; // OSF, EN32kHz
            #[allow(clippy::cast_possible_truncation)]
            let q = (temp * 4.0).round() as i16;
            let [msb, lsb] = (q << 6).to_be_bytes();
            (regs[0x11], regs[0x12]) = (msb, lsb);
        } else {
            regs[0x07] = 0x03; // OUT 0, SQWE 0, RS 32.768 kHz
        }
        Self {
            ds3231,
            regs,
            set: regs_at(start, ds3231),
            since: 0.0,
            carried: start.rem_euclid(1.0),
            halted: false,
            bus: Bus::Idle,
            bits: 0,
            byte: 0,
            pointer: 0,
            snapshot: [0; 7],
            sda_low: false,
            use_32k: ds3231,
            last_second: -1,
            sent: [true; 3],
            due: 0.0,
        }
    }

    /// Seconds counted since `set` was written, at simulated time `t`.
    fn elapsed(&self, t: f64) -> f64 {
        self.carried + if self.halted { 0.0 } else { t - self.since }
    }

    /// Time registers 0–6 at simulated time `t`: the written registers,
    /// advanced by the whole seconds counted since.
    fn time_regs(&self, t: f64) -> [u8; 7] {
        #[allow(clippy::cast_possible_truncation)]
        let mut regs = self.regs_after(self.elapsed(t).floor() as i64);
        if !self.ds3231 {
            regs[0] = regs[0] & 0x7F | if self.halted { 0x80 } else { 0 };
        }
        regs
    }

    /// Time registers `e` whole seconds after `set` (DS1307 CH bit clear).
    fn regs_after(&self, e: i64) -> [u8; 7] {
        if e == 0 {
            self.set
        } else {
            let (secs, days0) = seconds_of(&self.set, self.ds3231);
            let mut r = regs_from(secs + e, self.set[2] & 0x40 != 0, self.ds3231);
            // The day of week counts midnights from the written one.
            let days = (secs + e).div_euclid(86_400);
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            {
                r[3] = ((i64::from(self.set[3] & 7).max(1) - 1 + days - days0).rem_euclid(7) + 1)
                    as u8;
            }
            r
        }
    }

    /// Write time register `r` (0–6) with `v` at `t`.
    fn set_time(&mut self, r: usize, v: u8, t: f64) {
        let mut regs = self.time_regs(t);
        // Writing the seconds restarts the second; other writes keep its fraction.
        let frac = if r == 0 {
            0.0
        } else {
            self.elapsed(t).rem_euclid(1.0)
        };
        regs[r] = v;
        if r == 0 && !self.ds3231 {
            self.halted = v & 0x80 != 0;
        }
        self.set = regs;
        (self.since, self.carried) = (t, frac);
        self.last_second = -1;
    }

    fn read_reg(&mut self) -> u8 {
        let p = self.pointer;
        self.pointer = (p + 1) % self.regs.len();
        if p < 7 {
            self.snapshot[p]
        } else {
            self.regs[p]
        }
    }

    fn write_reg(&mut self, v: u8, t: f64) {
        let p = self.pointer;
        self.pointer = (p + 1) % self.regs.len();
        match p {
            0..=6 => self.set_time(p, v, t),
            0x0E if self.ds3231 => {
                self.regs[p] = v;
                (self.carried, self.since) = (self.elapsed(t), t);
                self.halted = v & 0x80 != 0;
            }
            // Status: OSF and the alarm flags can only be cleared.
            0x0F if self.ds3231 => self.regs[p] = (self.regs[p] & v & 0x83) | (v & 0x08),
            0x11 | 0x12 if self.ds3231 => {}
            _ => self.regs[p] = v,
        }
    }

    /// Square-wave period (s) on SQW, if it is making one.
    fn sqw_period(&self) -> Option<f64> {
        let c = if self.ds3231 {
            self.regs[0x0E]
        } else {
            self.regs[0x07]
        };
        let hz = if self.ds3231 {
            (c & 0x04 == 0).then(|| [1.0, 1024.0, 4096.0, 8192.0][usize::from(c >> 3 & 3)])
        } else {
            (c & 0x10 != 0).then(|| [1.0, 4096.0, 8192.0, 32_768.0][usize::from(c & 3)])
        };
        hz.filter(|_| !self.halted).map(|f| 1.0 / f)
    }

    /// Level of a square wave of `period` at `t`, in phase with the seconds, and its next edge.
    fn wave(&self, period: f64, t: f64) -> (bool, f64) {
        let phase = self.elapsed(t).rem_euclid(period);
        let high = phase < period / 2.0;
        let next = if high {
            period / 2.0 - phase
        } else {
            period - phase
        };
        (high, t + next.max(1e-9))
    }

    /// DS3231: set the alarm flags for every match in the seconds since the
    /// last check, a minute at a time.
    fn check_alarms(&mut self, t: f64) {
        #[allow(clippy::cast_possible_truncation)]
        let now = self.elapsed(t).floor() as i64;
        if now <= self.last_second {
            return;
        }
        // An alarm that can match at all does so within any 62 days (the
        // longest gap between two 31sts is 61 days): older seconds can wait.
        let mut e = (self.last_second + 1).max(now - 62 * 86_400);
        self.last_second = now;
        let a1s = self.regs[0x07];
        while e <= now {
            let r = self.regs_after(e);
            // Seconds e..=last share r's minute, hour and date.
            let sec = from_bcd(r[0] & 0x7F).min(59);
            let next = e - i64::from(sec) + 60;
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let last = sec + (now.min(next - 1) - e) as u32;
            let a1_second = a1s & 0x80 != 0 || {
                let s = from_bcd(a1s & 0x7F);
                to_bcd(s) == a1s & 0x7F && (sec..=last).contains(&s)
            };
            if a1_second && alarm_matches(&self.regs[0x08..0x0B], &[1, 2, 3], &r) {
                self.regs[0x0F] |= 0x01;
            }
            // Alarm 2 has no seconds: it fires at second 0.
            if sec == 0 && alarm_matches(&self.regs[0x0B..0x0E], &[1, 2, 3], &r) {
                self.regs[0x0F] |= 0x02;
            }
            e = next;
        }
    }

    /// Drive of SQW (INT/SQW) at `t`, and when it next changes by itself.
    fn square_wave(&mut self, t: f64) -> (bool, Option<f64>) {
        if let Some(period) = self.sqw_period() {
            let (high, next) = self.wave(period, t);
            return (high, Some(next));
        }
        if self.ds3231 {
            let (c, s) = (self.regs[0x0E], self.regs[0x0F]);
            let int = s & c & 0x03 != 0;
            // INT: low while an enabled alarm flag is set; checked each second.
            let next_second = t + (1.0 - self.elapsed(t).rem_euclid(1.0)).max(1e-9);
            return (!int, (c & 0x03 != 0 && !self.halted).then_some(next_second));
        }
        (self.regs[0x07] & 0x80 != 0, None)
    }

    fn i2c(&mut self, io: &Io<'_>) {
        let t = io.time;
        let (scl, sda) = (io.inputs[SCL], io.inputs[SDA]);
        if scl && !io.rose(SCL) && io.inputs[SDA] != io.prev[SDA] {
            if !sda {
                // START (or repeated START).
                self.bus = Bus::Address;
                self.bits = 0;
                self.snapshot = self.time_regs(t);
            } else {
                self.bus = Bus::Idle;
            }
            self.sda_low = false;
            return;
        }
        if io.rose(SCL) {
            match self.bus {
                Bus::Address | Bus::Write { .. } => {
                    self.byte = self.byte << 1 | u8::from(sda);
                    self.bits += 1;
                }
                Bus::MasterAck => {
                    self.bus = if sda { Bus::Idle } else { Bus::Read };
                    self.bits = 0;
                }
                _ => {}
            }
            return;
        }
        if !io.fell(SCL) {
            return;
        }
        match self.bus {
            Bus::Address if self.bits == 8 => {
                if self.byte >> 1 == ADDRESS {
                    let next = if self.byte & 1 == 1 {
                        Phase::Read
                    } else {
                        Phase::Write { first: true }
                    };
                    self.bus = Bus::Ack { next };
                    self.sda_low = true;
                } else {
                    self.bus = Bus::Idle;
                }
            }
            Bus::Write { first } if self.bits == 8 => {
                if first {
                    self.pointer = usize::from(self.byte) % self.regs.len();
                } else {
                    let b = self.byte;
                    self.write_reg(b, t);
                }
                self.bus = Bus::Ack {
                    next: Phase::Write { first: false },
                };
                self.sda_low = true;
            }
            Bus::Ack { next } => {
                self.bits = 0;
                self.sda_low = false;
                self.bus = match next {
                    Phase::Write { first } => Bus::Write { first },
                    Phase::Read => {
                        self.byte = self.read_reg();
                        Bus::Read
                    }
                };
                if self.bus == Bus::Read {
                    self.send_bit();
                }
            }
            Bus::Read => {
                if self.bits == 8 {
                    self.sda_low = false;
                    self.bus = Bus::MasterAck;
                } else {
                    self.send_bit();
                }
            }
            _ => {}
        }
    }

    /// Put the next bit of `byte` on SDA (after a falling SCL edge).
    fn send_bit(&mut self) {
        self.sda_low = self.byte >> (7 - self.bits) & 1 == 0;
        self.bits += 1;
    }
}

impl Logic for Rtc {
    fn eval(&mut self, io: &mut Io<'_>) {
        let t = io.time;
        // Alarm flags first, so a status read or clear sees them up to date.
        if self.ds3231 {
            self.check_alarms(t);
        }
        // A new read byte after the master's ACK.
        let was = self.bus;
        self.i2c(io);
        if was == Bus::MasterAck && self.bus == Bus::Read {
            self.byte = self.read_reg();
        }
        let (sqw, mut wake) = self.square_wave(t);
        let mut drives = vec![(IO_SDA, !self.sda_low), (IO_SQW, sqw)];
        if self.ds3231 {
            let on = self.use_32k && self.regs[0x0F] & 0x08 != 0 && !self.halted;
            let (high, next) = if on {
                let (h, n) = self.wave(1.0 / 32_768.0, t);
                (h, Some(n))
            } else {
                (true, None)
            };
            drives.push((IO_32K, high));
            wake = match (wake, next) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (a, b) => a.or(b),
            };
        }
        // Forecast only the pins whose level changes: re-driving a pin
        // with its present level costs the analog solver a breakpoint. A
        // forecast drops the chip's pending ones, so while the last one is
        // still due (and at power-on, t = 0) every pin is sent again.
        let at = t + 50e-9;
        let resend = t <= self.due;
        let mut changes = Vec::new();
        for (k, high) in drives {
            if resend || self.sent[k] != high {
                self.sent[k] = high;
                changes.push((at, k, if high { IoDrive::Float } else { IoDrive::Low }));
            }
        }
        if !changes.is_empty() {
            self.due = at;
            io.forecast = Some((t, changes));
        }
        io.wake = wake;
    }

    fn min_supply(&self) -> Option<f64> {
        Some(MIN_SUPPLY[usize::from(self.ds3231)])
    }

    /// VCC lost: off the bus; the registers are kept.
    fn reset(&mut self, t: f64) -> f64 {
        self.bus = Bus::Idle;
        self.sda_low = false;
        // Every pin is sent again at the next evaluation.
        self.due = t;
        t
    }

    fn unconnected(&mut self, k: usize) {
        if k == IO_32K {
            self.use_32k = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calendar_round_trips() {
        assert_eq!(civil(0), (1970, 1, 1));
        assert_eq!(civil(19_723), (2024, 1, 1));
        assert_eq!(civil(days_from_civil(2024, 2, 29)), (2024, 2, 29));
        assert_eq!(
            days_from_civil(2100, 3, 1) - days_from_civil(2100, 2, 28),
            1
        );
    }

    fn rtc(ds3231: bool, start: f64) -> Rtc {
        Rtc::new(ds3231, start, 25.0)
    }

    /// The pins forecast by an evaluation at `t` with the bus idle (SCL,
    /// SDA and SQW high).
    fn forecast_at(r: &mut Rtc, t: f64) -> Vec<crate::digital::IoChange> {
        let levels = [true; 3];
        let mut io = Io {
            time: t,
            inputs: &levels,
            prev: &levels,
            analog: &[0.0; 2],
            outputs: &mut [],
            analog_out: &mut [],
            switches: &mut [],
            wake: None,
            forecast: None,
            bursts: None,
        };
        r.eval(&mut io);
        io.forecast.map(|f| f.1).unwrap_or_default()
    }

    #[test]
    fn only_changed_pins_are_forecast_unless_one_is_pending() {
        let mut r = rtc(false, 0.0);
        // SDA released, SQW low (OUT = 0 at power-on).
        let all = |at, sda| vec![(at, IO_SDA, sda), (at, IO_SQW, IoDrive::Low)];
        assert_eq!(forecast_at(&mut r, 0.0), all(50e-9, IoDrive::Float));
        assert!(forecast_at(&mut r, 1e-6).is_empty(), "nothing changed");
        r.sda_low = true;
        assert_eq!(
            forecast_at(&mut r, 2e-6),
            [(2e-6 + 50e-9, IO_SDA, IoDrive::Low)]
        );
        // A new forecast before that one takes effect replaces it: all pins.
        assert_eq!(
            forecast_at(&mut r, 2.01e-6),
            all(2.01e-6 + 50e-9, IoDrive::Low)
        );
        assert!(forecast_at(&mut r, 3e-6).is_empty());
    }

    #[test]
    fn time_runs_and_writes_rebase_it() {
        // 2024-02-29 23:59:58, a Thursday (5).
        let start = (days_from_civil(2024, 2, 29) * 86_400 + 86_398) as f64;
        let mut r = rtc(false, start);
        assert_eq!(r.time_regs(0.5), [0x58, 0x59, 0x23, 5, 0x29, 0x02, 0x24]);
        assert_eq!(r.time_regs(2.5), [0x00, 0x00, 0x00, 6, 0x01, 0x03, 0x24]);
        // An impossible date is held as written until the month makes it valid.
        r.set_time(4, 0x31, 3.0);
        assert_eq!(r.time_regs(3.1)[4], 0x31);
        r.set_time(5, 0x12, 3.2);
        assert_eq!(r.time_regs(3.3)[4..6], [0x31, 0x12]);
        // 12-hour mode, 1 PM, kept as time runs.
        r.set_time(2, 0x40 | 0x20 | 0x01, 4.0);
        assert_eq!(r.time_regs(5.5)[2], 0x61);
        r.set_time(0, 0x80 | 0x10, 6.0);
        assert!(r.halted);
        assert_eq!(r.time_regs(100.0)[0], 0x90, "halted at 10 s");
    }

    #[test]
    fn ds3231_alarm_1_sets_its_flag() {
        let start = (days_from_civil(2025, 6, 1) * 86_400 + 12 * 3600) as f64;
        let mut r = rtc(true, start);
        // Alarm 1 when the seconds are 05 (A1M2–A1M4 set: once a minute).
        r.regs[0x07..0x0B].copy_from_slice(&[0x05, 0x80, 0x80, 0x80]);
        r.check_alarms(4.5);
        assert_eq!(r.regs[0x0F] & 1, 0);
        r.check_alarms(5.2);
        assert_eq!(r.regs[0x0F] & 1, 1);
    }

    /// A DS3231 at 2025-06-01 12:00:00 with the alarm flags cleared.
    fn ds3231_at_noon() -> Rtc {
        let start = (days_from_civil(2025, 6, 1) * 86_400 + 12 * 3600) as f64;
        let mut r = rtc(true, start);
        r.regs[0x0F] &= !0x03;
        r
    }

    #[test]
    fn ds3231_alarm_flags_are_set_when_polled_late() {
        let mut r = ds3231_at_noon();
        // Interrupts off (INTCN set, A1IE = A2IE = 0): no wake each second.
        assert_eq!(r.square_wave(0.0).1, None);
        // Alarm 1 at seconds 05; alarm 2 at minute 01 (A2M3, A2M4 set).
        r.regs[0x07..0x0B].copy_from_slice(&[0x05, 0x80, 0x80, 0x80]);
        r.regs[0x0B..0x0E].copy_from_slice(&[0x01, 0x80, 0x80]);
        r.check_alarms(0.5);
        r.check_alarms(3.0);
        assert_eq!(r.regs[0x0F] & 3, 0, "no match yet");
        // Polled at 12:00:09: alarm 1 matched at :05.
        r.check_alarms(9.5);
        assert_eq!(r.regs[0x0F] & 3, 1);
        // Cleared: not set again for the same match.
        r.regs[0x0F] &= !1;
        r.check_alarms(20.0);
        assert_eq!(r.regs[0x0F] & 3, 0);
        // Polled at 12:01:07: alarm 2 matched at 12:01:00, alarm 1 at 12:01:05.
        r.check_alarms(67.0);
        assert_eq!(r.regs[0x0F] & 3, 3);
        // Cleared at 12:01:07; next poll at 12:01:30 sees no new match.
        r.regs[0x0F] &= !3;
        r.check_alarms(90.0);
        assert_eq!(r.regs[0x0F] & 3, 0);
    }

    #[test]
    fn ds3231_long_gaps_still_find_rare_alarms() {
        let mut r = ds3231_at_noon();
        // Alarm 1 on the 3rd at 08:30:00 (date match); alarm 2 on the 20th.
        r.regs[0x07..0x0B].copy_from_slice(&[0x00, 0x30, 0x08, 0x03]);
        r.regs[0x0B..0x0E].copy_from_slice(&[0x00, 0x00, 0x20]);
        r.check_alarms(0.0);
        r.check_alarms(86_400.0);
        assert_eq!(r.regs[0x0F] & 3, 0, "June 2 noon");
        r.check_alarms(2.0 * 86_400.0);
        assert_eq!(r.regs[0x0F] & 3, 1, "June 3 noon");
        r.regs[0x0F] &= !1;
        // About a year later, polled once.
        r.check_alarms(365.0 * 86_400.0);
        assert_eq!(r.regs[0x0F] & 3, 3);
    }
}
