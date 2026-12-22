"use client";

import type { Part } from "@/editor/model";
import { WAVES } from "@/engine/live";
import { PARTS } from "@/parts/registry";
import { ParamField } from "../PropertiesPanel";

/** Waveform glyphs for the selector, in `WAVES` order (24×16 box). */
const GLYPHS = [
  "M2 8C2 1 7 1 7 8S12 15 12 8S17 1 17 8S22 15 22 8",
  "M2 13H6V3H12V13H18V3H22",
  "M2 13L7 3L12 13L17 3L22 13",
  "M2 13L11 3V13L20 3V13",
];

/**
 * Front panel of a function generator: waveform keys and the settings.
 * Changes reach a running simulation at once (they are live inputs).
 */
export function FuncGenPanel({
  part,
  running,
  onSet,
}: {
  part: Part;
  running: boolean;
  onSet(key: string, value: number): void;
}) {
  const defs = PARTS.funcGen.params;
  const field = (key: string) => {
    const def = defs.find((param) => param.key === key)!;
    const value = part.params[key];
    // Keyed by value so a change from elsewhere (×10, undo) refreshes the text.
    return <ParamField key={`${key}:${value}`} def={def} value={value} onCommit={(v) => onSet(key, v)} />;
  };
  const freq = part.params.freq;
  return (
    <div className="flex flex-wrap items-start gap-4" data-testid={`panel-${part.id}`}>
      <div>
        <span className="mb-1 block text-xs text-muted">Waveform</span>
        <div role="radiogroup" aria-label="Waveform" className="flex gap-1">
          {WAVES.map((w, k) => (
            <button
              key={w}
              type="button"
              role="radio"
              aria-checked={part.params.wave === k}
              aria-label={w}
              title={w}
              onClick={() => onSet("wave", k)}
              className={`flex h-9 w-11 items-center justify-center rounded-md border ${
                part.params.wave === k
                  ? "border-accent bg-accent/15 text-fg"
                  : "border-line text-muted hover:text-fg"
              }`}
            >
              <svg
                width={24}
                height={16}
                viewBox="0 0 24 16"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.6}
              >
                <path d={GLYPHS[k]} />
              </svg>
            </button>
          ))}
        </div>
        <p className="mt-2 max-w-48 text-xs text-muted">
          {running
            ? "Changes apply to the running circuit at once."
            : "Settings apply when the circuit runs."}
        </p>
      </div>
      <div className="grid min-w-0 flex-1 grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-x-3 gap-y-2">
        <div>
          {field("freq")}
          <div className="mt-1 flex gap-1">
            {[0.1, 0.5, 2, 10].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onSet("freq", freq * m)}
                className="h-6 flex-1 rounded border border-line text-[11px] text-muted hover:text-fg"
              >
                {m < 1 ? `÷${1 / m}` : `×${m}`}
              </button>
            ))}
          </div>
        </div>
        {field("amplitude")}
        {field("offset")}
        {field("duty")}
        {field("phase")}
      </div>
    </div>
  );
}
