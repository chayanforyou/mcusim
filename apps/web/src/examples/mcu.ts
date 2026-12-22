/**
 * Microcontroller circuits. Their firmware is our own (see `firmware.ts`).
 * Add an example here and its simulation check in `tests/mcu.sim.test.ts`.
 */
import type { Pt, Rot } from "@/editor/geometry";
import type { Example } from "./types";
import { Sketch, type PartOptions } from "./build";
import {
  AVR_BLINK_HEX,
  AVR_CHASER_HEX,
  AVR_CLOCK_HEX,
  AVR_DIMMER_HEX,
  AVR_ECHO_HEX,
  AVR_GLCD_HEX,
  AVR_HELLO_HEX,
  AVR_MATRIX_HEX,
  AVR_MEMORY_HEX,
  AVR_RANGE_HEX,
  AVR_TFT_HEX,
  AVR_TFTTEST_HEX,
  AVR_THERMO_HEX,
  DSPIC_MCPWM_HEX,
  DSPIC_SOFTPWM_HEX,
  ESP32_TFT_ELF,
  ESP8266_ECHO_ELF,
  PIC_BLINK_HEX,
  STC8_DIMMER_HEX,
  STC8_ECHO_HEX,
  CH32_SERVO_HEX,
  STC8_FACE_HEX,
  PIC_DIMMER_HEX,
  PIC_LCD_HEX,
  PIC_PWM_HEX,
  PY32_DIMMER_HEX,
  PY32_CHASER_HEX,
  PY32_ECHO_HEX,
  STM32_BLINK_HEX,
  STM32_DIMMER_HEX,
  STM8_DIMMER_HEX,
  NUCLEO_TOGGLE_HEX,
} from "./firmware";
import { ipsExample } from "./ips";

/** Why boards here take their supply by net label: their 5V / 3V3 and GND header pins are the supply. */
const BOARD_SUPPLY = "the board powers itself; its supply header pins are named, not wired";
/** Why bare chips take theirs by label: one supply feeds the chip, the pots and the module pins around it. */
const CHIP_SUPPLY = "a rail around the chip would cross its pin labels; the supply is named instead";

const DIRECTION: Record<Rot, Pt> = { 0: [1, 0], 1: [0, 1], 2: [-1, 0], 3: [0, -1] };

/**
 * A net label on each pin of `pins`, flags pointing `rot`, on a lead `lead`
 * long (boards: past their outline). "0" is ground: a ground symbol on flags
 * pointing down, else a "GND" label. A pin next to the previous one gets a
 * lead 40 longer, so neighbouring flags do not touch.
 */
function flags(sketch: Sketch, pins: string[], nets: string[], rot: Rot, lead = 0): Sketch {
  let prev: Pt | undefined;
  let staggered = false;
  pins.forEach((ref, k) => {
    const at = sketch.pin(ref);
    const near = prev !== undefined && Math.abs(at[0] - prev[0]) + Math.abs(at[1] - prev[1]) <= 20;
    staggered = near && !staggered;
    prev = at;
    const d = lead + (staggered ? 40 : 0);
    const end: Pt = [at[0] + DIRECTION[rot][0] * d, at[1] + DIRECTION[rot][1] * d];
    if (d) sketch.wire(at, end);
    if (nets[k] === "0" && rot === 1) sketch.ground(end);
    else sketch.label(end, nets[k] === "0" ? "GND" : nets[k], rot);
  });
  return sketch;
}

/**
 * An Arduino Uno `U1` at `at` running `hex`, with net labels on the header pins in `pins` (pin → net)
 * on leads `lead` long (40 for a net with two probes).
 */
function unoSketch(name: string, at: Pt, hex: string, pins: Record<string, string>, lead = 20): Sketch {
  const sketch = new Sketch(name).add("U1", "arduinoUno", at, { text: hex });
  const side = (top: boolean) =>
    Object.keys(pins)
      .filter((p) => sketch.pin(`U1.${p}`)[1] < at[1] === top)
      .sort((a, b) => sketch.pin(`U1.${a}`)[0] - sketch.pin(`U1.${b}`)[0]);
  for (const [row, rot] of [
    [side(true), 3],
    [side(false), 1],
  ] as const) {
    const refs = row.map((p) => `U1.${p}`);
    flags(
      sketch,
      refs,
      row.map((p) => pins[p]),
      rot,
      lead,
    );
  }
  return sketch;
}

/**
 * An LED `D<n>` with its resistor `R<n>` lying at `at` and the LED hanging to its right (or left);
 * the caller wires `R<n>.1`.
 */
function sideLed(sketch: Sketch, n: number, [x, y]: Pt, model: string, ohms: number, left = false): Sketch {
  const end = left ? x - 80 : x + 80;
  return sketch
    .add(`R${n}`, "resistor", [x, y], { rot: left ? 2 : 0, params: { ohms } })
    .add(`D${n}`, "led", [end, y + 60], { rot: 1, model })
    .wire(`R${n}.2`, [end, y], `D${n}.anode`)
    .ground(`D${n}.cathode`);
}

/**
 * Potentiometer `RV1` (10 kΩ) with 5 V supply `V1` straight under its top end, its wiper wired up
 * and across to `pin`; the wire is net "pot".
 */
function potInto(sketch: Sketch, pin: string, x: number, position: number): Sketch {
  const y = sketch.pin(pin)[1];
  return sketch
    .add("RV1", "potentiometer", [x, y + 60], { params: { ohms: 10e3, position } })
    .add("V1", "dcVoltage", [x + 40, y + 140])
    .wire("RV1.wiper", [x, y], pin)
    .label([x + 60, y], "pot", 3)
    .ground("RV1.end 1")
    .wire("V1.1", "RV1.end 2")
    .ground("V1.2");
}

/** LED `D<n>` with its resistor `R<n>` to ground; the resistor's middle at `at`. The caller wires `R<n>.1`. */
function addLed(sketch: Sketch, n: number, at: Pt, model = "Red", ohms = 330): Sketch {
  return sketch
    .add(`R${n}`, "resistor", at, { rot: 1, params: { ohms } })
    .add(`D${n}`, "led", [at[0], at[1] + 120], { rot: 1, model })
    .wire(`R${n}.2`, `D${n}.anode`)
    .ground(`D${n}.cathode`);
}

/**
 * An I2C module `RTC1` below and right of the Uno: SCL, SDA and 5 V run straight across from the
 * bottom header (A5, A4, 5V), nested so that none cross.
 */
function i2cModule(sketch: Sketch, x: number, model: "ds1307" | "ds3231", o: PartOptions = {}): Sketch {
  const y = sketch.pin("U1.A5")[1];
  sketch.add("RTC1", "rtc", [x, y], { model, ...o });
  const at = (pin: string) => sketch.pin(`RTC1.${pin}`);
  return sketch
    .wire("U1.A5", [sketch.pin("U1.A5")[0], at("SCL")[1]], at("SCL"))
    .wire("U1.A4", [sketch.pin("U1.A4")[0], at("SDA")[1]], at("SDA"))
    .wire("U1.5V", [sketch.pin("U1.5V")[0], at("VCC")[1]], at("VCC"))
    .wire(at("GND"), [x - 40, at("GND")[1]])
    .ground([x - 40, at("GND")[1]])
    .label([x - 100, at("SCL")[1]], "scl", 3)
    .label([sketch.pin("U1.A4")[0], y + 20], "sda", 2);
}

