//! Event-driven digital simulation, coupled to the analog solver.
//!
//! A digital part ([`crate::netlist::ElementSpec::Logic`]) is a chip from the
//! built-in [`library`]: pins plus a behaviour ([`Logic`]) that turns input
//! levels into output levels. Every pin sits on an analog node, through a
//! bridge that [`mixed`] adds to the circuit:
//!
//! - **A→D** (`In`): a high-impedance load; after every accepted analog time
//!   point the node voltage is read as a level with hysteresis (High above
//!   `VIH`, Low below `VIL`, unchanged in between).
//! - **D→A** (`Out`): a [`crate::devices::Driver`], `0`/`VCC` behind `ROUT`,
//!   ramping over `TR`; high impedance when the output is off (tri-state).
//! - Analog pins of mixed-signal chips (ADC input, DAC output) and the
//!   switches of analog-switch chips use the same machinery.
//!
//! - **Bidirectional** (`Io`, microcontroller pins): both of the above on
//!   one node, plus a weak pull-up driver. The output driver can also hold
//!   an analog level ([`IoDrive::Analog`], a DAC sharing the pin).
//!
//! When a chip's inputs change it is evaluated at once and its new outputs
//! are scheduled `TPD` later (transport delay). Scheduled changes are
//! breakpoints for the analog solver, so time steps land on every edge.
//!
//! Microcontrollers ([`mcu`]) run ahead of the analog solution and forecast
//! their pin changes with exact times ([`Io::forecast`]); an input change at an
//! earlier time makes them re-run from a snapshot.

pub mod ahead;
pub mod dspic;
pub mod esp32;
pub mod esp8266;
pub mod glcd;
pub mod hd44780;
pub mod hub75;
mod islands;
pub mod library;
mod links;
pub mod max7219;
pub mod mcu;
pub mod mixed;
pub mod motion;
pub mod pattern;
pub mod picmid;
pub mod rtc;
pub mod sensors;
mod settled;
pub mod ssd1306;
pub mod st77xx;
pub mod stc8;
pub mod stm32;
pub mod stm8;
pub mod vco;

pub use library::{ChipDef, CATALOG};
pub use mixed::Mixed;

/// Build digital part `name`: a logic chip from the [`library`] or a
/// microcontroller from [`mcu`] (`firmware`: Intel HEX text).
pub fn build(
    name: &str,
    params: &crate::netlist::ModelParams,
    firmware: Option<&str>,
) -> Result<ChipDef, String> {
    if name.eq_ignore_ascii_case("hd44780") {
        return hd44780::build(params);
    }
    if ["st7789", "st7735", "ili9341"]
        .iter()
        .any(|c| name.eq_ignore_ascii_case(c))
    {
        return st77xx::build(params);
    }
    if name.eq_ignore_ascii_case("ds1307") || name.eq_ignore_ascii_case("ds3231") {
        return rtc::build(name.eq_ignore_ascii_case("ds3231"), params);
    }
    if name.eq_ignore_ascii_case("servo") {
        return motion::servo(params);
    }
    if name.eq_ignore_ascii_case("stepper") {
        return motion::stepper(params);
    }
    if name.eq_ignore_ascii_case("hcsr04") {
        return sensors::hcsr04(params);
    }
    if name.eq_ignore_ascii_case("dht11") || name.eq_ignore_ascii_case("dht22") {
        return sensors::dht(name.eq_ignore_ascii_case("dht22"), params);
    }
    if name.eq_ignore_ascii_case("vco") {
        return vco::build(params);
    }
    if name.eq_ignore_ascii_case("hub75") {
        return hub75::build(params);
    }
    if name.eq_ignore_ascii_case("ks0108") {
        return glcd::ks0108(params);
    }
    if name.eq_ignore_ascii_case("st7920") {
        return glcd::st7920(params);
    }
    if name.eq_ignore_ascii_case("ssd1306") {
        return ssd1306::build(params);
    }
    if name.eq_ignore_ascii_case("max7219") {
        return max7219::build(params);
    }
    if name.eq_ignore_ascii_case("pattern") {
        return pattern::build(params, firmware);
    }
    mcu::build(name, params, firmware)
        .or_else(|| dspic::build(name, params, firmware))
        .or_else(|| picmid::build(name, params, firmware))
        .or_else(|| stm32::build(name, params, firmware))
        .or_else(|| stc8::build(name, params, firmware))
        .or_else(|| stm8::build(name, params, firmware))
        .or_else(|| esp8266::build(name, params, firmware))
        .or_else(|| esp32::build(name, params, firmware))
        .unwrap_or_else(|| library::build(name, params))
}

/// What a chip pin is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PinKind {
    /// Logic input.
    In,
    /// Logic output (may be high impedance).
    Out,
    /// Analog input, read as a voltage (ADC input).
    AnalogIn,
    /// Analog output, driven to a voltage (DAC output).
    AnalogOut,
    /// One end of the chip's analog switch `k` (two pins per switch).
    Switch(usize),
    /// Bidirectional pin with an optional pull-up (microcontroller I/O).
    Io,
}

