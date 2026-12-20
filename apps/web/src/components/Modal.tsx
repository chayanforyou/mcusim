"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { IconButton } from "./ui";

/**
 * A centred dialog over a dimmed page, as the other dialogs draw it: a title row with Close,
 * Escape or a click outside closes it. Focus goes to `[data-autofocus]` inside, else to Close.
 */
export function Modal({
  title,
  icon,
  onClose,
  className = "max-w-lg",
  children,
}: {
  title: string;
  icon?: React.ReactNode;
  onClose(): void;
  /** Width and extra classes of the box. */
  className?: string;
  children: React.ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    (el?.querySelector<HTMLElement>("[data-autofocus]") ?? el?.querySelector("button"))?.focus();
  }, []);

  // One listener for the dialog's lifetime, calling the latest `onClose`.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        className={`flex max-h-full w-full flex-col gap-3 overflow-y-auto rounded-lg border border-line bg-panel p-4 shadow-xl ${className}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2">
          {icon && (
            <span className="text-muted" aria-hidden>
              {icon}
            </span>
          )}
          <h2 id={id} className="flex-1 font-semibold">
            {title}
          </h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={17} />
          </IconButton>
        </div>
        {children}
      </div>
    </div>
  );
}
