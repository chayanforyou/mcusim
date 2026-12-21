import { distToSegment, type Pt } from "@/editor/geometry";
import { runHandles, type RunHandle, type WireRun } from "@/editor/wireRun";

/** The handle of `run` within `tolerance` of `at`: the nearest one. */
export function handleNear(run: WireRun, at: Pt, tolerance: number): RunHandle | undefined {
  const far = (p: Pt) => Math.hypot(p[0] - at[0], p[1] - at[1]);
  const near = runHandles(run).filter((h) => far(h.at) <= tolerance);
  return near.sort((g, h) => far(g.at) - far(h.at))[0]?.handle;
}

/** Index of the piece of `run` nearest to `at`. */
export function pieceAt({ points }: WireRun, at: Pt): number {
  const d = points.slice(1).map((p, i) => distToSegment(at, points[i], p));
  return d.indexOf(Math.min(...d));
}

/** Handles of the selected wire: filled at its ends and corners, hollow at the middle of a piece. */
export function WireHandles({ run, k }: { run: WireRun; k: number }) {
  return (
    <g className="pointer-events-none" data-export="skip">
      {runHandles(run).map(({ handle: { kind, index }, at: [x, y] }) => (
        <circle
          key={`${kind}${index}`}
          data-wire-handle={`${kind}-${index}`}
          cx={x}
          cy={y}
          r={(kind === "point" ? 4 : 3.5) / k}
          fill={kind === "point" ? "var(--selected)" : "var(--panel)"}
          stroke="var(--selected)"
          strokeWidth={1.5 / k}
        />
      ))}
    </g>
  );
}
