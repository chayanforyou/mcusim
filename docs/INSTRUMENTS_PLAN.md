# Instruments and sources plan

Scheduled after the PIC work (phase 7).

Status: built: function generator (with its live panel), voltmeter, ammeter, frequency counter,
and the panel framework (dock tab per instrument, desktop floating windows, open on Run, layout
saved with the circuit), oscilloscope part (A–D, REF, volts/div, offset, AC/DC, trigger) and
logic analyser part (D0–D7, thresholds, UART/SPI/I2C decoders), virtual terminal (RX, TX, RTS,
CTS), pattern generator and wattmeter. Not yet: scope cursors, analyser pattern trigger and 16
channels, AC current / exponential / chirp sources.

## 1. Instruments as parts

Oscilloscope, logic analyser and virtual terminal become parts placed from
the palette, with channel pins wired in the circuit.

- **Panels:** each placed instrument gets its own tab in the bottom dock
  ("Scope 1", "Terminal 2"). The dock stays the default container, so phones
  keep working.
- **Pop out (desktop):** a button on the panel opens it as a floating
  window that can be moved and resized and sits above the canvas. It can open
  by itself on Run (a per-instrument option) and can be docked again.
  Positions are saved with the circuit.
- **Old circuits:** probing any wire with the probe tool still works. It
  feeds an implicit "Scope 0", so existing circuits load unchanged.
- **Oscilloscope part:**
  - Pins: A–D and a ground reference. Probing is differential when the
    reference is wired, and uses circuit ground otherwise.
  - Controls in the panel: V/div and offset per channel, time/div, trigger
    source/edge/level, AC/DC coupling, and cursors.
- **Logic analyser part:**
  - Pins: D0–D7 (later 16).
  - Threshold per part, trigger on edge or pattern.
  - Decoders: UART, I2C, SPI.
- **Virtual terminal part:**
  - Pins: RX, TX, RTS, CTS.
  - Settings: baud, data bits, parity, stop bits, and inverted polarity.
  - Behaviour: it decodes the RX line itself and sends typed bytes on TX.
    This works with any UART pin, not only the MCU's hardware USART.

## 2. Sources

Already present: DC voltage, DC current, sine, pulse/square, PWL, and digital
clock.

- **Function generator part:**
  - Waveforms: sine, square, triangle, sawtooth.
  - Settings: frequency, amplitude, offset, duty, phase.
  - A small panel lets you change these while the circuit runs.
  - Engine: one time-dependent voltage source that is breakpoint-aware, like
    the pulse source, so edges are not skipped.
- AC current source; exponential and sweep (chirp) sources as options.
- **Pattern generator:** a digital pattern on 8 pins, set in a table or as
  hex, with a clock rate.

## 3. Meters

All meters read from the engine's solved values; no extra simulation work.

- **Voltmeter:** two pins, very high internal resistance (10 MΩ, as a real
  DMM). DC mode shows the average; AC mode shows the true RMS over a moving
  window. The value is drawn on the part itself, like a real meter face.
- **Ammeter:** a 0 V source in series, which is how the engine already
  measures part currents. Same DC/AC modes, with automatic ranges (µA/mA/A).
- **Wattmeter:** voltage and current pairs, average power.
- **Frequency counter / timer:**
  - Counts edges crossing a threshold on one input over a gate time.
  - Modes: frequency, period, duty, pulse width, and event count.
  - Works on analog nodes and digital pins.

### Meters and the existing probe features

Nothing existing is removed:

- Hover still shows a net's voltage, and wire tint and current flow stay.
- The probe tool still traces any net voltage or two-pin part current to the
  scope.

Meters are added as parts. They show a fixed reading on the canvas, and an
ammeter measures a branch current that no single part carries. Probing a
meter traces its reading in the scope, so both paths combine.

## 4. Order

1. Function generator panel, then voltmeter and ammeter. These are small and
   show values on the canvas.
2. Frequency counter.
3. Instrument framework: dock tabs per instance, pop-out windows, saved
   layout.
4. Oscilloscope, logic analyser and virtual terminal as parts on that
   framework. Keep the probe path working.
5. Pattern generator and wattmeter.

Each step gets unit tests (engine values), vitest (UI state) and an e2e check
(place the part, run, read the value).
