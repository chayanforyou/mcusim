/**
 * Microcontroller circuits. Their firmware is our own (see `firmware.ts`).
 * Add an example here and its simulation check in `tests/mcu.sim.test.ts`.
 */
import type { Pt, Rot } from "@/editor/geometry";
import type { Example } from "./types";
import { Sketch } from "./build";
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
  AVR_THERMO_HEX,
  DSPIC_MCPWM_HEX,
  DSPIC_SOFTPWM_HEX,
  ESP8266_ECHO_ELF,
  PIC_BLINK_HEX,
  PIC_DIMMER_HEX,
  PIC_LCD_HEX,
  PIC_PWM_HEX,
  STM32_BLINK_HEX,
  STM32_DIMMER_HEX,
} from "./firmware";
import { ipsExample } from "./ips";

/** Why boards here take their supply by net label: their 5V / 3V3 and GND header pins are the supply. */
const BOARD_SUPPLY = "the board powers itself; its supply header pins are named, not wired";
/** Why bare chips take theirs by label: one supply feeds the chip, the pots and the module pins around it. */
const CHIP_SUPPLY = "a rail around the chip would cross its pin labels; the supply is named instead";

const DIR: Record<Rot, Pt> = { 0: [1, 0], 1: [0, 1], 2: [-1, 0], 3: [0, -1] };

/**
 * A net label on each pin of `pins`, flags pointing `rot`, on a lead `lead`
 * long (boards: past their outline). "0" is ground: a ground symbol on flags
 * pointing down, else a "GND" label. A pin next to the previous one gets a
 * lead 40 longer, so neighbouring flags do not touch.
 */
function flags(s: Sketch, pins: string[], nets: string[], rot: Rot, lead = 0): Sketch {
  let prev: Pt | undefined;
  let staggered = false;
  pins.forEach((ref, k) => {
    const at = s.pin(ref);
    const near = prev !== undefined && Math.abs(at[0] - prev[0]) + Math.abs(at[1] - prev[1]) <= 20;
    staggered = near && !staggered;
    prev = at;
    const d = lead + (staggered ? 40 : 0);
    const end: Pt = [at[0] + DIR[rot][0] * d, at[1] + DIR[rot][1] * d];
    if (d) s.wire(at, end);
    if (nets[k] === "0" && rot === 1) s.ground(end);
    else s.label(end, nets[k] === "0" ? "GND" : nets[k], rot);
  });
  return s;
}

/** An Arduino Uno `U1` at `at` running `hex`, with net labels on the header pins in `pins` (pin → net). */
function uno(name: string, at: Pt, hex: string, pins: Record<string, string>): Sketch {
  const s = new Sketch(name).add("U1", "arduinoUno", at, { text: hex });
  const side = (top: boolean) =>
    Object.keys(pins)
      .filter((p) => s.pin(`U1.${p}`)[1] < at[1] === top)
      .sort((a, b) => s.pin(`U1.${a}`)[0] - s.pin(`U1.${b}`)[0]);
  for (const [row, rot] of [
    [side(true), 3],
    [side(false), 1],
  ] as const) {
    const refs = row.map((p) => `U1.${p}`);
    flags(
      s,
      refs,
      row.map((p) => pins[p]),
      rot,
      20,
    );
  }
  return s;
}

/** LED `D<n>` with its resistor `R<n>` from net `net` to ground; the resistor's middle at `at`. */
function led(s: Sketch, n: number, at: Pt, net: string, model = "Red", ohms = 330): Sketch {
  return s
    .add(`R${n}`, "resistor", at, { rot: 1, params: { ohms } })
    .add(`D${n}`, "led", [at[0], at[1] + 120], { rot: 1, model })
    .label(`R${n}.1`, net, 3)
    .wire(`R${n}.2`, `D${n}.anode`)
    .ground(`D${n}.cathode`);
}