/** A Blue Pill `U1` at `at` running `hex`, with net labels on the header pins in `pins` (pin → net). */
function bluePill(name: string, at: Pt, hex: string, pins: Record<string, string>): Sketch {
  const sketch = new Sketch(name).add("U1", "bluePill", at, { text: hex });
  for (const [p, net] of Object.entries(pins)) {
    const top = sketch.pin(`U1.${p}`)[1] < at[1];
    flags(sketch, [`U1.${p}`], [net], top ? 3 : 1, 20);
  }
  return sketch;
}

/** The Uno's USART pins. */
const SERIAL_PINS = { D1: "tx", D0: "rx" };

/** A virtual terminal `VT1` at `at`, joined by name to the chip's pins on nets "tx" and "rx". */
const terminal = (sketch: Sketch, at: Pt, baud = 9600): Sketch =>
  flags(
    sketch.add("VT1", "virtualTerminal", at, { params: { baud } }),
    ["VT1.TX", "VT1.RX"],
    ["tx", "rx"],
    2,
    20,
  );

/** The Uno pins of the LCD bus (lib.h): RS D8, E D9, D4-D7 on D4-D7. */
const LCD_BUS = { D8: "rs", D9: "e", D4: "d4", D5: "d5", D6: "d6", D7: "d7" };

/** A 16x2 LCD `id` at `at` on the LCD bus nets, powered from net `vcc`, contrast pin to ground. */
function lcd16x2(sketch: Sketch, id: string, at: Pt, vcc = "5v"): Sketch {
  sketch.add(id, "lcd", at, { model: "1602" });
  const nets: Record<string, string> = {
    VSS: "0",
    VDD: vcc,
    V0: "0",
    RS: "rs",
    RW: "0",
    E: "e",
    D4: "d4",
    D5: "d5",
    D6: "d6",
    D7: "d7",
    A: vcc,
    K: "0",
  };
  return flags(
    sketch,
    Object.keys(nets).map((p) => `${id}.${p}`),
    Object.values(nets),
    1,
  );
}

