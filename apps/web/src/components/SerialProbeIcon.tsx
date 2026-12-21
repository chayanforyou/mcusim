/** A prompt on a wire, for the serial probe, in the style of the lucide icons. */
export const SerialProbeIcon = ({ size = 24 }: { size?: number }) => (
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
    <rect x={3} y={3} width={18} height={13} rx={2} />
    <path d="M7 7l2.5 2.5L7 12M12.5 12H16M12 16v5" />
  </svg>
);
