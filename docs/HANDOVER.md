# mcusim phase 0: hand-over (2026-12-17)

Working notes from the sessions that built mcusim, oldest first: what each phase did, what was
verified and what is still open. `ARCHITECTURE.md` holds the decisions in detail; this file is
the short history. Paths are relative to the repository root.

## Toolchain

- Homebrew `rust` 1.100 KEPT (uninstall was blocked by auto-mode). Homebrew `rustup` (keg-only) installed at /usr/local/opt/rustup/bin.
  Stable toolchain + wasm32-unknown-unknown + rustfmt + clippy come from rust-toolchain.toml.
- To use rustup instead of Homebrew rust: `export PATH="/usr/local/opt/rustup/bin:$HOME/.cargo/bin:$PATH"`. Shell profile NOT edited.
- wasm-pack 0.15.2 in ~/.cargo/bin (cargo install --locked).
- Next.js 16.5.2 (Turbopack), React 19.3, Tailwind 4.3, Vitest 5.1, ESLint 10, Prettier 3.

## Verified (all run locally)

- cargo fmt --check, clippy -D warnings, cargo test (10 tests)
- npm run lint (ESLint + Prettier check), npm test (22 Vitest tests incl. real wasm engine), npm run build
- Browser: dev server + production `next start`: engine loads in worker, Run -> V(out)=4 V, edit R2=10k -> 6 V, theme toggle, palette search, zoom/pan, mobile drawers, no console errors.
- CI file .github/workflows/ci.yml written but never run (nothing pushed).

## Open decisions for the owner

- Licence: MIT assumed (LICENSE file) - owner should confirm.
- ISC (lucide-react) and LGPL sharp (optional next dep, server only) flagged in THIRD_PARTY.md.
- Optional: uninstall Homebrew rust (`brew uninstall rust`) so rustup's cargo is the only one.

# Phase 1 (2026-12-17): analog engine core

- ngspice-47 installed via Homebrew (/usr/local/bin/ngspice; built from source, ~45 min on this Intel Mac).
- engine-core: sparse LU (own Gilbert-Peierls + minimum degree), Newton with gmin/source stepping,
  devices R C L diode V I, waveforms DC/sine/pulse/PWL, transient trap + Gear2 with predictor LTE and breakpoints,
  spice export. wasm `runTransient` + protocol `runTransient` added (no UI yet: scope is phase 3).
