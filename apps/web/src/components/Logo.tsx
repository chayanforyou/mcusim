import { LOGO } from "@/lib/brand";

/** mcusim mark: a chip body with a waveform running through it, in the accent colour. */
export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`flex items-center gap-2 font-semibold tracking-tight ${className}`}>
      <svg viewBox={LOGO.viewBox} className="size-6" aria-hidden>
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
      <span>
        mcu<span className="text-accent-ink">sim</span>
      </span>
    </span>
  );
}
