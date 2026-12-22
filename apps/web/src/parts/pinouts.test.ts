/**
 * Package pinouts against the vendor datasheets' pin diagrams, read pin by
 * pin (pin numbers matched to labels by their position on the page). Each
 * list is pin 1 first, the port (or first function) of every pin. Microchip
 * documents: DS70118J, DS70138G, DS41291D, DS41190G, DS41211D, DS39597C,
 * DS30325B, DS35007C, DS40300C, DS40044G, DS40039F, DS39582C. ATmega328P:
 * Atmel 8161CS and 8271DS (Microchip's own download refused the fetch, so
 * these two Atmel documents were read from university mirrors). STC8G1K08A:
 * STC8G family Reference Manual, 2022-03-09. PY32F002A: Puya PY32F002A
 * datasheet Rev 0.1 (TSSOP20 pin diagram) and Rev 0.2 (SOP8, table 3-2).
 */
import { describe, expect, it } from "vitest";
import type { Part } from "@/editor/model";
import {
  BLACK_PILL,
  BLUE_PILL,
  type Board,
  D1_MINI,
  ESP01,
  ESP32_DEVKIT,
  NANO,
  NODEMCU,
  CH32V003_EVT,
  NUCLEO_F446,
  stm32PinNames,
  PRO_MINI,
  UNO,
} from "./boards";
import {
  ATMEGA328P_PACKAGE,
  DSPIC30F2010_PACKAGE,
  DSPIC30F4013_PACKAGE,
  PY32F002A_PACKAGE,
  PY32F002AL15S_PACKAGE,
  ch32Pins,
  STC8G1K08A_PACKAGE,
  STM8S003_PACKAGE,
} from "./chips";
import { LCD_PINS } from "./lcdArt";
import { PIC_DEVICES } from "./picDevices";
import { pinNamesOf, TLP250_PINS, type PartKind } from "./registry";

const words = (s: string) => s.split(/\s+/).filter(Boolean);

