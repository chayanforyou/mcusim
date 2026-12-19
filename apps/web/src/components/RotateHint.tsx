"use client";

import { useState, useSyncExternalStore } from "react";

const KEY = "mcusim-portrait-ok";

/**
 * On a phone held upright: a card asking to turn the phone sideways, with
 * a phone outline that turns to landscape. It hides itself in landscape
 * (CSS) and stays away for the session once dismissed.
 */
export function RotateHint() {
  const stored = useSyncExternalStore(
    () => () => {},
    () => sessionStorage.getItem(KEY) === "1",
    () => true,
  );
  const [dismissed, setDismissed] = useState(false);
  if (stored || dismissed) return null;
  const dismiss = () => {
    sessionStorage.setItem(KEY, "1");
    setDismissed(true);
  };
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="rotate-title"
      className="fixed inset-0 z-50 hidden flex-col items-center justify-center gap-5 bg-surface/95 px-8 text-center backdrop-blur-sm phone-portrait:flex"
    >
      <svg viewBox="0 0 120 120" className="size-36 text-fg" aria-hidden>
        <g fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
          <path
            className="rotate-arrow text-accent"
            stroke="currentColor"
            d="M96 34A44 44 0 0 1 104 60m0 0l-6-5m6 5l5-6"
          />
          <g className="rotate-phone">
            <rect x={40} y={20} width={40} height={80} rx={7} />
            <path d="M54 26h12" />
            <circle cx={60} cy={92} r={2.5} />
            {/* A small circuit on the screen: resistor and capacitor. */}
            <path d="M47 46h6l2-4 3 8 3-8 3 8 2-4h7M47 66h11m0-6v12m4-12v12m0-6h11" strokeWidth={1.6} />
          </g>
        </g>
      </svg>
      <div className="space-y-1.5">
        <h2 id="rotate-title" className="text-lg font-semibold text-fg">
          Rotate your phone to landscape
        </h2>
        <p className="text-sm text-muted">The circuit editor has more room in landscape.</p>
      </div>
      <button
        type="button"
        onClick={dismiss}
        className="rounded-md border border-line bg-raised px-4 py-2 text-sm text-fg hover:bg-panel"
      >
        Continue in portrait
      </button>
    </div>
  );
}
