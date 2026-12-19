"use client";

import type { Part } from "@/editor/model";
import { GROUND_NET } from "@/editor/netlist";
import type { TraceBuffer } from "@/engine/trace";
import { formatSI } from "@/lib/units";
import { LOGIC_PINS, PARTS, SCOPE_CHANNELS, VOLT_DIVS } from "@/parts/registry";
import { useMemo } from "react";
import { i2cAnnotations, spiAnnotations, uartAnnotations, type Annotation } from "@/lib/decoders";
import { DECODERS } from "@/parts/decoderParams";
import { LogicAnalyzer, type LogicAnalyzerProps } from "../logic/LogicAnalyzer";
import { ParamField } from "../PropertiesPanel";
import { Scope, type Trace, type Trigger } from "../scope/Scope";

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

/** The scope part's channels as scope traces: wired channels only, against REF when it is wired. */
export function scopeTraces(part: Part, nets: Record<string, string[]>): Trace[] {
  const wired = wiredNets(part, nets);
  const ref = wired[4] && wired[4] !== GROUND_NET ? `v:${wired[4]}` : undefined;
  return SCOPE_CHANNELS.flatMap((c, k): Trace[] => {
    const net = wired[k];
    // A channel on ground shows nothing worth a trace.
    if (!net || net === GROUND_NET) return [];
    return [
      {
        key: c,
        slot: k,
        col: `v:${net}`,
        ref,
        name: ref ? `${c} (${net} − ${wired[4]})` : `${c} (${net})`,
        div: part.params[`div${c}`] || undefined,
        offset: part.params[`offset${c}`],
        ac: part.params[`ac${c}`] >= 0.5,
      },
    ];
  });
}

/** The trigger a scope part's settings ask for, if its source channel is shown. */
export function scopeTrigger(part: Part, traces: Trace[]): Trigger | null {
  const c = SCOPE_CHANNELS[part.params.trigSource - 1];
  if (!c || !traces.some((t) => t.key === c)) return null;
  return { key: c, level: part.params.trigLevel, rising: part.params.trigEdge < 0.5 };
}

const selectClass = "h-7 rounded-md bg-raised px-1 font-mono text-xs text-fg outline-none";

