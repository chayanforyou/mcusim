import { LOGO } from "@/lib/brand";

/** mcusim mark: a chip body with a waveform running through it, in the accent colour. */
export function LogoMark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox={LOGO.viewBox} className={className} aria-hidden>
      <rect {...LOGO.body} className="fill-accent" />
      <path d={LOGO.pins} className="stroke-accent" strokeWidth="2" strokeLinecap="round" />
      <path
        d={LOGO.wave}
        fill="none"
        className="stroke-accent-fg"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The mark with the name beside it. */
export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`flex items-center gap-2 font-semibold tracking-tight ${className}`}>
      <LogoMark className="size-6" />
      <span>
        mcu<span className="text-accent-ink">sim</span>
      </span>
    </span>
  );
}
