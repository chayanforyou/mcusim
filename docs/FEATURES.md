# mcusim: what it does, in detail

The short version is in the [README](../README.md).

**Status: phase 12 (sharing and polish).** The engine solves DC operating points and
transients with a sparse LU and Newton–Raphson, checked against ngspice: R, C, L, coupled
inductors, diode / zener / LED (SPICE diode model), BJT (Gummel–Poon), MOSFET (level 1 and EKV),
JFET, controlled sources (E F G H), behavioural sources (B, expressions), quartz crystal, and
macro-models for op-amps, comparators, linear regulators and the 555. SPICE `.model`, `.subckt`
and `.param` text can be imported (File → Import SPICE); its models appear in the model list of
matching parts, its subcircuits as Subcircuit parts. Parts come with model presets (1N4148,
2N3904, 2N7000, LM358, TL072, NE555, 7805, ...) whose parameters can be changed per part; LEDs
light up with their current. The editor places, moves, rotates, flips and wires parts, names nets with
labels, has undo/redo, autosaves to the browser (IndexedDB) and opens/saves JSON files. Run
simulates in real time (pause, speed), colours wires by voltage and animates current. The scope
probe (`P`) adds net voltages and part currents to the scope's four channels A–D, each with its
colour and a round lettered marker on the canvas (hold, zoom, cursors, measurements, pop-out
window; per-channel volts/div, offset and AC/DC, and a trigger, saved with the circuit). While it runs or is paused the circuit is locked: parts, wires, net labels, notes and probes
cannot be selected, moved, added or deleted until Stop. Only live parts are operated: push buttons (hold), switches,
changeovers and the motion sensor (click), potentiometers and sensors such as the LDR and the HC-SR04 (drag).
A changed simulation setting restarts the run from t = 0 (a paused run stays paused). Digital parts run event-driven next to the analog solver with bridged pins: gates,
74HC/HCT and CD4000 chips (latches, flip-flops, counters, decoders, shift register, 7-segment
decoder, analog switches), a clock, ADC, DAC and analog switch, plus a relay, 7-segment displays
and an 8×8 LED matrix. The Logic tab is a logic analyzer over up to 16 nets, each with a
square numbered marker on the canvas (thresholds with hysteresis, frequency, duty, bus value,
UART, SPI and I2C decoders). An ATmega328P (bare chip, or on an Arduino Uno board with
its D13 LED) runs Intel HEX firmware cycle by cycle at 16 MHz: AVR CPU, GPIO with pull-ups,
external and pin-change interrupts, timers 0/1/2 (PWM, CTC, input capture), ADC, USART, SPI,
TWI (I²C), EEPROM, watchdog and sleep. Its pins are part of the circuit (LEDs, buttons, pots,
other chips, a second MCU); a Virtual terminal (Instruments), its TX
on the chip's TX and its RX on the chip's RX by wires or net labels, opens the Serial tab: it shows what the chip
sends (software UARTs too) and sends what is typed. TX alone only receives, RX alone only sends. Each terminal has
its own baud rate (8N1), and several can be placed. A net label `5V`, `3.3V` or `VCC` supplies its net if nothing
else does, and `GND` is ground. All probes are saved with the circuit and stay on their wire
when parts are deleted or renamed.
Load firmware from the part's properties (Load HEX…); from the Arduino IDE, Sketch → Export
Compiled Binary writes the `.hex`. Microchip parts run the same way: dsPIC30F2010 / 30F4013
(CPU, timers, output compare, ADC, motor-control PWM, EEPROM, ports) and eleven PIC12F / PIC16F mid-range devices
(PIC12F629/675/683, PIC16F628/628A/676/72/73/84A/877A/887: timers 0/1/2, CCP capture / compare /
PWM, ADC, EEPROM, USART, interrupt-on-change, watchdog and sleep), both checked cycle by cycle
against the MPLAB X simulator (mdb). Power and display parts for them: an HD44780 character LCD
(16×2, 20×4; 4- and 8-bit, custom characters, busy flag) that shows the running firmware's
text, a TLP250 gate driver and an IRF3205 MOSFET model. The "IPS
inverter" example (File → Examples) is the full board (dsPIC30F2010, LCD, four TLP250s, IRF3205
H-bridge): open it and load the firmware HEX into U1. The STC8G1K08A (8 pins, an 8051 with one clock
per cycle) runs the HEX of SDCC, Keil or an Arduino core for it: ports in all four modes, timers
0/1/2, UART, 10-bit ADC, three PWM / capture / compare channels, SPI, I²C, EEPROM, 16-bit
multiply/divide unit, watchdog and power modes. Set its System clock to the program's. The STM8S003F3P6 (20 pins, 8-bit,
16 MHz) runs the HEX of SDCC: ports, clock controller, nested interrupts, timers 1, 2 and 4, UART, SPI,
I²C, 10-bit ADC, beeper, auto-wakeup, both watchdogs, flash, EEPROM and option bytes, wait and halt
modes. STM32 boards: the Blue Pill (STM32F103C8, Cortex-M3, 72 MHz) and the
Black Pill (STM32F401CC, Cortex-M4F, 84 MHz) and the Nucleo-F446RE (Cortex-M4F, 180 MHz; its ARDUINO
connectors) run ELF, BIN or HEX programs (Load program… in the
part's properties; from PlatformIO or the Arduino STM32 core, the `firmware.elf` or `.bin`):
clock tree and PLL, SysTick, NVIC, GPIO and EXTI, timers with PWM and capture, USART, SPI, I²C
and the ADC. The WCH CH32V003 (32-bit RISC-V, 48 MHz; the 20-pin F4P6, 16-pin A4M6 and 8-pin J4M6, and the
F4P6's EVT board) runs its
ELF, HEX and BIN files with GPIO, timers, USART, SPI, I2C, ADC, interrupts and SysTick. The Puya PY32F002A (Cortex-M0+, 24 MHz; TSSOP-20 and the 8-pin PY32F002AL15S) runs
the same kinds of program: HSI clock, SysTick, GPIO and EXTI, TIM1 PWM, USART, SPI, I²C, ADC and
flash programming. ESP8266 boards: NodeMCU, Wemos D1 mini, ESP-01 and ESP-01S run ELF or Arduino
`.bin` programs (the `.bin` from Arduino's Export compiled binary or PlatformIO), including
Arduino sketches on Espressif's SDK: GPIO, UART, HSPI (`SPI`), bit-banged I²C (`Wire`),
software PWM (`analogWrite`), the ADC on A0 (`analogRead`), FRC timers, `delay()`,
interrupts; no Wi-Fi. The ESP32 DevKit V1 (ESP32, two Xtensa LX6 CPUs with FPU) runs ELF files and esptool
app images or merged `.bin` files, bare-metal programs and Arduino-ESP32 sketches (ESP-IDF and
FreeRTOS on both cores): GPIO and the GPIO matrix, UARTs, timer groups, the interrupt
matrices, the flash cache and SPI flash, 80 / 160 / 240 MHz, I²C (`Wire`), SPI2 / SPI3 (`SPI`),
LEDC PWM (`ledcWrite`, `analogWrite`), both ADCs and the two DACs (`analogRead`, `dacWrite`);
no Wi-Fi or Bluetooth, and not yet I2S, RMT or MCPWM. The same chips also come bare, drawn by
their pins like the ATmega328P: an STM32F103C8 (LQFP-48), an ESP-12F module (ESP8266) and an
ESP32-WROOM-32 module, with the boards' programs and settings. See `PLAN.md` for the roadmap.

Displays and modules: MAX7219 LED matrix / 7-segment modules, colour TFTs on SPI (ST7789
2.8" including 3-wire 9-bit SPI, ILI9341 2.4"/2.8"/3.2", ST7735 1.8", and the bare 14-pin ST7789
panel of feature phones), 128×64 graphic LCDs
(KS0108, ST7920 serial), a 0.96" SSD1306 OLED on I2C, DS1307 / DS3231 real-time clocks (they start at the computer's time),
DC motors (130, TT gear motor, RS-385; the rotor turns with the speed, either way), SG90 / MG996R servos, the 28BYJ-48 stepper and HUB75
RGB LED panels. Each is drawn at its real size and shows what the firmware sends it. Sensors
(LM35, NTC, LDR, HC-SR04, DHT11/DHT22) and solar panels have a slider for what they sense:
drag the part while the circuit runs.

Power and special parts: SCR, TRIAC, DIAC, PUT, UJT, IGBT and tunnel diode with presets of
common parts (BT151, BT136, DB3, 2N6027, 2N2646, FGA25N120 …), IR2104 / IR2110 gate drivers,
instrumentation amplifiers (INA128, AD620, INA333), an LF398 sample-and-hold and a VCO.

Popular parts: type a part number (IRFZ44N, TIP122, LM324, 7809 …) in the palette's search to
place it with its model. Drivers: Darlington transistors, ULN2003A/ULN2803A and optocouplers
(PC817, 4N35) under "Drivers & optocouplers".

Instruments (palette, "Instruments"): a function generator whose panel changes the waveform,
frequency and levels while the circuit runs; a voltmeter and ammeter (DC average or AC true RMS)
and a frequency counter that show their reading on the part; a pattern generator and a
wattmeter, wired like real ones. Signals are watched with the dock's Scope, Logic and Serial
tabs (above); files saved with the former oscilloscope and logic analyser parts open with their
channels and settings there, and files with the former virtual terminal open without it. Each
instrument has a tab in the bottom dock; on a desktop it can pop out into a floating window,
also by itself on Run. See `docs/INSTRUMENTS_PLAN.md`.

Click a wire to select all of it up to its next connections, then drag its handles: a middle one
moves that piece, a corner moves both pieces at it, an end can be taken to another pin. Wires follow
a part that moves and stay connected.

The scope and logic analyzer lay themselves out by the size of their window: in a small floating one
the plot takes the room and the Measurements button shows the numbers.

Editor: `V` select, `W` wire, `L` net label, `P` scope probe, `Shift+P` logic probe, `R` rotate
(`Shift+R` the other way), `X` / `Y` flip left to right / top to bottom (all also while placing a part), `Del` delete, arrows nudge, `Esc` cancel, `Space` run / pause, `Shift+S` stop, `Ctrl+Z` /
`Ctrl+Shift+Z` undo/redo, `Ctrl+C` / `Ctrl+X` / `Ctrl+V` / `Ctrl+D` copy, cut, paste, duplicate,
`Ctrl+A` select all, `Shift+click` add to selection; `?` lists every shortcut (⌘ works for Ctrl).
A picked part stays in hand: every click places one, until `Esc` or another pick.
Drag on empty canvas to box-select; pan with `Space`+drag, right- or middle-drag, or one finger on
touch; wheel or pinch to zoom. Two tool panels float over the canvas, Wiring
and Drawing, at its top right: drag the title bar to move one, pull its left or right side to lay its tools out in one
row, several rows or one column, fold it with the button, double-click the title to put it back. The toolbar
has undo, redo, copy, cut, paste, delete and zoom; in windows under 1100 px zoom floats over the canvas and
delete is in Wiring. The simulation's buttons sit at its right: one button runs, pauses and resumes. The
speed button also shows the simulated time during a run, and the speed reached when the circuit is too
heavy for the one asked for. Both
side panels and the bottom dock collapse.

Files and sharing (File menu, Share button): a new visit starts with an empty circuit; Examples
opens a searchable library of 190 ready circuits in 13 categories (basics to microcontrollers), each checked
against theory in the engine; the microcontroller ones carry their own firmware source
(`apps/web/src/examples/firmware`). Export writes the schematic as PNG, SVG or PDF.
Share makes a link that holds the whole circuit in its `#` fragment (nothing is uploaded). Notes
(text, boxes, arrows) can be drawn on the schematic. The chip picker lists every IC with its
pinout. With nothing selected the right panel has the simulation settings: time window, maximum
step, and whether the run starts from the DC operating point or from zero (capacitors empty).
Feedback (dock bar) opens a prefilled issue on GitHub (bug, idea, question or other) in a new
tab; the app sends nothing itself, and the user reviews and submits it there with a GitHub
account. About (top bar, before the panel toggle) shows the version, the maker (name and GitHub
handle), the repository and issue links, and the engine's state. Both links live in
`apps/web/src/lib/project.ts`.

Look: one brand colour, `BRAND` in `apps/web/src/lib/brand.ts` (blue, #0771FA); every accent, the
logo and the favicon derive from it. Pin leads stay dark copper, a fixed colour of their own.