- Golden tests: crates/engine-core/tests/golden.rs + tests/golden/*.csv/.cir (11 cases, all within budget;
  max error 2.5 mV, <=0.16% of signal range). `npm run golden`, `npm run golden:regenerate`.
- All green: fmt, clippy -D warnings, cargo test (25 + golden), lint, Vitest 23, next build, browser smoke test.
- Still nothing committed.

## Phase 2 (editor) — done 2026-12-17, not committed

- New `apps/web/src/editor/`: geometry, model, netlist (connectivity via union-find), ops (pure
  Edit reducer), history (undo/redo), storage (validation, JSON download, IndexedDB autosave
  db "mcusim" store "documents" key "autosave"), demo.
- `parts/registry.ts` rewritten (pins, params, toElements); `parts/symbols.tsx` new.
  Parts: R, C, L, diode, DC V, DC I, ground, net label.
- Components: EditorCanvas (place/drag/rotate/wire/pan/zoom/pinch/drop), Workbench (keys,
  tool panels, live DC), PropertiesPanel (name, params, results), Toolbar (file name, new/open/
  save, undo/redo), useDocument. Removed circuit/schematic.ts, SchematicCanvas, components/symbols.
- Checks: check:rust OK, lint OK, 36 Vitest OK, build OK. Browser: run → 4 V / 800 µA; R2=10k →
  6 V; label join → 1 V; drag, rotate, undo, reload restores autosave, dark, mobile tap-place.
- Known limits: rotating repeatedly can leave overlapping wire stubs (no wire merge yet); moving
  a part does not drag net labels that sit on its pins; New/Open/Save buttons hidden below 640 px;
  no multi-select / copy-paste; no e2e test.

## Phase 2.5 (editor gaps) — done 2026-12-17, not committed

- editor/wires.ts (cleanWires: merge collinear overlaps, prune drag stubs), editor/ids.ts.
- Selection is now {parts, wires}. Edits: move/rotate on a selection (net-aware L re-route that
  never makes a new connection; falls back to leaving the wire), paste, delete on a selection.
  Grounds/labels on moved pins follow. Rotating a group pivots on its bounding-box centre.
- Canvas: box select (mouse drag on empty), Shift+click, group drag preview, pin magnet (wire
  tool, label, ground), pan with Space/right/middle drag or one finger on touch.
- Keys: Ctrl+C/X/V/D/A, arrows. Tool strip has Duplicate. Mobile toolbar has a File menu.
- Playwright: apps/web/e2e (5 desktop + 1 phone test), `npm run e2e`; uses local Chrome,
  CI installs chromium. 3 consecutive local runs all passed.
- Bug found and fixed: repeated rotation could lay a wire across the part and short it.
- Checks: check:rust, lint, 49 Vitest, build, 6 e2e all pass.

## Phase 3 (real-time simulation) — done 2026-12-17, not committed

- Engine: resumable `Transient` session (advance in chunks, open-ended tstop), terminal currents
  per device. wasm `TransientSession`. Worker: liveStart/Control/Speed/Probes, chunks as
  transferred Float64Array; `RealtimeRunner` paces (16 ms tick, 10 ms budget, no backlog).
- Editor: sine / pulse / PWL voltage sources (PWL points as text, validated on load).
- UI: Run = live run (pause, speed select incl. auto, sim time, red when slower than asked);
  properties show live V/I/P; probe tool (P); scope tab (traces, auto V/A axes, time/div,
  hold, wheel zoom, drag pan, cursors with Δt/1/Δt, min/max/avg/RMS/freq, pop-out window);
  resizable dock; wire tint by voltage; current dots (editor/flow.ts, KCL on wire graph).
- Checks: check:rust (25 lib + 2 golden + 3 wasm), lint, 73 Vitest, build, 9 e2e × 3 runs.
  Throughput (wasm, Node): 201-part RC ladder 29k points/s (real time needs ~400/s).
- Known limits: scope traces are not saved in the file; wire loops of one net show no current;
  pop-out could not be tried in the in-app browser (pop-ups blocked) but passes in Playwright.

## Phase 4 (device models) — done 2026-12-17, not committed

Done so far (engine, crates/engine-core):

- devices/ split into modules; model params = case-insensitive SPICE map (devices/params.rs),
  unknown names are errors. Internal nodes via Device::internal_count + Stamper::internal.
- Diode: RS, CJO/VJ/M/FC, TT, BV/IBV/NBV (ngspice level 1). BJT: Gummel-Poon (VAF/VAR, IKF/IKR,
  ISE/ISC, RB/RC/RE, CJE/CJC/XCJC, TF/XTF/VTF/ITF, TR); PTF/IRB/CJS rejected.
  MOSFET LEVEL=1 (Meyer gate charge when TOX given, overlaps, bulk junctions) and LEVEL=44
  simplified long-channel EKV (unit-tested only: no ngspice reference). JFET level 1 with B.
- E/F/G/H, K (mutualInductance), crystal (BVD), B-source (src/expr.rs: SPICE syntax, dual-number
  derivatives). Device::resolve + Resolver for references (I(V1), K's inductors, V(node)).
- Macro-models: opAmp, comparator, regulator, timer555 (smooth sigmoid/softplus; 555 latch is a
  state relaxing with TL plus regeneration). Checked against theory in tests/macromodels.rs.
- Transient fixes found on the way (all goldens re-checked): truncation check skips algebraic
  branch currents (V-source currents) and checks device charges (States::integrated), internal
  nodes use vntol; first step after a breakpoint ≤ 1/10 of the gap to the next one (SPICE rule).
- Golden: 34 cases vs ngspice incl. BJT/MOS/JFET/E-H/K/crystal/B. `DUMP=<case>` prints a case.
- SPICE import (src/spice/import.rs, wasm `importSpice`): .model (unknown params dropped with a
  warning), .subckt with PARAMS/instance overrides, .param, {expr}, R C L D Q M J V I E F G H B K X;
  never fails, warnings carry line numbers. Golden cases op_import_library / tran_import_behavioral.
- 555 DC op in astable connection failed at 9–15 V: fixed (DC uses wider comparator/snap widths).
  UI (apps/web):
- 19 new part kinds (zener, LED, NPN/PNP, N/P-MOS, N/P-JFET, op-amp, comparator, regulator, 555,
  crystal, transformer = 2 L + K + winding R, VCVS, VCCS, B V/I, subcircuit). Presets in
  parts/models.ts; part.model + per-part overrides (uppercase keys) editable in the properties
  panel; doc.spice library via the SPICE toolbar dialog; LED glow by current; pin table.
- Tests: parts/devices.test.ts (every preset solves; functional circuits), e2e SPICE import test;
  live restart e2e made load-tolerant (it was flaky under parallel workers).
  Checks at end: check:rust ok (49 lib, golden 2, macromodels 7, wasm 4), lint ok, vitest 136,
  e2e 10 passed.

## Phase 5 (digital and mixed signal) — done 2026-12-17, not committed

- Engine: device _inputs_ (set mid-run, discontinuity), switch / changeover / pot / relay
  (`devices/interactive.rs`), `digital` module: event-driven chips bridged to analog nodes
  (`Driver` outputs with ROUT + ramp, hysteresis-sampled inputs, TPD transport delay as
  transient breakpoints). Library: gates, dff/jkff, clock, adc, dac, aswitch, 74HC00/02/04/08/14/
  32/86/74/138/161/595, CD4001/4011/4013/4017/4040/4066/4069/4070/4071/4081/4511 (HCT via prefix).
- Wasm: `TransientSession.setInput`, `chipPins`. UI: parts in "Input & switches", "Displays",
  "Logic", "Mixed signal"; operate parts while running without restart; Logic tab analyzer.
- Unconnected pins are allowed on ICs, displays and contacts (`openPins`).
- Tests: Rust digital 6 + interactive 5 + unit tests; vitest 184; new e2e `digital.spec.ts`.
- Assumed: family timings (typical 5 V datasheet), VCC as a parameter (no supply pins/current),
  transport delay, power-on state 0, relay coil defaults.

## Phase 6 (ATmega328P / Arduino Uno) — done 2026-12-17, not committed

- New crate `crates/avr`: ATmega328P CPU and peripherals (timers 0/1/2, ADC, USART, SPI, TWI,
  EEPROM, watchdog, sleep, external/pin-change interrupts); `examples/run.rs` runs a HEX
  (`--trace` prints pin changes), `examples/speed.rs` measures speed.
- `engine-core/src/digital/mcu.rs`: the MCU as a mixed-signal part; runs ahead (speculation),
  re-runs from a snapshot on unexpected inputs, stops at ADC samples; serial console per MCU.
- UI: Arduino Uno and ATmega328P parts, Load HEX in properties, Serial tab (send/receive),
  D13 LED on the board. Arduino IDE "Export Compiled Binary" HEX files load directly.
- Test firmware in `crates/avr/tests/firmware/*.c`, built with the Arduino IDE's avr-gcc 7.3
  (`AVR_BIN=~/Library/Arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7/bin
./build.sh`). Homebrew avr-gcc build was stopped at the user's request. PlatformIO 6.2 is
  installed in `~/.platformio/penv` (pip); simavr 1.8 from `pio pkg install -g --tool
platformio/tool-simavr` (`~/.platformio/packages/tool-simavr/bin/simavr`).
- Bugs found by the firmware tests and fixed: TCCR0A/2A write cleared COM bits (no PWM);
  same-cycle output changes from an input edge (SPI/TWI slave) never reached the circuit;
  a surprise rounded to before the device's own line release (TWI clock stretching).
- selftest output identical to simavr's (incl. a Timer-1-measured cycle count of 7690).
- Checks: `npm run check:rust` green, vitest 190/190, Playwright 12/12, tsc, eslint/prettier.
- Open: speed ~0.8× real time in wasm (idea: predecode flash).

## Phase 7 (PIC, dsPIC, IPS board) — done 2026-12-17, not committed

- dsPIC30F2010/4013 (`crates/dspic`, port of the ips Python model; identical to mdb traces and
  the Python model over 4 s of Pilot.hex).
- PIC mid-range core + peripherals (`crates/pic`) for 11 devices: PIC12F629/675/683,
  PIC16F628/628A/676/72/73/84A/877A/887. Verified against mdb via `tools/mdb` (27 golden cases,
  hashes in `crates/pic/tests/golden`). Datasheet kept where mdb differs (analog pins read 0,
  unimplemented RAM reads 0). Assumed: USART timing, WDT/SLEEP, EEPROM 4 ms.
- Parts: `picmid` (11 models), HD44780 LCD 1602/2004 (`lcd`), TLP250 (`tlp250`), IRF3205 nmos
  model. LCD contents flow Mixed::screens → wasm takeScreens → Chunk.screens → symbol.
- IPS inverter example: `apps/web/src/examples/ips.ts` (save it as a file with
  `WRITE_EXAMPLES=<path> npx vitest run src/examples/ips.test.ts`). Pilot.hex is not copied into mcusim.
- Found while running Pilot.hex: the firmware detects the LCD by reading D7 (RD0) as an input,
  so the HD44780 model needs its data-pin pull-ups (added).
- Instruments-as-parts plan: `docs/INSTRUMENTS_PLAN.md` (next, after phase 7).
- Fixed a lost-wake bug in Mixed::apply_due (wake matched by its queued time, not the landed step time); it froze the dsPIC at ~3.35 s in the IPS example. With the fix Pilot.hex shows "Inv Ready" from 3.5 s.

## Instruments, part 1 (2026-12-17)

- Built: function generator (engine `functionGenerator` element with live inputs, phase-continuous
  frequency change, corner breakpoints), voltmeter, ammeter, frequency counter (readings on the
  part, from the trace buffer), instrument panel framework (dock tab per instrument, desktop
  floating windows, open on Run, `Schematic.panels` saved outside undo).
- Also fixed: `parseSI` rejected `50 %`, `90 °`, `2 /s` (sine phase/damping fields were affected).
- Checks: check:rust, lint, tsc, vitest 222, e2e 17/17 all pass. Uncommitted.
- Next: scope, logic analyser and virtual terminal as parts; then pattern generator, wattmeter.

## Instruments part 2 and popular parts (2026-12-17, overnight)

- Scope part (`scope`, A–D + REF, per-channel V/div, AC/DC, trigger) and logic analyser part
  (`logicAnalyzer`, D0–D7, thresholds) with floating panels. e2e `scope-parts.spec.ts`.
- `apps/web/src/parts/popular.ts`: ~45 fitted presets (BJT/MOSFET via `bjtFit`/`mosFit` from
  datasheet figures; op-amps, LM339, regulators). Palette search by type number ("Matching types").
- `apps/web/src/parts/discrete.ts`: Darlington (TIP120/122/125/127, BC517), ULN2003A/ULN2803A,
  optocouplers (PC817, EL817, 4N35, 4N25). Tests `popular.test.ts`, `drivers.test.ts`,
  e2e `drivers.spec.ts`.
- Toolchains: STC8 SDCC 4.5.0 (Arduino board manager) compiles; PlatformIO 6.2.0 present with
  no platforms; CH32/PY32 left for Windows then (both run since 2026-12-22).
- Checks: rust check, lint, tsc, vitest 322/322, e2e 21/21. Nothing committed.

## Instruments part 3 (2026-12-18)

- Virtual terminal part (`terminal`): engine `serialTx` element (crates/engine-core/src/devices/serial.rs),
  RX decoded from voltages (`lib/uart.ts`); e2e talks to the Uno echo firmware at 500 kbaud by pins.
- Logic decoders UART/SPI/I2C (`lib/decoders.ts`) on the logic part; e2e decodes SPI and TWI between
  two Unos running the AVR test firmware.
- Pattern generator (`patternGen`, engine chip `pattern`, digital/pattern.rs) with a bit-table panel.
- Wattmeter (`wattmeter`): P, VA, PF.
- Fixes: older files with missing new params now load (defaults); terminal keeps sending with its
  panel closed; digitize takes the first decided level when the window starts before the data.
- Checks: rust check, lint, tsc, vitest 343/343, e2e 26/26 (pattern e2e also rerun 3× after a fix). Nothing committed.
- STM32 / ESP32 emulation not started (PLAN phases 10, 11).

## Phase 8 displays and modules (2026-12-18, part 2)

- MAX7219 (`digital/max7219.rs`, part `max7219`): 1–8 cascaded matrix or 8-digit 7-seg modules.
- TFT (`digital/st77xx.rs`, part `tft`): ST7789 2.8" (user's own panel: 3-wire 9-bit SPI, as
  ~/Desktop/MTK_SDI_Display_Test/ST7789_SDI.cpp), ILI9341 2.4/2.8/3.2", ST7735 1.8". Colour screens
  send only the changed rectangle (base64 RGB565); `lib/screens.ts` merges into an RGBA frame.
- GLCD (`digital/glcd.rs`, part `glcd`): KS0108 parallel, ST7920 serial graphics mode.
- RTC (`digital/rtc.rs`, part `rtc`): DS1307 / DS3231, starts at the computer's local time (client stamps START).
- OLED (`digital/ssd1306.rs`, part `oled`): SSD1306 128×64 on I2C, write only; panel lit only after
  8Dh 14h and AFh. Example `stc8-oled-face` (`firmware/stc8/face.c`, bit-banged I2C on P3.2/P3.3,
  button on P5.5 with PxPU, a press latched by the INT3 flag). The face is computed, not bitmaps: a mood is a row of `MOOD`, `aim` adds
  its movement, `step` eases towards it.
- Motors (`digital/motion.rs` servo + stepper; DC motor analog in `parts/motors.tsx`).
- Engine fixes: AVR SPI at clk/2 lost SCK edges (now per-cycle ticks while fast SPI runs);
  unconnected chip outputs / open-ended analog switches crashed the run; pattern text "0B" was read
  as an empty binary number (now 1–2 hex digits are always hex).
- Test firmware added in crates/avr/tests/firmware: tft3.c, tft4.c (+ tft_draw.h), rtc.c, glcd_st.c, glcd_ks.c.
- Known: bit-banged SPI into a TFT is slow (~150 px per wall second); a digital fast path would help.
- Nothing committed.

## Phase 8 rest + Phase 9 (2026-12-18, part 3)

- Phase 8 leftovers: sensors (`parts/sensors.tsx`; engine `variable` element = live-input R/V/I;
  `digital/sensors.rs` HC-SR04 + DHT11/22), slider parts generalised (`PartDef.slider`), HUB75
  (`digital/hub75.rs`, `parts/hub75.tsx`). Firmware: sensors.c, hub75.c.
- Phase 9: `devices/thyristor.rs` (SCR/TRIAC/DIAC/PUT latching device, `Solution::internal`),
  `parts/thyristors.tsx`, `parts/special.tsx` (IGBT, UJT = PUT + divider, tunnel diode),
  `parts/linear.tsx` (in-amp, LF398, VCO; `digital/vco.rs`), solar panel in sensors.tsx,
  `parts/gatedrivers.tsx` (IR2104, IR2110).
- Engine fix: Newton current tolerance has a round-off floor (4·ε·Gmax·Vmax) — bootstrapped half
  bridges never converged before (tests/convergence.rs). All ngspice golden tests unchanged.
- Rule from the user: always start the next phase without being asked (memory updated).
- Next: Phase 10 (STM32F103/F401). Nothing committed.

## Phase 10: STM32F103 / F401 (2026-12-18)

- New crate `crates/stm32`: Cortex-M3/M4F core (Thumb-2, DSP, FPv4-SP, NVIC, SysTick, DWT,
  faults), chip.rs (F103C8/CB, F401CC/CE memory map, RCC/PLL with clock epochs, flash iface,
  GPIO+AFIO/SYSCFG, EXTI, timers, USART, SPI, I2C v1 master, ADC), image.rs (ELF/HEX/BIN).
- Test firmware built with clang + rust-lld (no GCC; user wants no Homebrew toolchain installs):
  `crates/stm32/tests/firmware/build.sh` → selftest-m3/m4 (core) and chip-f103/f401 (peripherals).
- Engine bridge `engine-core/src/digital/stm32.rs` (picmid scheme, time in seconds, windows
  2 µs–1 ms); firmware string = Intel HEX text or `base64:<ELF/BIN>`.
- Web: `bluePill` / `blackPill` board parts (boards.ts pillBoard, boardArt.tsx PillArt),
  `lib/firmware.ts` (HEX/ELF/BIN sizing from 0x08000000, file loader), PropertiesPanel accepts
  .elf/.bin for parts with `binary: true`. Tests: `parts/stm32.test.ts`, e2e in `mcu.spec.ts`.
- Assumed (not hardware-checked): F4 AF table, pill pin rows, PC13 LED 1 kΩ, cycle counts.
- Not done: DMA, timer slave/encoder modes, I2C slave, USB, RTC/BKP, I2C chip-level firmware test.

## Phase 11 groundwork: ESP8266 / ESP32 (2026-12-18)

- Toolchains already on the machine (Arduino IDE, no install needed):
  `~/Library/Arduino15/packages/esp8266/tools/xtensa-lx106-elf-gcc` (ESP8266, LX106, call0 ABI)
  and `~/Library/Arduino15/packages/esp32/tools/esp-x32` (ESP32 LX6, windowed ABI); cores
  esp8266 3.1.2 and esp32 4.0.0.
- ROM licence: the Espressif mask ROM (ESP8266 0x40000000, 64 KB) is not distributed by the
  Arduino cores and has no licence that allows redistribution. Plan: never ship or load a ROM
  dump; implement the ROM entry points the cores call (ets__, uart__, SPIRead/Cache_Read_Enable,
  memcpy family, …) natively ("HLE") at the addresses in the cores' linker scripts
  (`tools/sdk/ld/eagle.rom.addr.v6.ld`: addresses are interface facts, nothing copied).
  The esp8266 Arduino core is LGPL-2.1: read for behaviour only, copy nothing.
- Order: ESP8266 first (single core, no register windows, no FPU), then ESP32 (windowed
  registers, two cores, FreeRTOS from the user's image).
- Done (2026-12-18): `crates/xtensa` LX106 core, verified by tests/firmware/selftest (gcc-built,
  equals host). Key finding: the lx106 toolchain's libgcc lacks __udivsi3/__mulsf3/… (they are
  ROM addresses in eagle.rom.addr.v6.ld) → the ESP8266 chip must implement them as ROM HLE.
- Done (2026-12-18): `crates/esp8266` chip (image.rs ELF/esptool/Arduino .bin, uart.rs, rom.rs
  native ROM ~57 entry points + ROM-vector interrupt dispatcher with host-saved context,
  chip.rs memory map/GPIO/IO_MUX/GPIO16/FRC1/FRC2/DPORT CPU2X/WDEV_NOW). Verified by
  tests/chip.rs running tests/firmware/chip.c (ELF and .bin; stub replaces eboot). Xtensa core
  got: Bus::take_edges, interrupt entry is its own step, save/restore_context, pending, intclear.
- Done (2026-12-18, later): generic bridge `digital::ahead::Ahead<M: Machine>` (STM32 and
  ESP8266 share it); `digital/esp8266.rs`; HSPI master (`esp8266/src/spi.rs`); boards NodeMCU,
  D1 mini, ESP-01, ESP-01S (boards.ts/boardArt.tsx/registry.ts, e2e fixture nodemcu-echo);
  the Arduino/NONOS SDK path: eFuse values, flashchip pointer, RTC awake bit, SPI0 direct flash
  commands, xtos setters, ets_task/post/run, ets_vprintf, lldesc_build_chain, analog I2C regs,
  PHY ROM table of native stubs, FRC2 alarm interrupt 10, poll_interrupt latches edges. A real
  Arduino sketch (`esp8266/tests/firmware/arduino/blink`, built by build.sh into
  target/arduino, never committed) prints, ticks on delay() and echoes serial; tests
  `esp8266/tests/arduino.rs` and engine-core `esp8266.rs` skip when it is not built.
  Dev aid: `cargo run -p esp8266 --example esprun -- <bin> [s]`, `TRACE=1` lists ROM calls.
- Done (2026-12-18): ESP32. `xtensa` now has configurations (`config.rs`: LX106, ESP32 LX6),
  windowed registers (`window.rs`), FPU (`fpu.rs`), MAC16 (`mac16.rs`), booleans, divides, levels
  2-7, and `rt.rs` (libgcc / libc ROM functions by name + printf, shared by both ESP ROMs).
  Core self-test also built with xtensa-esp32-elf-gcc (selftest32.*). New crate `crates/esp32`
  (PRO CPU only): image.rs (ELF, app image, merged .bin; DROM/IROM page map), chip.rs (memory
  map, interrupt matrix, clocks 80/160/240, UART0-2 reusing `esp8266::uart`), gpio.rs (IO_MUX
  - GPIO matrix), timg.rs (timer groups), rom.rs (windowed-ABI HLE; addresses in rom_addr.rs
    generated from IDF esp32.rom*.ld). Test program `esp32/tests/firmware/chip.c` (build.sh:
    gcc + esptool elf2image). Bridge `digital/esp32.rs`, board "ESP32 DevKit V1" (`esp32devkit`),
    web test `parts/esp32.test.ts`, e2e in `mcu.spec.ts` (fixture esp32-devkit.mcusim.json).
- Done (2026-12-18, later): Arduino-ESP32 sketches boot (ESP-IDF 5, SMP FreeRTOS on both
  CPUs). Added: APP CPU (cores take turns by cycle count; per-CPU matrices, MMU tables, GPIO
  int enables), flash MMU table registers, SPI1 flash controller + W25Q32-like chip
  (`spiflash.rs`), RTC slow clock / time / calibration, RTC_CNTL STORE4/5 and
  g_rom_flashchip seeded as the bootloader leaves them, MD5 (`md5.rs`), crc32, regi2c, cache,
  GPIO matrix/pad, xtos ROM functions; full ROM name table (`tools/rom_addr.py`, ~1 790
  entries). xtensa: per-instruction window overflow check (IDF's SPILL_ALL_WINDOWS needs it),
  region protection (`region.rs`). esp8266::uart: REF_TICK clock (CONF0 bit 27), `tx_idle`.
  Tests: `esp32/tests/arduino.rs`, engine-core `esp32_runs_an_arduino_sketch_in_a_circuit`,
  e2e "boots an Arduino sketch" (all skip when target/arduino-esp32 is missing; build with
  `crates/esp32/tests/firmware/arduino/build.sh`). Board: GPIO3 10 kΩ pull-up (USB-UART bridge).
  Web: `live.ts` now runs every MCU (not only ATmega328P) in real time.
  Debug runner: `cargo run --release -p esp32 --example esp32run -- <bin> [s]` with TRACE /
  TIMES / HIST / REGS / PEEK env vars.
- Not done for ESP32/ESP8266 (next work): I2C, SPI2/3 (ESP32) / HSPI tests, LEDC/PWM, ADC/DAC,
  RMT, watchdogs, Wi-Fi/BT. STM32: DMA, timer slave modes.
- Next: those peripherals, then Phase 12 (sharing and polish).

## Phase 11 peripherals: ESP8266 / ESP32 (2026-12-18, later session; not committed)

- Owner's way of working this session: Opus 5.5 sub-agents implement, the main session reviews.
- ESP8266: Wire (bit-banged) and SPI (HSPI) needed no model change; FRC1 without auto-reload
  now wraps (analogWrite hung before); SAR ADC on TOUT (`esp8266/src/sar.rs`, pin `A0`, index 17),
  boards' A0 divider 220k/100k in `registry.ts`. Sketches in `esp8266/tests/firmware/arduino/`
  (i2c, rtc, spi, shift595, pwm, adc), tests `esp8266/tests/{i2c,spi,pwm,adc}.rs`.
- ESP32: `i2c.rs` (I2C0/1 master), `spi.rs` (SPI2/SPI3 master), `ledc.rs`, `analog.rs` (ADC1/2,
  DAC1/2), LACT in `timg.rs`. GPIO matrix takes any peripheral signal (`System::signal`).
  Sketches in `esp32/tests/firmware/arduino/` (i2c, rtc, spi, shift595, max7219, pwm, adc,
  timing), tests `esp32/tests/arduino_*.rs`, circuit tests in `engine-core/tests/esp32.rs`.
  Build all: `crates/esp32/tests/firmware/arduino/build.sh` (and the esp8266 one).
- Defects found by real sketches and fixed: LX6 unaligned loads/stores must not trap
  (`Config::unaligned`); micros()/millis() were 0 (LACT + ROM ticks from RAM g_ticks_per_us_*);
  FreeRTOS tick wrong after Serial (matrix sources parked on internal CPU interrupt 6);
  `Ahead` froze a chip whose ADC sample fell exactly on a commit; I2C NACK handling.
- Engine: `IoDrive::Analog(u16)` / `esp8266::Drive::Analog` (DAC pins).
- Checks at end: check:rust ok (254 tests), lint ok, vitest 392, build ok, e2e 34/34 with
  `--workers=3`. With default workers on this Mac 1–3 tests time out at random under CPU
  contention (each passes alone); consider a workers cap or longer timeouts.
- Deferred by the owner: I2S (later). Still not modelled: RMT, MCPWM, watchdogs, Wi-Fi/BT,
  I2C/SPI slave modes, SPI DMA. The open-drain "reads low until reported" fix is ESP32 only.
- Next: Phase 12 (sharing and polish), or I2S when the owner asks.

## Audit and fixes (2026-12-18, same session; not committed)

- Full audit by six read-only agents (analog, digital+wasm, esp, 8-bit, stm32, web). The ten
  most severe findings were fixed by Opus agents, each with a regression test; see the row
  "Audit fixes of 2026-12-18" in ARCHITECTURE.md. New crate `crates/ihex` (shared HEX parser).
- Dock logic analyser thresholds now follow the lowest `vcc` in the circuit.
- Checks after the fixes: check:rust 270 tests, lint, vitest 413, build, e2e 34/34 (--workers=3).
- Audit findings NOT yet fixed (medium): STM32 SPI OVR never clears, sleep-on-exit / WFI double
  wake, timer ARR=0 storm, CCxIF on disabled channels; AVR fast PWM OCR=TOP stays low, ICF1 in
  ICR-TOP modes; dsPIC PWMIF only on IFS2 read, unbounded warnings; ESP ets_delay_us deadline
  per CPU not per call, double-exception halt offset 0x70 on the LX6 (should be cfg.double);
  pulse source misses an edge on a period boundary; behavioural source inf/NaN at the zero
  start; HD44780 4-row shift, RST floating low on TFT/GLCD, DS3231 alarm flags when polled;
  web: Ctrl+C swallowed, label "GND" grounded by the engine only, silent autosave failure,
  worker errors not surfaced.
- Optimisation candidates (only the PIC one was measured: 3 M cycles in 6.1 s vs AVR 39 ms):
  PIC step loop (Regs clone / Vec / string scan per cycle), worker tick always waits 16 ms
  (runner.ts), ESP32 irq_lines recomputed per instruction, Newton rebuilt per advance,
  digital queue Vec::remove(0), STM32 pin lookup scans, firmware re-validated per edit.
- e2e: under load 1–3 tests still time out; playwright.config.ts untouched (owner undecided).

## Audit round 2 and optimisations (2026-12-18, same session; not committed)

Supersedes the "not yet fixed" list above.

- **Medium audit bugs: fixed** (six Opus agents, each with a failing test first). See the
  ARCHITECTURE.md row "Audit fixes of 2026-12-18, second round" for the list and what is assumed.
  Full check after it: check:rust 299 tests, lint, vitest 429, build, e2e 34/34 (workers=3).
- **Optimisations: done** (six Opus agents, measure → change → re-measure, reverted when < ~10 %).
  ARCHITECTURE.md row "Optimisations of 2026-12-18". Benchmarks kept in the repo:
  `crates/pic/examples/picbench.rs`, `crates/stm32/examples/bench.rs`,
  `crates/engine-core/tests/{bench_transient,mixed_bench}.rs` (ignored tests).
  ESP: `esp32run` / `esprun` examples on the built sketches, count host instructions.
- **Still open, found on the way (not done, owner not asked yet):**
  - ESP32: a CPU in WAITI still steps once per instruction of the other CPU (`run_until`,
    `bound = other.cycles + 1`): about half the loop iterations in the spi sketch.
  - `crates/engine-core/src/expr.rs` `Env::eval` allocates a gradient Vec per AST node per stamp:
    ~70 % of a B-source benchmark is malloc/free.
  - Possible bug, unverified: DC operating point of a chain of >= 9 Level-1 CMOS inverters fails
    with SingularMatrix; `Newton::operating_point` returns on a Singular first solve without
    trying gmin / source stepping.
  - Web: the T-junction loop in `connectivity()` (wires × points), ~19 ms at 400 parts.
  - Browser worker: nested setTimeout(0) clamps to ~4 ms, so a behind run uses ~75 % of a core.
  - PIC: sleeping with WDT off under `run_steps(u64::MAX)` now returns with cycle == u64::MAX.
- e2e worker count / timeouts: still the owner's decision. I2S deferred by the owner.
- Owner installed the Superpowers (offered) and caveman (user scope) plugins; CLAUDE.md and the
  owner's direct instructions win over them (no commits unless asked, Bengali to the owner).
- Update: the inverter-chain DC failure is FIXED (`Newton::operating_point` tries gmin and source stepping after a singular first solve; test `long_cmos_inverter_chains_reach_the_operating_point`). Still open: `transient.rs` stops a step at once on Singular.
- Update 2: also DONE: transient retry on a singular step, expr.rs gradient stack, ESP32 WAITI nap
  (`irq_epoch` in chip.rs), connectivity row/column index, MessageChannel zero-delay tick
  (`apps/web/src/engine/schedule.ts`), `workers: 3` in playwright.config.ts (ARCHITECTURE.md row
  "Follow-ups of 2026-12-18"). Still open: capacitor-less / <= 1 fF inverter chains fail a transient
  with NoConvergence / TimestepTooSmall (step-error check counts an instant jump on a node with no
  capacitor as truncation error; unverified how common); the running ESP32 CPU's own step is now the
  main cost; PIC `run_steps(u64::MAX)` edge; I2S (owner: later).

## Phase 12 + UI restyle (2026-12-18, same session; not committed)

- Done by Opus agents, reviewed by Fable: export SVG/PNG/PDF (`lib/export/`), notes
  (`editor/notes.ts`), share link in URL fragment (`lib/share.ts`), chip picker
  (`parts/chipIndex.ts`), examples library (21, `src/examples/`, card dialog), UI restyle to the
  owner's own design (File menu, centred run cluster with Step/Auto/Max, movable `ToolPanel`s,
  Common palette group + counts, fixed-size net flags `parts/netFlag.ts`, no voltage badges, brand
  blue #1967f8, rounded tokens, file name without extension). See ARCHITECTURE.md rows
  "Phase 12 (share and polish)" and "UI restyle to the owner's design".
- Engine: capacitor-free inverter chain transient fixed to 51 stages (61+ still NoConvergence);
  555 large-R astable/monostable fixed (`timer555.rs` SNAP = HOLD/10).
- Checks: check:rust pass, lint pass, vitest 589, build pass, e2e 48/48 (2 specs fixed by hand:
  export colours, notes dblclick force).
- Open / owner decisions: public/private share (database account), feedback form destination,
  Ctrl/⌘+O/S shortcuts (not present), owner's missing logo/section reference image, dark accent
  now blue (owner had said dark was fine), `astable-555` example still 1k/10k/47µF, file/example
  open does not fit the view, I2S deferred, licence unconfirmed.

## UI round 2 (2026-12-18, later; not committed)

- See ARCHITECTURE.md rows "UI round 2" and "Transient start mode". Brand colour back to copper
  (#b85a1b), single source `apps/web/src/lib/brand.ts`. First load is an empty document.
- Checks after everything: check:rust pass, lint pass, vitest 664, build pass, e2e 57/57.
- Next (owner asked): a large example library of our own circuits. Needs new parts first (fuse, buzzer,
  photodiode, PIR, gas/soil sensors, solenoid, RGB LED, bar graph, SSR, LDO, reference, …) and
  own-written firmware for the MCU ones.
- Open: dsPIC DIP pinouts unverified; MCU supply/reset pins are no-connect; README not updated;
  feedback destination; public/private share (database); licence; I2S.

## Examples library (2026-12-18, later; not committed)

- 179 examples, 13 categories; see ARCHITECTURE.md rows "Examples library" and "Transient
  truncation control with coupled inductors". Subjects follow the owner's topic list; all circuits,
  text and firmware are ours.
- Open: two-inverter RC oscillator does not start (engine); floating sub-circuits unsolvable (no
  gmin to ground); motor + flyback rings slowly (needs damping in the motor model); transformer
  default secondary resistance unrealistically low (proposal: own rs or k 0.99); dsPIC DIP pinouts
  unverified; after opening an example focus returns to the File menu button so Space opens the
  menu instead of running; label flag overlaps the Uno designator in avr-lcd-hello.

## Engine and parts round, 2026-12-19

Details are in the `ARCHITECTURE.md` decision rows dated 2026-12-19. Nothing is committed.

- Floating nodes: `Device::dc_links()` + `circuit.rs::floating_nodes`; gmin only on nodes with no DC path to ground.
- Two-inverter RC oscillator: round-robin chip settle at t = 0 (`digital/mixed.rs`); `LogicInput` device with piecewise-linear clamps (3.3 V parts treated as 5 V tolerant: assumed).
- Long capacitor-less chains (61 to 200 stages): `Newton::pseudo_transient` after gmin stepping fails.
- Motor: loss resistor across the armature inductance (`parts/motors.tsx`). Transformer: winding resistance from Q = 50 by default, new `rs` (`parts/registry.ts`).
- MCU reset and supply pins work (`power: {reset, vdd, vss}` on the logic element, `parts/mcuPackage.ts`, `tests/reset.rs`). Brown-out levels are assumed family minimums. Oscillator pins carry no signal.
- Pinouts checked against datasheets: dsPIC30F2010 (pins 17/18 fixed), dsPIC30F4013, PIC16F887 (list rotated, fixed). ATmega328P and the other PICs are not checked against PDFs.
- Board designators sit inside the frame (`designatorAt`); every part with elements reports pin currents (`pinCurrents.test.ts`).
- A loaded document moves focus to the canvas (`canvasTakesFocus`).
- Open: I2S (deferred by the owner), ESP8266 EN pin, minimum reset pulse width, Gear-2 on long chains.

### Later the same day

- MCU pin current goes through VDD/VSS when wired; `PowerPins.enable` (ESP8266 EN/CH_PD); `Logic::min_reset_pulse()`; a `crystal` on the oscillator pins sets the clock (AVR, PIC only; `PowerPins.osc`).
- All PIC DIP pinouts and the ATmega328P checked against datasheets (`parts/pinouts.test.ts`). Still from memory: 555, IR2104, IR2110, TLP250, 1602 header.
- Geometry 3: `editor/pinoutFix.ts` keeps old wires on the same-named pin of dsPIC30F2010 and PIC16F887.
- Open: crystal clock for dsPIC/STM32/ESP, inspector does not show the clock in use, no ESP8266 transient test with EN low, I2S.

### Model limits, sourced values and sweep (2026-12-19)

- Brown-out from fuses / config words, flash kept across reset (`Machine::keep_flash_of`), per-part 5 V tolerance of logic inputs, op-amp supply current through the rails, sourced quiescent currents and pull-ups (`parts/models.ts`, `BOARD_PULL_UPS`).
- Geometry 4: Blue/Black Pill top row mirrored, DS1307 header has 7 pins.
- Fit to view keeps clear of the floating tool panels (`lib/fitView.ts`).
- Screenshot sweep of every example while it runs: `npm run e2e:sweep` (13 category tests, images in `apps/web/test-results/examples-sweep/`).

### Drawings, pins and titles (2026-12-19, last round)

Details are in the `ARCHITECTURE.md` rows of the same date.

- MAX7219: FC-16 is the default wiring (`avr-matrix-clock` firmware rebuilt for it), five-pin headers on both sides with pass-through VCC/GND/CS/CLK, slim strip on the left and pin names outside on the right. Geometry 5 keeps the old mapping in old files.
- Labels: one placement rule for every part (`designatorAt`, `parts/ink.ts`); ground symbols show no id; a sensor's slider sits under its value text. Tests: `parts/labels.test.ts`, `examples/layout.test.ts`, `examples/prefixes.test.ts`.
- Every example shows its title on the canvas, and a one-line hint where the action is not obvious (`examples/title.ts`, 20 hints).
- Board and module drawings are the detailed line art again (USB, jack, chips, crystal, coin cell, motor bodies). An earlier round had flattened them to bare frames without the owner asking; they were restored from a snapshot. The character LCD keeps its compact look (owner's reference).
- Displays (LCD, GLCD, TFT): pins leave the bottom edge and the board hugs the screen (`parts/displayLayout.ts`).
- ESP-01 / ESP-01S: one row of six terminals `GPIO0 GPIO1 TX RX GPIO2 GPIO3` (owner's choice, not the real 2x4 header); GPIO1/TX and GPIO3/RX share a chip pin; supply, enable and reset are internal. Geometry 6 migrates old files.
- Connector pins: one shared definition (`PIN` in `parts/outline.tsx`), lead 20 units on every part (`parts/pins.test.ts`).
- Checks after this round: check:rust, lint, vitest 2757, build, e2e 58/58, sweep 13/13; all 179 screenshots looked at.
- Working rule from the owner: do exactly what was asked; when the scope is unclear or something would be removed or simplified, ask first and report removals separately.
- Open: I2S (deferred by the owner); MAX7219 side-panel options (columns, rows, colour) were raised and put on hold; header orders of FC-16, DS3231, DOIT and Blue Pill boards are de-facto, not from maker documents.

### Board leads, MAX7219 supply, legibility (2026-12-19, later)

Details are in the `ARCHITECTURE.md` rows of the same date.

- Canvas zooms out to 10 % (`MIN_K` in `components/EditorCanvas.tsx`).
- Board header pins end on a lead outside the board edge (`leadsOut()` in `parts/boards.ts`; `BoardPin.pad` keeps the pad for the art). The lead ends on the first grid point at least 20 units outside: Uno 20, Nano 27, the others 30. The Pro Mini's inner A4–A7 pads stay inside the board (no free edge place). Geometry 7 migrates old files; `correctionOf` now composes every correction after a file's revision.
- MAX7219: with VCC and GND both wired the module runs from those pins and is off below 4.0 V (datasheet operating range; the exact under-voltage behaviour is assumed). Otherwise the "Supply when VCC is not wired" setting applies.
- Legibility: shared sizes in `parts/outline.tsx` (`TEXT`: id 12, value 10, pin 9; `PIN`: stroke 1.4, ring 3), pin names in `--muted`, value text in `--part`, example title 18 with hint 14. Outline widths were already 1.5 or more and did not change. One exception: header names on six-module seven-segment MAX7219 boards are 8.75.
- Checks: check:rust, lint, vitest 2767, build, e2e 58/58, sweep 13/13; all 179 screenshots looked at. Not viewed in a browser: the dark theme, and boards that no example uses (Nano, Pro Mini, Black Pill, D1 mini, ESP32 DevKit, ESP-01).

### Copper pins, size-11 names, wider MCU packages (2026-12-19, last)

This replaces the "Legibility" sizes of the section above. Details are in the `ARCHITECTURE.md` rows "Darker part text, heavier outlines, copper pins", "Board text clear of drawn features" and "Wider MCU packages for readable pin names".

- Sizes in `parts/outline.tsx`: `TEXT` id 12, value 10, pin 11, number 11, title 8; `PIN` lead 20, stroke 2, ring 3, name 11, gap 4. Outlines: `PartView` 2, module `Frame` and `ChipBox` 2.4 (`BOX_STROKE`), board edge 2.6.
- Pin leads and rings of boards, chips, modules and displays (`LEADED`) use `--pin-lead` (`app/globals.css`): dark copper, about 9.1:1 on the light surface and 4.8:1 on the dark one. Schematic symbols keep ink terminals. Pin names, pin numbers and board art text use `--part`. Wire thickness did not change.
- Board pin names stay inside the board (owner's choice), at the per-board sizes of the `NAME` table in `parts/boardArt.tsx`: Uno and ESP32 DevKit 11, the smaller boards 7.6 to 9.2. Known exceptions are listed in the tests (`KNOWN`: ESP32 inner-row names under the module outline, Pro Mini D6 on the chip; `CROWDED`: the Nano designator check is skipped, 4 skipped tests).
- MCU packages are wider so every pin name is 11 (`dipX()` in `parts/chips.ts`): ATmega328P and most PICs 120, PIC12F629 and both dsPICs 160. `boxNameSize` is gone. Geometry 8 migrates old files; a cut-back wire now steps past another pin's new place, and a one-step stub that ends on such a place is dropped with its label following the pin.
- Chip pin numbers sit above their lead, between ring and body, at 11; a test keeps them 1 unit clear of leads and rings.
- Still small: the package name inside a chip (8), and on the narrow 8- and 18-pin PICs the left and right names of one row come close.
- Checks on the final tree (`final9.log`): check:rust, lint, vitest 3092 passed and 4 skipped, build, e2e 58/58, sweep 13/13; all 37 contact sheets looked at. Not viewed in a browser: the dark theme in the app, and boards that no example uses.
- Assumed, not verified: the stub rule above is exercised only by the PIC16F887 revision-2 fixture.

### Pages deploy, chip parts, MAX7219 default, blue brand (2026-12-19, after the first push)

This supersedes two statements above: the brand is no longer copper `#b85a1b`, and FC-16 is no longer the MAX7219 default. Details are in the `ARCHITECTURE.md` rows of the same date.

- The repository is on GitHub (`origin`, branch `main`). `npm run build:pages` makes a static export under `/mcusim` (`PAGES_BASE_PATH` in `apps/web/next.config.ts`; Cache Components are off in the export because Next does not export with them); `.github/workflows/pages.yml` deploys it. The favicon is inline in `app/layout.tsx` (the `app/icon.ts` route could not be exported).
- New parts beside the boards: `stm32f103c8` (LQFP-48), `esp12f`, `esp32wroom`, drawn as two-sided boxes with the real pad numbers; they share the boards' engine bridge. Assumed: all three pinouts are written from memory, not checked against the datasheets; supply currents and the STM32 reset pull-up too. Not modelled: VBAT, VDDA/VSSA, BOOT0, the ESP flash pads, the ESP-12F LED.
- The two "soon" palette placeholders are gone.
- MAX7219: new dot-matrix parts default to the Generic wiring (DIN left, DOUT right). Geometry 9: a file of revision 5 to 8 without the setting stays FC-16. `avr-matrix-clock` uses Generic; its firmware (`matrix.c`) now sends the rightmost matrix first and no longer suits FC-16.
- `BRAND` is `#0771FA`; light `--accent` is the brand mixed 97 % with black so white text on it passes AA (4.76:1, calculated). `--pin-lead` is fixed copper (`#71350c` light, `#c16b39` dark) and does not follow the brand.

### Red selection and hover, wire picking, net label shape (2026-12-19, not committed)

Details are in the `ARCHITECTURE.md` rows "Selection and hover in red on the whole canvas" and "Net label: small flag, name outside".

- Selected and hovered items are red (`--selected`: `#d11a1a` light, `#ff5a5a` dark; contrast calculated, not measured). The class `marked` (`MARKED` in `parts/symbols.tsx`) points `--part`, `--pin-lead`, `--pin`, `--muted`, `--faint`, `--wire` and `--note-ink` at it, so parts, wires (`components/WireLine.tsx`), net labels and notes all follow. State fills (LED glow, screens) keep their colours. Export strips the class (`lib/export/dom.ts`).
- Hover is one state in `EditorCanvas` (mouse and pen only, select tool, no gesture). While running, operable parts (buttons, switches, sliders) do not hover.
- Still accent: the marquee, the wire being drawn, the wire tool's cursor ring, the ghost of a part being placed.
- Picking is `components/pick.ts`, used by click and hover. Order: operable part while running; a part's drawn body or pin end; a wire within 6 px (inside a part's padded area: the smaller of 6 px and 10 units); the padded area's part; a note. The padded rect carries `data-hit-pad`. Before, the padded area always beat wires, so a wire beside a part could not be picked (`e2e/wire-pick.spec.ts`).
- Net label (`parts/netFlag.ts`): an empty 20×12 flag at the pin, the name outside it at 11, never cut. Vertical labels keep turned text. The pin did not move, so there is no geometry revision; the netlists of all 179 examples are unchanged. `bodyCorners` now covers the name; the marquee takes a label only when its name is inside too. The shrink and ellipsis of long names are gone.
- Re-laid for the new label: voltage-divider, rc-time-constant, rc-lowpass, zener-regulator, common-emitter, opamp-inverting, schmitt-trigger, astable-555, charge-pump-doubler, triac-dimmer (one wire added), ultrasonic-distance, pic-pwm-filter, ips-inverter (parts moved apart).
- A wire colour `#428919` and a label colour `#426EFA` were tried and reverted at the owner's request.
- Checks on the final tree (`final16.log`): check:rust, lint, vitest 3156 passed and 4 skipped, build, e2e 65/65, build:pages, sweep 13/13; all 37 contact sheets looked at. Wire hover and select were tried in the built-in browser on the exported build (dark theme, `avr-blink`), before the label change.
- Not verified: hover on notes and labels in a browser, the light theme in a browser, touch devices. Weak spot: in `regulator-dropout` two `o_ldo` names sit side by side with a small gap.
- Left in place: a `text-accent` replacement in `lib/export/dom.ts` that no longer matches anything; the ips-inverter exception in `examples.test.ts` was not re-checked.

## Palette icons, stored probes, instrument parts removed, house schematic style (2026-12-19, not committed)

Verified by `check:rust`, lint, vitest (3814 passed, 4 skipped), build, e2e (66), the example
sweep (13 specs, 179 examples) and `build:pages`; every sweep picture was looked at.

- **Palette icons**: 24 px box, 1.5 px stroke; schematic symbols are framed on the body
  (`parts/iconFrame.ts`, generated table `parts/iconFrames.ts`, regenerate with
  `UPDATE_ICON_FRAMES=1 npx vitest run src/parts/iconFrames.test.ts`).
- **Left panel**: always shown on wide screens; the "Parts" toolbar button exists only where
  the palette is a drawer (narrow screens).
- **Lit LED**: the symbol's triangle is filled with the LED's own colour.
- **Fit on open**: 28 px screen margin, at most 150 %.
- **Probes are stored in the file**: `Schematic.probes` (scope, channels A to D, at most 4) and
  `Schematic.logic` (logic analyser, 16 channels), with `scopeSettings` and `logicSettings`.
  The canvas shows a round lettered marker per scope channel and a square numbered marker per
  logic channel (`components/ProbeMarkers.tsx`). The dock opens on Logic if the file has logic
  channels, else on Scope if it has probes.
- **Removed: the `scope` and `logicAnalyzer` part kinds.** Their settings (trigger, V/div,
  offset, coupling, decoders, thresholds) are in the dock (`components/DockSettingsBars.tsx`).
  Old files are migrated on load (`editor/legacyInstruments.ts`); the migration drops the REF
  input, floating instrument windows and a second instrument's settings.
  `docs/INSTRUMENTS_PLAN.md` still describes the removed parts.
- **House schematic style, all 179 examples**: one source at the left, a supply rail wire along
  the top, a ground symbol under each grounded pin, title of size 24, one or two `caption`
  lines under the circuit, stored probes or logic channels. `layout.test.ts` checks this for
  every example (`style <id>`). An example may keep supply net labels by stating why in
  `Example.supplyLabels`: all MCU and IPS examples, ten op-amp examples (feedback loops round
  V+), six sequential chip examples, `led-bar-graph`, `half-bridge`,
  `opamp-relaxation-oscillator`.
- **Changed behaviour to know**: the relay in `relay-driver` and `relay-flasher-555` is turned
  half a turn, so its coil pins are swapped (the coil is not polarised); MCU examples with a
  bus now open on the Logic tab (`avr-serial-echo` included); `ultrasonic-distance` window is
  120 ms; `divide-by-two` and `led-chaser-4017` lost an unused V1.
- **Assumed, not verified**: dark theme of the re-laid examples; only about 20 of the 179 were
  run with traces checked by eye. `switchInputs` is duplicated in `logic.ts` and
  `sequential.ts` (candidate for `kit.ts`).

## Feedback as a GitHub issue, About dialog, short README (2026-12-20, not committed)

Verified by `check:rust`, lint, vitest (3819 passed, 4 skipped), build, e2e (68) and `build:pages`.

- **Feedback** (dock bar): kind (Bug, Idea, Question, Other), optional title and message; Send
  opens GitHub's prefilled new-issue page in a new tab (`lib/feedback.ts`, URL kept under 7000
  characters). The app sends nothing. Removed: the contact field, the copy button and the
  `NEXT_PUBLIC_FEEDBACK_URL` setting with its mail and form targets.
- **About** (top bar, before the panel toggle; File menu on phones): version, maker name and
  GitHub handle, repository and issue links, engine state. Project constants live in
  `lib/project.ts`. `components/Modal.tsx` is the shared frame of these two dialogs only.
- **README** is now a short overview with a cover picture that follows GitHub's theme (`docs/cover-light.png`, `docs/cover-dark.png`); the former long feature text moved
  unchanged to `docs/FEATURES.md`.
- **Assumed, not verified**: a real issue submission on GitHub (labels for users without triage
  rights, the URL length limit).

## STC8G1K08A (2026-12-22, not committed)

- `crates/stc8` (core and peripherals), `engine-core/src/digital/stc8.rs`, part `stc8g1k08a`,
  examples `stc8-pot-dimmer` and `stc8-serial-button` (our own C, built by
  `apps/web/src/examples/firmware/stc8/build.sh` with SDCC and no libraries).
- What is verified, assumed and not modelled: ARCHITECTURE.md row "STC8G1K08A, 2026-12-22".
- Arduino sketch tests need `sh crates/stc8/tests/firmware/arduino.sh` once (output in
  `target/arduino/stc8`, never committed); without it they skip themselves.
- After reset every pin but P3.0 and P3.1 is a high-impedance input, as on the chip: a program
  that does not write PnM1 / PnM0 drives nothing.
- Checked again against the STC8G manual of 2025-03-04 (LCSC C915663): an interrupt now enters
  one instruction later, power-down waits IRCDB clocks, ET2 off clears Timer 2's request, and the
  run current follows clock and supply, and PxPU has its own resistance. Changed shared code:
  `PackageModel.run` may be a function of the part's parameters (`mcuPackage.ts`); a chip may
  have a second, stronger pull-up per `Io` pin (`Logic::strong_pull_up`, `Machine::strong_pull_up`,
  `IoDrive::StrongPullUp`; `mixed.rs` adds a `:spu` driver only for such a chip).

## PY32F002A (2026-12-22, not committed)

- In `crates/stm32` as `Family::Py32` with a Cortex-M0+ core (`Core::M0Plus`); parts
  `py32f002a` (TSSOP-20) and `py32f002al15s` (SOP-8, PY32F002AL15S6TU); examples
  `py32-pot-dimmer`, `py32-serial-button` and, on the SOP-8, `py32-sop8-chaser` (our own C in
  `apps/web/src/examples/firmware/py32`, built by its `build.sh` with clang and rust-lld, no
  libraries). Chip test firmware: `crates/stm32/tests/firmware/py32.c`
  (`TARGET=thumbv6m-none-eabi` in `build.sh`).
- What is verified, assumed and not modelled: ARCHITECTURE.md row "PY32F002A, 2026-12-22".
- Changed shared code: `Cpu::new` and `Scs::new` take a `Core`; `Variant` has a `package`;
  `stm32Chip` (registry.ts) takes the package model last; the chip index's peripheral patterns
  also match the PY32 function names; the EXTI register array grew to 9 words.

## CH32V003 (2026-12-22, not committed)

- Parts `ch32v003f4p6`, `ch32v003a4m6`, `ch32v003j4m6` (one die, three packages); example
  `ch32-knob-servo`. Engine: `Family::Ch32` in `crates/stm32`, with its own core: `rv.rs` (RV32E),
  `rvc.rs` (16-bit instructions, WCH's XW too), `pfic.rs` (interrupts, SysTick).
- A package pin may carry several pads (`package_pads`, `System::bond`): pins 1 and 8 of the SOP-8.
  The PY32's SOP-8 still models the first pad only; it could use the same.
- Arduino core (openwch/arduino_core_ch32 1.0.7): its macOS compiler is for Apple silicon only, so the
  owner compiled the sketches in `target/arduino/ch32` there. Both run right; they showed four I2C
  faults, now fixed (ARCHITECTURE.md row "I2C master of the STM32 family"). The core has no LICENSE
  file: copy nothing, commit no HEX built with it. Its `analogWrite` is 12-bit by default.
- Rebuild test programs: `CC=<LLVM's clang> crates/stm32/tests/firmware/build-rv.sh`.
- What is verified, assumed and not modelled: ARCHITECTURE.md row "CH32V003, 2026-12-22".

## STM8S003F3P6 and Nucleo-F446RE (2026-12-22, not committed)

- `crates/stm8` (core, chip), `engine-core/src/digital/stm8.rs`, part `stm8s003f3p6`, example
  `stm8-pot-dimmer`. SDCC 4.5.0 of the STC8 core (Arduino board manager) also builds for the STM8.
  Test programs: `SDCC_BIN=… crates/stm8/tests/firmware/build.sh`; comparison with uCsim:
  `crates/stm8/tools/gen_reference.py`.
- New crate `crates/st-periph`: the timer, USART, SPI and I2C models moved out of `crates/stm32`
  unchanged. The STM8 has the same peripherals with byte registers (`stm8/src/registers.rs`).
- STM32F446RE: `Variant::f446` in `crates/stm32` (extra peripherals, own pin functions, over-drive,
  PLLR). Board part `nucleoF446`, example `nucleo-toggle-button`.
- Owner's choices for the board drawing: like UM1724 figure 3, without the ST-LINK part and without
  the ST morpho headers. Only the ARDUINO connectors are terminals, so PC13 (USER button) and the
  other morpho-only pins cannot be wired; the USER button is drawn but never pressed.
- The manuals are in no repository folder; they come from st.com.
- What is verified, assumed and not modelled: ARCHITECTURE.md rows of the same names.

## CH32V003F4P6 EVT board (2026-12-22, not committed)

- Board part `ch32v003evt` (`boards.ts` CH32V003_EVT, `boardArt.tsx` EvtArt) after the owner's photo and
  WCH's schematic. All 28 header pins and the two LED pins of P4 are terminals; the header rows are
  drawn 0.2" apart with the inner column half a row lower, so that every pin has its own lead.
- `OnBoard.leds` in `registry.ts` now lists a board's LEDs (it was one `led`), and `memStart` sets
  where its programs are linked.

## Audit fixes (2026-12-22, not committed)

- Five bugs and two slow paths in the STM32, STM8 and I2C models; see the ARCHITECTURE.md row "Audit
  fixes of 2026-12-22". New test firmware: `crates/stm32/tests/firmware/clock.c`.
- Still slow: an STM32F446 at 180 MHz that never sleeps does not run in real time.

## Full audit and clearer names (2026-12-22, not committed)

- Unclear names (short fields, functions and variables) were renamed across the Rust crates and the web
  app; datasheet, SPICE and instruction-set names (`rd`, `CCR1`, `gm`, `IS`) stay. Nothing else changed:
  the results of all 188 examples and the drawings of every part are bit for bit as before.
- The audit's six bugs and four slow paths are fixed: the ARCHITECTURE.md row "Audit fixes of
  2026-12-22 (whole code base)". 12 of the 188 examples still run below their live speed, the switching
  converters at about 1 %: they take many thousand solver steps per simulated millisecond.

## Display test and settled points (2026-12-22, not committed)

- New example `avr-tft-test` (`firmware/avr/tfttest.c`): an Uno runs a display test on the 14-pin ILI9341
  module. The older 8-pin colour bar example is unchanged.
- `digital/settled.rs` and `Mixed::replay` skip the solver for edges that nothing slow takes part in; see
  the ARCHITECTURE.md row "Settled points and the display tests". A transistor, a 555, an op amp or a signal
  source anywhere in the circuit brings the old speed back.
- New part type `st7789-fpc`, the bare 14-pin panel, with the owner's pinout and ESP32 wiring (CS 19, SDA 23,
  SCK 18, RESET 21), and example `esp32-tft-panel` (`firmware/esp32/tft.c`, our own code, no library). A
  setting can now belong to some types of a part only (`ParamDef.types`).
- The owner's Arduino library https://github.com/chayanforyou/MTK_SDI_TFT needs transmit DMA, which the ESP32
  model now has. Build a sketch with arduino-cli and load its `.bin` into the DevKit.
- SPI to a display goes as whole bursts while no probe, meter or other part is on its clock and data nets
  (`digital/links.rs`, `digital/islands.rs`, `components/watched.ts`); see the ARCHITECTURE.md row "Serial
  bursts between chips". To add a sender: implement `Machine::set_links` and `take_bursts`; a receiver:
  `Logic::burst_inputs` and `shift_in`. STM32, PY32, CH32, STM8, STC8 and PIC still go edge by edge.

## Net labels by name, virtual terminal (2026-12-22, not committed)

- `editor/labelNames.ts`: what a net label's name does (ground, supply). `Connectivity.supplies` lists the
  labels that supply their net; the properties panel says what a label does.
- `parts/virtualTerminal.tsx` and `components/useSerial.ts`: the virtual terminal is the only way to a serial
  port (the owner's choice; the serial probe and TX/RX labels were tried and removed). The Serial tab shows
  only while a terminal is on the canvas; Scope and Logic always show.
- The five serial examples have a terminal joined by net labels "tx" and "rx", as the owner asked.
- The circuit is locked from Run to Stop; only `interactive` parts are operated (`e2e/run-lock.spec.ts`).
