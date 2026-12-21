import { FLAG_LENGTH, netFlag } from "@/parts/netFlag";

/** The net label as the canvas draws it, a flag on the end of a wire, in the style of the lucide icons. */
export function NetLabelIcon({ size = 24 }: { size?: number }) {
  // The flag 18 units long at the right of the 24-unit box, its tip on the wire's end.
  const k = 18 / FLAG_LENGTH;
  const { outline } = netFlag({ at: [0, 0], rot: 0, text: "" });
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M1 12H5" />
      <polygon points={outline.map(([x, y]) => `${5 + x * k},${12 + y * k}`).join(" ")} />
    </svg>
  );
}
