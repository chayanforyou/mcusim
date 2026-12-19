/**
 * Inputs driven beyond their supply: a logic input bridge (`inputBridges`
 * of the engine session) that carries more than `CLAMP_LIMIT` through its
 * protection diode at `CLAMP_CHECKS` checks in a row (one per chunk, about
 * 16 ms of real time) is reported once per run. Typical case: a 5 V signal
 * into a 3.3 V input that is not 5 V tolerant.
 */

/** A logic input pin: part id, pin name, the device carrying its current. */
export type InputBridge = [part: string, pin: string, device: string];

/** An input whose clamp conducts: `amps` into the pin (negative: out, below ground). */
export interface Clamped {
  part: string;
  pin: string;
  amps: number;
}

/** Clamp current (A) that counts as more than leakage: a few mA. */
export const CLAMP_LIMIT = 3e-3;
/** Checks in a row over the limit before an input is reported. */
export const CLAMP_CHECKS = 3;

/** Tracks clamp currents over successive chunks; `check` returns the newly reported inputs. */
export class ClampWatch {
  private streak = new Map<string, number>();
  private reported = new Set<string>();

  constructor(private bridges: InputBridge[]) {}

  check(currents: Record<string, number[]>): Clamped[] {
    const out: Clamped[] = [];
    for (const [part, pin, device] of this.bridges) {
      const amps = currents[device]?.[0] ?? 0;
      const n = Math.abs(amps) > CLAMP_LIMIT ? (this.streak.get(device) ?? 0) + 1 : 0;
      this.streak.set(device, n);
      if (n >= CLAMP_CHECKS && !this.reported.has(device)) {
        this.reported.add(device);
        out.push({ part, pin, amps });
      }
    }
    return out;
  }
}

/** The Warnings-tab text for `c`. */
export function clampMessage(c: Clamped): string {
  const mA = `${(Math.abs(c.amps) * 1e3).toFixed(1)} mA`;
  return c.amps > 0
    ? `Signal above the supply into ${c.part} ${c.pin}: ${mA} through its clamp diode (a 5 V signal into a 3.3 V input?)`
    : `Signal below ground into ${c.part} ${c.pin}: ${mA} through its clamp diode`;
}
