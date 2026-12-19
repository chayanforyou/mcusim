"use client";

import { useSyncExternalStore } from "react";
import { isMacPlatform } from "@/lib/shortcuts";
import { isTextEntry } from "./shortcuts";

/**
 * Whether editor shortcuts stay quiet for a key event: while typing, inside a dialog or menu,
 * or while a modal dialog is showing (its own keys win).
 */
export function shortcutsBlocked(target: EventTarget | null): boolean {
  if (
    target instanceof HTMLElement &&
    (isTextEntry(target) || target.closest('[role="dialog"],[role="menu"]'))
  )
    return true;
  // A hidden modal (the phone rotate hint on a desktop) has no boxes.
  return [...document.querySelectorAll('[aria-modal="true"]')].some((m) => m.getClientRects().length > 0);
}

/** Whether this is an Apple device, where the command key is ⌘. */
export function isMac(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator as Navigator & { userAgentData?: { platform: string } };
  return isMacPlatform(ua.userAgentData?.platform || navigator.platform || navigator.userAgent);
}

const never = () => () => {};
/** `isMac()` for rendering: Ctrl on the server, the real answer after hydration. */
export const useMac = (): boolean => useSyncExternalStore(never, isMac, () => false);
