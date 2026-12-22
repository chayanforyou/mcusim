/**
 * The package pins of a microcontroller that are not port pins (supply,
 * reset, oscillator: `ChipPin.nc`). Pins left unwired add nothing, so
 * circuits that leave them open simulate exactly as before.
 *
 * Behaviour, in the engine (`packagePower`, the `logic` element's `power`):
 * - A wired reset pin holds the chip in reset while it reads low: the
 *   program stops and every port pin floats; released, the program starts
 *   again from the reset vector. A wired enable pin (ESP8266 CH_PD) turns
 *   the chip off, held in reset, while it reads low.
 * - With VDD and VSS both wired, the chip runs from them: outputs swing
 *   between their voltages and input thresholds scale with VDD − VSS.
 *   Below the family's minimum supply (AVR 1.8 V, PIC12F/16F 2.0 V,
 *   dsPIC30F 2.5 V, from the datasheets' operating ranges; STM32 2.0 V, STC8 1.75 V,
 *   ESP8266 2.5 V, ESP32 2.3 V, as the engine models them; their use as
 *   brown-out levels and the 0.1 V hysteresis are assumed) the chip is
 *   held in reset. A port pin sources its current from VDD and sinks it
 *   to VSS; input resistance and clamps return to VSS too (assumed), so
 *   the currents of all pins sum to zero.
 *
 * Passive circuitry around it (`packageElements`):
 * - With VDD and VSS both wired, a resistor between them draws the family's
 *   typical run current at the configured supply voltage (assumed).
 * - The reset pin has the chip's internal pull-up (if it has one) to VDD,
 *   or to the configured supply when VDD is not wired.
 * - Pins of the same name (two VDD, two VSS) are joined by 0.1 Ω (assumed
 *   bond wire and die metal).
 * - Every other wired such pin (oscillator pins, a lone VDD or VSS) has
 *   10 MΩ to circuit ground (assumed leakage), so a pin wired only to
 *   capacitors or a crystal still has a DC level.
 *
 * - A crystal joining the two oscillator pins (AVR XTAL1/XTAL2, PIC and
 *   dsPIC OSC1/OSC2, STM32 OSC_IN/OSC_OUT) sets the chip's clock from its series resonance,
 *   1/(2π√(LmCm)), in place of the part's frequency setting (the engine
 *   finds it when it builds the circuit, `crystal_across`; the inspector
 *   shows it, `crystalClock`). AVR and PIC run at the crystal frequency
 *   (assumed crystal-oscillator fuses, no CKDIV8). The dsPIC's FCY is the
 *   crystal × the PLL multiplier of the firmware's FOSC word ÷ 4 (erased:
 *   EC w/PLL 16x); a FOSC word that selects no primary oscillator keeps the
 *   FCY setting. The STM32's crystal is its HSE, which the program's RCC
 *   set-up multiplies. Without a crystal, the setting is used.
 * - Boards carry their crystal on the board: their clock is a part setting
 *   (STM32 boards: HSE, which the program's RCC set-up multiplies; ESP8266
 *   and ESP32 modules, as boards or as the ESP-12F and ESP32-WROOM-32
 *   parts: the crystal is inside the module, no pins).
 *
 * Not modelled: oscillator pins stay electrically quiet: no clock signal
 * appears on them, a crystal on them does not oscillate, and the load
 * capacitors do not pull the frequency. A wrong crystal (no fuse model)
 * still runs the chip.
 */
import type { ElementSpec, PowerPins } from "@/engine/protocol";
import type { Part } from "@/editor/model";
import type { ChipPin } from "./chips";
import { elementPins } from "./currents";

/** What a family's non-port pins do (typical values; sources in `PACKAGE_MODELS`). */
export interface PackageModel {
  /** Internal pull-up of the reset pin (Ω); 0 if the chip has none. */
  resetPullUp: number;
  /** Typical run current (A) at the configured supply voltage, or by the part's parameters. */
  run: number | ((params: Record<string, number>) => number);
}

/** `ys` at `x` on lines between the points `xs` (ascending); the end lines go on past them. */
function onLines(xs: number[], ys: number[], x: number): number {
  const above = xs.findIndex((v) => v > x);
  const k = above < 0 ? xs.length - 1 : Math.max(above, 1);
  return ys[k - 1] + ((ys[k] - ys[k - 1]) * (x - xs[k - 1])) / (xs[k] - xs[k - 1]);
}

