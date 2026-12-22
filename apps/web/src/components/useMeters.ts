/**
 * Readings of the voltmeters, ammeters and frequency counters in a running
 * circuit, from the trace buffer (see `lib/meter`). Refreshed a few times a second.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Part } from "@/editor/model";
import { GROUND_NET } from "@/editor/netlist";
import type { TraceBuffer } from "@/engine/trace";
import {
  counterReading,
  meterReading,
  newCounter,
  powerReading,
  type EdgeCounter,
  type MeterInput,
} from "@/lib/meter";

const REFRESH_MS = 250;

/** Voltage column of `net`; undefined for ground (zero). */
export const voltageColumn = (net: string | undefined) =>
  net && net !== GROUND_NET ? `v:${net}` : undefined;

/** What each meter part reads, by part id (a wattmeter: its voltage pair and current column). */
export function meterInputs(
  parts: Part[],
  nets: Record<string, string[]>,
): Record<string, MeterInput & { current?: string }> {
  const out: Record<string, MeterInput & { current?: string }> = {};
  for (const part of parts) {
    if (part.kind === "ammeter") out[part.id] = { pos: `i:${part.id}` };
    else if (part.kind === "voltmeter" && nets[part.id])
      out[part.id] = { pos: voltageColumn(nets[part.id][0]), neg: voltageColumn(nets[part.id][1]) };
    else if (part.kind === "freqCounter" && nets[part.id])
      out[part.id] = { pos: voltageColumn(nets[part.id][0]) };
    else if (part.kind === "wattmeter" && nets[part.id])
      out[part.id] = {
        pos: voltageColumn(nets[part.id][2]),
        neg: voltageColumn(nets[part.id][3]),
        current: `i:${part.id}`,
      };
  }
  return out;
}

/** Ids of the ammeters and wattmeters, whose currents the run must stream. */
export const ammeterIds = (parts: Part[]) =>
  parts.filter((part) => part.kind === "ammeter" || part.kind === "wattmeter").map((part) => part.id);

export function useMeters(
  parts: Part[],
  nets: Record<string, string[]>,
  buffer: TraceBuffer,
  running: boolean,
) {
  const inputs = useMemo(() => meterInputs(parts, nets), [parts, nets]);
  /** Edges counted by each frequency counter in this run, by part id. */
  const counters = useRef(new Map<string, EdgeCounter>());
  const [readings, setReadings] = useState<Record<string, number | null>>({});
  useEffect(() => {
    const ids = Object.keys(inputs);
    if (!running || ids.length === 0) return;
    const byId = new Map(parts.map((part) => [part.id, part]));
    const counter = (id: string) => {
      const known = counters.current.get(id) ?? newCounter();
      counters.current.set(id, known);
      return known;
    };
    const update = () => {
      const next: Record<string, number | null> = {};
      for (const id of ids) {
        const part = byId.get(id)!;
        const m = inputs[id];
        next[id] =
          part.kind === "wattmeter"
            ? powerReading(buffer, m, m.current!, part.params.mode, part.params.window)
            : part.kind === "freqCounter"
              ? m.pos
                ? counterReading(
                    buffer,
                    m.pos,
                    part.params.mode,
                    part.params.gate,
                    part.params.threshold,
                    part.params.hysteresis,
                    counter(id),
                  )
                : null
              : meterReading(buffer, m, part.params.ac ? "ac" : "dc", part.params.window);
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
