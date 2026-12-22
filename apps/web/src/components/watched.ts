/**
 * What the app reads from a run's waveforms: the probes on the scope, the logic analyzer and the
 * Serial tab, the meters and the buzzers. The engine may skip the rest (see `Watched`).
 */
import type { Part } from "@/editor/model";
import type { Watched } from "@/engine/protocol";
import { buzzerInputs } from "./useBuzzerSound";
import { ammeterIds, meterInputs } from "./useMeters";
import type { SerialPort } from "./useSerial";

/** `columns`: what the scope shows (`v:<net>`, `i:<part>`); `logic`: the logic analyzer's nets. */
export function watchedSignals(
  parts: Part[],
  nets: Record<string, string[]>,
  columns: string[],
  logic: string[],
  serial: Pick<SerialPort, "rx" | "tx">[],
): Watched {
  const read = [
    ...columns,
    ...Object.values(meterInputs(parts, nets)).flatMap((m) => [m.pos, m.neg]),
    ...Object.values(buzzerInputs(parts, nets)).flatMap((b) => [b.across.pos, b.across.neg]),
  ].filter((c) => c !== undefined);
  const named = (prefix: string) => read.filter((c) => c.startsWith(prefix)).map((c) => c.slice(2));
  const serialNets = serial.flatMap((port) => [port.tx, port.rx]).filter((net) => net !== null);
  return {
    probes: [...new Set([...named("i:"), ...ammeterIds(parts)])],
    nets: [...new Set([...named("v:"), ...logic, ...serialNets])].sort(),
  };
}
