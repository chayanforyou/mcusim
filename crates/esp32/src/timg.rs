//! A timer group (TIMG0 / TIMG1; ESP32 Technical Reference Manual,
//! chapter "Timer Group"): two 64-bit up/down counters T0 / T1 on the APB
//! clock with a 16-bit prescaler, an alarm with auto-reload, and their
//! interrupts; and the LACT, a third counter of the same kind (registers
//! LACTCONFIG 0x70, LACTLO / HI / UPDATE / ALARM / LOAD from 0x78, INT bit
//! 3) that ESP-IDF's esp_timer runs on (`esp_timer_impl_lac.c`: divider
//! APB / 2 MHz, so `esp_timer_get_time()` and Arduino's `micros()` count
//! from it). The watchdog's registers read back what was written; it
//! never fires.
//!
//! Level interrupts: INT_RAW is set by the alarm and the line is
//! INT_RAW & INT_ENA. Edge interrupts: with EDGE_INT_EN (config bit 12)
//! the alarm also gives a pulse on the timer's edge source.
//!
//! Assumed where the manual is silent: a divider of 0 divides by 65536 and
//! 1 by 2; an alarm value the counter has already passed fires on the next
//! tick; the level line needs only INT_ENA (LEVEL_INT_EN is not checked).
//! Not modelled: the LACT's RTC-stepped modes (LACTCONFIG LAC_EN,
//! RTC_ONLY, CPST_EN and LACTRTC, which ESP-IDF leaves off: it writes
//! LACTCONFIG = 0 first), so the LACT always counts APB cycles.

use std::collections::BTreeMap;

const EN: u32 = 1 << 31;
const INCREASE: u32 = 1 << 30;
const AUTORELOAD: u32 = 1 << 29;
const ALARM_EN: u32 = 1 << 10;
const EDGE_INT_EN: u32 = 1 << 12;
/// INT_ENA / INT_RAW bit of T0, T1 and the LACT (bit 2 is the watchdog's).
const INT_BIT: [u32; 3] = [0, 1, 3];

/// The counter and register offset (in T0's layout) of register `off`.
fn reg(off: u32) -> Option<(usize, u32)> {
    match off {
        0x00..0x48 => Some(((off / 0x24) as usize, off % 0x24)),
        0x70 => Some((2, 0)),
        0x78..=0x94 => Some((2, off - 0x74)),
        _ => None,
    }
}

/// One counter.
#[derive(Debug, Clone)]
struct Timer {
    config: u32,
    /// The count at cycle `base`.
    count: u64,
    base: u64,
    alarm: u64,
    load: u64,
    /// The value UPDATE latched for LO / HI.
    latched: u64,
}

impl Timer {
    fn new() -> Self {
        Self {
            // INCREASE, AUTORELOAD, DIVIDER 1.
            config: INCREASE | AUTORELOAD | 1 << 13,
            count: 0,
            base: 0,
            alarm: 0,
            load: 0,
            latched: 0,
        }
    }

    /// CPU cycles per count.
    fn tick(&self, cpu_div: u64) -> u64 {
        let div = match self.config >> 13 & 0xffff {
            0 => 65536,
            1 => 2,
            d => u64::from(d),
        };
        div * cpu_div
    }

    fn up(&self) -> bool {
        self.config & INCREASE != 0
    }

    fn value(&self, now: u64, cpu_div: u64) -> u64 {
        if self.config & EN == 0 {
            return self.count;
        }
        let e = (now - self.base) / self.tick(cpu_div);
        if self.up() {
            self.count.wrapping_add(e)
        } else {
            self.count.wrapping_sub(e)
        }
    }

    /// Re-base at `now` (before a change of configuration or clock).
    fn rebase(&mut self, now: u64, cpu_div: u64) {
        let v = self.value(now, cpu_div);
        if self.config & EN != 0 {
            self.base = now - (now - self.base) % self.tick(cpu_div);
        } else {
            self.base = now;
        }
        self.count = v;
    }

    /// The cycle of the next alarm.
    fn alarm_at(&self, cpu_div: u64) -> u64 {
        if self.config & (EN | ALARM_EN) != EN | ALARM_EN {
            return u64::MAX;
        }
        let ticks = if self.up() {
            self.alarm.wrapping_sub(self.count)
        } else {
            self.count.wrapping_sub(self.alarm)
        };
        // Already passed (more than half the range away): the next tick.
        let ticks = if ticks == 0 || ticks > 1 << 63 {
            1
        } else {
            ticks
        };
        self.base
            .saturating_add(ticks.saturating_mul(self.tick(cpu_div)))
    }
}

/// A timer group.
#[derive(Debug, Clone)]
pub(crate) struct Group {
    /// T0, T1 and the LACT.
    timers: [Timer; 3],
    int_ena: u32,
    int_raw: u32,
    /// Edge-interrupt pulses not yet seen (INT_BIT positions).
    pulses: u32,
    other: BTreeMap<u32, u32>,
}

impl Group {
    pub fn new() -> Self {
        Self {
            timers: [Timer::new(), Timer::new(), Timer::new()],
            int_ena: 0,
            int_raw: 0,
            pulses: 0,
            other: BTreeMap::new(),
        }
    }

    /// Level interrupt lines (TGn_T0 / T1 / WDT / LACT_LEVEL as bits 0–3).
    pub fn levels(&self) -> u32 {
        self.int_raw & self.int_ena
    }

    /// Take the edge-interrupt pulses given since the last call (bits as
    /// in [`Group::levels`]).
    pub fn take_pulses(&mut self) -> u32 {
        std::mem::take(&mut self.pulses)
    }

