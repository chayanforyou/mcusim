import { useEffect, useRef, type RefObject } from "react";

/** Wheel travel (px) per zoom step; a mouse notch is about 100. */
const WHEEL_STEP = 50;
/** Finger spread ratio per zoom step. */
const PINCH_STEP = 1.25;

/**
 * Time-axis zoom on a plot: Ctrl/⌘ + wheel and trackpad pinch (which the
 * browser reports as Ctrl + wheel), a two-finger pinch on touch screens,
 * and — with `plainWheel` — the wheel alone. Calls `onZoom(dir, at)` with
 * dir 1 = zoom out, −1 = zoom in, and `at` = the pointer's place across the
 * plot (0–1). The page itself is not zoomed. Returns a ref that is true
 * while two fingers are down, so a one-finger drag can stand aside.
 */
export function useZoomGestures(
  target: RefObject<HTMLElement | null>,
  onZoom: (dir: 1 | -1, at: number) => void,
  {
    plainWheel = false,
    at = defaultAt,
  }: { plainWheel?: boolean; at?: (el: HTMLElement, x: number) => number } = {},
) {
  const latest = useRef({ onZoom, at, plainWheel });
  useEffect(() => {
    latest.current = { onZoom, at, plainWheel };
  });
  const pinching = useRef(false);

  useEffect(() => {
    const el = target.current;
    if (!el) return;
    let wheel = 0;
    const touches = new Map<number, { x: number; y: number }>();
    let base = 0;
    const spread = () => {
      const [a, b] = [...touches.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const onWheel = (e: WheelEvent) => {
      const l = latest.current;
      if (!(e.ctrlKey || e.metaKey || l.plainWheel)) return;
      e.preventDefault();
      // Lines or pages → pixels, roughly.
      wheel += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      if (Math.abs(wheel) < WHEEL_STEP) return;
      l.onZoom(wheel > 0 ? 1 : -1, l.at(el, e.clientX));
      wheel = 0;
    };
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        pinching.current = true;
        base = spread();
      }
    };
    const onMove = (e: PointerEvent) => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size !== 2 || base === 0) return;
      const d = spread();
      const ratio = d / base;
      if (ratio > PINCH_STEP || ratio < 1 / PINCH_STEP) {
        const mid = [...touches.values()].reduce((s, t) => s + t.x, 0) / 2;
        const l = latest.current;
        l.onZoom(ratio > 1 ? -1 : 1, l.at(el, mid));
        base = d;
      }
    };
    const onUp = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      if (touches.size < 2) pinching.current = false;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
    };
  }, [target]);

  return pinching;
}

function defaultAt(el: HTMLElement, x: number) {
  const r = el.getBoundingClientRect();
  return Math.min(1, Math.max(0, (x - r.left) / r.width));
}
