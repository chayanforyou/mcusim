"use client";

import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** A separate browser window that React renders into (same app, same state). */
export interface PoppedWindow {
  win: Window;
  root: HTMLElement;
}

/**
 * Open a window for `title` with this page's styles and theme. Must run in a
 * user gesture (click) or the browser blocks the popup; returns null then.
 */
export function openWindow(title: string, name: string): PoppedWindow | null {
  const win = window.open("", name, "width=960,height=460");
  if (!win) return null;
  const doc = win.document;
  doc.title = title;
  doc.head.replaceChildren(
    ...[...document.querySelectorAll('style, link[rel="stylesheet"]')].map((n) => n.cloneNode(true)),
  );
  doc.documentElement.className = document.documentElement.className;
  doc.body.className = "h-full bg-panel text-fg";
  doc.body.style.margin = "0";
  const root = doc.createElement("div");
  root.className = "h-full p-2";
  doc.body.replaceChildren(root);
  return { win, root };
}

/** Render `children` into `popped`; calls `onClose` when the user closes the window. */
export function PopOut({
  popped,
  dark,
  onClose,
  children,
}: {
  popped: PoppedWindow;
  /** The page's theme, mirrored into the window. */
  dark: boolean;
  onClose(): void;
  children: ReactNode;
}) {
  useEffect(() => {
    popped.win.document.documentElement.classList.toggle("dark", dark);
  }, [popped, dark]);

  useEffect(() => {
    const { win } = popped;
    win.addEventListener("pagehide", onClose);
    // Closing this page (or unmounting) takes the window with it.
    const closeAll = () => win.close();
    window.addEventListener("pagehide", closeAll);
    return () => {
      win.removeEventListener("pagehide", onClose);
      window.removeEventListener("pagehide", closeAll);
      win.close();
    };
  }, [popped, onClose]);

  return createPortal(children, popped.root);
}
