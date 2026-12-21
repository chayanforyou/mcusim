"use client";

import {
  DECODERS,
  SCOPE_CHANNELS,
  type ChannelSettings,
  type DecoderName,
  type LogicSettings,
  type ScopeChannel,
  type ScopeSettings,
} from "@/editor/model";
import { formatSI } from "@/lib/units";
import type { ParamDef } from "@/parts/registry";
import { BAUDS } from "@/lib/serialLink";
import { defaultInputs, VOLT_DIVS } from "./dockSettings";
import { ParamField } from "./PropertiesPanel";

const selectClass = "h-7 rounded-md bg-raised px-1 font-mono text-xs text-fg outline-none";
const LEVEL: ParamDef = { key: "level", name: "Trigger level", unit: "V", default: 0 };
const offsetDef = (c: ScopeChannel): ParamDef => ({
  key: "offset",
  name: `${c} offset`,
  unit: "V",
  default: 0,
});
/** A number field without its label row, sized for a toolbar. */
const fieldClass = "w-16 [&_input]:h-7 [&_span.mb-1]:hidden";

/** The scope's channel scales, offsets, couplings and its trigger. */
export function ScopeSettingsBar({
  settings = {},
  onChange,
}: {
  settings?: ScopeSettings;
  onChange(s: ScopeSettings): void;
}) {
  const ch = (c: ScopeChannel) => settings.channels?.[c] ?? {};
  const setCh = (c: ScopeChannel, patch: ChannelSettings) => {
    const next = Object.fromEntries(
      Object.entries({ ...ch(c), ...patch }).filter(([, v]) => v !== undefined && v !== 0 && v !== false),
    ) as ChannelSettings;
    const channels: NonNullable<ScopeSettings["channels"]> = { ...settings.channels };
    if (Object.keys(next).length) channels[c] = next;
    else delete channels[c];
    const out: ScopeSettings = { ...settings, channels };
    if (Object.keys(channels).length === 0) delete out.channels;
    onChange(out);
  };
  const trig = settings.trigger;
  const setTrig = (t: ScopeSettings["trigger"]) => {
    const out: ScopeSettings = { ...settings, trigger: t };
    if (!t) delete out.trigger;
    onChange(out);
  };
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted"
      data-testid="scope-settings"
    >
      {SCOPE_CHANNELS.map((c, k) => (
        <span key={c} className="flex items-center gap-1">
          <span className="font-mono font-bold" style={{ color: `var(--trace-${k})` }}>
            {c}
          </span>
          <select
            aria-label={`${c} volts per division`}
            value={ch(c).div ?? 0}
            onChange={(e) => setCh(c, { div: Number(e.target.value) || undefined })}
            className={selectClass}
          >
            <option value={0}>Auto</option>
            {VOLT_DIVS.map((v) => (
              <option key={v} value={v}>
                {formatSI(v, "V")}/div
              </option>
            ))}
          </select>
          {ch(c).div !== undefined && (
            <span className={fieldClass} title={`${c} offset`}>
              <ParamField
                key={`${c}:${ch(c).offset ?? 0}`}
                scaled={false}
                def={offsetDef(c)}
                value={ch(c).offset ?? 0}
                onCommit={(v) => setCh(c, { offset: v || undefined })}
              />
            </span>
          )}
          <button
            type="button"
            aria-label={`${c} coupling`}
            aria-pressed={ch(c).ac === true}
            onClick={() => setCh(c, { ac: !ch(c).ac || undefined })}
            className="h-7 w-9 rounded-md border border-line font-mono text-fg hover:bg-raised"
          >
            {ch(c).ac ? "AC" : "DC"}
          </button>
        </span>
      ))}
      <span className="flex items-center gap-1">
        Trigger
        <select
          aria-label="Trigger source"
          value={trig?.channel ?? ""}
          onChange={(e) =>
            setTrig(
              e.target.value
                ? {
                    channel: e.target.value as ScopeChannel,
                    rising: trig?.rising ?? true,
                    level: trig?.level ?? 0,
                  }
                : undefined,
            )
          }
          className={selectClass}
        >
          <option value="">Off</option>
          {SCOPE_CHANNELS.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        {trig && (
          <>
            <button
              type="button"
              aria-label="Trigger edge"
              title={trig.rising ? "Rising edge" : "Falling edge"}
              onClick={() => setTrig({ ...trig, rising: !trig.rising })}
              className="h-7 w-7 rounded-md border border-line text-fg hover:bg-raised"
            >
              {trig.rising ? "↑" : "↓"}
            </button>
            <span className={fieldClass}>
              <ParamField
                key={`level:${trig.level}`}
                scaled={false}
                def={LEVEL}
                value={trig.level}
                onCommit={(v) => setTrig({ ...trig, level: v })}
              />
            </span>
          </>
        )}
      </span>
    </div>
  );
}

/** The logic analyzer's protocol decoder: which, on which channels, and its rate or mode. */
export function LogicDecoderBar({
  settings = {},
  channels,
  onChange,
}: {
  settings?: LogicSettings;
  /** Shown channels, for the input pickers. */
  channels: string[];
  onChange(s: LogicSettings): void;
}) {
  const d = settings.decoder;
  const set = (decoder: LogicSettings["decoder"]) => {
    const out: LogicSettings = { ...settings, decoder };
    if (!decoder) delete out.decoder;
    onChange(out);
  };
  const select = (
    label: string,
    value: number | string,
    options: { value: number | string; label: string }[],
    on: (v: string) => void,
  ) => (
    <label key={label} className="flex items-center gap-1 text-xs text-muted">
      {label}
      <select aria-label={label} value={value} onChange={(e) => on(e.target.value)} className={selectClass}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
  const inputs = [{ value: -1, label: "–" }, ...channels.map((n, k) => ({ value: k, label: `${k} ${n}` }))];
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="logic-settings">
      {select(
        "Decoder",
        d?.name ?? "",
        [{ value: "", label: "None" }, ...Object.keys(DECODERS).map((n) => ({ value: n, label: n }))],
        (v) => set(v ? { name: v as DecoderName, inputs: defaultInputs(v as DecoderName) } : undefined),
      )}
      {d &&
        DECODERS[d.name].map((role, k) =>
          select(role, d.inputs[k] ?? -1, inputs, (v) =>
            set({ ...d, inputs: d.inputs.map((x, i) => (i === k ? Number(v) : x)) }),
          ),
        )}
      {d?.name === "UART" &&
        select(
          "Baud",
          d.baud ?? 9600,
          BAUDS.map((b) => ({ value: b, label: `${b}` })),
          (v) => set({ ...d, baud: Number(v) }),
        )}
      {d?.name === "SPI" &&
        select(
          "Mode",
          d.spiMode ?? 0,
          [0, 1, 2, 3].map((m) => ({ value: m, label: `${m}` })),
          (v) => set({ ...d, spiMode: Number(v) }),
        )}
    </div>
  );
}
