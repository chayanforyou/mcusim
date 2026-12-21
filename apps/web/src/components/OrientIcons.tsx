/** Turn and flip icons, in the style of the lucide icons: a triangle with its arrow, or beside its mirror image. */
const Icon = ({ size = 24, children }: { size?: number; children: React.ReactNode }) => (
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
    {children}
  </svg>
);

const TURN = (
  <>
    <path d="M3 21H13V9Z" />
    <path d="M10 3.5C16 3.5 20 7.5 20 13" />
    <path d="M17 10.5L20 13.5L23 10.5" />
  </>
);

export const RotateRightIcon = ({ size }: { size?: number }) => <Icon size={size}>{TURN}</Icon>;
export const RotateLeftIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <g transform="translate(24 0) scale(-1 1)">{TURN}</g>
  </Icon>
);
export const FlipHorizontalIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M9.5 4V20H2ZM14.5 4V20H22Z" />
  </Icon>
);
export const FlipVerticalIcon = ({ size }: { size?: number }) => (
  <Icon size={size}>
    <path d="M4 9.5H20L4 2ZM4 14.5H20L4 22Z" />
  </Icon>
);
