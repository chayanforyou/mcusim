//! The speculation scheme shared by microcontrollers that keep time in
//! seconds (STM32, ESP8266, ESP32), like [`super::picmid`]: the chip runs ahead
//! of the analog solution and forecasts its pin changes; an input change on
//! a pin it does not drive makes it re-run from the last committed snapshot,
//! and a speculation stops at every ADC sample so the sample is taken from
//! the analog voltages at that instant.

use super::{Burst, Console, Io, IoChange, IoDrive, Logic};

/// Smallest and largest speculation window (s).
const MIN_AHEAD: f64 = 2e-6;
const MAX_AHEAD: f64 = 1e-3;

/// A chip model that runs to a time in seconds.
pub trait Machine: Clone + std::fmt::Debug {
    /// Lowest supply (V) the chip runs at (see [`Logic::min_supply`]);
    /// `None`: no reset and supply pins.
    const MIN_SUPPLY: Option<f64> = None;
    /// Shortest reset Low that resets the chip (s).
    const MIN_RESET_PULSE: f64 = 0.0;

    /// See [`Logic::strong_pull_up`].
    fn strong_pull_up(&self) -> Option<f64> {
        None
    }

    /// Simulated time (s).
    fn time(&self) -> f64;
    /// Run to `t` (s), an ADC sample stop or a halt. The last instruction may end past `t`, but
    /// the pins have changed as they do up to `t`, and not further.
    fn run_until(&mut self, t: f64);
    /// What each pin drives.
    fn drives(&self) -> Vec<IoDrive>;
    /// Pin changes since the last call.
    fn take_events(&mut self) -> Vec<IoChange>;
    /// See [`Logic::set_links`]: for transfers started from now on.
    fn set_links(&mut self, _links: &[(usize, usize)]) {}
    /// Bursts started since the last call.
    fn take_bursts(&mut self) -> Vec<Burst> {
        Vec::new()
    }
    /// The level outside pin `k` (`None`: not connected).
    fn set_input(&mut self, k: usize, level: Option<bool>);
    /// Voltage on pin `k`, for the ADC.
    fn set_analog(&mut self, _k: usize, _v: f64) {}
    /// Whether the run stopped at an ADC sample (and clear it).
    fn take_sample_stop(&mut self) -> bool {
        false
    }
    /// Whether the program stopped.
    fn halted(&self) -> bool;
    /// Serial bytes sent: (time, byte).
    fn serial_log(&self) -> Vec<(f64, u8)>;
    /// Forget serial bytes sent before `t`.
    fn forget_serial(&mut self, t: f64);
    /// Console bytes for the receiver.
    fn send_serial(&mut self, bytes: &[u8]);
    /// Take the non-volatile memory (flash) of `other`: a reset keeps it
    /// (default: none).
    fn keep_flash_of(&mut self, _other: &Self) {}
}

/// The program: Intel HEX text, or ELF / raw binary as base64 after
/// `base64:` (or a `data:…;base64,` URL).
pub fn firmware_bytes(s: &str) -> Result<Vec<u8>, String> {
    let s = s.trim();
    let b64 = s.strip_prefix("base64:").or_else(|| {
        s.strip_prefix("data:")
            .and_then(|r| r.split_once(";base64,"))
            .map(|r| r.1)
    });
    match b64 {
        Some(b) => base64(b).ok_or_else(|| "firmware: bad base64".to_string()),
        None => Ok(s.as_bytes().to_vec()),
    }
}

fn base64(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' | b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return None,
        };
        acc = acc << 6 | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}