/** STC8G1K08A run current (mA) at these clocks (MHz), at 3.3 V and at 5 V. */
const STC8_MHZ = [0.5, 1, 2, 3, 4, 5, 6, 12, 24];
const STC8_MA_3V3 = [0.88, 0.94, 1.05, 1.17, 1.26, 1.4, 1.49, 2.09, 3.16];
const STC8_MA_5V = [0.97, 1.03, 1.15, 1.27, 1.35, 1.49, 1.59, 2.19, 3.27];

function stc8Run({ clock, vcc }: Record<string, number>): number {
  const mhz = Math.max(clock / 1e6, STC8_MHZ[0]);
  const at = (ma: number[]) => onLines(STC8_MHZ, ma, mhz);
  return onLines([3.3, 5], [at(STC8_MA_3V3), at(STC8_MA_5V)], vcc) * 1e-3;
}

/**
 * Per family. Reset pull-ups: ATmega328P RRST 30–60 kΩ (Atmel-42735B Table
 * 32-2), taken as 40 kΩ (assumed); PIC16F and dsPIC30F MCLR have no internal
 * pull-up (their datasheets ask for an external resistor). Typical run currents:
 * - ATmega328P, 16 MHz at 5 V: 10 mA, read off the active supply current
 *   graph (Atmel-42735B Fig. 34-2; Table 32-4 gives 5.2 mA typ at 8 MHz).
 * - PIC16F, 4 MHz XT at 5 V: 1.6 mA (PIC16F877A, DS39582C IDD typ; the
 *   PIC16F887 is lower, 0.9 mA, DS40001291H).
 * - dsPIC30F at the default FCY of 24.576 MIPS: 79 mA, interpolated between
 *   66 mA at 20 MIPS and 95 mA at 30 MIPS (DS70118J Table 22-5, typ).
 * - STC8G1K08A, by clock and supply: the STC8G manual of 2025-03-04,
 *   Appendix E (typ, 3.3 V and 5 V), on lines between its rows (assumed
 *   between them); 2.1 mA at the default 11.0592 MHz and 5 V. P5.4 is a
 *   port pin here, not RST, so there is no reset pin.
 * - CH32V003: NRST pull-up 35/45/55 kΩ min/typ/max, 45 kΩ used; run current
 *   at 48 MHz from the internal oscillator, peripherals off, 4.0 mA at 3.3 V
 *   and 5.1 mA at 5 V (datasheet V1.8, tables 3-19 and 3-6), on a line.
 * - STM8S003: NRST pull-up 30/55/80 kΩ min/typ/max, 55 kΩ used; run current
 *   at 16 MHz from the internal oscillator and flash, peripherals off, 3.7 mA
 *   at 3.3 V and at 5 V (DS7147 Rev 10, tables 42, 21 and 22).
 *
 * Assumed, from memory (not checked against the datasheets):
 * - STM32F103: NRST pull-up RPU 30/40/50 kΩ min/typ/max, 40 kΩ used (as the
 *   F401's, DS9716, see `BOARD_PULL_UPS`); run current 36 mA typ at 72 MHz,
 *   all peripherals on (DS5319).
 * - ESP8266 (ESP-12F): no pull-up on RST or CH_PD in the chip or module;
 *   15 mA in modem-sleep (CPU running, radio off; ESP8266EX datasheet).
 * - ESP32 (ESP32-WROOM-32): no pull-up on EN (CHIP_PU); 50 mA, about the
 *   middle of the 30–68 mA modem-sleep range at 240 MHz (ESP32 datasheet).
 * - PY32F002A: 2 mA at 24 MHz (a guess of the right size); PF2 is a port pin
 *   here, not NRST, so there is no reset pin.
 */
export const PACKAGE_MODELS = {
  avr: { resetPullUp: 40e3, run: 10e-3 },
  pic: { resetPullUp: 0, run: 1.6e-3 },
  dspic: { resetPullUp: 0, run: 79e-3 },
  stm32: { resetPullUp: 40e3, run: 36e-3 },
  esp8266: { resetPullUp: 0, run: 15e-3 },
  esp32: { resetPullUp: 0, run: 50e-3 },
  stc8: { resetPullUp: 0, run: stc8Run },
  stm8: { resetPullUp: 55e3, run: 3.7e-3 },
  py32: { resetPullUp: 0, run: 2e-3 },
  ch32: { resetPullUp: 45e3, run: ({ vcc }) => onLines([3.3, 5], [4.0, 5.1], vcc) * 1e-3 },
} satisfies Record<string, PackageModel>;

const LEAK = 10e6;
const JOIN = 0.1;