    pub fn next_event(&self, cpu_div: u64) -> u64 {
        self.timers
            .iter()
            .map(|t| t.alarm_at(cpu_div))
            .min()
            .unwrap_or(u64::MAX)
    }

    /// Fire the alarms due at `now`.
    pub fn service(&mut self, now: u64, cpu_div: u64) {
        for (t, bit) in self.timers.iter_mut().zip(INT_BIT) {
            let at = t.alarm_at(cpu_div);
            if at <= now {
                t.rebase(at, cpu_div);
                t.config &= !ALARM_EN;
                if t.config & AUTORELOAD != 0 {
                    t.count = t.load;
                }
                self.int_raw |= 1 << bit;
                if t.config & EDGE_INT_EN != 0 {
                    self.pulses |= 1 << bit;
                }
            }
        }
    }

    /// Re-base both counters (before a clock change).
    pub fn rebase(&mut self, now: u64, cpu_div: u64) {
        for t in &mut self.timers {
            t.rebase(now, cpu_div);
        }
    }

    pub fn read(&self, off: u32) -> u32 {
        if let Some((k, off)) = reg(off) {
            let t = &self.timers[k];
            return match off {
                0x00 => t.config,
                0x04 => t.latched as u32,
                0x08 => (t.latched >> 32) as u32,
                0x10 => t.alarm as u32,
                0x14 => (t.alarm >> 32) as u32,
                0x18 => t.load as u32,
                0x1c => (t.load >> 32) as u32,
                _ => 0,
            };
        }
        match off {
            0x98 => self.int_ena,
            0x9c => self.int_raw,
            0xa0 => self.int_raw & self.int_ena,
            _ => self.other.get(&off).copied().unwrap_or(0),
        }
    }

    pub fn write(&mut self, off: u32, v: u32, now: u64, cpu_div: u64) {
        if let Some((k, off)) = reg(off) {
            let t = &mut self.timers[k];
            t.rebase(now, cpu_div);
            let lo = |x: u64| x & !0xffff_ffff | u64::from(v);
            let hi = |x: u64| x & 0xffff_ffff | u64::from(v) << 32;
            match off {
                0x00 => t.config = v,
                0x0c => t.latched = t.count,
                0x10 => t.alarm = lo(t.alarm),
                0x14 => t.alarm = hi(t.alarm),
                0x18 => t.load = lo(t.load),
                0x1c => t.load = hi(t.load),
                0x20 => t.count = t.load,
                _ => {}
            }
            return;
        }
        match off {
            0x98 => self.int_ena = v & 0xf,
            0xa4 => self.int_raw &= !v,
            _ => {
                self.other.insert(off, v);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_and_fires_the_alarm_with_auto_reload() {
        let mut g = Group::new();
        // Divider 80 at APB = CPU: one count per 80 cycles.
        g.write(0x00, EN | INCREASE | AUTORELOAD | ALARM_EN | 80 << 13, 0, 1);
        g.write(0x10, 100, 0, 1);
        g.write(0x98, 1, 0, 1);
        assert_eq!(g.next_event(1), 8000);
        g.write(0x0c, 0, 4000, 1);
        assert_eq!(g.read(0x04), 50);
        g.service(8000, 1);
        assert_eq!(g.levels(), 1);
        g.write(0x0c, 0, 8000, 1);
        assert_eq!(g.read(0x04), 0);
        // ALARM_EN cleared by the alarm.
        assert_eq!(g.next_event(1), u64::MAX);
        g.write(0xa4, 1, 8000, 1);
        assert_eq!(g.levels(), 0);
    }

    #[test]
    fn lact_counts_for_esp_timer() {
        let mut g = Group::new();
        // As esp_timer_impl_early_init leaves it: CONFIG 0, LOAD 0, alarm
        // at the end of the range, then divider 40 (2 MHz at APB 80 MHz),
        // INCREASE, LEVEL_INT_EN and EN; CPU at 160 MHz (2 per APB cycle).
        g.write(0x70, 0, 0, 2);
        g.write(0x84, u32::MAX, 0, 2);
        g.write(0x88, u32::MAX, 0, 2);
        g.write(0x94, 1, 0, 2);
        g.write(0x70, EN | INCREASE | 1 << 11 | 40 << 13, 0, 2);
        g.write(0x98, 8, 0, 2);
        // 1 ms = 160 000 cycles = 2000 counts, latched by UPDATE.
        g.write(0x80, 1, 160_000, 2);
        assert_eq!((g.read(0x78), g.read(0x7c)), (2000, 0));
        // An alarm at 2100 counts (100 counts = 8000 cycles on), as
        // esp_timer_impl_set_alarm_id sets it: no auto-reload.
        g.write(0x84, 2100, 160_000, 2);
        g.write(0x88, 0, 160_000, 2);
        g.write(0x70, g.read(0x70) | ALARM_EN | EDGE_INT_EN, 160_000, 2);
        assert_eq!(g.next_event(2), 168_000);
        g.service(168_000, 2);
        assert_eq!(g.levels(), 8);
        assert_eq!(g.read(0xa0), 8);
        assert_eq!(g.take_pulses(), 8);
        assert_eq!(g.take_pulses(), 0);
        // T0 and T1 are untouched; the count runs on.
        assert_eq!(g.next_event(2), u64::MAX);
        g.write(0x80, 1, 168_080, 2);
        assert_eq!(g.read(0x78), 2101);
        g.write(0xa4, 8, 168_080, 2);
        assert_eq!(g.levels(), 0);
    }
}