/// What a bidirectional ([`PinKind::Io`]) pin does to its node.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IoDrive {
    /// Driven Low.
    Low,
    /// Driven High.
    High,
    /// Input with the pull-up resistor to VCC.
    PullUp,
    /// Input with the pull-down resistor to ground (same resistance).
    PullDown,
    /// Input with the chip's second, stronger pull-up to VCC
    /// ([`Logic::strong_pull_up`]; the usual one if it has none).
    StrongPullUp,
    /// High impedance.
    Float,
    /// Driven to the analog level VCC · n / 65536 through the output
    /// resistance (a DAC on an I/O pin); reads back as the node's level.
    Analog(u16),
}

/// A forecast `Io` pin change: (time in s, `Io` pin index, drive).
pub type IoChange = (f64, usize, IoDrive);

/// Bits a chip shifts out on a clock and a data pin, told as one event
/// instead of edge by edge (see [`links`]). A receiver takes a bit at each
/// rising clock edge.
#[derive(Debug, Clone)]
pub struct Burst {
    /// When the chip started it (s): the time a forecast goes by.
    pub at: f64,
    /// The first rising clock edge (s) and the time from one to the next.
    pub first: f64,
    /// See `first`.
    pub period: f64,
    /// The bits, from the top bit of the first byte on, and how many.
    pub bits: std::sync::Arc<[u8]>,
    /// See `bits`.
    pub count: u32,
    /// `Io` pin index of the clock and of the data.
    pub pins: (usize, usize),
}

/// A chip's serial console (an MCU's USART), for the serial monitor.
pub trait Console {
    /// Bytes sent up to time `t` (s) and not yet taken.
    fn take_output(&mut self, t: f64) -> Vec<u8>;
    /// Bytes typed into the monitor, to be received.
    fn send(&mut self, bytes: &[u8]);

    /// After [`Console::send`]: evaluate the part now, so it can take the
    /// bytes from this instant on.
    fn resync(&mut self) -> bool {
        false
    }
}

/// Electrical behaviour of a chip's pins.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Timing {
    /// Supply voltage: output High level (V).
    pub vcc: f64,
    /// Input thresholds (V): Low below `vil`, High above `vih`.
    pub vil: f64,
    /// See `vil`.
    pub vih: f64,
    /// Propagation delay (s).
    pub delay: f64,
    /// Output rise and fall time (s).
    pub transition: f64,
    /// Output resistance (Ω).
    pub rout: f64,
    /// Input resistance to ground (Ω).
    pub rin: f64,
    /// Pull-up resistance of `Io` pins (Ω).
    pub rpull: f64,
    /// Closed resistance of analog switches (Ω).
    pub ron: f64,
}

/// What a chip sees and sets when it is evaluated.
#[derive(Debug)]
pub struct Io<'a> {
    /// Time of evaluation (s).
    pub time: f64,
    /// Logic inputs, in pin order of the `In` and `Io` pins.
    pub inputs: &'a [bool],
    /// The same inputs at the previous evaluation (for edges).
    pub prev: &'a [bool],
    /// Analog inputs (V), in pin order of the `AnalogIn` and `Io` pins.
    pub analog: &'a [f64],
    /// Logic outputs (`None` = high impedance), in pin order; they hold the
    /// values last set until changed.
    pub outputs: &'a mut [Option<bool>],
    /// Analog outputs (V).
    pub analog_out: &'a mut [f64],
    /// Analog switches (true = closed).
    pub switches: &'a mut [bool],
    /// Set to evaluate the chip again at this time without an input change
    /// (clocks, conversion timers).
    pub wake: Option<f64>,
    /// Set to forecast changes of the `Io` pins: `(from, changes)` drops
    /// the chip's forecast changes at or after `from` (s) and schedules
    /// `changes`, each `(time, Io pin index, drive)`. `None` keeps the
    /// previous forecast.
    pub forecast: Option<(f64, Vec<IoChange>)>,
    /// Set to forecast bursts: `(from, bursts)` drops the chip's bursts
    /// started after `from` (s) and adds `bursts`.
    pub bursts: Option<(f64, Vec<Burst>)>,
}

impl Io<'_> {
    /// Input `i` went Low → High since the previous evaluation.
    pub fn rose(&self, i: usize) -> bool {
        self.inputs[i] && !self.prev[i]
    }

    /// Input `i` went High → Low since the previous evaluation.
    pub fn fell(&self, i: usize) -> bool {
        !self.inputs[i] && self.prev[i]
    }

    /// Inputs `from..from + n` as an unsigned number, first = least significant.
    pub fn word(&self, from: usize, n: usize) -> u32 {
        (0..n).fold(0, |w, k| w | (u32::from(self.inputs[from + k]) << k))
    }

    /// Set outputs `from..from + n` to the bits of `w`, first = least significant.
    pub fn set_word(&mut self, from: usize, n: usize, w: u32) {
        for k in 0..n {
            self.outputs[from + k] = Some(w >> k & 1 == 1);
        }
    }
}

