/**
 * Readings of the voltmeters, ammeters and frequency counters in a running
 * circuit, from the trace buffer (see `lib/meter`). Refreshed a few times a second.
 */
import { useEffect, useMemo, useState } from "react";
import type { Part } from "@/editor/model";
import { GROUND_NET } from "@/editor/netlist";
import type { TraceBuffer } from "@/engine/trace";
import { counterReading, meterReading, powerReading, type MeterInput } from "@/lib/meter";

const REFRESH_MS = 250;

/** Voltage column of `net`; undefined for ground (zero). */
export const col = (net: string | undefined) => (net && net !== GROUND_NET ? `v:${net}` : undefined);

/** What each meter part reads, by part id (a wattmeter: its voltage pair and current column). */
export function meterInputs(
  parts: Part[],
  nets: Record<string, string[]>,
): Record<string, MeterInput & { current?: string }> {
  const out: Record<string, MeterInput & { current?: string }> = {};
  for (const p of parts) {
    if (p.kind === "ammeter") out[p.id] = { pos: `i:${p.id}` };
    else if (p.kind === "voltmeter" && nets[p.id])
      out[p.id] = { pos: col(nets[p.id][0]), neg: col(nets[p.id][1]) };
    else if (p.kind === "freqCounter" && nets[p.id]) out[p.id] = { pos: col(nets[p.id][0]) };
    else if (p.kind === "wattmeter" && nets[p.id])
      out[p.id] = { pos: col(nets[p.id][2]), neg: col(nets[p.id][3]), current: `i:${p.id}` };
  }
  return out;
}

/** Ids of the ammeters and wattmeters, whose currents the run must stream. */
export const ammeterIds = (parts: Part[]) =>
  parts.filter((p) => p.kind === "ammeter" || p.kind === "wattmeter").map((p) => p.id);

export function useMeters(
  parts: Part[],
  nets: Record<string, string[]>,
  buffer: TraceBuffer,
  running: boolean,
) {
  const inputs = useMemo(() => meterInputs(parts, nets), [parts, nets]);
  const [readings, setReadings] = useState<Record<string, number | null>>({});
  useEffect(() => {
    const ids = Object.keys(inputs);
    if (!running || ids.length === 0) return;
    const byId = new Map(parts.map((p) => [p.id, p]));
    const update = () => {
      const next: Record<string, number | null> = {};
      for (const id of ids) {
        const p = byId.get(id)!;
        const m = inputs[id];
        next[id] =
          p.kind === "wattmeter"
            ? powerReading(buffer, m, m.current!, p.params.mode, p.params.window)
            : p.kind === "freqCounter"
              ? m.pos
                ? counterReading(
                    buffer,
                    m.pos,
                    p.params.mode,
                    p.params.gate,
                    p.params.threshold,
                    p.params.hysteresis,
                  )
                : null
              : meterReading(buffer, m, p.params.ac ? "ac" : "dc", p.params.window);
      }
      setReadings(next);
    };
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = buffer.subscribe(() => {
      timer ??= setTimeout(() => {
        timer = null;
        update();
      }, REFRESH_MS);
    });
    update();
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [inputs, parts, buffer, running]);
  return running ? readings : null;
}
