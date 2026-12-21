import type { PowerPins } from "@/engine/protocol";

/**
 * The supply of a chip that only runs with both supply pins wired (`vcc` and
 * `gnd` are its nets, "" when open): without them it stays off.
 */
export const supplyPins = (vcc: string, gnd: string): PowerPins =>
  vcc && gnd ? { vdd: vcc, vss: gnd } : { vdd: "0", vss: "0" };