export const MICROCONTROLLERS: Example[] = [
  {
    id: "avr-blink",
    title: "Arduino Uno blinks an LED",
    description:
      "A few lines of AVR assembly toggle D13 every half second with Timer1, so the LED (and the board's own L LED) blinks at 1 Hz. The scope shows the 1 s period.",
    category: "Microcontrollers",
    keywords: "arduino uno avr atmega328p blink led d13 timer firmware assembly",
    level: "basic",
    tags: ["arduino", "avr", "blink"],
    caption: [
      "Timer1 toggles D13 every half second, so the LED blinks at 1 Hz.",
      "The scope shows the pin's 1 s period.",
    ],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const sketch = unoSketch("avr-blink.mcusim", [300, 300], AVR_BLINK_HEX, {}).wire(
        "U1.D13",
        [260, 20],
        [640, 20],
        [640, 60],
      );
      return addLed(sketch, 1, [640, 100])
        .label([460, 20], "led", 3)
        .probes("led")
        .settings({ window: 3 })
        .done();
    },
  },
  {
    id: "avr-serial-echo",
    title: "Arduino Uno serial echo",
    description:
      "The Uno's USART runs at 9600 baud: it greets you, then sends back each character you type. Open the Serial tab while running and type.",
    category: "Microcontrollers",
    keywords: "arduino uno avr usart uart serial echo 9600 baud rx tx",
    level: "intermediate",
    tags: ["arduino", "serial", "uart"],
    caption: ["Type in the Serial tab: the Uno's USART sends each character back at 9600 baud."],
    supplyLabels: BOARD_SUPPLY,
    build: () =>
      terminal(unoSketch("avr-serial-echo.mcusim", [300, 300], AVR_ECHO_HEX, SERIAL_PINS, 40), [660, 200])
        .logic("rx", "tx")
        .done(),
  },
  {
    id: "avr-pot-dimmer",
    title: "Arduino Uno potentiometer dimmer",
    description:
      "The ADC reads the potentiometer on A0 and Timer1 turns it into PWM on D9: the LED's duty follows the wiper. Drag the slider and watch the scope.",
    category: "Microcontrollers",
    keywords: "arduino uno avr adc analogread pwm analogwrite timer1 potentiometer dimmer led duty",
    level: "intermediate",
    tags: ["arduino", "adc", "pwm"],
    caption: [
      "The ADC reads RV1 on A0 and Timer1 sets the PWM duty on D9 to match.",
      "Drag RV1: the LED dims and the duty on the scope follows.",
    ],
    supplyLabels: BOARD_SUPPLY,
    hint: "Drag RV1 and watch the LED and the scope",
    build: () => {
      const sketch = unoSketch("avr-pot-dimmer.mcusim", [300, 300], AVR_DIMMER_HEX, {})
        .wire("U1.D9", [340, 20], [640, 20], [640, 60])
        .label([480, 20], "pwm", 3)
        // RV1 hangs under A0, its top end fed from the 5V pin.
        .add("RV1", "potentiometer", [400, 620], { params: { ohms: 10e3, position: 0.25 } })
        .wire("U1.A0", "RV1.wiper")
        .label([400, 560], "pot", 0)
        .ground("RV1.end 1")
        .wire("U1.5V", [300, 680], [440, 680], "RV1.end 2");
      return addLed(sketch, 1, [640, 100], "Yellow", 220)
        .probes("pwm", "pot")
        .settings({ window: 5e-3 })
        .done();
    },
  },
  {
    id: "avr-lcd-hello",
    title: "Arduino Uno says hello on a 16x2 LCD",
    description:
      'The Uno drives an HD44780 character LCD over a 4-bit bus (RS, E, D4 to D7): "Hello, world!" on the first line, the seconds since reset on the second.',
    category: "Microcontrollers",
    keywords: "arduino uno avr lcd hd44780 1602 16x2 character display 4-bit liquidcrystal hello",
    level: "intermediate",
    tags: ["arduino", "lcd", "hd44780"],
    caption: [
      "RS, E and D4 to D7 drive the LCD in 4-bit mode.",
      "Line 1 says hello; line 2 counts the seconds since reset.",
    ],
    supplyLabels: BOARD_SUPPLY,
    build: () =>
      lcd16x2(
        unoSketch("avr-lcd-hello.mcusim", [300, 400], AVR_HELLO_HEX, { ...LCD_BUS, "5V": "5v" }),
        "LCD1",
        [620, 240],
      )
        .logic("rs", "e", "d4", "d5", "d6", "d7")
        .done(),
  },
  {
    id: "avr-i2c-thermometer",
    title: "Arduino Uno I2C thermometer",
    description:
      "The Uno reads the temperature sensor inside a DS3231 clock module over I2C (registers 0x11 and 0x12, 0.25 °C steps) and shows it on the LCD. Change the module's temperature and run again.",
    category: "Microcontrollers",
    keywords: "arduino uno avr i2c twi wire ds3231 temperature sensor thermometer lcd",
    level: "intermediate",
    tags: ["arduino", "i2c", "temperature"],
    caption: [
      "The Uno reads the DS3231's temperature over I2C (SDA, SCL).",
      "The LCD shows it in 0.25 °C steps.",
    ],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const sketch = unoSketch("avr-i2c-thermometer.mcusim", [300, 400], AVR_THERMO_HEX, LCD_BUS);
      i2cModule(sketch, 680, "ds3231", { params: { temp: 23.75 } }).label([300, 640], "5v", 2);
      return lcd16x2(sketch, "LCD1", [620, 240]).logic("scl", "sda").done();
    },
  },
  {
    id: "avr-ultrasonic-range",
    title: "Arduino Uno ultrasonic range finder",
    description:
      "An HC-SR04 is triggered every 100 ms; the Uno times its echo with Timer1 (58.3 µs per cm) and shows the distance on the LCD. Move the sensor's distance slider while running.",
    category: "Microcontrollers",
    keywords: "arduino uno avr hc-sr04 ultrasonic distance sensor echo timer pulse width lcd",
    level: "intermediate",
    tags: ["arduino", "ultrasonic", "timer"],
    caption: [
      "D2 triggers the HC-SR04 and Timer1 times its echo pulse, 58.3 µs per cm.",
      "The LCD shows the distance.",
    ],
    supplyLabels: BOARD_SUPPLY,
    hint: "Drag US1's distance slider while running",
    build: () => {
      const sketch = unoSketch("avr-ultrasonic-range.mcusim", [300, 400], AVR_RANGE_HEX, {
        ...LCD_BUS,
        D2: "trig",
        D3: "echo",
        "5V": "5v",
      }).add("US1", "hcsr04", [760, 600], { params: { cm: 100 } });
      flags(sketch, ["US1.VCC", "US1.Trig", "US1.Echo", "US1.Gnd"], ["5v", "trig", "echo", "0"], 1);
      return lcd16x2(sketch, "LCD1", [620, 240]).logic("trig", "echo").done();
    },
  },
  {
    id: "avr-shift-register",
    title: "Arduino Uno running light on a 74HC595",
    description:
      "Three wires drive eight LEDs: the SPI shifts each pattern into a 74HC595 and a pulse on D10 latches it. One LED runs back and forth, a step every 100 ms.",
    category: "Microcontrollers",
    keywords: "arduino uno avr 74hc595 shift register spi shiftout latch led chaser knight rider",
    level: "intermediate",
    tags: ["arduino", "spi", "74hc595"],
    caption: [
      "The SPI shifts each pattern into the 74HC595 and a pulse on D10 latches it.",
      "One lit LED runs back and forth.",
    ],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const sketch = unoSketch("avr-shift-register.mcusim", [300, 400], AVR_CHASER_HEX, {
        "5V": "5v",
      })
        .add("U2", "chip", [800, 300], { model: "74HC595" })
        .wire("U1.D13", [260, 100], [700, 100], [700, 280], "U2.SRCLK")
        .wire("U1.D11", [300, 120], [720, 120], [720, 260], "U2.SER")
        .wire("U1.D10", [320, 140], [680, 140], [680, 320], "U2.RCLK")
        .label([640, 100], "clock", 3)
        .label([680, 220], "latch", 2)
        .label([720, 180], "data", 0)
        .label("U2.~SRCLR", "5v")
        .wire("U2.~OE", [720, 340])
        .ground([720, 340]);
      ["QA", "QB", "QC", "QD", "QE", "QF", "QG", "QH"].forEach((q, k) => {
        const x = 940 + 80 * (7 - k);
        sketch
          .add(`R${k + 1}`, "resistor", [x, 480], { rot: 1, params: { ohms: 330 } })
          .add(`D${k + 1}`, "led", [x, 600], { rot: 1, model: "Red" })
          .wire(`U2.${q}`, [x, sketch.pin(`U2.${q}`)[1]], `R${k + 1}.1`)
          .wire(`R${k + 1}.2`, `D${k + 1}.anode`)
          .ground(`D${k + 1}.cathode`);
      });
      return sketch.logic("data", "clock", "latch").done();
    },
  },
  {
    id: "avr-i2c-memory",
    title: "Arduino Uno keeps text in I2C memory",
    description:
      "Type a line in the Serial tab and press Enter: the Uno writes it into the 56-byte RAM of a DS1307 over I2C, reads it back and prints it. The chip's register pointer counts up like a small I2C EEPROM's.",
    category: "Microcontrollers",
    keywords: "arduino uno avr i2c twi wire eeprom memory ds1307 ram 24c02 serial",
    level: "advanced",
    tags: ["arduino", "i2c", "memory"],
    caption: [
      "Type a line and press Enter: the Uno stores it in the DS1307's RAM over I2C,",
      "then reads it back and prints it.",
    ],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const sketch = unoSketch("avr-i2c-memory.mcusim", [300, 400], AVR_MEMORY_HEX, SERIAL_PINS, 40);
      terminal(sketch, [680, 280]);
      return i2cModule(sketch, 680, "ds1307").logic("scl", "sda", "tx", "rx").done();
    },
  },
  {
    id: "avr-rtc-clock",
    title: "Arduino Uno clock with a DS1307",
    description:
      "Five times a second the Uno reads the DS1307's time registers (BCD) over I2C and shows the time and date on the LCD. Set the module's start time, or leave it empty for the computer's clock.",
    category: "Microcontrollers",
    keywords: "arduino uno avr rtc real time clock ds1307 i2c twi bcd lcd time date",
    level: "advanced",
    tags: ["arduino", "rtc", "i2c"],
    caption: [
      "The Uno reads the DS1307's BCD time registers over I2C five times a second.",
      "The LCD shows the time and date.",
    ],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const sketch = unoSketch("avr-rtc-clock.mcusim", [300, 400], AVR_CLOCK_HEX, LCD_BUS);
      i2cModule(sketch, 680, "ds1307", { text: "2026-12-18 09:30:58" }).label([300, 640], "5v", 2);
      return lcd16x2(sketch, "LCD1", [620, 240]).logic("scl", "sda").done();
    },
  },
  {
    id: "avr-matrix-clock",
    title: "Arduino Uno LED matrix clock",
    description:
      "Hours and minutes from a DS3231, drawn dot by dot with a 5x7 font on a 4-in-1 module (four chained MAX7219 8x8 matrices, generic wiring, DIN on the left); the colon blinks with the seconds.",
    category: "Microcontrollers",
    keywords: "arduino uno avr max7219 led dot matrix fc-16 clock ds3231 rtc spi i2c font",
    level: "advanced",
    tags: ["arduino", "max7219", "clock"],
    caption: [
      "The time from the DS3231 is drawn on four chained MAX7219 8x8 matrices.",
      "The colon blinks with the seconds.",
    ],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const sketch = unoSketch("avr-matrix-clock.mcusim", [300, 600], AVR_MATRIX_HEX, {})
        .add("DS1", "max7219", [140, 120], { params: { wiring: 0 } })
        // The three SPI wires run under the display to its input header on the left.
        .wire("U1.D13", [260, 300], [120, 300], [120, 160], "DS1.CLK")
        .wire("U1.D10", [320, 320], [100, 320], [100, 140], "DS1.CS")
        .wire("U1.D11", [300, 340], [80, 340], [80, 120], "DS1.DIN")
        .label([80, 240], "din", 2)
        .label([260, 300], "clk", 0)
        .label([320, 320], "load", 0)
        .wire("DS1.GND", [60, 100])
        .label([60, 100], "GND", 2)
        .label("DS1.VCC", "5v");
      return i2cModule(sketch, 680, "ds3231", { text: "2026-12-18 07:45:58" })
        .label([300, 840], "5v", 2)
        .logic("din", "clk", "load", "scl", "sda")
        .done();
    },
  },
  {
    id: "avr-tft-colours",
    title: "Arduino Uno colour bars on a TFT",
    description:
      "The Uno wakes a 128x160 ST7735 TFT over its hardware SPI (D11 data, D13 clock at 4 MHz), selects 16-bit colour and draws a band of eight RGB565 colour bars: white, yellow, cyan, green, magenta, red, blue and black.",
    category: "Microcontrollers",
    keywords: "arduino uno avr tft st7735 spi colour color rgb565 display bars",
    level: "advanced",
    tags: ["arduino", "tft", "spi"],
    caption: ["Hardware SPI (D11 data, D13 clock) sets up the ST7735 and draws eight colour bars."],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const sketch = unoSketch("avr-tft-colours.mcusim", [300, 400], AVR_TFT_HEX, {
        D8: "rst",
        D9: "dc",
        D10: "cs",
        D11: "sda",
        D13: "sck",
        "5V": "5v",
      })
        // A 5 V logic module (level shifters on board): a bare 3.3 V one would
        // take the Uno's 5 V outputs through its input clamps.
        .add("TFT1", "tft", [680, 300], { model: "st7735-18", params: { vcc: 5 } });
      const pins = ["VCC", "GND", "CS", "RESET", "A0 (DC)", "SDA", "SCK", "LED"];
      return flags(
        sketch,
        pins.map((p) => `TFT1.${p}`),
        ["5v", "0", "cs", "rst", "dc", "sda", "sck", "5v"],
        1,
      )
        .logic("cs", "dc", "sda", "sck")
        .done();
    },
  },
  {
    id: "avr-tft-test",
    title: "Arduino Uno tests a TFT display",
    description:
      "A display test on the 14-pin 240x320 ILI9341 module: over the Uno's hardware SPI (D11 data, D13 clock at 8 MHz) the screen turns red, green, blue, white and black, then shows eight colour columns, a grid of 48 colours, lines and squares, and starts again.",
    category: "Microcontrollers",
    keywords: "arduino uno avr tft ili9341 14 pin spi colour color display test grid columns lines squares",
    level: "advanced",
    tags: ["arduino", "tft", "spi"],
    caption: ["Whole-screen colours, columns, a colour grid, lines and squares, over and over."],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const sketch = unoSketch("avr-tft-test.mcusim", [300, 400], AVR_TFTTEST_HEX, {
        D8: "rst",
        D9: "dc",
        D10: "cs",
        D11: "sdi",
        D13: "sck",
        "5V": "5v",
      })
        // As above: a module for 5 V logic.
        .add("TFT1", "tft", [680, 500], { model: "ili9341-28", params: { vcc: 5 } });
      const pins = ["VCC", "GND", "CS", "RESET", "DC", "SDI (MOSI)", "SCK", "LED"];
      return flags(
        sketch,
        pins.map((p) => `TFT1.${p}`),
        ["5v", "0", "cs", "rst", "dc", "sdi", "sck", "5v"],
        1,
      ).done();
    },
  },
  {
    id: "avr-graphic-lcd",
    title: "Arduino Uno draws on a graphic LCD",
    description:
      "Lines and a circle on a 128x64 ST7920 LCD: the Uno draws a border, both diagonals (Bresenham) and a circle into a 1 KB frame buffer, then sends it over the display's serial link (the hardware SPI: D11 data, D13 clock).",
    category: "Microcontrollers",
    keywords: "arduino uno avr glcd st7920 12864 graphic lcd spi serial bresenham line circle frame buffer",
    level: "advanced",
    tags: ["arduino", "glcd", "graphics"],
    caption: ["The Uno draws into a 1 KB frame buffer and sends it to the ST7920 over SPI."],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const sketch = unoSketch("avr-graphic-lcd.mcusim", [300, 400], AVR_GLCD_HEX, {
        D10: "cs",
        D11: "sid",
        D13: "sclk",
        "5V": "5v",
      }).add("GLCD1", "glcd", [680, 300], { model: "st7920" });
      const nets: Record<string, string> = {
        VSS: "0",
        VDD: "5v",
        "RS (CS)": "cs",
        "R/W (SID)": "sid",
        "E (SCLK)": "sclk",
        PSB: "0",
        BLA: "5v",
        BLK: "0",
      };
      return flags(
        sketch,
        Object.keys(nets).map((p) => `GLCD1.${p}`),
        Object.values(nets),
        1,
      )
        .logic("cs", "sid", "sclk")
        .done();
    },
  },
  {
    id: "pic12-blink-level",
    title: "PIC12F675 blinker and level bar",
    description:
      "An 8-pin PIC12F675 blinks the red LED at 1 Hz from Timer1 and reads the potentiometer with its ADC: the green LEDs light from a quarter, a half and three quarters of 5 V. Drag the slider.",
    category: "Microcontrollers",
    keywords: "pic pic12f675 8-pin blink led adc potentiometer level bar graph timer1 assembly",
    level: "basic",
    tags: ["pic", "blink", "adc"],
    caption: [
      "Timer1 blinks the red LED at 1 Hz while the ADC reads RV1 on GP1.",
      "The green LEDs light at a quarter, a half and three quarters of 5 V.",
    ],
    supplyLabels: CHIP_SUPPLY,
    hint: "Drag RV1 to light the green LEDs",
    build: () => {
      const sketch = new Sketch("pic12-blink-level.mcusim")
        .add("U1", "picmid", [300, 300], { model: "PIC12F675", text: PIC_BLINK_HEX })
        .add("RV1", "potentiometer", [400, 460], { params: { ohms: 10e3, position: 0.6 } })
        .add("V1", "dcVoltage", [440, 540])
        .wire("U1.GP1/AN1", [400, 320], "RV1.wiper")
        .ground("RV1.end 1")
        .wire("V1.1", "RV1.end 2")
        .ground("V1.2");
      // One column per LED: the right-hand pins reach the near ones, the left-hand pins go over the chip.
      ["Red", "Green", "Green", "Green"].forEach((model, k) =>
        addLed(sketch, k + 1, [[640, 540, 840, 740][k], 420], model),
      );
      return sketch
        .wire("U1.GP2/AN2", [540, 340], "R2.1")
        .wire("U1.GP0/AN0", [640, 300], "R1.1")
        .wire("U1.GP5/T1CKI", [200, 300], [200, 200], [740, 200], "R4.1")
        .wire("U1.GP4/AN3", [180, 320], [180, 180], [840, 180], "R3.1")
        .label([480, 340], "bar1", 1)
        .label([580, 300], "blink", 3)
        .label([740, 280], "bar3", 2)
        .label([840, 280], "bar2", 2)
        .logic("blink", "bar1", "bar2", "bar3")
        .settings({ window: 3 })
        .done();
    },
  },
  {
    id: "pic16-pot-dimmer",
    title: "PIC16F877A potentiometer dimmer",
    description:
      "The PIC16F877A converts the potentiometer on AN0 to 10 bits and copies the result into CCP1's PWM duty: 3.9 kHz on RC2 with the LED's brightness following the wiper.",
    category: "Microcontrollers",
    keywords: "pic pic16f877a adc ccp1 pwm duty potentiometer dimmer led assembly",
    level: "intermediate",
    tags: ["pic", "adc", "pwm"],
    caption: [
      "The ADC reading of RV1 on AN0 sets CCP1's PWM duty on RC2.",
      "The LED's brightness follows the wiper.",
    ],
    supplyLabels: CHIP_SUPPLY,
    build: () => {
      const sketch = new Sketch("pic16-pot-dimmer.mcusim")
        .add("U1", "picmid", [300, 400], { model: "PIC16F877A", text: PIC_DIMMER_HEX })
        .wire("U1.RC2/CCP1", [160, 540])
        .label([200, 540], "pwm", 3);
      sideLed(potInto(sketch, "U1.RA0/AN0", 80, 0.3), 1, [120, 540], "Yellow", 220, true);
      return sketch.probes("pwm", "pot").settings({ window: 1e-3 }).done();
    },
  },
  {
    id: "dspic4013-pot-dimmer",
    title: "dsPIC30F4013 software PWM dimmer",
    description:
      "Software PWM from Timer1 (the simulated 30F4013 has no output-compare PWM): 256 ticks of 3.9 µs make a 1 kHz period, and RD0 stays high for as many ticks as the potentiometer's reading. Drag the slider.",
    category: "Microcontrollers",
    keywords: "dspic dspic30f4013 software pwm timer1 adc potentiometer dimmer led assembly xc16",
    level: "advanced",
    tags: ["dspic", "pwm", "timer"],
    caption: ["Timer1 makes a 1 kHz software PWM on RD0; its duty follows RV1 on RB0."],
    supplyLabels: CHIP_SUPPLY,
    build: () => {
      const sketch = new Sketch("dspic4013-pot-dimmer.mcusim")
        .add("U1", "dspic30f4013", [300, 400], { text: DSPIC_SOFTPWM_HEX })
        .wire("U1.RD0", [480, 340])
        .label([440, 340], "pwm", 3);
      sideLed(potInto(sketch, "U1.RB0", 60, 0.3), 1, [520, 340], "Green", 220);
      return sketch.probes("pwm", "pot").settings({ window: 3e-3 }).done();
    },
  },
  {
    id: "dspic2010-pot-dimmer",
    title: "dsPIC30F2010 motor-control PWM dimmer",
    description:
      "The dsPIC30F2010 copies each 10-bit reading of the potentiometer into PDC1: its motor-control PWM runs at 48 kHz on PWM1H, where duty 1024 is 100 %. Drag the slider and watch the scope.",
    category: "Microcontrollers",
    keywords:
      "dspic dspic30f2010 motor control pwm mcpwm pdc1 ptper adc potentiometer dimmer led assembly xc16",
    level: "advanced",
    tags: ["dspic", "pwm", "adc"],
    caption: ["The motor-control PWM runs at 48 kHz on PWM1H (RE1); RV1 sets its duty."],
    supplyLabels: CHIP_SUPPLY,
    build: () => {
      const sketch = new Sketch("dspic2010-pot-dimmer.mcusim")
        .add("U1", "dspic30f2010", [300, 400], { text: DSPIC_MCPWM_HEX })
        .wire("U1.RE1", [480, 340])
        .label([440, 340], "pwm", 3);
      sideLed(potInto(sketch, "U1.RB0", 60, 0.3), 1, [520, 340], "Green", 220);
      return sketch.probes("pwm", "pot").settings({ window: 100e-6 }).done();
    },
  },
  {
    id: "stc8-pot-dimmer",
    title: "STC8G1K08A potentiometer dimmer",
    description:
      "The 8-pin STC8G1K08A, an 8051 with one clock per cycle, copies its ADC reading of the potentiometer on P5.4 into the duty of the 3.6 kHz PWM on P3.3: the LED's brightness follows the wiper.",
    category: "Microcontrollers",
    keywords: "stc stc8 stc8g 8051 mcs51 8-pin adc pca ccp pwm duty potentiometer dimmer led sdcc c",
    level: "basic",
    tags: ["stc8", "adc", "pwm"],
    caption: [
      "The ADC reading of RV1 on P5.4 sets the PWM duty on P3.3.",
      "The LED's brightness follows the wiper.",
    ],
    hint: "Drag RV1 to dim the LED",
    build: () => {
      const sketch = new Sketch("stc8-pot-dimmer.mcusim").add("U1", "stc8g1k08a", [460, 320], {
        text: STC8_DIMMER_HEX,
      });
      potInto(sketch, "U1.P5.4", 220, 0.3)
        .wire("RV1.end 2", [300, 360], [300, 320], "U1.VCC")
        .ground("U1.GND")
        .wire("U1.P3.3", [640, 300])
        .label([600, 300], "pwm", 3);
      return sideLed(sketch, 1, [680, 300], "Green", 330)
        .probes("pwm", "pot")
        .settings({ window: 1e-3 })
        .done();
    },
  },
  {
    id: "stc8-serial-button",
    title: "STC8G1K08A blink, button and serial",
    description:
      "The 8-pin STC8G1K08A does three jobs in one loop: Timer 0 blinks the LED on P3.3 at 1 Hz, the UART sends back what you type in the Serial tab at 9600 baud, and a press on SW1 (INT0, P3.2) sends a line.",
    category: "Microcontrollers",
    keywords: "stc stc8 stc8g 8051 mcs51 8-pin uart serial echo 9600 button int0 blink led timer sdcc c",
    level: "basic",
    tags: ["stc8", "button", "serial"],
    caption: [
      "Timer 0 blinks the LED on P3.3 at 1 Hz.",
      "The UART at 9600 baud echoes what you type and reports SW1.",
    ],
    hint: "Press SW1, or type in the Serial tab",
    build: () => {
      const sketch = new Sketch("stc8-serial-button.mcusim")
        .add("U1", "stc8g1k08a", [460, 320], { text: STC8_ECHO_HEX })
        .add("V1", "dcVoltage", [260, 400])
        .wire("V1.1", [260, 320], "U1.VCC")
        .ground("V1.2")
        .ground("U1.GND")
        .add("SW1", "pushButton", [720, 380], { rot: 1 })
        .wire("U1.P3.2", [720, 320], "SW1.1")
        .ground("SW1.2")
        .wire("U1.P3.3", [780, 300])
        .label([620, 300], "led", 3);
      sideLed(sketch, 1, [820, 300], "Green", 330);
      return terminal(flags(sketch, ["U1.P3.1", "U1.P3.0"], ["tx", "rx"], 0, 40), [580, 520])
        .probes("led")
        .settings({ window: 3 })
        .done();
    },
  },
  {
    id: "stc8-oled-face",
    title: "STC8G1K08A robot face on an OLED",
    description:
      "The 8-pin STC8G1K08A drives a 128x64 SSD1306 OLED over I2C, bit-banged on P3.2 (SCL) and P3.3 (SDA): big eyes that look around and blink, and a mouth. Each press of SW1 on P5.5 steps through the moods, each melting into the next: looking around, happy, angry, sad, talking, surprised and sleepy.",
    category: "Microcontrollers",
    keywords:
      "stc stc8 stc8g 8051 mcs51 8-pin oled ssd1306 i2c bit-bang display face emo robot eyes mood happy angry sad talking button sdcc c",
    level: "intermediate",
    tags: ["stc8", "oled", "i2c"],
    caption: [
      "The STC8 draws a face that looks around and blinks on the SSD1306 OLED.",
      "SW1 changes its mood: happy, angry, sad, talking, surprised, sleepy.",
    ],
    hint: "Press SW1 to change the mood",
    build: () => {
      const sketch = new Sketch("stc8-oled-face.mcusim")
        .add("U1", "stc8g1k08a", [460, 320], { text: STC8_FACE_HEX })
        .add("V1", "dcVoltage", [260, 400])
        .wire("V1.1", [260, 320], "U1.VCC")
        .label([320, 320], "5v", 3)
        .ground("V1.2")
        .ground("U1.GND")
        // The OLED, flipped: its header SDA SCL VCC GND faces down, SDA and SCL straight up from P3.3 and P3.2.
        .add("OLED1", "oled", [720, 200], { rot: 2, flip: true })
        .wire("U1.P3.3", [660, 300], "OLED1.SDA")
        .wire("U1.P3.2", [680, 320], "OLED1.SCL")
        .label("OLED1.VCC", "5v", 1)
        .ground("OLED1.GND")
        // SW1 from P5.5 to ground; the port pull-up holds it high.
        .add("SW1", "pushButton", [320, 400], { rot: 1 })
        .wire("U1.P5.5", [320, 340], "SW1.1")
        .ground("SW1.2");
      return sketch.settings({ window: 0.5 }).done();
    },
  },
  {
    id: "ch32-knob-servo",
    title: "CH32V003J4M6 turns a servo with a knob",
    description:
      "The 8-pin CH32V003J4M6, a 48 MHz RISC-V chip, reads the potentiometer on PA2 with its 10-bit ADC and sends the servo a pulse every 20 ms from TIM1 on PC4: 0.54 ms turns it to 0°, 2.4 ms to 180°.",
    category: "Microcontrollers",
    keywords:
      "ch32 ch32v003 ch32v003j4m6 wch risc-v riscv 8-pin sop8 servo sg90 adc pwm tim1 potentiometer knob c",
    level: "basic",
    tags: ["ch32", "servo", "adc"],
    caption: [
      "The ADC reads RV1 on PA2; TIM1 sends the servo a 0.54 to 2.4 ms pulse from PC4.",
      "The servo follows the knob.",
    ],
    hint: "Drag RV1 to turn the servo",
    build: () =>
      new Sketch("ch32-knob-servo.mcusim")
        // Flipped, so that VDD stands above the inputs, under the 5 V rail.
        .add("U1", "ch32v003j4m6", [500, 320], { flip: true, params: { vcc: 5 }, text: CH32_SERVO_HEX })
        .add("V1", "dcVoltage", [140, 300])
        .add("RV1", "potentiometer", [240, 300], {
          rot: 3,
          flip: true,
          params: { ohms: 10e3, position: 0.25 },
        })
        .add("SV1", "servo", [760, 380], { rot: 1, model: "sg90" })
        // The 5 V rail and what drops from it.
        .wire("V1.1", [140, 200], [740, 200], "SV1.VCC")
        .wire([240, 200], "RV1.end 2")
        .wire([360, 200], [360, 280], "U1.VDD")
        // The knob to the ADC, the pulses to the servo.
        .wire("RV1.wiper", "U1.PA2")
        .wire("U1.PC4", [720, 320], "SV1.SIG")
        .label([640, 320], "sig", 3)
        .wire("SV1.GND", [760, 320], [900, 320])
        .ground([900, 320])
        .wire("U1.VSS", [360, 320])
        .ground([360, 320])
        .ground("V1.2")
        .ground("RV1.end 1")
        .probes("sig")
        .settings({ window: 50e-3 })
        .done(),
  },
  {
    id: "stm8-pot-dimmer",
    title: "STM8S003F3P6 potentiometer dimmer",
    description:
      "The STM8S003F3P6, a small 8-bit microcontroller, reads the potentiometer on PD6 with its 10-bit ADC, and TIM2 dims the LED on PD3 with 977 Hz PWM of the same duty. VCAP is the output of the chip's own 1.8 V regulator, which needs C1.",
    category: "Microcontrollers",
    keywords:
      "stm8 stm8s stm8s003 stm8s003f3p6 st 8-bit adc pwm tim2 timer potentiometer dimmer led duty c sdcc",
    level: "basic",
    tags: ["stm8", "adc", "pwm"],
    caption: ["The ADC reads RV1 on PD6; TIM2 makes 977 Hz PWM on PD3 with a matching duty."],
    hint: "Drag RV1 to dim the LED",
    build: () =>
      new Sketch("stm8-pot-dimmer.mcusim")
        // Flipped, so that VDD stands at the top, under the 5 V rail.
        .add("U1", "stm8s003f3p6", [500, 320], { flip: true, text: STM8_DIMMER_HEX })
        .add("V1", "dcVoltage", [120, 320])
        .add("RV1", "potentiometer", [220, 360], {
          rot: 3,
          flip: true,
          params: { ohms: 10e3, position: 0.3 },
        })
        .add("C1", "capacitor", [320, 260], { params: { farads: 1e-6 } })
        // The 5 V rail and what drops from it.
        .wire("V1.1", [120, 180], [360, 180], [360, 240], "U1.VDD")
        .wire([220, 180], "RV1.end 2")
        .wire("C1.2", "U1.VCAP")
        .wire("C1.1", [260, 260])
        .ground([260, 260])
        .wire("U1.VSS", [360, 280])
        .ground([360, 280])
        .ground("V1.2")
        .ground("RV1.end 1")
        // The knob to the ADC, the PWM to the LED.
        .wire("RV1.wiper", "U1.PD6")
        .add("R1", "resistor", [720, 400], { params: { ohms: 470 } })
        .add("LED1", "led", [800, 440], { rot: 1 })
        .wire("U1.PD3", "R1.1")
        .label([660, 400], "pwm", 3)
        .wire("R1.2", "LED1.anode")
        .ground("LED1.cathode")
        .probes("pwm")
        .settings({ window: 5e-3 })
        .done(),
  },
  {
    id: "nucleo-toggle-button",
    title: "Nucleo-F446RE button toggles an LED",
    description:
      "Each press of the button on D2 turns the board's green LD2 (on D13) and the LED on D3 over. The program reads the button every 5 ms and waits for four equal readings, so its bounces do not count.",
    category: "Microcontrollers",
    keywords:
      "stm32 stm32f446 stm32f446re nucleo nucleo-64 arm cortex-m4 button toggle debounce led ld2 gpio pull-up systick c",
    level: "basic",
    tags: ["stm32", "nucleo", "button"],
    caption: ["Each press of SW1 on D2 toggles LED1 on D3 and the board's LD2."],
    hint: "Press SW1 to toggle the LEDs",
    build: () =>
      new Sketch("nucleo-toggle-button.mcusim")
        .add("U1", "nucleoF446", [300, 300], { text: NUCLEO_TOGGLE_HEX })
        .add("R1", "resistor", [680, 440], { params: { ohms: 330 } })
        .add("LED1", "led", [760, 480], { rot: 1 })
        .wire("U1.D3", "R1.1")
        .label([600, 440], "led", 3)
        .wire("R1.2", "LED1.anode")
        .ground("LED1.cathode")
        .add("SW1", "pushButton", [580, 520], { rot: 1 })
        .wire("U1.D2", [580, 460], "SW1.1")
        .ground("SW1.2")
        .probes("led")
        .settings({ window: 1 })
        .done(),
  },
  {
    id: "stm32-blink-button",
    title: "STM32 Blue Pill blink and button",
    description:
      "SysTick wraps every 100 ms and the program counts the wraps: the board's PC13 LED blinks at 1 Hz, and at 5 Hz while you hold the button on PB12.",
    category: "Microcontrollers",
    keywords: "stm32 stm32f103 blue pill arm cortex-m3 blink led pc13 button gpio pull-up systick",
    level: "basic",
    tags: ["stm32", "blink", "button"],
    caption: ["SysTick blinks the PC13 LED at 1 Hz.", "Hold SW1 on PB12 and it blinks at 5 Hz."],
    supplyLabels: BOARD_SUPPLY,
    hint: "Hold SW1 to blink faster",
    build: () =>
      bluePill("stm32-blink-button.mcusim", [400, 300], STM32_BLINK_HEX, { C13: "led" })
        .add("SW1", "pushButton", [700, 200], { rot: 1 })
        .wire("U1.B12", [600, 140], [700, 140], "SW1.1")
        .label([660, 140], "button", 3)
        .ground("SW1.2")
        .probes("led", "button")
        .settings({ window: 3 })
        .done(),
  },
  {
    id: "stm32-pot-dimmer",
    title: "STM32 Blue Pill potentiometer dimmer",
    description:
      "ADC1 converts the potentiometer on PA1 to 12 bits and TIM3 channel 1 turns it into 1953 Hz PWM on PA6, so the LED's duty follows the wiper.",
    category: "Microcontrollers",
    keywords: "stm32 stm32f103 blue pill arm adc pwm tim3 timer potentiometer dimmer led duty",
    level: "intermediate",
    tags: ["stm32", "adc", "pwm"],
    caption: ["ADC1 reads RV1 on PA1 and TIM3 makes 1953 Hz PWM on PA6 with a matching duty."],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const sketch = bluePill("stm32-pot-dimmer.mcusim", [400, 300], STM32_DIMMER_HEX, { "3.3": "3v3" })
        // RV1 hangs under A1, the LED under A6.
        .add("RV1", "potentiometer", [320, 520], { params: { ohms: 10e3, position: 0.3 } })
        .wire("U1.A1", "RV1.wiper")
        .label([320, 460], "pot", 2)
        .ground("RV1.end 1")
        .label("RV1.end 2", "3v3")
        .wire("U1.A6", [420, 460], [500, 460])
        .label([460, 460], "pwm", 1);
      return sideLed(sketch, 1, [540, 460], "Red", 150)
        .probes("pwm", "pot")
        .settings({ window: 3e-3 })
        .done();
    },
  },
  {
    id: "py32-pot-dimmer",
    title: "PY32F002A potentiometer dimmer",
    description:
      "The 20-pin PY32F002A, an Arm Cortex-M0+, converts the potentiometer on PA6 to 12 bits and TIM1 channel 1 turns the reading into 1953 Hz PWM on PA3: the LED's brightness follows the wiper.",
    category: "Microcontrollers",
    keywords: "py32 py32f002a puya arm cortex-m0+ adc pwm tim1 timer potentiometer dimmer led duty clang c",
    level: "basic",
    tags: ["py32", "adc", "pwm"],
    caption: ["The ADC reads RV1 on PA6 and TIM1 makes 1953 Hz PWM on PA3 with a matching duty."],
    hint: "Drag RV1 to dim the LED",
    build: () => {
      // Its supply pins are left open: the chip runs from its 5 V setting, like the pot.
      const sketch = new Sketch("py32-pot-dimmer.mcusim").add("U1", "py32f002a", [460, 320], {
        text: PY32_DIMMER_HEX,
        params: { vcc: 5 },
      });
      potInto(sketch, "U1.PA6", 220, 0.3)
        .wire("U1.PA3", [680, sketch.pin("U1.PA3")[1]])
        .label([640, sketch.pin("U1.PA3")[1]], "pwm", 3);
      return sideLed(sketch, 1, [720, sketch.pin("U1.PA3")[1]], "Green", 330)
        .probes("pwm", "pot")
        .settings({ window: 3e-3 })
        .done();
    },
  },
  {
    id: "py32-serial-button",
    title: "PY32F002A blink, button and serial",
    description:
      "The PY32F002A does three jobs in one loop: SysTick blinks the LED on PB1 at 1 Hz, USART1 sends back what you type in the Serial tab at 9600 baud, and a press on SW1 (EXTI0, PA0) sends a line.",
    category: "Microcontrollers",
    keywords:
      "py32 py32f002a puya arm cortex-m0+ usart serial echo 9600 button exti blink led systick clang c",
    level: "basic",
    tags: ["py32", "button", "serial"],
    caption: [
      "SysTick blinks the LED on PB1 at 1 Hz.",
      "USART1 at 9600 baud echoes what you type and reports SW1.",
    ],
    hint: "Press SW1, or type in the Serial tab",
    build: () => {
      const sketch = new Sketch("py32-serial-button.mcusim").add("U1", "py32f002a", [460, 320], {
        text: PY32_ECHO_HEX,
      });
      const [x0, y0] = sketch.pin("U1.PA0");
      const yLed = sketch.pin("U1.PB1")[1];
      sketch
        .add("SW1", "pushButton", [x0 + 260, y0 + 60], { rot: 1 })
        .wire("U1.PA0", [x0 + 260, y0], "SW1.1")
        .ground("SW1.2")
        .wire("U1.PB1", [x0 + 220, yLed])
        .label([x0 + 80, yLed], "led", 3);
      sideLed(sketch, 1, [x0 + 260, yLed], "Green", 330);
      return terminal(flags(sketch, ["U1.PA3", "U1.PA2"], ["rx", "tx"], 0, 40), [600, 560])
        .probes("led")
        .settings({ window: 3 })
        .done();
    },
  },
  {
    id: "py32-sop8-chaser",
    title: "PY32F002AL15S LED chaser",
    description:
      "The 8-pin PY32F002AL15S lights four LEDs one at a time, back and forth (PA1, PA2, PA3, PA4, PA3, PA2, …), 100 ms each, counted by SysTick.",
    category: "Microcontrollers",
    keywords:
      "py32 py32f002al15s sop8 8-pin puya arm cortex-m0+ led chaser knight rider gpio systick clang c",
    level: "basic",
    tags: ["py32", "led"],
    caption: ["PA1 to PA4 light in turn, 100 ms each, back and forth."],
    hint: "Watch the LEDs, or the Logic tab",
    build: () => {
      const sketch = new Sketch("py32-sop8-chaser.mcusim").add("U1", "py32f002al15s", [460, 300], {
        text: PY32_CHASER_HEX,
      });
      const [xl, y4] = sketch.pin("U1.PA4");
      const y3 = sketch.pin("U1.PA3")[1];
      const [xr, y1] = sketch.pin("U1.PA1");
      const y2 = sketch.pin("U1.PA2")[1];
      // The lower pin of each side takes the inner LED, so no wires cross.
      sideLed(sketch, 1, [xl - 120, y3], "Red", 330, true);
      sideLed(sketch, 2, [xl - 260, y4], "Red", 330, true);
      sideLed(sketch, 3, [xr + 120, y2], "Red", 330);
      sideLed(sketch, 4, [xr + 260, y1], "Red", 330);
      return sketch
        .wire("U1.PA3", "R1.1")
        .wire("U1.PA4", "R2.1")
        .wire("U1.PA2", "R3.1")
        .wire("U1.PA1", "R4.1")
        .bus(
          [
            [xl - 40, y4],
            [xr + 40, y1],
          ],
          ["pa4", "pa1"],
          3,
        )
        .bus(
          [
            [xl - 40, y3],
            [xr + 40, y2],
          ],
          ["pa3", "pa2"],
          1,
        )
        .logic("pa1", "pa2", "pa3", "pa4")
        .settings({ window: 1 })
        .done();
    },
  },
  {
    id: "esp8266-blink-echo",
    title: "NodeMCU blink and serial echo",
    description:
      "The ESP8266 does two jobs in one loop: its blue LED on GPIO2 (D4) blinks at 1 Hz from the CPU's cycle counter, and UART0 at 115200 baud sends back what you type in the Serial tab.",
    category: "Microcontrollers",
    keywords: "esp8266 nodemcu blink led gpio2 uart serial echo 115200 ccount",
    level: "basic",
    tags: ["esp8266", "blink", "serial"],
    caption: [
      "GPIO2 (D4) blinks the LED at 1 Hz.",
      "UART0 at 115200 baud echoes what you type in the Serial tab.",
    ],
    supplyLabels: BOARD_SUPPLY,
    build: () =>
      terminal(
        flags(
          new Sketch("esp8266-blink-echo.mcusim").add("U1", "nodemcu", [400, 300], {
            text: ESP8266_ECHO_ELF,
          }),
          ["U1.TX", "U1.RX", "U1.D4"],
          ["tx", "rx", "led"],
          1,
          20,
        ),
        [720, 280],
        115200,
      )
        .probes("led")
        .settings({ window: 3 })
        .done(),
  },
  {
    id: "esp32-tft-panel",
    title: "ESP32 tests a feature phone's TFT panel",
    description:
      "A display test on the bare 14-pin 240x320 ST7789 panel of a feature phone, on 3-wire SPI: no DC line, each byte is sent as 9 bits (SDA D23, SCK D18 at 40 MHz, CS D19, RESET D21). The screen turns red, green, blue, white and black, then shows eight colour columns, a grid of 48 colours, lines and squares, and starts again.",
    category: "Microcontrollers",
    keywords:
      "esp32 devkit tft st7789 14 pin fpc 3-wire sdi 9-bit spi mtk feature phone colour color display test",
    level: "advanced",
    tags: ["esp32", "tft", "spi"],
    caption: [
      "3-wire SPI at 40 MHz: every byte goes out as 9 bits, data or command first.",
      "Whole-screen colours, columns, a colour grid, lines and squares, over and over.",
    ],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const sketch = flags(
        new Sketch("esp32-tft-panel.mcusim").add("U1", "esp32devkit", [300, 400], { text: ESP32_TFT_ELF }),
        ["U1.3V3", "U1.D18", "U1.D19", "U1.D21", "U1.D23"],
        ["3v3", "sck", "cs", "rst", "sda"],
        1,
        20,
      ).add("TFT1", "tft", [600, 440], { model: "st7789-fpc" });
      flags(
        sketch,
        ["GND", "CS", "SCK", "SDA", "RESET", "IOVCC", "VCI"].map((p) => `TFT1.${p}`),
        ["0", "cs", "sck", "sda", "rst", "3v3", "3v3"],
        1,
      );
      // The backlight: its three cathodes to ground, its anode through R1.
      const [x, y] = sketch.pin("TFT1.LED+");
      for (const k of [1, 2, 3]) sketch.wire([x + 20 * k, y], [x + 20 * k, y + 20]);
      return sketch
        .wire([x + 20, y + 20], [x + 40, y + 20])
        .wire([x + 40, y + 20], [x + 60, y + 20])
        .ground([x + 60, y + 20])
        .add("R1", "resistor", [x, y + 120], { rot: 1, params: { ohms: 10 } })
        .wire("TFT1.LED+", "R1.1")
        .label("R1.2", "3v3", 1)
        .done();
    },
  },
  {
    id: "pic-pwm-filter",
    title: "PIC16F877A PWM into an RC filter",
    description:
      "A PIC16F877A runs a small CCP1 program: 20 kHz PWM at 51 % on RC2. 4.7 kΩ and 100 nF average it to about 2.55 V; the scope shows both, the counter reads 20 kHz.",
    category: "Microcontrollers",
    keywords: "pic pic16f877a pwm ccp duty cycle dac filter average firmware hex",
    level: "intermediate",
    tags: ["pic", "pwm", "filter"],
    caption: [
      "CCP1 makes 20 kHz PWM at 51 % on RC2.",
      "R1 and C1 average it to about 2.55 V; FC1 reads the frequency.",
    ],
    supplyLabels: CHIP_SUPPLY,
    build: () =>
      new Sketch("pic-pwm-filter.mcusim")
        .add("U1", "picmid", [200, 300], { model: "PIC16F877A", text: PIC_PWM_HEX })
        .add("R1", "resistor", [420, 580], { params: { ohms: 4.7e3 } })
        .add("C1", "capacitor", [500, 640], { rot: 1, params: { farads: 100e-9 } })
        .add("VM1", "voltmeter", [620, 640], { rot: 1 })
        .add("FC1", "freqCounter", [420, 480])
        // RC2 is on the left: its wire goes round under the chip to the filter and the counter.
        .wire("U1.RC2/CCP1", [80, 440], [80, 580], [320, 580], "R1.1")
        .wire([320, 580], [320, 480], "FC1.in")
        .wire("R1.2", [500, 580], "C1.1")
        .wire([500, 580], [620, 580], "VM1.1")
        .ground("C1.2")
        .ground("VM1.2")
        .label([160, 580], "pwm", 1)
        .label([560, 580], "avg", 3)
        .probes("pwm", "avg")
        .done(),
  },
  {
    id: "pic-lcd",
    title: "PIC16F628A writes to a 16x2 LCD",
    description:
      'A PIC16F628A initialises an HD44780 character LCD in 4-bit mode and writes "Hi" plus a custom character, using RB0 (RS), RB1 (E) and RB4 to RB7 (D4 to D7).',
    category: "Microcontrollers",
    keywords: "pic pic16f628a lcd hd44780 1602 character display 4-bit firmware hex",
    level: "intermediate",
    tags: ["pic", "lcd", "hd44780"],
    caption: [
      "RB0 (RS), RB1 (E) and RB4 to RB7 (D4 to D7) drive the LCD in 4-bit mode.",
      'It shows "Hi" and a custom character.',
    ],
    supplyLabels: CHIP_SUPPLY,
    build: () => {
      const bus: [string, string][] = [
        ["RB0/INT", "rs"],
        ["RB1/RX", "e"],
        ["RB4", "d4"],
        ["RB5", "d5"],
        ["RB6/T1CKI", "d6"],
        ["RB7", "d7"],
      ];
      const sketch = new Sketch("pic-lcd.mcusim")
        .add("V1", "dcVoltage", [20, 260], { params: { volts: 5 } })
        .add("U1", "picmid", [200, 260], { model: "PIC16F628A", text: PIC_LCD_HEX })
        .label("V1.1", "vcc")
        .ground("V1.2");
      for (const [pin, net] of bus) sketch.label(`U1.${pin}`, net);
      lcd16x2(sketch, "LCD1", [400, 140], "vcc");
      return sketch.logic("rs", "e", "d4", "d5", "d6", "d7").done();
    },
  },
  {
    id: "ips-inverter",
    title: "IPS inverter board (dsPIC30F2010)",
    description:
      "The controller, 16x2 LCD, TLP250 gate drives and IRF3205 H-bridge of an inverter board. It comes without a program: load your own HEX into U1.",
    category: "Microcontrollers",
    keywords: "ips ups inverter dspic dspic30f2010 h-bridge tlp250 gate drive lcd firmware hex",
    level: "advanced",
    tags: ["dspic", "inverter", "h-bridge"],
    caption: [
      "U1 drives the H-bridge through four TLP250 gate drivers and reports on the LCD.",
      "Load your own HEX into U1 to run it.",
    ],
    supplyLabels: CHIP_SUPPLY,
    hint: "Load a HEX into U1 to run it",
    build: ipsExample,
  },
];
