import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Sketch } from "@/examples/build";
import { distToSegment, key } from "@/editor/geometry";
import { connectivity } from "@/editor/netlist";
import { markerBox, probeMarkers, textBoxes } from "@/editor/probes";
import { ProbeMarkers } from "./ProbeMarkers";
import { CHANNELS } from "./scope/Scope";

// V1 → R1 → out → R2 → ground, with "out" labelled.
const s = new Sketch("t")
  .add("V1", "dcVoltage", [0, 100])
  .add("R1", "resistor", [100, 0])
  .add("R2", "resistor", [300, 100], { rot: 1 })
  .wire("V1.1", [0, 0], "R1.1")
  .wire("R1.2", [300, 0], "R2.1")
  .label([300, 0], "out", 3)
  .ground("R2.2")
  .ground("V1.2")
  .done();
const conn = connectivity(s);
const markers = probeMarkers(
  s,
  conn,
  [
    { key: "v:out", slot: 1 },
    { key: "i:R1", slot: 0 },
  ],
  ["out"],
  CHANNELS,
);

describe("probe markers", () => {
  it("place each channel on its net, clear of texts and of each other", () => {
    expect(markers.map((m) => [m.kind, m.label])).toEqual([
      ["scope", "A"],
      ["scope", "B"],
      ["logic", "0"],
    ]);
    const b = markers.find((m) => m.label === "B")!;
    // On a wire of net "out".
    const on = s.wires.filter((w) => distToSegment(b.at, w.a, w.b) < 1e-9);
    expect(on.map((w) => conn.netAt.get(key(w.a)))).toContain("out");
    const texts = textBoxes(s);
    const hit = (a: number[], c: number[]) => a[0] < c[2] && c[0] < a[2] && a[1] < c[3] && c[1] < a[3];
    for (const m of markers)
      expect(
        texts.some((t) => hit(markerBox(m.at), t)),
        m.label,
      ).toBe(false);
    const [, scopeB, logic0] = markers;
    expect(Math.hypot(scopeB.at[0] - logic0.at[0], scopeB.at[1] - logic0.at[1])).toBeGreaterThan(16);
  });

  it("draw a scope channel round in its colour and a logic channel square in the logic colour", () => {
    const svg = renderToStaticMarkup(createElement(ProbeMarkers, { markers, k: 1 }));
    expect(svg).toMatch(/data-probe-marker="scope" data-channel="A"><circle[^>]*fill="var\(--trace-0\)"/);
    expect(svg).toMatch(/data-probe-marker="logic" data-channel="0"><rect[^>]*fill="var\(--probe-logic\)"/);
    expect(svg).not.toContain("--selected");
  });

  it("keep their screen size down to 50 %", () => {
    const r = (k: number) =>
      Number(
        /<circle[^>]* r="([\d.]+)"/.exec(
          renderToStaticMarkup(createElement(ProbeMarkers, { markers, k })),
        )![1],
      );
    expect(r(0.5)).toBe(2 * r(1));
    expect(r(0.25)).toBe(r(0.5));
    expect(r(2)).toBe(r(1));
  });
});
