"use client";

import { useEffect, useRef } from "react";
import type { WireFlow } from "@/editor/flow";

/** Dot spacing along a wire, in world units. */
const SPACING = 16;
/** Dot speed for the largest current in the circuit (world units per second). */
const TOP_SPEED = 60;
/** Currents below this fraction of the largest (or below 1 nA) show no dots. */
const FLOOR = 1e-3;

/**
 * Moving dots along wires: direction follows the current, speed grows with
 * its size (square-root scale, relative to the largest current shown).
 * Animated outside React so the canvas does not re-render every frame. The dots stand still
 * while `moving` is false (a paused run).
 */
export function CurrentFlow({ flows, moving }: { flows: WireFlow[]; moving: boolean }) {
  const lines = useRef(new Map<string, SVGLineElement>());
  const phase = useRef(new Map<string, number>());
  const latest = useRef(flows);
  useEffect(() => {
    latest.current = flows;
  });

  useEffect(() => {
    if (!moving) return;
    const phases = phase.current;
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const fs = latest.current;
      const top = Math.max(...fs.map((f) => Math.abs(f.current)), 0);
      fs.forEach((f, i) => {
        const el = lines.current.get(flowKey(f, i));
        if (!el || top === 0) return;
        const speed = TOP_SPEED * Math.sqrt(Math.abs(f.current) / top) * Math.sign(f.current);
        const p = ((phases.get(flowKey(f, i)) ?? 0) - speed * dt) % SPACING;
        phases.set(flowKey(f, i), p);
        el.style.strokeDashoffset = String(p);
      });
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [moving]);

  const top = Math.max(...flows.map((f) => Math.abs(f.current)), 0);
  return (
    <g className="pointer-events-none" data-testid="current-flow">
      {flows.map((f, i) =>
        Math.abs(f.current) > Math.max(1e-9, top * FLOOR) ? (
          <line
            key={flowKey(f, i)}
            ref={(el) => {
              if (el) lines.current.set(flowKey(f, i), el);
              else lines.current.delete(flowKey(f, i));
            }}
            x1={f.a[0]}
            y1={f.a[1]}
            x2={f.b[0]}
            y2={f.b[1]}
            stroke="var(--flow)"
            strokeWidth={4}
            strokeLinecap="round"
            strokeDasharray={`0 ${SPACING}`}
          />
        ) : null,
      )}
    </g>
  );
}

const flowKey = (f: WireFlow, i: number) => `${f.wire}:${i}`;
