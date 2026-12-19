//! Simulation kernel skeleton.
//!
//! The kernel owns simulated time and advances every attached [`Core`]
//! (MCU cores, digital blocks) in lock-step. The analog transient solver will
//! join it in phase 1; MCU cores (AVR, PIC, dsPIC, Cortex-M, Xtensa) implement
//! [`Core`] from phase 6 on. Only the interface is defined today.

/// Simulated time in picoseconds. `u64` covers ~213 days, so there is no
/// floating-point drift between cores clocked at different rates.
pub type Picos = u64;

/// Anything that advances in simulated time: an MCU core, a digital block.
pub trait Core: std::fmt::Debug + Send {
    /// Short identifier, for example `atmega328p`.
    fn name(&self) -> &str;
    /// Put the core into its power-on state.
    fn reset(&mut self);
    /// Run until simulated time `until`; the core may stop slightly past it
    /// (at its next instruction boundary) and returns where it stopped.
    fn run_until(&mut self, until: Picos) -> Picos;
}

/// Owns simulated time and the attached cores.
#[derive(Debug, Default)]
pub struct Kernel {
    now: Picos,
    cores: Vec<Box<dyn Core>>,
}

impl Kernel {
    /// An empty kernel at t = 0.
    pub fn new() -> Self {
        Self::default()
    }

    /// Current simulated time.
    pub fn now(&self) -> Picos {
        self.now
    }

    /// Attach a core.
    pub fn attach(&mut self, core: Box<dyn Core>) {
        self.cores.push(core);
    }

    /// Reset time and every core.
    pub fn reset(&mut self) {
        self.now = 0;
        self.cores.iter_mut().for_each(|c| c.reset());
    }

    /// Advance all cores by `dt`.
    pub fn step(&mut self, dt: Picos) {
        let until = self.now.saturating_add(dt);
        for core in &mut self.cores {
            core.run_until(until);
        }
        self.now = until;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A core that executes one "instruction" every `period` picoseconds.
    #[derive(Debug)]
    struct Ticker {
        period: Picos,
        time: Picos,
        ticks: u64,
    }

    impl Core for Ticker {
        fn name(&self) -> &str {
            "ticker"
        }
        fn reset(&mut self) {
            self.time = 0;
            self.ticks = 0;
        }
        fn run_until(&mut self, until: Picos) -> Picos {
            while self.time < until {
                self.time += self.period;
                self.ticks += 1;
            }
            self.time
        }
    }

    #[test]
    fn advances_time() {
        let mut k = Kernel::new();
        k.attach(Box::new(Ticker {
            period: 62_500, // 16 MHz
            time: 0,
            ticks: 0,
        }));
        k.step(1_000_000); // 1 us
        k.step(1_000_000);
        assert_eq!(k.now(), 2_000_000);
        k.reset();
        assert_eq!(k.now(), 0);
    }
}