/// A chip's behaviour. Implementations keep their own state (flip-flops,
/// counters) and must be deterministic.
pub trait Logic: std::fmt::Debug + Send {
    /// Update outputs from inputs (and internal state).
    fn eval(&mut self, io: &mut Io<'_>);

    /// `Io` pin `k` is not connected to anything.
    fn unconnected(&mut self, _k: usize) {}

    /// The lowest supply (`VDD − VSS`, V) the chip runs at, if it has reset
    /// and supply pins ([`crate::netlist::PowerPins`]); below it the chip is
    /// held in reset (brown-out). `None`: it has neither.
    fn min_supply(&self) -> Option<f64> {
        None
    }

    /// Resistance (Ω) of a second, stronger pull-up each `Io` pin can turn
    /// on ([`IoDrive::StrongPullUp`]); `None`: the chip has none.
    fn strong_pull_up(&self) -> Option<f64> {
        None
    }

    /// The supply only turns the chip on (it has its own regulator): levels
    /// keep [`Timing::vcc`] instead of following the supply pins.
    fn regulated(&self) -> bool {
        false
    }

    /// The shortest Low on the reset pin that resets the chip (s); shorter
    /// pulses are ignored.
    fn min_reset_pulse(&self) -> f64 {
        0.0
    }

    /// Reset at chip time `t` (s): the chip runs up to `t`, then its core and
    /// peripherals reset; what survives a reset (flash, EEPROM) is kept. It
    /// stays reset until its next evaluation, which starts the program
    /// from the reset vector and a new forecast. Returns the chip time it
    /// then runs from (its clock is stopped while held).
    fn reset(&mut self, t: f64) -> f64 {
        t
    }

    /// The (clock, data) `Io` pins on which the chip may send [`Burst`]s
    /// from its next evaluation on, in place of all it was told before.
    fn set_links(&mut self, _links: &[(usize, usize)]) {}

    /// The logic inputs (clock, data) on which the chip takes [`Burst`]s.
    fn burst_inputs(&self) -> Option<(usize, usize)> {
        None
    }

    /// Take bits `range` of a burst, `bits` packed as in [`Burst::bits`],
    /// with the other logic inputs at `inputs`.
    fn shift_in(&mut self, _bits: &[u8], _range: std::ops::Range<u32>, _inputs: &[bool]) {}

    /// The chip's serial console, if it has one.
    fn console(&mut self) -> Option<&mut dyn Console> {
        None
    }

    /// What a display chip shows, if it changed since the last call.
    fn screen(&mut self) -> Option<Screen> {
        None
    }
}

/// What a display shows; `type` in JSON (`text`, `dots`, `segments`).
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Screen {
    /// A character display.
    Text(TextScreen),
    /// A dot (pixel) display.
    Dots(DotScreen),
    /// Seven-segment digits.
    Segments(SegmentScreen),
    /// A colour (RGB565) display: the changed rectangle of its memory.
    Color(ColorScreen),
}

/// Changed part of a colour display's memory, with its state.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ColorScreen {
    /// Panel width (pixels).
    pub width: u16,
    /// Panel height (pixels).
    pub height: u16,
    /// Changed rectangle: left column.
    pub x: u16,
    /// Changed rectangle: top row.
    pub y: u16,
    /// Changed rectangle width (0: no pixel changed).
    pub w: u16,
    /// Changed rectangle height.
    pub h: u16,
    /// The rectangle's pixels, row by row, RGB565 big-endian, base64.
    pub data: String,
    /// Display on and awake.
    pub on: bool,
    /// Colours inverted (INVON).
    pub invert: bool,
}

impl Screen {
    /// The character display's contents, if this is one.
    pub fn text(self) -> Option<TextScreen> {
        match self {
            Self::Text(t) => Some(t),
            _ => None,
        }
    }
}

/// Pixels of a monochrome dot display.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct DotScreen {
    /// Pixels across (a multiple of 8).
    pub width: u16,
    /// Pixels down.
    pub height: u16,
    /// Rows top to bottom, each `width / 8` bytes, most significant bit = leftmost pixel.
    pub pixels: Vec<u8>,
    /// Brightness, 0–1.
    pub level: f32,
    /// Display on (not shut down).
    pub on: bool,
}

/// Seven-segment digits, left to right.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct SegmentScreen {
    /// Segments per digit: bit 7 DP, 6 A, 5 B, 4 C, 3 D, 2 E, 1 F, 0 G.
    pub digits: Vec<u8>,
    /// Brightness, 0–1.
    pub level: f32,
    /// Display on (not shut down).
    pub on: bool,
}

/// Contents of a character display.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct TextScreen {
    /// Character codes per row (0–7: CGRAM characters).
    pub rows: Vec<Vec<u8>>,
    /// CGRAM: 8 characters × 8 rows of 5 pixels (bit 4 = left).
    pub cgram: Vec<u8>,
    /// Display on.
    pub on: bool,
    /// Underline cursor at (row, column).
    pub cursor: Option<(u8, u8)>,
    /// Blinking block cursor at (row, column).
    pub blink: Option<(u8, u8)>,
}