describe("package pinouts", () => {
  it("dsPIC30F2010 SDIP-28 (DS70118J)", () => {
    expect(DSPIC30F2010_PACKAGE.map((p) => p.name)).toEqual(
      words(`MCLR RB0 RB1 RB2 RB3 RB4 RB5 VSS OSC1 RC15 RC13 RC14 VDD RD1
             RD0 RE8 RF3 RF2 VSS VDD RE5 RE4 RE3 RE2 RE1 RE0 AVSS AVDD`),
    );
  });

  it("dsPIC30F4013 PDIP-40 (DS70138G)", () => {
    expect(DSPIC30F4013_PACKAGE.map((p) => p.name)).toEqual(
      words(`MCLR RB0 RB1 RB2 RB3 RB4 RB5 RB6 RB7 RB8 VDD VSS OSC1 RC15 RC13 RC14 RA11 RD9 RD3 VSS
             VDD RD2 RD8 RF6 RF3 RF2 RF5 RF4 RF1 RF0 VSS VDD RD1 RD0 RB12 RB11 RB10 RB9 AVSS AVDD`),
    );
  });

  it("STC8G1K08A SOP-8 / DIP-8 (STC8G manual)", () => {
    expect(STC8G1K08A_PACKAGE.map((p) => p.name)).toEqual(words("P5.4 VCC P5.5 GND P3.0 P3.1 P3.2 P3.3"));
  });

  it("PY32F002A TSSOP-20 (PY32F002A datasheet)", () => {
    expect(PY32F002A_PACKAGE.map((p) => p.name)).toEqual(
      words("VSS PA13 PA14 PB3 PB6 PA6 PA5 PF0 PF1 PF2 PA0 PA1 PA2 PA3 PA4 PA7 PB0 PB2 PB1 VCC"),
    );
  });

  it("PY32F002AL15S SOP-8 (PY32F002A datasheet)", () => {
    expect(PY32F002AL15S_PACKAGE.map((p) => p.name)).toEqual(words("VCC PA4 PA3 PA14 PA13 PA2 PA1 GND"));
  });

  // DS7147 Rev 10, figure 4 (read off the drawing).
  it("STM8S003F3P6 TSSOP-20 (STM8S003 datasheet)", () => {
    expect(STM8S003_PACKAGE.map((p) => p.name)).toEqual(
      words("PD4 PD5 PD6 NRST PA1 PA2 VSS VCAP VDD PA3 PB5 PB4 PC3 PC4 PC5 PC6 PC7 PD1 PD2 PD3"),
    );
  });

  // CH32V003 datasheet V1.8, pin diagrams of chapter 2.1 (read off the drawings).
  it.each([
    ["ch32v003f4p6", "PD4 PD5 PD6 NRST PA1 PA2 VSS PD0 VDD PC0 PC1 PC2 PC3 PC4 PC5 PC6 PC7 PD1 PD2 PD3"],
    ["ch32v003a4m6", "PC1 PC2 PC3 PC4 PC6 PC7 PD1 PD4 PD5 PD6 NRST PA1 PA2 VSS VDD PC0"],
    ["ch32v003j4m6", "PD6/PA1 VSS PA2 VDD PC1 PC2 PC4 PD4/PD5/PD1"],
  ] as const)("%s (CH32V003 datasheet)", (kind, pins) => {
    expect(ch32Pins(kind).pkg.map((p) => p.name)).toEqual(words(pins));
  });

  it("ATmega328P PDIP-28 (Atmel 8161CS, 8271DS)", () => {
    expect(ATMEGA328P_PACKAGE.map((p) => p.name)).toEqual(
      words(`RESET PD0 PD1 PD2 PD3 PD4 VCC GND PB6 PB7 PD5 PD6 PD7 PB0
             PB1 PB2 PB3 PB4 PB5 AVCC AREF GND PC0 PC1 PC2 PC3 PC4 PC5`),
    );
  });

  // PIC DIP packages: [device, datasheet, pins].
  const PICS: [string, string, string][] = [
    ["PIC12F629", "DS41190G", "Vdd GP5 GP4 GP3 GP2 GP1 GP0 Vss"],
    ["PIC12F675", "DS41190G", "Vdd GP5 GP4 GP3 GP2 GP1 GP0 Vss"],
    ["PIC12F683", "DS41211D", "Vdd GP5 GP4 GP3 GP2 GP1 GP0 Vss"],
    [
      "PIC16F72",
      "DS39597C",
      `MCLR RA0 RA1 RA2 RA3 RA4 RA5 Vss OSC1 OSC2 RC0 RC1 RC2 RC3
       RC4 RC5 RC6 RC7 Vss Vdd RB0 RB1 RB2 RB3 RB4 RB5 RB6 RB7`,
    ],
    [
      "PIC16F73",
      "DS30325B",
      `MCLR RA0 RA1 RA2 RA3 RA4 RA5 Vss OSC1 OSC2 RC0 RC1 RC2 RC3
       RC4 RC5 RC6 RC7 Vss Vdd RB0 RB1 RB2 RB3 RB4 RB5 RB6 RB7`,
    ],
    ["PIC16F84A", "DS35007C", "RA2 RA3 RA4 MCLR Vss RB0 RB1 RB2 RB3 RB4 RB5 RB6 RB7 Vdd OSC2 OSC1 RA0 RA1"],
    ["PIC16F628", "DS40300C", "RA2 RA3 RA4 RA5 Vss RB0 RB1 RB2 RB3 RB4 RB5 RB6 RB7 Vdd RA6 RA7 RA0 RA1"],
    ["PIC16F628A", "DS40044G", "RA2 RA3 RA4 RA5 Vss RB0 RB1 RB2 RB3 RB4 RB5 RB6 RB7 Vdd RA6 RA7 RA0 RA1"],
    ["PIC16F676", "DS40039F", "Vdd RA5 RA4 RA3 RC5 RC4 RC3 RC2 RC1 RC0 RA2 RA1 RA0 Vss"],
    [
      "PIC16F877A",
      "DS39582C",
      `MCLR RA0 RA1 RA2 RA3 RA4 RA5 RE0 RE1 RE2 VDD VSS OSC1 OSC2 RC0 RC1 RC2 RC3 RD0 RD1
       RD2 RD3 RC4 RC5 RC6 RC7 RD4 RD5 RD6 RD7 VSS VDD RB0 RB1 RB2 RB3 RB4 RB5 RB6 RB7`,
    ],
    [
      "PIC16F887",
      "DS41291D",
      `RE3 RA0 RA1 RA2 RA3 RA4 RA5 RE0 RE1 RE2 VDD VSS RA7 RA6 RC0 RC1 RC2 RC3 RD0 RD1
       RD2 RD3 RC4 RC5 RC6 RC7 RD4 RD5 RD6 RD7 VSS VDD RB0 RB1 RB2 RB3 RB4 RB5 RB6 RB7`,
    ],
  ];

  it.each(PICS)("%s DIP (%s)", (name, _, pins) => {
    const d = PIC_DEVICES.find((q) => q.name === name)!;
    expect(d.package.map((p) => p.split("/")[0])).toEqual(words(pins));
  });

  it("checks every PIC device", () => {
    expect(PIC_DEVICES.map((d) => d.name).sort()).toEqual(PICS.map(([n]) => n).sort());
  });
});

