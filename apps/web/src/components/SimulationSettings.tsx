"use client";

import { Activity, Waves } from "lucide-react";
import type { SimSettings, StartMode } from "@/editor/model";
import type { Edit } from "@/editor/ops";
import { autoMaxStep, autoWindow, autoSpeed, MAX_SPEED, SPEEDS, speedLabel } from "@/engine/live";
import type { Netlist } from "@/engine/protocol";
import { pickScale, scaledText, scalesFor } from "@/lib/unitScale";
import { FieldRow } from "./ui";
import { UnitField } from "./UnitField";
import { useOverlays } from "./useFlags";

const SECONDS = scalesFor("s")!;
const positive = (v: number) => (v > 0 ? null : "Enter a time above zero, like 10m or 2u");
/** The start choices: label, accessible name and tooltip. */
const STARTS: [StartMode, string, string, string][] = [
  ["zero", "0 V", "0 V, power on from zero", "Capacitors empty, sources switch on at t = 0"],
  ["op", "OP", "OP, start at the operating point", "Start with the circuit already settled (DC)"],
];

/** Value of the speed choice for a saved speed ("" = automatic). */
const speedValue = (speed: SimSettings["speed"]) => (speed === undefined ? "" : String(speed));

/**
 * The live run's settings: the scope window, the solver's largest step, the speed it opens with,
 * how the run starts (all
 * saved with the circuit; unset follows the circuit or the default) and the canvas overlays
 * (remembered in this browser).
 */
export function SimulationSettings({
  sim = {},
  netlist,
  onEdit,
}: {
  sim?: SimSettings;
  netlist: Netlist;
  onEdit(edit: Edit): void;
}) {
  const [overlays, setOverlay] = useOverlays();
  const span = autoWindow(netlist);
  const step = autoMaxStep(netlist);
  const speeds = [
    ...SPEEDS,
    ...(typeof sim.speed === "number" && !SPEEDS.includes(sim.speed) ? [sim.speed] : []),
  ];
  const set = (patch: SimSettings) => {
    const next: SimSettings = { ...sim, ...patch };
    for (const k of Object.keys(next) as (keyof SimSettings)[]) if (next[k] === undefined) delete next[k];
    onEdit({ type: "setSim", sim: next });
  };
  const fixed = sim.window !== undefined;

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-[minmax(4.5rem,38%)_1fr] items-center gap-x-2">
        <label
          className="flex min-w-0 items-center gap-1.5 text-muted"
          title="Fix the scope and logic analyzer window; unticked, it follows the circuit"
        >
          <input
            type="checkbox"
            checked={fixed}
            onChange={(e) => set({ window: e.target.checked ? span : undefined })}
            className="size-3.5 shrink-0 accent-accent"
          />
          Window
        </label>
        <UnitField
          key={`${sim.window ?? span}`}
          aria-label="Window length"
          value={sim.window ?? span}
          scales={SECONDS}
          disabled={!fixed}
          check={positive}
          hint="Enter a time like 10m or 2u"
          onCommit={(v) => v !== null && set({ window: v })}
        />
      </div>
      <FieldRow
        label={<span title="Largest time step of the solver; empty follows the circuit">Max step</span>}
      >
        <UnitField
          key={`${sim.maxStep ?? ""}`}
          value={sim.maxStep ?? null}
          typical={step}
          optional
          placeholder={`auto ${scaledText(step, pickScale(step, SECONDS))}`}
          scales={SECONDS}
          check={positive}
          hint="Enter a time like 1u, or leave empty for automatic"
          onCommit={(v) => set({ maxStep: v ?? undefined })}
        />
      </FieldRow>
      <FieldRow
        label={
          <span title="Simulated time per real second when the circuit opens; the toolbar's speed menu changes it for this session">
            Speed
          </span>
        }
      >
        <select
          aria-label="Run speed"
          value={speedValue(sim.speed)}
          onChange={(e) => {
            const v = e.target.value;
            set({ speed: v === "" ? undefined : v === "max" ? "max" : Number(v) });
          }}
          className="h-8 w-full min-w-0 rounded-md border border-line bg-raised px-2 outline-none focus:border-accent"
        >
          <option value="">Auto · {speedLabel(autoSpeed(netlist))}</option>
          {speeds
            .sort((a, b) => a - b)
            .map((v) => (
              <option key={v} value={String(v)}>
                {speedLabel(v)}
              </option>
            ))}
          <option value="max">{speedLabel(MAX_SPEED)}</option>
        </select>
      </FieldRow>
      <div className="grid grid-cols-[minmax(4.5rem,38%)_1fr] items-center gap-x-2">
        <span id="sim-start" className="text-muted" title="State of the circuit at t = 0">
          Start
        </span>
        <div role="radiogroup" aria-labelledby="sim-start" className="grid grid-cols-2 gap-1.5">
          {STARTS.map(([mode, label, name, tip]) => (
            <Toggle
              key={mode}
              radio
              on={(sim.start ?? "op") === mode}
              label={name}
              title={tip}
              // The operating point is the default, so choosing it clears the setting.
              onClick={() => set({ start: mode === "op" ? undefined : mode })}
            >
              {label}
            </Toggle>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-[minmax(4.5rem,38%)_1fr] items-center gap-x-2">
        <span className="text-muted">Animate</span>
        <div className="grid grid-cols-2 gap-1.5">
          <Toggle
            on={overlays.volts}
            title="Colour wires by voltage while running"
            onClick={() => setOverlay("volts", !overlays.volts)}
          >
            <Activity size={14} /> Signals
          </Toggle>
          <Toggle
            on={overlays.flow}
            title="Show current flow while running"
            onClick={() => setOverlay("flow", !overlays.flow)}
          >
            <Waves size={14} /> Flow
          </Toggle>
        </div>
      </div>
    </div>
  );
}

/** A toggle button, or with `radio` one choice of a radio group. */
function Toggle(p: {
  on: boolean;
  title: string;
  label?: string;
  radio?: boolean;
  onClick(): void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      {...(p.radio ? { role: "radio", "aria-checked": p.on } : { "aria-pressed": p.on })}
      aria-label={p.label}
      title={p.title}
      onClick={p.onClick}
      className={`flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-md border px-2 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
        p.on
          ? "border-accent/40 bg-accent/12 text-accent-ink"
          : "border-line bg-raised text-muted hover:text-fg"
      }`}
    >
      {p.children}
    </button>
  );
}
