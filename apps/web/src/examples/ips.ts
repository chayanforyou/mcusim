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
import type { Pt } from "@/editor/geometry";
import type { Schematic } from "@/editor/model";
import { DSPIC30F2010_PACKAGE } from "@/parts/chips";
import { LCD_PINS } from "@/parts/lcdArt";
import { Sketch } from "./build";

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

/** One gate-drive channel, left to right along `y`: 390 Ω with the 6.8 kΩ pull-down, TLP250, 10 Ω, IRF3205. */
function gateDriveChannel(
  sketch: Sketch,
  ch: string,
  x: number,
  y: number,
  high: boolean,
  side: "a" | "b",
): void {
  const [opto, ref] = [OPTO[ch], high ? `out_${side}` : "0"];
  sketch
    .add(`R_${ch}`, "resistor", [x, y], { params: { ohms: 390 } })
    .add(`RP_${ch}`, "resistor", [x - 40, y + 60], { rot: 1, params: { ohms: 6.8e3 } })
    .add(opto, "tlp250", [x + 160, y])
    .nets(opto, ["", "0", high ? `vh_${side}` : "vg", "", ref])
    .add(`RG_${ch}`, "resistor", [x + 380, y], { params: { ohms: 10 } })
    .add(`Q_${ch}`, "nmos", [x + 520, y], { model: "IRF3205" })
    .label(`R_${ch}.1`, `pwm_${ch}`)
    .wire(`R_${ch}.1`, `RP_${ch}.1`)
    .ground(`RP_${ch}.2`)
    .wire(`R_${ch}.2`, `${opto}.A`)
    .wire(`${opto}.VO`, `RG_${ch}.1`)
    .wire(`RG_${ch}.2`, `Q_${ch}.gate`);
}

/** A divider from the 5 V rail at y = `RAIL` to ground, its middle on net `net`. */
function divider(
  sketch: Sketch,
  [top, bottom]: [string, string],
  x: number,
  net: string,
  ohms: number,
): void {
  sketch
    .add(top, "resistor", [x, RAIL + 60], { rot: 1, params: { ohms: 10e3 } })
    .add(bottom, "resistor", [x, RAIL + 180], { rot: 1, params: { ohms } })
    .wire([x, RAIL], `${top}.1`)
    .wire(`${top}.2`, `${bottom}.1`)
    .label([x, RAIL + 120], net, 0)
    .ground(`${bottom}.2`);
}

const RAIL = -60;

export function ipsExample(): Schematic {
  const nets = DSPIC30F2010_PACKAGE.map((pin) => (pin.nc ? "" : (CONTROLLER[pin.name] ?? "")));
  const sketch = new Sketch("IPS inverter (dsPIC30F2010)")
    .add("U1", "dspic30f2010", [0, 0], { params: { clock: 24.576e6 } })
    .nets("U1", nets)
    .add("LCD1", "lcd", [-400, -300], { model: "1602" })
    .nets(
      "LCD1",
      LCD_PINS.map((n) => LCD[n] ?? ""),
    )
    .add("VDD", "dcVoltage", [-980, 60], { params: { volts: 5 } })
    .ground("VDD.2");
  for (const [id, x, volts, nets] of [
    ["VBAT", -400, 12, ["vbat", "0"]],
    ["VG", -280, 15, ["vg", "0"]],
    ["VHA", -160, 15, ["vh_a", "out_a"]],
    ["VHB", -40, 15, ["vh_b", "out_b"]],
  ] as const)
    sketch.add(id, "dcVoltage", [x, 360], { params: { volts } }).nets(id, [...nets]);

  // Analog inputs: the AC channels (mains in, AC out, CT) idle at mid-scale, then the NTC.
  const columns = [-860, -720, -580, -440];
  [0, 1, 2].forEach((k) => divider(sketch, [`RH${k}`, `RL${k}`], columns[k], `an${k}`, 10e3));
  divider(sketch, ["RNTC", "RT"], columns[3], "an4", 22e3);
  sketch
    .wire("VDD.1", [-980, RAIL], ...columns.map((x): Pt => [x, RAIL]))
    .label([-920, RAIL], "vdd", 3)
    .add("RV_BAT", "potentiometer", [-860, 360], { params: { ohms: 10e3, position: 0.942 } })
    .nets("RV_BAT", ["vbat", "an3", "0"])
    .add("RV_SW", "potentiometer", [-600, 360], { params: { ohms: 10e3, position: 0.12 } })
    .nets("RV_SW", ["vdd", "an5", "0"]);

  gateDriveChannel(sketch, "ah", 380, -260, true, "a");
  gateDriveChannel(sketch, "al", 380, -60, false, "a");
  gateDriveChannel(sketch, "bh", 380, 140, true, "b");
  gateDriveChannel(sketch, "bl", 380, 340, false, "b");
  // The H-bridge: each half's middle goes to one end of the load.
  return (
    sketch
      .label("Q_ah.drain", "vbat")
      .label("Q_bh.drain", "vbat")
      .wire("Q_ah.source", "Q_al.drain")
      .wire("Q_bh.source", "Q_bl.drain")
      .ground("Q_al.source")
      .ground("Q_bl.source")
      .add("RLOAD", "resistor", [1040, 40], { rot: 1, params: { ohms: 10 } })
      .wire([920, -160], [1040, -160], "RLOAD.1")
      .wire([920, 240], [1040, 240], "RLOAD.2")
      .label([980, -160], "out_a", 3)
      .label([980, 240], "out_b", 1)
      // The four gate-drive PWM lines open on the logic analyzer.
      .logic("pwm_ah", "pwm_al", "pwm_bh", "pwm_bl")
      .done()
  );
}
