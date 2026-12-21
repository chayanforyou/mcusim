import type { Netlist } from "@/engine/protocol";
import type { Connectivity } from "../netlist";

/**
 * The netlist of an old IPS inverter file in today's names, its elements sorted by id, to compare
 * with `sorted(now.netlist)`: the example has since renamed its TLP250s from OC_* to U2–U5, and
 * joins each gate-drive channel with wires, so those nets have lost their names.
 */
export function renamedIps(old: Netlist, now: Connectivity) {
  const names: Record<string, string> = {};
  for (const ch of ["ah", "al", "bh", "bl"]) {
    names[`led_${ch}`] = now.nets[`R_${ch}`][1];
    [names[`drv_${ch}`], names[`g_${ch}`]] = now.nets[`RG_${ch}`];
  }
  const renamed = JSON.stringify(old)
    .replace(/OC_(ah|al|bh|bl)/g, (_, ch: string) => ({ ah: "U2", al: "U3", bh: "U4", bl: "U5" })[ch]!)
    .replace(/\b(?:led|drv|g)_(?:ah|al|bh|bl)\b/g, (net) => names[net]);
  return sorted(JSON.parse(renamed) as Netlist);
}

export const sorted = (n: Netlist) =>
  (JSON.parse(JSON.stringify(n)) as Netlist).elements.sort((a, b) => a.id.localeCompare(b.id));