/// A chip in the circuit.
#[derive(Debug)]
pub struct Ahead<M: Machine> {
    /// State at the last commit, consistent with every input seen so far.
    base: M,
    /// Time of the last commit (`base`'s last instruction may end later).
    committed_at: f64,
    /// Run ahead of `base`; `None` before the first evaluation.
    speculated: Option<M>,
    /// Time `speculated` is good to: committed then.
    valid_until: f64,
    /// Drives at `base` and the changes forecast since (time, pin, drive).
    base_drives: Vec<IoDrive>,
    forecast: Vec<IoChange>,
    /// What the pins were told to drive before `committed_at` (Float at power-on and in reset).
    told: Vec<IoDrive>,
    known: Vec<bool>,
    connected: Vec<bool>,
    window: f64,
    last_surprise: f64,
    /// Serial bytes up to this time were given to the console.
    emitted: f64,
    /// No program, or the program stopped.
    halted: bool,
    /// No program.
    empty: bool,
    /// The power-on state, which a reset returns to.
    pristine: M,
    /// Console bytes to start at the next evaluation.
    inbox: Vec<u8>,
    /// The pins bursts may go out on, and whether `base` is yet to hear it.
    links: Vec<(usize, usize)>,
    links_changed: bool,
}

impl<M: Machine> Ahead<M> {
    /// `d` in the circuit; `empty`: no program.
    pub fn new(d: M, empty: bool) -> Self {
        let n = d.drives().len();
        Self {
            base_drives: d.drives(),
            told: vec![IoDrive::Float; n],
            pristine: d.clone(),
            committed_at: d.time(),
            valid_until: d.time(),
            base: d,
            speculated: None,
            forecast: Vec::new(),
            known: vec![false; n],
            connected: vec![true; n],
            window: MAX_AHEAD,
            last_surprise: 0.0,
            emitted: 0.0,
            halted: empty,
            empty,
            inbox: Vec::new(),
            links: Vec::new(),
            links_changed: false,
        }
    }

    fn drive_at(&self, k: usize, t: f64) -> IoDrive {
        // In time order, and thousands long during a transfer.
        let past = self.forecast.partition_point(|e| e.0 <= t);
        self.forecast[..past]
            .iter()
            .rev()
            .find(|e| e.1 == k)
            .map_or(self.base_drives[k], |e| e.2)
    }

    /// Whether input `k` reading `level` at `t` is what the chip's own
    /// drive makes it. An analog level's reading depends on the thresholds
    /// and the load, so a change on such a pin is always news.
    fn assumed(&self, k: usize, level: bool, t: f64) -> bool {
        match self.drive_at(k, t) {
            IoDrive::High => level,
            IoDrive::Low => !level,
            IoDrive::PullUp
            | IoDrive::StrongPullUp
            | IoDrive::PullDown
            | IoDrive::Float
            | IoDrive::Analog(_) => false,
        }
    }

    /// Run a copy of `base` ahead and fill `io` with the forecast from
    /// `committed_at` on, first what the pins drive then and were not told.
    fn speculate(&mut self, io: &mut Io<'_>) {
        let from = self.committed_at;
        let mut copy = self.base.clone();
        self.forecast = (0..self.told.len())
            .filter(|&k| self.told[k] != self.base_drives[k])
            .map(|k| (from, k, self.base_drives[k]))
            .collect();
        if self.halted {
            io.forecast = Some((from, self.forecast.clone()));
            self.speculated = Some(copy);
            return;
        }
        copy.run_until(from + self.window);
        // A sample due now takes the voltages just committed (a wake at
        // the present time would never come).
        while copy.time() <= from && copy.take_sample_stop() {
            copy.run_until(from + self.window);
        }
        self.halted = copy.halted();
        self.valid_until = copy.time().min(from + self.window);
        // An instruction that began before `from` may change a pin a little
        // before it: the pins get to know now.
        let events = copy.take_events().into_iter();
        (self.forecast).extend(events.map(|(at, k, drive)| (at.max(from), k, drive)));
        io.bursts = Some((from, copy.take_bursts()));
        debug_assert!(self.forecast.windows(2).all(|w| w[0].0 <= w[1].0));
        io.forecast = Some((from, self.forecast.clone()));
        if !self.halted {
            io.wake = Some(self.valid_until);
        }
        self.speculated = Some(copy);
    }

