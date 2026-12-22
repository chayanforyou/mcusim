"use client";

import { AudioWaveform, Binary, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { PanelLayout, Part, Schematic } from "@/editor/model";
import type { PartKind } from "@/parts/registry";
import type { InstrumentTab } from "../BottomDock";
import { FloatingPanel } from "./FloatingPanel";
import { FuncGenPanel } from "./FuncGenPanel";
import { PatternPanel } from "./PatternPanel";

/** What a running instrument panel can use. */
export interface InstrumentContext {
  running: boolean;
  setParam(id: string, key: string, value: number): void;
  /** Set a part's text (a pattern generator's words). */
  setText(id: string, text: string): void;
}

/** Parts with a panel of their own, and how to draw it. */
const INSTRUMENTS: Partial<
  Record<PartKind, { icon: LucideIcon; panel(part: Part, c: InstrumentContext): ReactNode }>
> = {
  funcGen: {
    icon: AudioWaveform,
    panel: (part, c) => (
      <FuncGenPanel part={part} running={c.running} onSet={(k, v) => c.setParam(part.id, k, v)} />
    ),
  },
  patternGen: {
    icon: Binary,
    panel: (part, c) => (
      <PatternPanel
        part={part}
        running={c.running}
        onSet={(k, v) => c.setParam(part.id, k, v)}
        onText={(t) => c.setText(part.id, t)}
      />
    ),
  },
};

export const hasPanel = (kind: PartKind) => kind in INSTRUMENTS;

/** Floating windows are offered on desktops: a wide screen and a mouse. */
const DESKTOP = "(min-width: 768px) and (pointer: fine)";
const isDesktop = () => matchMedia(DESKTOP).matches;
const subscribeDesktop = (cb: () => void) => {
  const m = matchMedia(DESKTOP);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
/** True where floating windows are offered. */
export const useDesktop = () => useSyncExternalStore(subscribeDesktop, isDesktop, () => false);

/** Where a newly floated window goes: the top right, clear of the toolbar. */
export function defaultLayout(index: number, vw: number, w = 520, h = 300): PanelLayout {
  return { float: true, x: Math.max(8, vw - w - 300 - 28 * index), y: 64 + 28 * index, w, h };
}

/**
 * Dock tabs and floating windows for the instrument parts of `doc`. On a
 * desktop a panel can float (its layout is saved with the circuit) and can
 * float by itself when the simulation starts.
 */
export function useInstruments(
  doc: Schematic,
  ctx: InstrumentContext,
  setLayout: (id: string, l: PanelLayout | null) => void,
): { tabs: InstrumentTab[]; windows: ReactNode } {
  const desktop = useDesktop();
  const parts = doc.parts.filter((part) => hasPanel(part.kind));
  const layoutOf = (id: string) => doc.panels?.[id];

  // Open-on-run windows float when the simulation starts.
  const wasRunning = useRef(ctx.running);
  useEffect(() => {
    if (ctx.running && !wasRunning.current && desktop) {
      for (const part of parts) {
        const l = layoutOf(part.id);
        if (l?.openOnRun && !l.float) setLayout(part.id, { ...l, float: true });
      }
    }
    wasRunning.current = ctx.running;
  });

  const float = (id: string, index: number) =>
    setLayout(id, { ...(layoutOf(id) ?? defaultLayout(index, window.innerWidth)), float: true });
  const dock = (id: string) => {
    const l = layoutOf(id);
    if (l) setLayout(id, { ...l, float: false });
  };

  const tabs = parts.map((part, index): InstrumentTab => {
    const l = layoutOf(part.id);
    return {
      id: part.id,
      label: part.id,
      icon: INSTRUMENTS[part.kind]!.icon,
      content: INSTRUMENTS[part.kind]!.panel(part, ctx),
      floating: desktop && !!l?.float,
      onFloat: desktop ? () => float(part.id, index) : undefined,
      onDock: () => dock(part.id),
      openOnRun: !!l?.openOnRun,
      onOpenOnRun: desktop
        ? (on) =>
            setLayout(part.id, {
              ...(l ?? { ...defaultLayout(index, window.innerWidth), float: false }),
              openOnRun: on,
            })
        : undefined,
    };
  });

  const windows = desktop
    ? parts.map((part) => {
        const l = layoutOf(part.id);
        if (!l?.float) return null;
        return (
          <FloatingPanel
            key={part.id}
            title={part.id}
            layout={l}
            onLayout={(next) => setLayout(part.id, next)}
            onDock={() => dock(part.id)}
          >
            {INSTRUMENTS[part.kind]!.panel(part, ctx)}
          </FloatingPanel>
        );
      })
    : null;

  return { tabs, windows };
}