/** Potentiometer `id` (10 kΩ) across net `vcc` and ground, its wiper on net `wiper`. */
function pot(s: Sketch, id: string, at: Pt, wiper: string, vcc: string, position: number): Sketch {
  return s
    .add(id, "potentiometer", at, { params: { ohms: 10e3, position } })
    .label(`${id}.wiper`, wiper, 3)
    .ground(`${id}.end 1`)
    .label(`${id}.end 2`, vcc, 0);
}

/** A supply `V1` of `volts` on net `net`. */
function supply(s: Sketch, at: Pt, net: string, volts = 5): Sketch {
  return s.add("V1", "dcVoltage", at, { params: { volts } }).label("V1.1", net).ground("V1.2");
}

/** A Blue Pill `U1` at `at` running `hex`, with net labels on the header pins in `pins` (pin → net). */
function bluePill(name: string, at: Pt, hex: string, pins: Record<string, string>): Sketch {
  const s = new Sketch(name).add("U1", "bluePill", at, { text: hex });
  for (const [p, net] of Object.entries(pins)) {
    const top = s.pin(`U1.${p}`)[1] < at[1];
    flags(s, [`U1.${p}`], [net], top ? 3 : 1, 20);
  }
  return s;
}

/** The Uno pins of the LCD bus (lib.h): RS D8, E D9, D4-D7 on D4-D7. */
const LCD_BUS = { D8: "rs", D9: "e", D4: "d4", D5: "d5", D6: "d6", D7: "d7" };