    /// Make `machine`, run to `at`, the committed state with the inputs in `io`.
    fn commit(&mut self, mut machine: M, at: f64, io: &Io<'_>) {
        // The new forecast replaces the old one from here on.
        for &(_, k, drive) in self.forecast.iter().filter(|e| e.0 < at) {
            self.told[k] = drive;
        }
        self.committed_at = at;
        for k in 0..self.known.len() {
            if self.connected[k] {
                self.known[k] = io.inputs[k];
                machine.set_input(k, Some(io.inputs[k]));
            }
            machine.set_analog(k, io.analog[k]);
        }
        // A sample the run stopped at is taken with these voltages.
        machine.take_sample_stop();
        machine.take_events();
        machine.take_bursts();
        if std::mem::take(&mut self.links_changed) {
            machine.set_links(&self.links);
        }
        machine.forget_serial(self.emitted);
        self.base_drives = machine.drives();
        self.base = machine;
    }
}

impl<M: Machine + Send + 'static> Logic for Ahead<M> {
    fn eval(&mut self, io: &mut Io<'_>) {
        let t = io.time;
        if self.speculated.is_none() {
            let rerun = self.base.clone();
            self.commit(rerun, self.committed_at, io);
            self.speculate(io);
            return;
        }
        let surprise = !self.inbox.is_empty()
            || self.links_changed
            || (0..self.known.len()).any(|k| {
                self.connected[k]
                    && io.inputs[k] != self.known[k]
                    && !self.assumed(k, io.inputs[k], t)
            });
        if !surprise {
            self.known.copy_from_slice(io.inputs);
            if t < self.valid_until || self.halted {
                return;
            }
            let ahead = self.speculated.take().expect("checked above");
            self.commit(ahead, self.valid_until, io);
            self.window = (self.window * 2.0).min(MAX_AHEAD);
            self.speculate(io);
            return;
        }
        // Re-run from the snapshot to the change.
        let mut rerun = self.base.clone();
        loop {
            rerun.run_until(t);
            // ADC samples on the way keep the voltages of the snapshot.
            if !rerun.take_sample_stop() || rerun.halted() {
                break;
            }
        }
        self.halted = rerun.halted();
        // Console bytes start on the RX line from now.
        let inbox = std::mem::take(&mut self.inbox);
        rerun.send_serial(&inbox);
        self.window = (2.0 * (t - self.last_surprise)).clamp(MIN_AHEAD, MAX_AHEAD);
        self.last_surprise = t;
        self.commit(rerun, t, io);
        self.speculate(io);
    }

    fn unconnected(&mut self, k: usize) {
        if let Some(c) = self.connected.get_mut(k) {
            *c = false;
            self.base.set_input(k, None);
            self.pristine.set_input(k, None);
        }
    }

    fn min_supply(&self) -> Option<f64> {
        M::MIN_SUPPLY
    }

    fn min_reset_pulse(&self) -> f64 {
        M::MIN_RESET_PULSE
    }

    fn strong_pull_up(&self) -> Option<f64> {
        self.base.strong_pull_up()
    }

    /// Back to the power-on state (core, RAM and peripherals), keeping what
    /// the program wrote to flash up to chip time `t`; runs from chip time 0.
    fn reset(&mut self, t: f64) -> f64 {
        // The committed state, run on to the reset with the inputs it knows.
        let mut before = self.base.clone();
        while before.time() < t && !before.halted() {
            before.run_until(t);
            if !before.take_sample_stop() && before.time() < t {
                break;
            }
        }
        let mut fresh = self.pristine.clone();
        fresh.keep_flash_of(&before);
        fresh.set_links(&self.links);
        self.base_drives = fresh.drives();
        self.told.fill(IoDrive::Float);
        self.forecast.clear();
        self.halted = self.empty;
        self.speculated = None;
        self.emitted = fresh.time();
        self.committed_at = fresh.time();
        self.base = fresh;
        self.base.time()
    }

    fn set_links(&mut self, links: &[(usize, usize)]) {
        self.links = links.to_vec();
        self.links_changed = true;
    }

    fn console(&mut self) -> Option<&mut dyn Console> {
        Some(self)
    }
}

impl<M: Machine> Console for Ahead<M> {
    fn take_output(&mut self, t: f64) -> Vec<u8> {
        // Bytes up to `t` are final even if the speculation is re-run later.
        let m = self.speculated.as_ref().unwrap_or(&self.base);
        let out = m
            .serial_log()
            .iter()
            .filter(|s| s.0 >= self.emitted && s.0 < t)
            .map(|s| s.1)
            .collect();
        self.emitted = self.emitted.max(t);
        out
    }