/**
 * Other parts whose pin list is a package's pin order or a module's header
 * order (pin 1 first), against the maker's documents: TI SLFS022K (NE555),
 * TI SNIS159H (LM35), IR PD60046-O (IR2104), IR PD60147 Rev.T (IR2110),
 * Toshiba TLP250 2007-10-01, Newhaven NHD-0216K1Z (16x2 LCD header), Winstar
 * WG12864E1-TMI-V#N (KS0108-type 128x64 header), Waveshare LCD12864-ST
 * (ST7920 128x64 header), LCD wiki MSP2807 and MSP1803 (14- and 8-pin TFT
 * boards), Elecfreaks HC-SR04, Arduino A000066 and Nano full pinouts.
 */
describe("module headers and small packages", () => {
  const names = (kind: PartKind, model?: string) =>
    pinNamesOf({ id: "U1", kind, at: [0, 0], rot: 0, params: {}, model } as Part)!;

  it.each([
    ["timer555", undefined, "gnd trig out reset ctrl thr dis vcc"],
    ["ir2104", undefined, "VCC IN SD COM LO VS HO VB"],
    // DIP-14 without the NC pins 4, 8 and 14.
    ["ir2110", undefined, "LO COM VCC VS VB HO VDD HIN SD LIN VSS"],
    ["lm35", undefined, "+Vs Vout GND"],
    ["hcsr04", undefined, "VCC Trig Echo Gnd"],
    ["glcd", "ks0108", "VSS VDD V0 D/I R/W E DB0 DB1 DB2 DB3 DB4 DB5 DB6 DB7 CS1 CS2 RST VEE LED+ LED−"],
    ["glcd", "st7920", "VSS VDD V0 RS R/W E DB0 DB1 DB2 DB3 DB4 DB5 DB6 DB7 PSB NC RST VOUT BLA BLK"],
    ["tft", "ili9341-28", "VCC GND CS RESET DC SDI SCK LED SDO T_CLK T_CS T_DIN T_DO T_IRQ"],
    ["tft", "st7735-18", "VCC GND CS RESET A0 SDA SCK LED"],
    ["tft", "st7789-fpc", "NC GND CS DC SCK SDA RESET TE IOVCC VCI LED+ LED- LED- LED-"],
  ] as [PartKind, string | undefined, string][])("%s %s", (kind, model, pins) => {
    expect(names(kind, model).map((n) => n.split(" (")[0])).toEqual(words(pins));
  });

  it("16x2 LCD header (NHD-0216K1Z)", () => {
    expect(LCD_PINS).toEqual(words("VSS VDD V0 RS RW E D0 D1 D2 D3 D4 D5 D6 D7 A K"));
  });

  it("TLP250 (DIP-8: 2 anode, 3 cathode, 5 GND, 6 and 7 VO, 8 VCC)", () => {
    expect(TLP250_PINS.map((q) => q.name)).toEqual(words("A K VCC VO GND"));
  });

  /** Header names of a board along each row (top row first), left to right. */
  const rows = (b: Board) =>
    [...new Set(b.pins.map((q) => q.at[1]))]
      .sort((y, z) => y - z)
      .map((y) =>
        b.pins
          .filter((q) => q.at[1] === y)
          .sort((q, r) => q.at[0] - r.at[0])
          .map((q) => q.name),
      );

  it("Arduino Uno R3 headers (A000066 full pinout)", () => {
    expect(rows(UNO)).toEqual([
      words("SCL SDA AREF GND D13 D12 D11 D10 D9 D8 D7 D6 D5 D4 D3 D2 D1 D0"),
      words("IOREF RESET 3.3V 5V GND GND VIN A0 A1 A2 A3 A4 A5"),
    ]);
  });

  it("Arduino Nano headers, USB at the left (Arduino Nano full pinout)", () => {
    expect(rows(NANO)).toEqual([
      words("D12 D11 D10 D9 D8 D7 D6 D5 D4 D3 D2 GND RST RX0 TX1"),
      words("D13 3V3 AREF A0 A1 A2 A3 A4 A5 A6 A7 5V RST GND VIN"),
    ]);
  });
});

