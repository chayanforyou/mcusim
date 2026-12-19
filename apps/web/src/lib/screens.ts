/**
 * Merging what displays report into what the canvas shows: whole screens
 * replace the old one, a colour display's changed rectangle is written into
 * its frame (RGB565 → RGBA).
 */
import type { ColorFrame, ColorPatch, Screen, ShownScreen } from "@/engine/runner";

/** `patch` written into `old` (or a new black frame); `old`'s pixels are reused. */
export function mergeColor(old: ShownScreen | undefined, patch: ColorPatch): ColorFrame {
  const same = old?.type === "frame" && old.width === patch.width && old.height === patch.height;
  const rgba = same ? old.rgba : blank(patch.width, patch.height);
  if (patch.w > 0) {
    const bytes = Uint8Array.from(atob(patch.data), (c) => c.charCodeAt(0));
    for (let r = 0; r < patch.h; r++) {
      for (let c = 0; c < patch.w; c++) {
        const k = 2 * (r * patch.w + c);
        const v = (bytes[k] << 8) | bytes[k + 1];
        const at = 4 * ((patch.y + r) * patch.width + patch.x + c);
        // 5/6/5 bits scaled to 8, as panels show them.
        rgba[at] = (((v >> 11) & 31) * 255) / 31;
        rgba[at + 1] = (((v >> 5) & 63) * 255) / 63;
        rgba[at + 2] = ((v & 31) * 255) / 31;
      }
    }
  }
  return {
    type: "frame",
    width: patch.width,
    height: patch.height,
    rgba,
    version: (same ? old.version : 0) + 1,
    on: patch.on,
    invert: patch.invert,
  };
}

function blank(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(4 * w * h);
  for (let k = 3; k < rgba.length; k += 4) rgba[k] = 255;
  return rgba;
}

/** `shown` merged into the screens on view. */
export function mergeScreens(
  old: Record<string, ShownScreen>,
  shown: Record<string, Screen>,
): Record<string, ShownScreen> {
  const next = { ...old };
  for (const [id, s] of Object.entries(shown)) next[id] = s.type === "color" ? mergeColor(old[id], s) : s;
  return next;
}
