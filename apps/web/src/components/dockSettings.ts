/**
 * The dock's saved settings (`Schematic.scopeSettings`, `Schematic.logicSettings`) applied to
 * what it shows: the scope's traces and trigger by channel, the logic analyzer's decoder.
 */
import { DECODERS, SCOPE_CHANNELS, type LogicSettings, type ScopeSettings } from "@/editor/model";
import { i2cAnnotations, spiAnnotations, uartAnnotations, type Annotation } from "@/lib/decoders";
import type { LogicAnalyzerProps } from "./logic/LogicAnalyzer";
import type { Trace, Trigger } from "./scope/Scope";

/** Volts (or amps) per division offered for a channel. */
export const VOLT_DIVS = [1e-3, 2e-3, 5e-3, 10e-3, 20e-3, 50e-3, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];

/** `traces` with their channel's scale, offset and coupling. */
export function withChannelSettings(traces: Trace[], s?: ScopeSettings): Trace[] {
  return traces.map((trace) => {
    const c = s?.channels?.[SCOPE_CHANNELS[trace.slot]];
    return c ? { ...trace, div: c.div, offset: c.offset, ac: c.ac } : trace;
  });
}

/** The trigger the settings ask for, if a trace is on its channel. */
export function scopeTrigger(traces: Trace[], s?: ScopeSettings): Trigger | null {
  const t = s?.trigger;
  const on = t && traces.find((x) => SCOPE_CHANNELS[x.slot] === t.channel);
  return t && on ? { key: on.key, level: t.level, rising: t.rising } : null;
}

/**
 * The decoder the settings ask for over `count` logic channels (its inputs are channel
 * indices); undefined when there is none or a needed input is not shown.
 */
export function logicDecoder(s: LogicSettings | undefined, count: number): LogicAnalyzerProps["decode"] {
  const d = s?.decoder;
  if (!d) return undefined;
  const rows = d.inputs.map((k) => (k >= 0 && k < count ? k : -1));
  const onRows = (notes: Annotation[]) =>
    notes.map((n) => ({ ...n, row: rows[n.row] })).filter((n) => n.row >= 0);
  switch (d.name) {
    case "UART":
      if (rows[0] < 0) return undefined;
      return (ch, t0, t1) =>
        onRows(
          uartAnnotations(ch[rows[0]], t0, t1, { baud: d.baud ?? 9600, bits: 8, parity: "none", stop: 1 }),
        );
    case "SPI":
      if (rows[0] < 0) return undefined;
      return (ch) => {
        const at = (k: number) => (rows[k] >= 0 ? ch[rows[k]] : undefined);
        return onRows(spiAnnotations({ sck: at(0)!, mosi: at(1), miso: at(2), cs: at(3) }, d.spiMode ?? 0));
      };
    case "I2C":
      if (rows[0] < 0 || rows[1] < 0) return undefined;
      return (ch) => onRows(i2cAnnotations(ch[rows[0]], ch[rows[1]]));
  }
}

/** A decoder's inputs on the first channels, in its order. */
export const defaultInputs = (name: keyof typeof DECODERS) => DECODERS[name].map((_, k) => k);
