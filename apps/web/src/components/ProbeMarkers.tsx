import { MARKER, type ProbeMarker } from "@/editor/probes";

/** Font size of a marker's channel name at 100 % (world units). */
const FONT = 10;

/**
 * Probe markers on the canvas: a scope channel is a round tag in its channel's colour with its
 * letter, a logic channel a square tag in the logic colour with its number, a serial line a diamond. Below 100 % they
 * keep their screen size down to 50 % (readable), then shrink with the drawing.
 */
export function ProbeMarkers({ markers, k }: { markers: ProbeMarker[]; k: number }) {
  const s = Math.min(2, Math.max(1, 1 / k));
  const [r, font] = [MARKER * s, FONT * s];
  return (
    <g className="pointer-events-none" data-export="skip">
      {markers.map((m) => {
        const fill = m.kind === "scope" ? `var(--trace-${m.slot})` : `var(--probe-${m.kind})`;
        const [x, y] = m.at;
        return (
          <g key={`${m.kind}:${m.slot}`} data-probe-marker={m.kind} data-channel={m.label}>
            {m.kind === "scope" ? (
              <circle cx={x} cy={y} r={r} fill={fill} stroke="var(--surface)" strokeWidth={1.5 * s} />
            ) : m.kind === "serial" ? (
              <path
                d={`M${x} ${y - 1.4 * r}L${x + 1.4 * r} ${y}L${x} ${y + 1.4 * r}L${x - 1.4 * r} ${y}Z`}
                fill={fill}
                stroke="var(--surface)"
                strokeWidth={1.5 * s}
                strokeLinejoin="round"
              />
            ) : (
              <rect
                x={x - r}
                y={y - r}
                width={2 * r}
                height={2 * r}
                rx={2 * s}
                fill={fill}
                stroke="var(--surface)"
                strokeWidth={1.5 * s}
              />
            )}
            <text
              x={x}
              y={y}
              dy="0.36em"
              textAnchor="middle"
              fontSize={m.label.length > 1 ? font * 0.85 : font}
              fontWeight={700}
              fill="var(--surface)"
              className="font-sans select-none"
            >
              {m.label}
            </text>
          </g>
        );
      })}
    </g>
  );
}
