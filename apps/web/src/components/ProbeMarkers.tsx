import { MARKER as R, type ProbeMarker } from "@/editor/probes";

/** Font size of a marker's channel name (world units). */
const FONT = 10;

const FILL: Record<ProbeMarker["kind"], (marker: ProbeMarker) => string> = {
  scope: (marker) => `var(--trace-${marker.slot})`,
  logic: () => "var(--probe-logic)",
};

/**
 * Probe markers on the canvas: a scope channel is a round tag in its channel's colour with its
 * letter, a logic channel a square tag in the logic colour with its number.
 * They grow and shrink with the drawing, like net labels.
 */
export function ProbeMarkers({ markers }: { markers: ProbeMarker[] }) {
  return (
    <g className="pointer-events-none" data-export="skip">
      {markers.map((marker) => {
        const fill = FILL[marker.kind](marker);
        const [x, y] = marker.at;
        return (
          <g
            key={`${marker.kind}:${marker.slot}`}
            data-probe-marker={marker.kind}
            data-channel={marker.label}
          >
            {marker.kind === "scope" ? (
              <circle cx={x} cy={y} r={R} fill={fill} stroke="var(--surface)" strokeWidth={1.5} />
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
              fontSize={marker.label.length > 1 ? FONT * 0.85 : FONT}
              fontWeight={700}
              fill="var(--surface)"
              className="font-sans select-none"
            >
              {marker.label}
            </text>
          </g>
        );
      })}
    </g>
  );
}
