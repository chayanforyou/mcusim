/** Sounds the circuit's buzzers on the computer's speaker while the circuit runs. */
import { useEffect, useMemo } from "react";
import type { Part } from "@/editor/model";
import type { TraceBuffer } from "@/engine/trace";
import { buzzerTone, type BuzzerInput } from "@/lib/buzzerTone";
import { ToneBank } from "@/lib/toneBank";
import { buzzerType } from "@/parts/indicators";
import { voltageColumn } from "./useMeters";

const REFRESH_MS = 40;

/** Where each buzzer's current is read, by part id: the voltage across its resistance. */
export function buzzerInputs(parts: Part[], nets: Record<string, string[]>): Record<string, BuzzerInput> {
  const out: Record<string, BuzzerInput> = {};
  for (const part of parts) {
    if (part.kind !== "buzzer" || !nets[part.id]) continue;
    const { name, ohms, on } = buzzerType(part);
    const [plus, minus] = nets[part.id].map(voltageColumn);
    const inner = voltageColumn(`${part.id}:n`);
    const active = name === "active";
    out[part.id] = {
      active,
      ohms,
      on,
      across: active ? { pos: inner, neg: minus } : { pos: plus, neg: inner },
    };
  }
  return out;
}

/** `on`: the circuit is running and not paused. */
export function useBuzzerSound(
  parts: Part[],
  nets: Record<string, string[]>,
  buffer: TraceBuffer,
  on: boolean,
) {
  // Keyed by content: a moved part must not interrupt the sound.
  const key = useMemo(() => JSON.stringify(buzzerInputs(parts, nets)), [parts, nets]);
  useEffect(() => {
    const inputs = Object.entries(JSON.parse(key) as Record<string, BuzzerInput>);
    if (!on || inputs.length === 0) return;
    const bank = new ToneBank();
    const update = () => {
      for (const [id, b] of inputs) bank.set(id, buzzerTone(buffer, b));
    };
    const timer = setInterval(update, REFRESH_MS);
    return () => {
      clearInterval(timer);
      bank.close();
    };
  }, [key, buffer, on]);
}
