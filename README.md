# mcusim

An analog, digital and microcontroller circuit simulator that runs in the browser.
Draw a circuit, press Run, and watch it work, like a free electronics lab on your screen.

**[Open mcusim](https://chayanforyou.github.io/mcusim/)**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/cover-dark.png">
  <img src="docs/cover-light.png" alt="A 555 LED flasher running in mcusim, with the capacitor and output voltages on the scope">
</picture>

## Why mcusim

Arduino boards are easy to simulate. Many other microcontrollers, such as **dsPIC**, **STC**,
**Puya** and **WCH**, have little or no support in circuit simulators, so the only way to try
your program is on real hardware. The main goal of mcusim is to change that: load your
program, draw the circuit around the chip, and watch both work together.

dsPIC (30F2010 and 30F4013), the first STC chip (the 8-pin STC8G1K08A) and the first Puya chip
(PY32F002A, Cortex-M0+, in TSSOP-20 and SOP-8) and WCH
CH32V003 (RISC-V, in TSSOP-20, SOP-16 and SOP-8) already run. So do ST's small STM8S003F3P6 and
the Nucleo-F446RE board.

## Try it in a minute

1. Open [mcusim](https://chayanforyou.github.io/mcusim/). It works in the browser; there is
   no account and nothing to install.
2. Choose **File → Examples** and pick a circuit, for example _555 astable LED flasher_.
3. Press **Run** (or `Space`). The LED blinks, the wires show voltage and current, and the
   scope at the bottom draws the signals.
4. Change a value, flip a switch or turn a knob, and see what happens.

To build your own circuit, pick a part on the left, click the canvas to place it (every
click places one more, `Esc` stops), and drag from pin to pin to wire it. Press `?` for the
list of shortcuts.

## What you can do

- **Learn and test circuits** with resistors, capacitors, coils, diodes, LEDs, transistors,
  op-amps, the 555 timer, logic gates and common chips.
- **Run microcontroller programs** without hardware: Arduino Uno (ATmega328P), PIC, dsPIC,
  STC8, STM8, STM32, ESP8266 and ESP32. Load the compiled file from the Arduino IDE and the chip drives
  the LEDs, displays and motors in your drawing.
- **Measure like on a real bench**: click a wire with the scope probe or the logic probe to
  see it on the four-channel oscilloscope or the logic analyser; add voltmeters, ammeters
  and a signal generator.
- **Use real modules**: LCD and TFT screens, LED matrices, motors, servos, sensors and clocks
  that show what your program sends them.
- **Start from 190 ready examples**, from Ohm's law to an Arduino LED matrix clock.
- **Keep and share your work**: it saves itself in the browser, exports as a picture or PDF,
  and a share link carries the whole circuit. Your circuits stay on your computer.

Found a problem or have an idea? Use **Feedback** in the app, or open an
[issue](https://github.com/chayanforyou/mcusim/issues).

The full list of parts and features is in [docs/FEATURES.md](docs/FEATURES.md).

## For developers

The engine is Rust compiled to WebAssembly and runs in a Web Worker; the UI is Next.js. The
analog solver (sparse LU, Newton–Raphson) is checked against ngspice, and the microcontroller
cores run firmware cycle by cycle.

### Requirements

| Tool                                             | Version | Notes                                                                         |
| ------------------------------------------------ | ------- | ----------------------------------------------------------------------------- |
| [rustup](https://rustup.rs)                      | any     | `rust-toolchain.toml` pins stable + `wasm32-unknown-unknown`, rustfmt, clippy |
| [wasm-pack](https://github.com/drager/wasm-pack) | 0.13+   | `cargo install wasm-pack --locked`                                            |
| Node.js                                          | 20+     | npm workspaces                                                                |
| [ngspice](https://ngspice.sourceforge.io)        | 4+      | optional: only to regenerate golden test data                                 |

### Run

```bash
npm install
npm run dev        # builds the wasm engine, then starts Next.js on http://localhost:3000
```

### Build

```bash
npm run build      # wasm (release) + Next.js production build
npm run start -w web
```

### Test and lint

```bash
npm run check:rust # cargo fmt --check, clippy -D warnings, cargo test
npm run lint       # ESLint + Prettier --check
npm test           # rebuilds wasm, then Vitest (includes a test against the real wasm engine)
npm run golden     # engine vs stored ngspice waveforms, prints the error table
npm run e2e        # production build + Playwright end-to-end tests (uses installed Chrome)
npm run format     # Prettier --write
```

### Layout

```
crates/engine-core   Rust: netlist, MNA solver, devices, kernel (no browser deps)
crates/engine-wasm   Rust: wasm-bindgen wrapper (JSON in, JSON out)
crates/avr           Rust: ATmega328P simulator
crates/dspic         Rust: dsPIC30F2010 / 30F4013 simulator
crates/pic           Rust: PIC12F / PIC16F mid-range simulator and assembler
crates/stm32         Rust: STM32F103 / F401 / F446, PY32F002A and CH32V003 simulator (Cortex-M3 / M4F / M0+ and RISC-V cores, peripherals)
crates/stc8          Rust: STC8G1K08A simulator (1T 8051 core, peripherals)
crates/stm8          Rust: STM8S003F3 simulator (STM8 core, peripherals)
crates/st-periph     Rust: ST's timer, USART, SPI and I2C, shared by the stm32 and stm8 crates
crates/ihex          Rust: Intel HEX record parser shared by the AVR, PIC, dsPIC, STC8, STM8 and STM32 crates
crates/xtensa        Rust: Xtensa LX106 / LX6 core (windowed registers, FPU, MAC16) and ROM runtime library
crates/esp8266       Rust: ESP8266 chip (GPIO, UART, HSPI, timers, ADC; ROM and SDK support native; no Wi-Fi)
crates/esp32         Rust: ESP32 chip (both CPUs; GPIO matrix, UART, timer groups, I2C, SPI, LEDC, ADC / DAC, SPI flash; native ROM)
examples             Example circuits (open with the toolbar's Open button)
tools/mdb            MPLAB X simulator (mdb) driver that records reference traces
apps/web             Next.js app: editor (src/editor), parts (src/parts), engine worker, UI
```

More detail: `ARCHITECTURE.md`. How to contribute: `CONTRIBUTING.md`.
Licences of dependencies: `THIRD_PARTY.md`.

## Licence

MIT: see [LICENSE](LICENSE).