/**
 * Board headers as drawn (top row and bottom row left to right, an end
 * column top to bottom), against the makers' drawings turned to our view:
 * - Pro Mini: SparkFun DEV-11113 graphical datasheet (ProMini16MHzv2) and
 *   schematic Arduino-Pro-Mini-v14 (JP1, JP6, JP7). Verified.
 * - Blue Pill: stm32-base.org header lists and board photo. De-facto (no
 *   maker documentation).
 * - Black Pill: WeAct Studio STM32F4x1 pinout diagram (MiniSTM32F4x1 repo).
 * - NodeMCU: nodemcu-devkit-v1.0 NODEMCU_DEVKIT_V1.0_PINMAP.png.
 * - D1 mini: wemos.cc d1_mini_v4.0.0 pin diagram.
 * - ESP-01 / ESP-01S: Ai-Thinker ESP-01 V1.2 drawing and ESP-01S
 *   specification V1.1 §4 (pin 1 GND … pin 8 VCC).
 * - ESP32 DevKit V1: DOIT 30-pin board; no maker documentation, de-facto
 *   (Random Nerd Tutorials "ESP32 DEVKIT V1 – DOIT, 30 GPIOs" and Last
 *   Minute Engineers "ESP32 Dev. Board Pinout" agree). Not the Espressif
 *   DevKitC (38 pins).
 */
