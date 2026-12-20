/**
 * Example: the IPS inverter board (dsPIC30F2010 controller) for the
 * reconstructed IPS firmware. Load the firmware HEX into U1 yourself.
 *
 * Verified wiring (from the board analysis): LCD RS = RE5, E = RE4,
 * D4 = RF2, D5 = RF3, D6 = RE8, D7 = RD0; gate drive A+ = RE3 (PWM2H),
 * A- = RE2, B+ = RE1 (PWM1H), B- = RE0, each through 390 Ω into a TLP250
 * with a 6.8 kΩ pull-down; FCY 24.576 MHz (Timer1 1365 Tcy = 55.54 µs).
 * Assumed: the power stage (12 V battery, IRF3205 H-bridge, 10 Ω instead
 * of the transformer, floating 15 V high-side supplies), the analog inputs
 * (AC channels biased at VDD/2; battery, NTC and switch ladder set to the IPS
 * simulation's codes: battery 142 (12 V → 0.69 V, pot RV_BAT), NTC 700 (normal
 * temperature), ladder 898 = INV switch on (pot RV_SW; 0.5 → all three on)) and the 10 Ω gate resistors.
 */
import type { Schematic } from "@/editor/model";
import { DSPIC30F2010_PACKAGE } from "@/parts/chips";
import { LCD_PINS } from "@/parts/lcdArt";
import { build, type Place } from "./build";

const CONTROLLER: Record<string, string> = {
  RB0: "an0",
  RB1: "an1",
  RB2: "an2",
  RB3: "an3",
  RB4: "an4",
  RB5: "an5",
  RE0: "pwm_bl",
  RE1: "pwm_bh",
  RE2: "pwm_al",
  RE3: "pwm_ah",
  RE4: "lcd_e",
  RE5: "lcd_rs",
  RE8: "lcd_d6",
  RF2: "lcd_d4",
  RF3: "lcd_d5",
  RD0: "lcd_d7",
};

const LCD: Record<string, string> = {
  VSS: "0",
  VDD: "vdd",
  V0: "0",
  RS: "lcd_rs",
  RW: "0",
  E: "lcd_e",
  D4: "lcd_d4",
  D5: "lcd_d5",
  D6: "lcd_d6",
  D7: "lcd_d7",
  A: "vdd",
  K: "0",
};

/** Ids of the channels' TLP250s, continuing the U numbering after the controller. */
const OPTO: Record<string, string> = { ah: "U2", al: "U3", bh: "U4", bl: "U5" };

/** One gate-drive channel: 390 Ω + 6.8 kΩ, TLP250, 10 Ω, IRF3205. */
function leg(ch: string, x: number, y: number, high: boolean, side: "a" | "b"): Place[] {
  const out = `out_${side}`;
  const ref = high ? out : "0";
  const vcc = high ? `vh_${side}` : "vg";
  return [
    { kind: "resistor", id: `R_${ch}`, at: [x, y], nets: [`pwm_${ch}`, `led_${ch}`], params: { ohms: 390 } },
    {
      kind: "resistor",
      id: `RP_${ch}`,
      at: [x, y + 120],
      nets: [`pwm_${ch}`, "0"],
      params: { ohms: 6.8e3 },
      rot: 1,
    },
    { kind: "tlp250", id: OPTO[ch], at: [x + 240, y], nets: [`led_${ch}`, "0", vcc, `drv_${ch}`, ref] },
    {
      kind: "resistor",
      id: `RG_${ch}`,
      at: [x + 480, y],
      nets: [`drv_${ch}`, `g_${ch}`],
      params: { ohms: 10 },
    },
    {
      kind: "nmos",
      id: `Q_${ch}`,
      at: [x + 700, y],
      model: "IRF3205",
      nets: high ? ["vbat", `g_${ch}`, out] : [out, `g_${ch}`, "0"],
    },
  ];
}

export function ipsExample(): Schematic {
  const nets = DSPIC30F2010_PACKAGE.map((p) => (p.nc ? "" : (CONTROLLER[p.name] ?? "")));
  const places: Place[] = [
    { kind: "dspic30f2010", id: "U1", at: [0, 0], nets, params: { clock: 24.576e6 } },
    { kind: "lcd", id: "LCD1", model: "1602", at: [-400, -300], nets: LCD_PINS.map((n) => LCD[n] ?? "") },
    { kind: "dcVoltage", id: "VDD", at: [-400, 0], nets: ["vdd", "0"], params: { volts: 5 } },
    { kind: "dcVoltage", id: "VBAT", at: [-400, 160], nets: ["vbat", "0"], params: { volts: 12 } },
    { kind: "dcVoltage", id: "VG", at: [-400, 320], nets: ["vg", "0"], params: { volts: 15 } },
    { kind: "dcVoltage", id: "VHA", at: [-280, 320], nets: ["vh_a", "out_a"], params: { volts: 15 } },
    { kind: "dcVoltage", id: "VHB", at: [-160, 320], nets: ["vh_b", "out_b"], params: { volts: 15 } },
    // AC channels (mains in, AC out, CT) idle at mid-scale.
    ...["an0", "an1", "an2"].flatMap((n, k): Place[] => [
      { kind: "resistor", id: `RH${k}`, at: [-700, 80 * k], nets: ["vdd", n], params: { ohms: 10e3 } },
      { kind: "resistor", id: `RL${k}`, at: [-520, 80 * k], nets: [n, "0"], params: { ohms: 10e3 } },
    ]),
    {
      kind: "potentiometer",
      id: "RV_BAT",
      at: [-700, 280],
      nets: ["vbat", "an3", "0"],
      params: { ohms: 10e3, position: 0.942 },
    },
    { kind: "resistor", id: "RNTC", at: [-700, 400], nets: ["vdd", "an4"], params: { ohms: 10e3 } },
    { kind: "resistor", id: "RT", at: [-520, 400], nets: ["an4", "0"], params: { ohms: 22e3 } },
    {
      kind: "potentiometer",
      id: "RV_SW",
      at: [-700, 520],
      nets: ["vdd", "an5", "0"],
      params: { ohms: 10e3, position: 0.12 },
    },
    ...leg("ah", 400, -240, true, "a"),
    ...leg("al", 400, 0, false, "a"),
    ...leg("bh", 400, 240, true, "b"),
    ...leg("bl", 400, 480, false, "b"),
    {
      kind: "resistor",
      id: "RLOAD",
      at: [1260, 100],
      nets: ["out_a", "out_b"],
      params: { ohms: 10 },
      rot: 1,
    },
  ];
  // The four gate-drive PWM lines open on the logic analyzer.
  return { ...build("IPS inverter (dsPIC30F2010)", places), logic: ["pwm_ah", "pwm_al", "pwm_bh", "pwm_bl"] };
}
