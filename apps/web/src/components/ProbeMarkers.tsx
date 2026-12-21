import { MARKER as R, type ProbeMarker } from "@/editor/probes";

/** Font size of a marker's channel name (world units). */
const FONT = 10;

const FILL: Record<ProbeMarker["kind"], (m: ProbeMarker) => string> = {
  scope: (m) => `var(--trace-${m.slot})`,
  logic: () => "var(--probe-logic)",
  serial: (m) => `var(--probe-${m.label.toLowerCase()})`,
};

/**
 * Probe markers on the canvas: a scope channel is a round tag in its channel's colour with its
 * letter, a logic channel a square tag in the logic colour with its number, a serial pin (RX, TX) a diamond in its own.
 * They grow and shrink with the drawing, like net labels.
 */
export function ProbeMarkers({ markers }: { markers: ProbeMarker[] }) {
  return (
    <g className="pointer-events-none" data-export="skip">
      {markers.map((m) => {
        const fill = FILL[m.kind](m);
        const [x, y] = m.at;
        return (
          <g key={`${m.kind}:${m.slot}`} data-probe-marker={m.kind} data-channel={m.label}>
            {m.kind === "scope" ? (
              <circle cx={x} cy={y} r={R} fill={fill} stroke="var(--surface)" strokeWidth={1.5} />
            ) : m.kind === "serial" ? (
              <path
                d={`M${x} ${y - 1.4 * R}L${x + 1.4 * R} ${y}L${x} ${y + 1.4 * R}L${x - 1.4 * R} ${y}Z`}
                fill={fill}
                stroke="var(--surface)"
                strokeWidth={1.5}
                strokeLinejoin="round"
              />
            ) : (
              <rect
                x={x - R}
                y={y - R}
                width={2 * R}
                height={2 * R}
                rx={2}
                fill={fill}
                stroke="var(--surface)"
                strokeWidth={1.5}
              />
            )}
            <text
              x={x}
              y={y}
              dy="0.36em"
              textAnchor="middle"
              fontSize={m.label.length > 1 ? FONT * 0.85 : FONT}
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
