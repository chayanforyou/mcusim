import type { Part } from "@/editor/model";
import { GROUND_NET } from "@/editor/netlist";

/**
 * Nets on `part`'s pins that reach something else (another part, a label,
 * ground); null for a pin left open.
 */
export function wiredNets(part: Part, nets: Record<string, string[]>): (string | null)[] {
  const elsewhere = new Set(
    Object.entries(nets)
      .filter(([id]) => id !== part.id)
      .flatMap(([, ns]) => ns),
  );
  return (nets[part.id] ?? []).map((n) => (n === GROUND_NET || elsewhere.has(n) ? n : null));
}