type Role = "reset" | "enable" | "supply" | "ground" | "other";
/** A non-port pin's role by name (ESP32's EN, CHIP_PU, resets it as on the DevKit). */
const roleOf = (name: string): Role =>
  /^(RESET|MCLR|NRST|RST|EN)$/i.test(name)
    ? "reset"
    : /^CH_PD$/i.test(name)
      ? "enable"
      : /^(VDD|VCC|3V3)$/i.test(name)
        ? "supply"
        : /^(VSS|GND)$/i.test(name)
          ? "ground"
          : "other";

const isGround = (n: string) => n === "0" || n.toLowerCase() === "gnd";

/** A package's pins as "/"-joined functions: name and the words of the label ("RC15 OSC2"). */
export const functionsOf = (pkg: ChipPin[]) =>
  pkg.map((q) => [q.name, ...(q.label?.split(" ") ?? [])].join("/"));

/** Package indices of the pins whose functions (`pkg` text, "/"-joined) include `a` and `b`. */
export function oscPins(pkg: string[], [a, b]: [string, string]): [number, number] {
  const k = (f: string) => pkg.findIndex((t) => t.split("/").includes(f));
  return [k(a), k(b)];
}

/** Index of the first pin with role `r`, or -1. */
const first = (pkg: ChipPin[], r: Role) => pkg.findIndex((q) => q.nc && roleOf(q.name) === r);

/** Whether non-port pin `k` of `pkg` is wired. */
const wiredIn = (pkg: ChipPin[], nets: string[], open: number[]) => (k: number) =>
  k >= 0 && pkg[k].nc === true && !open.includes(k) && nets[k] !== undefined;

/** The first reset, enable, VDD and VSS pins, and whether the engine gets the supply (both wired). */
function powerPins(pkg: ChipPin[], wired: (k: number) => boolean) {
  const [vdd, vss, rst, en] = [
    first(pkg, "supply"),
    first(pkg, "ground"),
    first(pkg, "reset"),
    first(pkg, "enable"),
  ];
  return { vdd, vss, rst, en, supplied: wired(vdd) && wired(vss) };
}

/**
 * Nets of the wired reset, enable, supply and oscillator pins of package `pkg`, for
 * the engine; undefined if none. `osc`: the package indices of the two
 * oscillator pins, if the chip takes its clock from a crystal on them.
 */
export function packagePower(
  pkg: ChipPin[],
  nets: string[],
  open: number[],
  osc?: [number, number],
): PowerPins | undefined {
  const wired = wiredIn(pkg, nets, open);
  const { vdd, vss, rst, en, supplied } = powerPins(pkg, wired);
  const oscWired = osc?.every((k) => !open.includes(k) && nets[k]) ? osc : undefined;
  const power: PowerPins = {
    ...(wired(rst) ? { reset: nets[rst] } : {}),
    ...(wired(en) ? { enable: nets[en] } : {}),
    ...(supplied ? { vdd: nets[vdd], vss: nets[vss] } : {}),
    ...(oscWired ? { osc: [nets[oscWired[0]], nets[oscWired[1]]] as [string, string] } : {}),
  };
  return Object.keys(power).length > 0 ? power : undefined;
}

/** Elements for the wired non-port pins of package `pkg` (pin 1 first). */
export function packageElements(
  part: Part,
  pkg: ChipPin[],
  nets: string[],
  open: number[],
  model: PackageModel,
): ElementSpec[] {
  const wired = wiredIn(pkg, nets, open);
  const { vdd, vss, rst, en, supplied } = powerPins(pkg, wired);
  // Pins the engine reads have their own load.
  const engine = (k: number) =>
    k === rst || k === en || (supplied && ["supply", "ground"].includes(roleOf(pkg[k].name)));
  const out: ElementSpec[] = [];
  const r = (id: string, a: string, b: string, ohms: number) =>
    out.push({ kind: "resistor", id: `${part.id}:${id}`, a, b, ohms });
  pkg.forEach((q, k) => {
    if (!wired(k)) return;
    if (!isGround(nets[k]) && !engine(k)) r(`NC${k}`, nets[k], "0", LEAK);
    const same = pkg.findIndex((o) => o.nc && o.name.toUpperCase() === q.name.toUpperCase());
    if (same !== k && wired(same) && nets[same] !== nets[k]) r(`J${k}`, nets[k], nets[same], JOIN);
  });
  const run = typeof model.run === "number" ? model.run : model.run(part.params);
  if (supplied) r("IDD", nets[vdd], nets[vss], part.params.vcc / run);
  if (wired(rst) && model.resetPullUp > 0) {
    if (wired(vdd)) r("RSTV", nets[rst], nets[vdd], model.resetPullUp);
    else {
      const rail = `${part.id}:rail`;
      out.push({
        kind: "voltageSource",
        id: `${part.id}:VRAIL`,
        pos: rail,
        neg: "0",
        volts: part.params.vcc,
      });
      r("RST", nets[rst], rail, model.resetPullUp);
    }
  }
  return out;
}