/** A 16x2 LCD `id` at `at` on the LCD bus nets, powered from net `vcc`, contrast pin to ground. */
function lcd16x2(s: Sketch, id: string, at: Pt, vcc = "5v"): Sketch {
  s.add(id, "lcd", at, { model: "1602" });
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
    s,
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
      const s = uno("avr-blink.mcusim", [300, 300], AVR_BLINK_HEX, { D13: "led" });
      return led(s, 1, [660, 200], "led").probes("led").settings({ window: 3 }).done();
    },
  },
  {
    id: "avr-serial-echo",
    title: "Arduino Uno serial echo",
    description:
      "The Uno's USART runs at 9600 baud: it greets the terminal, then sends back each character you type. Open the terminal while running and type.",
    category: "Microcontrollers",
    keywords: "arduino uno avr usart uart serial terminal echo 9600 baud rx tx",
    level: "intermediate",
    tags: ["arduino", "serial", "uart"],
    caption: ["Type in the Serial tab: the Uno's USART sends each character back at 9600 baud."],
    supplyLabels: BOARD_SUPPLY,
    build: () =>
      uno("avr-serial-echo.mcusim", [300, 300], AVR_ECHO_HEX, { D0: "rx", D1: "tx" })
        .add("TERM1", "terminal", [760, 300])
        .label("TERM1.RX", "tx", 2)
        .label("TERM1.TX", "rx", 2)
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
      const s = uno("avr-pot-dimmer.mcusim", [300, 300], AVR_DIMMER_HEX, {
        D9: "pwm",
        A0: "pot",
        "5V": "5v",
      });
      pot(s, "RV1", [660, 520], "pot", "5v", 0.25);
      led(s, 1, [660, 200], "pwm", "Yellow", 220);
      return s.probes("pwm", "pot").settings({ window: 5e-3 }).done();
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
        uno("avr-lcd-hello.mcusim", [300, 400], AVR_HELLO_HEX, { ...LCD_BUS, "5V": "5v" }),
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
      const s = uno("avr-i2c-thermometer.mcusim", [300, 400], AVR_THERMO_HEX, {
        ...LCD_BUS,
        A4: "sda",
        A5: "scl",
        "5V": "5v",
      }).add("RTC1", "rtc", [720, 520], { model: "ds3231", params: { temp: 23.75 } });
      flags(s, ["RTC1.SCL", "RTC1.SDA", "RTC1.VCC", "RTC1.GND"], ["scl", "sda", "5v", "0"], 2);
      return lcd16x2(s, "LCD1", [620, 240]).logic("scl", "sda").done();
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
      const s = uno("avr-ultrasonic-range.mcusim", [300, 400], AVR_RANGE_HEX, {
        ...LCD_BUS,
        D2: "trig",
        D3: "echo",
        "5V": "5v",
      }).add("US1", "hcsr04", [760, 600], { params: { cm: 100 } });
      flags(s, ["US1.VCC", "US1.Trig", "US1.Echo", "US1.Gnd"], ["5v", "trig", "echo", "0"], 1);
      return lcd16x2(s, "LCD1", [620, 240]).logic("trig", "echo").done();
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
      const s = uno("avr-shift-register.mcusim", [300, 400], AVR_CHASER_HEX, {
        D10: "latch",
        D11: "data",
        D13: "clock",
        "5V": "5v",
      }).add("U2", "chip", [800, 300], { model: "74HC595" });
      flags(
        s,
        ["U2.SER", "U2.SRCLK", "U2.~SRCLR", "U2.RCLK", "U2.~OE"],
        ["data", "clock", "5v", "latch", "0"],
        2,
      );
      ["QA", "QB", "QC", "QD", "QE", "QF", "QG", "QH"].forEach((q, k) => {
        const x = 940 + 80 * (7 - k);
        s.add(`R${k + 1}`, "resistor", [x, 480], { rot: 1, params: { ohms: 330 } })
          .add(`D${k + 1}`, "led", [x, 600], { rot: 1, model: "Red" })
          .wire(`U2.${q}`, [x, s.pin(`U2.${q}`)[1]], `R${k + 1}.1`)
          .wire(`R${k + 1}.2`, `D${k + 1}.anode`)
          .ground(`D${k + 1}.cathode`);
      });
      return s.logic("data", "clock", "latch").done();
    },
  },
  {
    id: "avr-i2c-memory",
    title: "Arduino Uno keeps text in I2C memory",
    description:
      "Type a line on the terminal and press Enter: the Uno writes it into the 56-byte RAM of a DS1307 over I2C, reads it back and prints it. The chip's register pointer counts up like a small I2C EEPROM's.",
    category: "Microcontrollers",
    keywords: "arduino uno avr i2c twi wire eeprom memory ds1307 ram 24c02 serial terminal",
    level: "advanced",
    tags: ["arduino", "i2c", "memory"],
    caption: [
      "Type a line and press Enter: the Uno stores it in the DS1307's RAM over I2C,",
      "then reads it back and prints it.",
    ],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const s = uno("avr-i2c-memory.mcusim", [300, 400], AVR_MEMORY_HEX, {
        D0: "rx",
        D1: "tx",
        A4: "sda",
        A5: "scl",
        "5V": "5v",
      })
        .add("RTC1", "rtc", [760, 500], { model: "ds1307" })
        .add("TERM1", "terminal", [800, 240])
        .label("TERM1.RX", "tx", 2)
        .label("TERM1.TX", "rx", 2);
      return flags(s, ["RTC1.SCL", "RTC1.SDA", "RTC1.VCC", "RTC1.GND"], ["scl", "sda", "5v", "0"], 2)
        .logic("scl", "sda", "tx", "rx")
        .done();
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
      const s = uno("avr-rtc-clock.mcusim", [300, 400], AVR_CLOCK_HEX, {
        ...LCD_BUS,
        A4: "sda",
        A5: "scl",
        "5V": "5v",
      }).add("RTC1", "rtc", [720, 520], { model: "ds1307", text: "2026-12-18 09:30:58" });
      flags(s, ["RTC1.SCL", "RTC1.SDA", "RTC1.VCC", "RTC1.GND"], ["scl", "sda", "5v", "0"], 2);
      return lcd16x2(s, "LCD1", [620, 240]).logic("scl", "sda").done();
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
      const s = uno("avr-matrix-clock.mcusim", [300, 600], AVR_MATRIX_HEX, {
        D10: "load",
        D11: "din",
        D13: "clk",
        A4: "sda",
        A5: "scl",
        "5V": "5v",
      })
        .add("DS1", "max7219", [140, 120], { params: { wiring: 0 } })
        .add("RTC1", "rtc", [760, 640], { model: "ds3231", text: "2026-12-18 07:45:58" });
      // Generic wiring (the part's default): input header on the left.
      flags(s, ["DS1.VCC", "DS1.GND", "DS1.DIN", "DS1.CS", "DS1.CLK"], ["5v", "0", "din", "load", "clk"], 2);
      return flags(s, ["RTC1.SCL", "RTC1.SDA", "RTC1.VCC", "RTC1.GND"], ["scl", "sda", "5v", "0"], 2)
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
      const s = uno("avr-tft-colours.mcusim", [300, 400], AVR_TFT_HEX, {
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
        s,
        pins.map((p) => `TFT1.${p}`),
        ["5v", "0", "cs", "rst", "dc", "sda", "sck", "5v"],
        1,
      )
        .logic("cs", "dc", "sda", "sck")
        .done();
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
      const s = uno("avr-graphic-lcd.mcusim", [300, 400], AVR_GLCD_HEX, {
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
        s,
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
      const s = new Sketch("pic12-blink-level.mcusim").add("U1", "picmid", [300, 300], {
        model: "PIC12F675",
        text: PIC_BLINK_HEX,
      });
      supply(s, [80, 300], "vdd");
      flags(s, ["U1.GP5/T1CKI", "U1.GP4/AN3"], ["bar3", "bar2"], 2);
      flags(s, ["U1.GP0/AN0", "U1.GP1/AN1", "U1.GP2/AN2"], ["blink", "level", "bar1"], 0);
      pot(s, "RV1", [300, 520], "level", "vdd", 0.6);
      led(s, 1, [520, 200], "blink");
      ["bar1", "bar2", "bar3"].forEach((net, k) => led(s, k + 2, [600 + 80 * k, 200], net, "Green"));
      return s.logic("blink", "bar1", "bar2", "bar3").settings({ window: 3 }).done();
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
      const s = new Sketch("pic16-pot-dimmer.mcusim").add("U1", "picmid", [300, 400], {
        model: "PIC16F877A",
        text: PIC_DIMMER_HEX,
      });
      supply(s, [80, 160], "vdd");
      flags(s, ["U1.RA0/AN0", "U1.RC2/CCP1"], ["pot", "pwm"], 2, 20);
      pot(s, "RV1", [100, 340], "pot", "vdd", 0.3);
      led(s, 1, [100, 600], "pwm", "Yellow", 220);
      return s.probes("pwm", "pot").settings({ window: 1e-3 }).done();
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
      const s = new Sketch("dspic4013-pot-dimmer.mcusim").add("U1", "dspic30f4013", [300, 400], {
        text: DSPIC_SOFTPWM_HEX,
      });
      supply(s, [80, 160], "vdd");
      flags(s, ["U1.RB0"], ["pot"], 2, 20);
      flags(s, ["U1.RD0"], ["pwm"], 0, 20);
      pot(s, "RV1", [100, 340], "pot", "vdd", 0.3);
      led(s, 1, [560, 300], "pwm", "Green", 220);
      return s.probes("pwm", "pot").settings({ window: 3e-3 }).done();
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
      const s = new Sketch("dspic2010-pot-dimmer.mcusim").add("U1", "dspic30f2010", [300, 400], {
        text: DSPIC_MCPWM_HEX,
      });
      supply(s, [80, 160], "vdd");
      flags(s, ["U1.RB0"], ["pot"], 2, 20);
      flags(s, ["U1.RE1"], ["pwm"], 0, 20);
      pot(s, "RV1", [100, 400], "pot", "vdd", 0.3);
      led(s, 1, [560, 300], "pwm", "Green", 220);
      return s.probes("pwm", "pot").settings({ window: 100e-6 }).done();
    },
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
    build: () => {
      const s = bluePill("stm32-blink-button.mcusim", [400, 300], STM32_BLINK_HEX, {
        B12: "button",
        C13: "led",
      })
        .add("SW1", "pushButton", [60, 140], { rot: 1 })
        .label("SW1.1", "button", 3)
        .ground("SW1.2");
      return s.probes("led", "button").settings({ window: 3 }).done();
    },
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
      const s = bluePill("stm32-pot-dimmer.mcusim", [400, 300], STM32_DIMMER_HEX, {
        A1: "pot",
        A6: "pwm",
        "3.3": "3v3",
      });
      pot(s, "RV1", [300, 560], "pot", "3v3", 0.3);
      led(s, 1, [760, 160], "pwm", "Red", 150);
      return s.probes("pwm", "pot").settings({ window: 3e-3 }).done();
    },
  },
  {
    id: "esp8266-blink-echo",
    title: "NodeMCU blink and serial echo",
    description:
      "The ESP8266 does two jobs in one loop: its blue LED on GPIO2 (D4) blinks at 1 Hz from the CPU's cycle counter, and UART0 at 115200 baud sends back what you type on the terminal.",
    category: "Microcontrollers",
    keywords: "esp8266 nodemcu blink led gpio2 uart serial echo terminal 115200 ccount",
    level: "basic",
    tags: ["esp8266", "blink", "serial"],
    caption: [
      "GPIO2 (D4) blinks the LED at 1 Hz.",
      "UART0 at 115200 baud echoes what you type in the Serial tab.",
    ],
    supplyLabels: BOARD_SUPPLY,
    build: () => {
      const s = new Sketch("esp8266-blink-echo.mcusim").add("U1", "nodemcu", [400, 300], {
        text: ESP8266_ECHO_ELF,
      });
      flags(s, ["U1.TX", "U1.RX"], ["tx", "rx"], 1, 20);
      flags(s, ["U1.D4"], ["led"], 1, 20);
      s.add("TERM1", "terminal", [820, 280], { params: { baud: 115200, high: 3.3 } })
        .label("TERM1.RX", "tx", 2)
        .label("TERM1.TX", "rx", 2);
      return s.probes("led").settings({ window: 3 }).done();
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
        .add("R1", "resistor", [340, 160], { params: { ohms: 4.7e3 } })
        .add("C1", "capacitor", [420, 240], { rot: 1, params: { farads: 100e-9 } })
        .add("VM1", "voltmeter", [520, 240], { rot: 1 })
        .add("FC1", "freqCounter", [720, 480])
        .label("U1.RC2/CCP1", "pwm")
        .label("R1.1", "pwm", 3)
        .wire("R1.2", [420, 160], "C1.1")
        .ground("C1.2")
        .wire([420, 160], [520, 160], "VM1.1")
        .label([460, 160], "avg", 3)
        .ground("VM1.2")
        .probes("pwm", "avg")
        .label("FC1.in", "pwm")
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
      const s = new Sketch("pic-lcd.mcusim")
        .add("V1", "dcVoltage", [60, 260], { params: { volts: 5 } })
        .add("U1", "picmid", [200, 260], { model: "PIC16F628A", text: PIC_LCD_HEX })
        .add("LCD1", "lcd", [400, 140], { model: "1602" })
        .label("V1.1", "vcc")
        .ground("V1.2");
      for (const [pin, net] of bus) s.label(`U1.${pin}`, net);
      // LCD pins from left to right, flags hanging below; every other flag sits a step lower so neighbours do not touch.
      const lcd = [
        "gnd",
        "vcc",
        "gnd",
        "rs",
        "gnd",
        "e",
        "",
        "",
        "",
        "",
        "d4",
        "d5",
        "d6",
        "d7",
        "vcc",
        "gnd",
      ];
      lcd.forEach((net, k) => {
        if (!net) return;
        const pin = s.pin(`LCD1.${k + 1}`);
        if (k % 2 === 0) s.label(pin, net, 1);
        else s.wire(pin, [pin[0], pin[1] + 40]).label([pin[0], pin[1] + 40], net, 1);
      });
      return s.logic("rs", "e", "d4", "d5", "d6", "d7").done();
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