describe("board headers", () => {
  /** Top and bottom rows (left to right) and, with `column`, the left end column (top to bottom). */
  const headers = (b: Board, column = false) => {
    const x0 = Math.min(...b.pins.map((q) => q.at[0]));
    const ys = b.pins.map((q) => q.at[1]);
    const inRows = column ? b.pins.filter((q) => q.at[0] !== x0) : b.pins;
    const along = (y: number) =>
      inRows
        .filter((q) => q.at[1] === y)
        .sort((q, r) => q.at[0] - r.at[0])
        .map((q) => q.name);
    return {
      top: along(Math.min(...ys)),
      bottom: along(Math.max(...ys)),
      column: column
        ? b.pins
            .filter((q) => q.at[0] === x0)
            .sort((q, r) => q.at[1] - r.at[1])
            .map((q) => q.name)
        : [],
    };
  };

  it("Arduino Pro Mini, FTDI header at the left", () => {
    expect(headers(PRO_MINI, true)).toEqual({
      top: words("RAW GND RST VCC A3 A2 A1 A0 D13 D12 D11 D10"),
      bottom: words("TXO RXI RST GND D2 D3 D4 D5 D6 D7 D8 D9"),
      column: words("GRN TXO RXI VCC GND BLK"),
    });
  });

  const PILL_TOP = words("3.3 G 5V B9 B8 B7 B6 B5 B4 B3 A15 A12 A11 A10 A9 A8 B15 B14 B13 B12");

  // Both rows have pin 1 (VB, 3.3) at the SWD end; B12 is at the USB end.
  it("Blue Pill, SWD header at the left", () => {
    expect(headers(BLUE_PILL, true)).toEqual({
      top: PILL_TOP,
      bottom: words("VB C13 C14 C15 A0 A1 A2 A3 A4 A5 A6 A7 B0 B1 B10 B11 R 3.3 G G"),
      column: words("3.3 DIO CLK G"),
    });
  });

  it("Black Pill, SWD header at the left", () => {
    expect(headers(BLACK_PILL, true)).toEqual({
      top: PILL_TOP,
      bottom: words("VB C13 C14 C15 R A0 A1 A2 A3 A4 A5 A6 A7 B0 B1 B2 B10 3.3 G 5V"),
      column: words("3.3 DIO CLK G"),
    });
  });

  // WCH's schematic CH32V003F4P6-R0-1v1 (P1, P2, P4) and the silkscreen on its photo.
  it("CH32V003F4P6 EVT, headers P1, P2 and P4", () => {
    const side = (left: boolean) =>
      CH32V003_EVT.pins
        .filter((q) => q.at[0] < 0 === left)
        .sort((q, r) => q.at[1] - r.at[1])
        .map((q) => q.name);
    // Each row's outer pin, then its inner one.
    expect(side(true)).toEqual(words("VCC VCC PD4 PD5 PD6 NRST PA1 PA2 PD0 PC0 GND GND GND GND"));
    expect(side(false)).toEqual(words("LED2 LED1 VCC VCC GND GND PD1 PD3 PC7 PD2 PC5 PC6 PC3 PC4 PC1 PC2"));
    // Every port pin of the chip is on a header, once.
    const ports = CH32V003_EVT.pins.map((q) => q.signal).filter((s) => /^P[ACD]\d$/.test(s));
    expect(ports.sort()).toEqual([...stm32PinNames("CH32V003F4P6")].sort());
  });

  // UM1724 Rev 17, table 19, both connectors of each side from the top.
  it("Nucleo-F446RE, ARDUINO connectors", () => {
    const side = (left: boolean) =>
      NUCLEO_F446.pins
        .filter((q) => q.at[0] < 0 === left)
        .sort((q, r) => q.at[1] - r.at[1])
        .map((q) => `${q.name}=${q.signal}`);
    expect(side(true)).toEqual(
      words(
        "NC=NC IOREF=3V3 RESET=RESET 3V3=3V3 5V=5V GND=GND GND=GND VIN=VIN A0=PA0 A1=PA1 A2=PA4 A3=PB0 A4=PC1 A5=PC0",
      ),
    );
    expect(side(false)).toEqual(
      words(
        "D15=PB8 D14=PB9 AREF=NC GND=GND D13=PA5 D12=PA6 D11=PA7 D10=PB6 D9=PC7 D8=PA9 " +
          "D7=PA8 D6=PB10 D5=PB4 D4=PB5 D3=PB3 D2=PA10 D1=PA2 D0=PA3",
      ),
    );
  });

  it("NodeMCU DevKit v1.0, USB at the left", () => {
    expect(headers(NODEMCU)).toEqual({
      top: words("VIN G RST EN 3V G CLK SD0 CMD SD1 SD2 SD3 RSV RSV A0"),
      bottom: words("3V G TX RX D8 D7 D6 D5 G 3V D4 D3 D2 D1 D0"),
      column: [],
    });
  });

  it("D1 mini, USB at the left", () => {
    expect(headers(D1_MINI)).toEqual({
      top: words("3V3 D8 D7 D6 D5 D0 A0 RST"),
      bottom: words("5V G D4 D3 D2 D1 RX TX"),
      column: [],
    });
  });

  it("ESP-01: the owner's six-terminal row along the bottom, not the real 2×4 header", () => {
    expect(new Set(ESP01.pins.map((q) => q.at[1])).size).toBe(1);
    expect([...ESP01.pins].sort((q, r) => q.at[0] - r.at[0]).map((q) => q.name)).toEqual(
      words("GPIO0 GPIO1 TX RX GPIO2 GPIO3"),
    );
  });

  it("ESP32 DevKit V1 (DOIT, 30 pins), USB at the left", () => {
    expect(headers(ESP32_DEVKIT)).toEqual({
      top: words("VIN GND D13 D12 D14 D27 D26 D25 D33 D32 D35 D34 VN VP EN"),
      bottom: words("3V3 GND D15 D2 D4 RX2 TX2 D5 D18 D19 D21 RX0 TX0 D22 D23"),
      column: [],
    });
  });
});

