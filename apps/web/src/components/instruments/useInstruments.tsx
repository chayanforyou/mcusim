"use client";

import { Activity, AudioWaveform, Binary, Cpu, SquareTerminal, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { PanelLayout, Part, Schematic } from "@/editor/model";
import type { TraceBuffer } from "@/engine/trace";
import type { PartKind } from "@/parts/registry";
import type { InstrumentTab } from "../BottomDock";
import { FloatingPanel } from "./FloatingPanel";
import { FuncGenPanel } from "./FuncGenPanel";
import { PatternPanel } from "./PatternPanel";
import { LogicPanel, ScopePanel, wiredNets } from "./ScopePanels";
import { terminalTx } from "@/parts/terminal";
import { pumpTerminal, TerminalPanel, termSession } from "./TerminalPanel";

/** What a running instrument panel can use. */
export interface InstrumentContext {
  running: boolean;
  setParam(id: string, key: string, value: number): void;
  /** Set a part's text (a pattern generator's words). */
  setText(id: string, text: string): void;
  /** Set an input of an element in the running circuit. */
  setInput(element: string, index: number, value: number): void;
  /** Nets on every part's pins. */
  nets: Record<string, string[]>;
  /** The live run's samples. */
  buffer: TraceBuffer;
  /** Default visible time span (simulated seconds). */
  span: number;
}

/** Parts with a panel of their own, and how to draw it. */
const INSTRUMENTS: Partial<
  Record<PartKind, { icon: LucideIcon; panel(p: Part, c: InstrumentContext): ReactNode }>
> = {
  funcGen: {
    icon: AudioWaveform,
    panel: (p, c) => <FuncGenPanel part={p} running={c.running} onSet={(k, v) => c.setParam(p.id, k, v)} />,
  },
  scope: {
    icon: Activity,
    panel: (p, c) => (
      <ScopePanel
        part={p}
        nets={c.nets}
        buffer={c.buffer}
        span={c.span}
        onSet={(k, v) => c.setParam(p.id, k, v)}
      />
    ),
  },
  patternGen: {
    icon: Binary,
    panel: (p, c) => (
      <PatternPanel
        part={p}
        running={c.running}
        onSet={(k, v) => c.setParam(p.id, k, v)}
        onText={(t) => c.setText(p.id, t)}
      />
    ),
  },
  terminal: {
    icon: SquareTerminal,
    panel: (p, c) => (
      <TerminalPanel part={p} nets={c.nets} buffer={c.buffer} running={c.running} setInput={c.setInput} />
    ),
  },
  logicAnalyzer: {
    icon: Cpu,
    panel: (p, c) => (
      <LogicPanel
        part={p}
        nets={c.nets}
        buffer={c.buffer}
        span={c.span}
        onSet={(k, v) => c.setParam(p.id, k, v)}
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
export function defaultLayout(index: number, vw: number): PanelLayout {
  const w = 520;
  return { float: true, x: Math.max(8, vw - w - 300 - 28 * index), y: 64 + 28 * index, w, h: 300 };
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
  const parts = doc.parts.filter((p) => hasPanel(p.kind));
  const layoutOf = (id: string) => doc.panels?.[id];

  // Open-on-run windows float when the simulation starts.
  const wasRunning = useRef(ctx.running);
  useEffect(() => {
    if (ctx.running && !wasRunning.current && desktop) {
      for (const p of parts) {
        const l = layoutOf(p.id);
        if (l?.openOnRun && !l.float) setLayout(p.id, { ...l, float: true });
      }
    }
    wasRunning.current = ctx.running;
  });

  // Terminals keep sending typed bytes (and decoding) while their panel is closed.
  const terminals = useRef({ parts, ctx });
  useEffect(() => {
    terminals.current = { parts, ctx };
  });
  useEffect(() => {
    if (!ctx.running) return;
    const timer = setInterval(() => {
      const { parts: ps, ctx: c } = terminals.current;
      for (const p of ps) {
        if (p.kind !== "terminal") continue;
        const wired = wiredNets(p, c.nets);
        const send = wired[1] ? (b: number) => c.setInput(terminalTx(p.id), 0, b) : null;
        pumpTerminal(termSession(c.buffer, p.id), p, wired, c.buffer, send);
      }
    }, 100);
    return () => clearInterval(timer);
  }, [ctx.running]);

  const float = (id: string, index: number) =>
    setLayout(id, { ...(layoutOf(id) ?? defaultLayout(index, window.innerWidth)), float: true });
  const dock = (id: string) => {
    const l = layoutOf(id);
    if (l) setLayout(id, { ...l, float: false });
  };

  const tabs = parts.map((p, index): InstrumentTab => {
    const l = layoutOf(p.id);
    return {
      id: p.id,
      label: p.id,
      icon: INSTRUMENTS[p.kind]!.icon,
      content: INSTRUMENTS[p.kind]!.panel(p, ctx),
      floating: desktop && !!l?.float,
      onFloat: desktop ? () => float(p.id, index) : undefined,
      onDock: () => dock(p.id),
      openOnRun: !!l?.openOnRun,
      onOpenOnRun: desktop
        ? (on) =>
            setLayout(p.id, {
              ...(l ?? { ...defaultLayout(index, window.innerWidth), float: false }),
              openOnRun: on,
            })
        : undefined,
    };
  });

  const windows = desktop
    ? parts.map((p) => {
        const l = layoutOf(p.id);
        if (!l?.float) return null;
        return (
          <FloatingPanel
            key={p.id}
            title={p.id}
            layout={l}
            onLayout={(next) => setLayout(p.id, next)}
            onDock={() => dock(p.id)}
          >
            {INSTRUMENTS[p.kind]!.panel(p, ctx)}
          </FloatingPanel>
        );
      })
    : null;

  return { tabs, windows };
}
