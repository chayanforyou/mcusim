"use client";

import { Copy, Share2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Schematic } from "@/editor/model";
import { LONG_LINK, shareUrl } from "@/lib/share";
import { IconButton } from "./ui";

interface Props {
  doc: Schematic;
  onClose(): void;
}

/** Shows a link that carries the whole circuit, with Copy (and the system share sheet if any). */
export function ShareDialog({ doc, onClose }: Props) {
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    const here = window.location;
    shareUrl(here.origin + here.pathname + here.search, doc).then(
      (url) => live && setLink(url),
      (e: Error) => live && setError(`Could not make the link: ${e.message}`),
    );
    return () => {
      live = false;
    };
  }, [doc]);

  // One listener for the dialog's lifetime, calling the latest `onClose` (as in SpiceLibraryDialog).
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      // No clipboard access (permission, insecure origin): select the text for a manual copy.
      field.current?.select();
    }
  };
  const canShare = typeof navigator !== "undefined" && "share" in navigator;

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-title"
        className="flex w-full max-w-lg flex-col gap-3 rounded-lg border border-line bg-panel p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2">
          <h2 id="share-title" className="flex-1 font-semibold">
            Share link
          </h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={17} />
          </IconButton>
        </div>
        <p className="text-sm text-muted">
          The circuit is stored in the link itself, nothing is uploaded; anyone with the link can open it.
        </p>
        {error ? (
          <p className="text-sm text-danger">{error}</p>
        ) : (
          <>
            <div className="flex gap-2">
              <input
                ref={field}
                readOnly
                autoFocus
                aria-label="Share link"
                value={link ?? "Making link…"}
                onFocus={(e) => e.currentTarget.select()}
                className="min-w-0 flex-1 rounded-md border border-line bg-raised px-2 font-mono text-xs outline-none focus:border-accent"
              />
              <button
                type="button"
                disabled={!link}
                onClick={copy}
                className="flex h-9 items-center gap-1.5 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:brightness-110 disabled:opacity-40"
              >
                <Copy size={15} /> {copied ? "Copied" : "Copy"}
              </button>
              {canShare && (
                <IconButton
                  label="Share with another app"
                  disabled={!link}
                  onClick={() => link && navigator.share({ title: doc.name, url: link }).catch(() => {})}
                >
                  <Share2 size={17} />
                </IconButton>
              )}
            </div>
            {link && (
              <p className="text-xs text-muted" data-testid="share-length">
                {link.length.toLocaleString("en")} characters
                {link.length > LONG_LINK && (
                  <span className="text-danger">
                    {" "}
                    · longer than {LONG_LINK.toLocaleString("en")}: some chat apps and mail clients may cut
                    it; save the file instead
                  </span>
                )}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