/**
 * Module headers, pin 1 (or the end the list starts at) first:
 * - DS3231 ZS-042 6-pin header: de-facto (Last Minute Engineers DS3231
 *   pinout, esp32.co.uk DS3231 guide agree).
 * - DS1307 "Tiny RTC" 7-pin header SQ DS SCL SDA VCC GND BAT: de-facto (Last
 *   Minute Engineers DS1307 pinout, mcauser/micropython-tinyrtc-i2c agree).
 * - MAX7219 FC-16: input VCC GND DIN CS CLK, output VCC GND DOUT CS CLK
 *   (Last Minute Engineers, MD_MAX72XX FC-16 page): de-facto.
 * - HUB75: IDC-16 pin order from Adafruit's 32x16/32x32 matrix guide; pin 8
 *   is E on 1/32-scan panels (Adafruit RGB Matrix Bonnet guide; some
 *   panels put E on pin 4 instead, hzeller/rpi-rgb-led-matrix wiring.md).
 * - DHT module: + OUT − is one of the common 3-pin orders (makers differ;
 *   the bare sensor is VDD DATA NC GND per Aosong DHT11 V1.3 and DHT22).
 * - HC-SR501: GND OUT +Power from the jumper end (MPJA 31227SC); ours is
 *   the same sequence from the other end.
 * - 0.96" SSD1306 I2C OLED: GND VCC SCL SDA, the common order (from
 *   memory; some boards swap GND and VCC).
 * - SG90: brown GND, red V+, orange signal (TowerPro).
 * - 28BYJ-48: Kiatronics connector 1 blue, 2 pink, 3 yellow, 4 orange,
 *   5 red; ours is the same sequence from pin 5.
 */
describe("module headers", () => {
  const names = (kind: PartKind, model?: string) =>
    pinNamesOf({ id: "U1", kind, at: [0, 0], rot: 0, params: {}, model } as Part)!.map((n) =>
      n.split(" (")[0].trim(),
    );

  it.each([
    ["rtc", "ds3231", "32K SQW SCL SDA VCC GND"],
    ["rtc", "ds1307", "SQ DS SCL SDA VCC GND BAT"],
    ["oled", undefined, "GND VCC SCL SDA"],
    ["hub75", undefined, "R1 G1 B1 GND R2 G2 B2 E A B C D CLK LAT OE GND"],
    ["dht", undefined, "+ OUT −"],
    ["pir", undefined, "VCC OUT GND"],
    ["servo", undefined, "GND VCC SIG"],
  ] as [PartKind, string | undefined, string][])("%s %s", (kind, model, pins) => {
    expect(names(kind, model)).toEqual(words(pins));
  });

  it("max7219: input header, DOUT, then the output header's pass-through pins", () => {
    expect(names("max7219", undefined)).toEqual([
      ...words("VCC GND DIN CS CLK DOUT"),
      ...words("VCC GND CS CLK").map((n) => `${n} OUT`),
    ]);
  });

  it("28BYJ-48 wire colours, connector pin 5 first (Kiatronics)", () => {
    const colours = pinNamesOf({ id: "U1", kind: "stepper", at: [0, 0], rot: 0, params: {} } as Part)!.map(
      (n) => /\((\w+)\)/.exec(n)?.[1],
    );
    expect(colours.reverse()).toEqual(words("blue pink yellow orange red"));
  });
});
