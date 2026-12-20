/**
 * The brand colour, in one place. Change this value to rebrand the whole app:
 * - `app/layout.tsx` sets it as the CSS variable `--brand`, and every accent token in
 *   `app/globals.css` (selection, focus, active tools and tabs, primary buttons, links, the
 *   scope and logic panel accents, the logo) derives from that variable;
 * - `app/layout.tsx` draws the favicon with it.
 * Data colours (scope traces, voltage tint, run green, danger red) are separate tokens.
 */
export const BRAND = "#0771FA"; // blue (the owner's theme colour)

/** The logo's shapes on a 32 x 32 box: a chip body, its pins, and a waveform through it. */
export const LOGO = {
  viewBox: "0 0 32 32",
  body: { x: 6, y: 6, width: 20, height: 20, rx: 6 },
  pins: "M2 11h4M2 16h4M2 21h4M26 11h4M26 16h4M26 21h4",
  wave: "M9 18c2-6 4-6 5-2s3 4 5-2 3 0 4 2",
} as const;

/** The logo as a standalone SVG document (for the favicon, which cannot read CSS). */
export function logoSvg(fill: string, ink = "#fff"): string {
  const { x, y, width, height, rx } = LOGO.body;
  const line = 'stroke-width="2" stroke-linecap="round"';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${LOGO.viewBox}">` +
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${rx}" fill="${fill}"/>` +
    `<path d="${LOGO.pins}" stroke="${fill}" ${line}/>` +
    `<path d="${LOGO.wave}" fill="none" stroke="${ink}" ${line} stroke-linejoin="round"/>` +
    `</svg>`
  );
}