/**
 * Current into each package pin from `packageElements` and, on VDD and VSS,
 * from the engine's pin bridges (0 on port pins and unwired pins).
 */
export function packageCurrents(part: Part, pkg: ChipPin[], dev: Record<string, number[]>): number[] {
  const [vdd, vss, rst] = [first(pkg, "supply"), first(pkg, "ground"), first(pkg, "reset")];
  const links: [string, ...number[]][] = pkg.flatMap((q, k): [string, ...number[]][] => {
    if (!q.nc) return [];
    const same = pkg.findIndex((o) => o.nc && o.name.toUpperCase() === q.name.toUpperCase());
    return [
      [`NC${k}`, k, -1],
      [`J${k}`, k, same],
    ];
  });
  if (vdd >= 0 && vss >= 0) links.push(["IDD", vdd, vss]);
  // The engine's reset and enable inputs (their loads to ground).
  if (rst >= 0) links.push(["RSTV", rst, vdd], ["RST", rst, -1], ["RESET", rst]);
  const en = first(pkg, "enable");
  if (en >= 0) links.push(["ENABLE", en]);
  const out = elementPins(pkg.length, links)(part, dev);
  // With the supply wired, the engine's pin bridges (drivers, pull-ups,
  // inputs: terminals pin, VDD, VSS) close their current through VDD and VSS.
  if (vdd >= 0 && vss >= 0)
    for (const [id, i] of Object.entries(dev))
      if (id.startsWith(`${part.id}:`) && i.length === 3) {
        out[vdd] += i[1];
        out[vss] += i[2];
      }
  return out;
}

type Crystal = Extract<ElementSpec, { kind: "crystal" }>;

/**
 * The crystals of `elements` with subcircuits expanded as the engine's
 * `netlist::flatten` does (in the same order): an inner id or node gets the
 * instance id and a dot as prefix, a port becomes the instance's pin, and
 * ground stays ground. Nesting deeper than the engine's 32 levels is ignored.
 */
function* crystals(elements: ElementSpec[], depth = 0): Generator<Crystal> {
  for (const element of elements) {
    if (element.kind === "crystal") yield element;
    if (element.kind !== "subcircuit" || depth >= 32 || element.pins.length !== element.def.ports.length)
      continue;
    const node = (n: string) => {
      const k = element.def.ports.indexOf(n);
      return n === "0" || n.toLowerCase() === "gnd" ? n : k >= 0 ? element.pins[k] : `${element.id}.${n}`;
    };
    for (const x of crystals(element.def.elements, depth + 1))
      yield { ...x, id: `${element.id}.${x.id}`, a: node(x.a), b: node(x.b) };
  }
}

/**
 * The crystal joining chip `id`'s two oscillator nets (`power.osc`) in
 * `elements`, either way round and inside subcircuits too: its id (as the
 * engine names it, `X1.Y1`) and series resonance 1/(2π√(LmCm)) (Hz). The
 * engine's rule (`netlist::crystal_across` on the flattened netlist),
 * mirrored for the inspector; both are pinned to
 * `crates/engine-core/tests/data/crystal_clock.json`.
 */
export function crystalClock(
  elements: ElementSpec[],
  id: string,
): { crystal: string; hz: number } | undefined {
  const chip = elements.find((element) => element.kind === "logic" && element.id === id);
  const osc = chip?.kind === "logic" ? chip.power?.osc : undefined;
  if (!osc) return undefined;
  const [x, y] = osc;
  for (const e of crystals(elements))
    if ((e.a === x && e.b === y) || (e.a === y && e.b === x))
      return { crystal: e.id, hz: 1 / (2 * Math.PI * Math.sqrt(e.lm * e.cm)) };
  return undefined;
}

/**
 * The clock a microcontroller part runs from, for the inspector: its
 * crystal's (`crystalClock`) or its `clock` setting; undefined for parts
 * without one. The dsPIC's setting is FCY; with a crystal, FCY follows from
 * the crystal and the firmware's FOSC word (`fcyByFosc`).
 */
export function clockInUse(
  part: Part,
  elements: ElementSpec[],
): { hz: number; crystal?: string; fcyByFosc?: boolean } | undefined {
  const setting = part.params.clock;
  if (setting === undefined) return undefined;
  const x = crystalClock(elements, part.id);
  if (!x) return { hz: setting };
  return { hz: x.hz, crystal: x.crystal, ...(part.kind.startsWith("dspic") ? { fcyByFosc: true } : {}) };
}