/** Oscilloscope part panel: the scope over its channels, with per-channel and trigger settings. */
export function ScopePanel({
  part,
  nets,
  buffer,
  span,
  onSet,
}: {
  part: Part;
  nets: Record<string, string[]>;
  buffer: TraceBuffer;
  span: number;
  onSet(key: string, value: number): void;
}) {
  const traces = scopeTraces(part, nets);
  const trigger = scopeTrigger(part, traces);
  const level = PARTS.scope.params.find((d) => d.key === "trigLevel")!;
  const controls = (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted"
      data-testid={`panel-${part.id}`}
    >
      {SCOPE_CHANNELS.map((c, k) => (
        <span key={c} className="flex items-center gap-1">
          <span className="font-mono" style={{ color: `var(--trace-${k})` }}>
            {c}
          </span>
          <select
            aria-label={`${c} volts per division`}
            value={part.params[`div${c}`]}
            onChange={(e) => onSet(`div${c}`, Number(e.target.value))}
            className={selectClass}
          >
            {VOLT_DIVS.map((v) => (
              <option key={v} value={v}>
                {v ? formatSI(v, "V") : "Auto"}
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-label={`${c} coupling`}
            aria-pressed={part.params[`ac${c}`] >= 0.5}
            onClick={() => onSet(`ac${c}`, part.params[`ac${c}`] >= 0.5 ? 0 : 1)}
            className="h-7 w-9 rounded-md border border-line font-mono text-fg hover:bg-raised"
          >
            {part.params[`ac${c}`] >= 0.5 ? "AC" : "DC"}
          </button>
        </span>
      ))}
      <span className="flex items-center gap-1">
        Trigger
        <select
          aria-label="Trigger source"
          value={part.params.trigSource}
          onChange={(e) => onSet("trigSource", Number(e.target.value))}
          className={selectClass}
        >
          <option value={0}>Off</option>
          {SCOPE_CHANNELS.map((c, k) => (
            <option key={c} value={k + 1}>
              {c}
            </option>
          ))}
        </select>
        <button
          type="button"
          aria-label="Trigger edge"
          title={part.params.trigEdge < 0.5 ? "Rising edge" : "Falling edge"}
          onClick={() => onSet("trigEdge", part.params.trigEdge < 0.5 ? 1 : 0)}
          className="h-7 w-7 rounded-md border border-line text-fg hover:bg-raised"
        >
          {part.params.trigEdge < 0.5 ? "↑" : "↓"}
        </button>
        <span className="w-20 [&_input]:h-7 [&_span.mb-1]:hidden">
          <ParamField
            key={`level:${part.params.trigLevel}`}
            scaled={false}
            def={level}
            value={part.params.trigLevel}
            onCommit={(v) => onSet("trigLevel", v)}
          />
        </span>
      </span>
    </div>
  );
  return (
    <Scope
      buffer={buffer}
      traces={traces}
      span={span}
      trigger={trigger}
      controls={controls}
      emptyHint="Wire inputs A–D"
    />
  );
}

/** Logic analyser part panel: its wired inputs as channels, the part's thresholds. */
/**
 * The decoder a logic part's settings ask for, over the shown channels
 * (`shown[k]` is the pin index of row k); null when off or a needed input is not shown.
 */
export function logicDecoder(part: Part, shown: number[]): LogicAnalyzerProps["decode"] | null {
  const kind = part.params.decoder ?? 0;
  const roles = DECODERS[kind]?.roles ?? [];
  if (roles.length === 0) return null;
  // Row of each role's input (−1 when unused or not wired).
  const rows = roles.map((_, k) => shown.indexOf(part.params[`role${k}`] ?? k));
  const baud = part.params.baud ?? 9600;
  const mode = part.params.spiMode ?? 0;
  const onRows = (notes: Annotation[], map: number[]) =>
    notes.map((n) => ({ ...n, row: map[n.row] })).filter((n) => n.row >= 0);
  switch (DECODERS[kind].name) {
    case "UART":
      if (rows[0] < 0) return null;
      return (d, t0, t1) =>
        onRows(uartAnnotations(d[rows[0]], t0, t1, { baud, bits: 8, parity: "none", stop: 1 }), rows);
    case "SPI":
      if (rows[0] < 0) return null;
      return (d) => {
        const at = (k: number) => (rows[k] >= 0 ? d[rows[k]] : undefined);
        return onRows(spiAnnotations({ sck: at(0)!, mosi: at(1), miso: at(2), cs: at(3) }, mode), rows);
      };
    case "I2C":
      if (rows[0] < 0 || rows[1] < 0) return null;
      return (d) => onRows(i2cAnnotations(d[rows[0]], d[rows[1]]), rows);
    default:
      return null;
  }
}

/** Logic analyser part panel: its wired inputs, thresholds and protocol decoder. */
export function LogicPanel({
  part,
  nets,
  buffer,
  span,
  onSet,
}: {
  part: Part;
  nets: Record<string, string[]>;
  buffer: TraceBuffer;
  span: number;
  onSet(key: string, value: number): void;
}) {
  const wired = wiredNets(part, nets);
  const shown = LOGIC_PINS.flatMap((name, k) => (wired[k] ? [{ name, net: wired[k]!, pin: k }] : []));
  const pins = shown.map((c) => c.pin);
  const pinKey = pins.join(",");
  const { decoder = 0, role0, role1, role2, role3, baud, spiMode } = part.params;
  // Rebuilt only when a decoder setting or the wiring changes (the plot redraws on a new one).
  const decode = useMemo(
    () => logicDecoder(part, pinKey ? pinKey.split(",").map(Number) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [decoder, role0, role1, role2, role3, baud, spiMode, pinKey],
  );
  const roles = DECODERS[decoder]?.roles ?? [];
  const select = (key: string, label: string, value: number, options: { value: number; label: string }[]) => (
    <label key={key} className="flex items-center gap-1 text-xs text-muted">
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onSet(key, Number(e.target.value))}
        className={selectClass}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
  const param = (key: string) => PARTS.logicAnalyzer.params.find((d) => d.key === key)!;
  return (
    <div className="flex h-full flex-col gap-1" data-testid={`panel-${part.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        {select("decoder", "Decoder", decoder, param("decoder").choices!)}
        {roles.map((r, k) => select(`role${k}`, r, part.params[`role${k}`] ?? k, param(`role${k}`).choices!))}
        {DECODERS[decoder]?.name === "UART" && select("baud", "Baud", baud ?? 9600, param("baud").choices!)}
        {DECODERS[decoder]?.name === "SPI" &&
          select(
            "spiMode",
            "Mode",
            spiMode ?? 0,
            [0, 1, 2, 3].map((m) => ({ value: m, label: `${m}` })),
          )}
      </div>
      <div className="min-h-0 flex-1">
        <LogicAnalyzer
          buffer={buffer}
          channels={shown.map((c) => c.net)}
          labels={shown.map((c) => c.name)}
          span={span}
          thresholds={{ low: part.params.low, high: part.params.high }}
          onThresholds={(th) => {
            if (th.low !== part.params.low) onSet("low", th.low);
            if (th.high !== part.params.high) onSet("high", th.high);
          }}
          decode={decode ?? undefined}
        />
      </div>
    </div>
  );
}