    fn send(&mut self, bytes: &[u8]) {
        self.inbox.extend_from_slice(bytes);
    }

    fn resync(&mut self) -> bool {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A chip that drives pin 0 to half VCC (a DAC) and pin 1 high.
    #[derive(Debug, Clone)]
    struct Dac;

    impl Machine for Dac {
        fn time(&self) -> f64 {
            0.0
        }
        fn run_until(&mut self, _t: f64) {}
        fn drives(&self) -> Vec<IoDrive> {
            vec![IoDrive::Analog(0x8000), IoDrive::High]
        }
        fn take_events(&mut self) -> Vec<IoChange> {
            Vec::new()
        }
        fn set_input(&mut self, _k: usize, _level: Option<bool>) {}
        fn halted(&self) -> bool {
            false
        }
        fn serial_log(&self) -> Vec<(f64, u8)> {
            Vec::new()
        }
        fn forget_serial(&mut self, _t: f64) {}
        fn send_serial(&mut self, _bytes: &[u8]) {}
    }

    #[test]
    fn an_analog_level_never_explains_an_input_change() {
        let a = Ahead::new(Dac, false);
        for level in [false, true] {
            assert!(!a.assumed(0, level, 0.0));
        }
        assert!(a.assumed(1, true, 0.0));
        assert!(!a.assumed(1, false, 0.0));
    }

    /// A chip with an ADC sample due at time 0.
    #[derive(Debug, Clone, Default)]
    struct Sampler {
        t: f64,
        volts: f64,
        due: bool,
        stop: bool,
        allowed: bool,
        sampled: Option<f64>,
    }

    impl Machine for Sampler {
        fn time(&self) -> f64 {
            self.t
        }
        fn run_until(&mut self, t: f64) {
            if self.due && !self.allowed {
                self.stop = true;
                return;
            }
            if self.due {
                (self.due, self.sampled) = (false, Some(self.volts));
            }
            self.t = t;
        }
        fn drives(&self) -> Vec<IoDrive> {
            vec![IoDrive::Float]
        }
        fn take_events(&mut self) -> Vec<IoChange> {
            Vec::new()
        }
        fn set_input(&mut self, _k: usize, _level: Option<bool>) {}
        fn set_analog(&mut self, _k: usize, v: f64) {
            self.volts = v;
        }
        fn take_sample_stop(&mut self) -> bool {
            let s = std::mem::take(&mut self.stop);
            self.allowed |= s;
            s
        }
        fn halted(&self) -> bool {
            false
        }
        fn serial_log(&self) -> Vec<(f64, u8)> {
            Vec::new()
        }
        fn forget_serial(&mut self, _t: f64) {}
        fn send_serial(&mut self, _bytes: &[u8]) {}
    }

    #[test]
    fn a_sample_due_at_the_commit_takes_the_committed_voltage() {
        let s = Sampler {
            due: true,
            ..Default::default()
        };
        let mut a = Ahead::new(s, false);
        let (levels, analog) = ([false], [1.5]);
        let mut io = Io {
            time: 0.0,
            inputs: &levels,
            prev: &levels,
            analog: &analog,
            outputs: &mut [],
            analog_out: &mut [],
            switches: &mut [],
            wake: None,
            forecast: None,
            bursts: None,
        };
        a.eval(&mut io);
        // Not a wake at the present time, which would never come.
        assert_eq!(io.wake, Some(MAX_AHEAD));
        assert_eq!(a.speculated.as_ref().unwrap().sampled, Some(1.5));
    }

    #[test]
    fn base64_decodes() {
        assert_eq!(base64("TWFu").unwrap(), b"Man");
        assert_eq!(base64("TWE=").unwrap(), b"Ma");
        assert_eq!(
            firmware_bytes("data:application/octet-stream;base64,TQ==").unwrap(),
            b"M"
        );
        assert_eq!(firmware_bytes(":00000001FF").unwrap(), b":00000001FF");
    }
}
