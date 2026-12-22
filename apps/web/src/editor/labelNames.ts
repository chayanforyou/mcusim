/**
 * Net labels whose name does something. "GND" is ground (`isGroundName`); "5V", "3.3V", "3V3",
 * "-12V" and "VCC" or "VDD" supply their net, unless something in the circuit already does. Upper
 * or lower case.
 */
import type { ElementSpec } from "@/engine/protocol";

export const GROUND_NET = "gnd";

/** True if the engine treats a node of this name as ground (`is_ground` in engine-core's netlist.rs). */
export const isGroundName = (name: string) => name === "0" || name.toLowerCase() === GROUND_NET;

/** Volts of a "VCC" or "VDD" with no chip on it that says otherwise. */
const VCC = 5;
/** A breakdown voltage (V) below this makes a diode a Zener: it may hold a net's voltage. */
const ZENER = 40;

/** The volts in a name such as "5V", "+3.3V", "3V3" or "-12V". */
export function namedVolts(name: string): number | null {
  const m = /^([+-]?\d+(?:\.\d+)?)v$/i.exec(name) ?? /^([+-]?\d+)v(\d+)$/i.exec(name);
  const volts = m ? Number(m[2] === undefined ? m[1] : `${m[1]}.${m[2]}`) : 0;
  return volts || null;
}

const isVcc = (name: string) => /^(vcc|vdd)$/i.test(name);

/** Whether `name` can name a net: an identifier (as SPICE expressions read it) or a voltage. */
export const isNetName = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || namedVolts(name) !== null;

/** What the label `name` does, in words, given the volts it supplies (`Connectivity.supplies`); null if nothing. */
export function labelEffect(name: string, supply: number | undefined): string | null {
  if (isGroundName(name)) return "Ground";
  if (supply !== undefined) return `Supplies this net: ${supply} V`;
  if (namedVolts(name) !== null || isVcc(name)) return "Only a name here: the net has its own supply";
  return null;
}

/**
 * What element `e` does for the supply of `net`, one of its nodes: "makes" its voltage, or passes
 * on that of the nets returned.
 */
function supplies(e: ElementSpec, net: string, coupled: Set<string>): "makes" | string[] {
  const others = (...nodes: (string | undefined)[]) =>
    nodes.includes(net) ? nodes.filter((n): n is string => !!n && n !== net) : [];
  switch (e.kind) {
    case "voltageSource":
      if (e.pos !== net && e.neg !== net) return [];
      // A 0 V source between nets is an ammeter or a tie; to ground, a supply set to 0 V.
      return e.volts === 0 && !others(e.pos, e.neg).some(isGroundName) ? others(e.pos, e.neg) : "makes";
    case "functionGenerator":
    case "behavioralVoltage":
    case "behavioralCurrent":
    case "vcvs":
    case "vccs":
    case "cccs":
    case "ccvs":
      return e.pos === net || e.neg === net ? "makes" : [];
    case "currentSource":
      return e.from === net || e.to === net ? "makes" : [];
    case "opAmp":
    case "comparator":
    case "timer555":
    case "regulator":
      return e.out === net ? "makes" : [];
    case "variable":
      return e.what !== "resistor" && (e.a === net || e.b === net) ? "makes" : [];
    case "subcircuit":
      return e.pins.includes(net) ? "makes" : [];
    case "inductor":
      // A transformer's winding is fed through the core.
      return coupled.has(e.id) && (e.a === net || e.b === net) ? "makes" : others(e.a, e.b);
    case "diode": {
      const breakdown = Object.entries(e.model ?? {}).find(([k]) => k.toUpperCase() === "BV")?.[1];
      return e.cathode === net && breakdown !== undefined && breakdown < ZENER
        ? "makes"
        : others(e.anode, e.cathode);
    }
    case "switch":
      return others(e.a, e.b);
    case "changeover":
    case "relay":
      return others(e.com, e.nc, e.no);
    case "bjt":
      return others(e.c, e.e);
    case "mosfet":
    case "jfet":
      return others(e.d, e.s);
    case "thyristor":
      return others(e.a, e.k);
    default:
      return [];
  }
}

/** Whether something in `elements` already supplies `net`, directly or through a switch, a coil or a diode. */
function isSupplied(net: string, elements: ElementSpec[]): boolean {
  const coupled = new Set(elements.flatMap((e) => (e.kind === "mutualInductance" ? [e.l1, e.l2] : [])));
  const seen = new Set([net]);
  for (const at of seen) {
    for (const e of elements) {
      const found = supplies(e, at, coupled);
      if (found === "makes") return true;
      for (const next of found) if (!isGroundName(next)) seen.add(next);
    }
  }
  return false;
}

/** The supply voltage a logic part is made for, if it says. */
export const nominalSupply = (e: ElementSpec): number | undefined =>
  e.kind === "logic" ? (e.model?.VCC ?? e.model?.VDD) : undefined;

/**
 * The volts label `name` puts on `net`, or null: an ordinary name, or a net that has its supply.
 * "VCC" is what the first chip supplied from the net runs on.
 */
export function labelSupply(name: string, net: string, elements: ElementSpec[]): number | null {
  const volts = namedVolts(name);
  if ((volts === null && !isVcc(name)) || isGroundName(net) || isSupplied(net, elements)) return null;
  if (volts !== null) return volts;
  const chip = elements.find((e) => e.kind === "logic" && e.power?.vdd === net && nominalSupply(e));
  return (chip && nominalSupply(chip)) ?? VCC;
}
