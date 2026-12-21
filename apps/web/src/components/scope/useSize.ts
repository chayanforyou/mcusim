"use client";

import { useEffect, useState, type RefObject } from "react";

/**
 * Inner size of `ref`'s element in pixels (0 before it is measured). A panel lays itself out by
 * its own size, not the page's: it may sit in the dock, a floating window or a browser window.
 */
export function useSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current!;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    const ro = new el.ownerDocument.defaultView!.ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}
