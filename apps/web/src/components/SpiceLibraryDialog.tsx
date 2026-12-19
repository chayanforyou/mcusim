"use client";

import { FileUp, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ImportedLibrary } from "@/engine/protocol";
import { IconButton } from "./ui";

interface Props {
  /** The document's current SPICE text. */
  text: string;
  /** What the engine made of `text` (null while parsing or when empty). */
  lib: ImportedLibrary | null;
  onApply(text: string): void;
  onClose(): void;
}

const PLACEHOLDER = `* Paste .model and .subckt definitions, or load a file.
.model MYDIODE D(IS=4n N=1.9 RS=0.1)
.subckt DIVIDE in out
R1 in out 10k
R2 out 0 10k
.ends`;

/**
 * Edit the document's SPICE library: models become choices in the model
 * list of matching parts, subcircuits can be placed with the Subcircuit part.
 */
export function SpiceLibraryDialog({ text, lib, onApply, onClose }: Props) {
  const [draft, setDraft] = useState(text);
  const file = useRef<HTMLInputElement>(null);
  const dirty = draft !== text;

  // One listener for the dialog's lifetime (a re-subscription during the
  // same key event would miss it), calling the latest `onClose`.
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
        role="dialog"
        aria-modal="true"
        aria-labelledby="spice-title"
        className="flex max-h-full w-full max-w-2xl flex-col gap-3 rounded-lg border border-line bg-panel p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2">
          <h2 id="spice-title" className="flex-1 font-semibold">
            SPICE models and subcircuits
          </h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={17} />
          </IconButton>
        </div>
        <p className="text-sm text-muted">
          Models (<code>.model</code>) show up in the model list of matching parts; subcircuits (
          <code>.subckt</code>) can be placed with the Subcircuit part. The text is saved with the circuit.
        </p>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={PLACEHOLDER}
          spellCheck={false}
          aria-label="SPICE text"
          className="min-h-64 flex-1 resize-y rounded-md border border-line bg-raised p-2 font-mono text-xs outline-none focus:border-accent"
        />
        {lib && !dirty && (
          <div className="max-h-40 overflow-y-auto text-sm" data-testid="spice-summary">
            <p>
              {lib.models.length} model{lib.models.length === 1 ? "" : "s"}, {lib.subcircuits.length}{" "}
              subcircuit{lib.subcircuits.length === 1 ? "" : "s"}
              {lib.models.length + lib.subcircuits.length > 0 && ": "}
              <span className="font-mono">
                {[...lib.models.map((m) => m.name), ...lib.subcircuits.map((s) => s.name)].join(", ")}
              </span>
            </p>
            {lib.warnings.map((w, i) => (
              <p key={i} className="text-xs text-muted">
                {w}
              </p>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => file.current?.click()}
            className="flex h-9 items-center gap-1.5 rounded-md border border-line px-3 text-sm hover:bg-raised"
          >
            <FileUp size={15} /> Load file…
          </button>
          <input
            ref={file}
            type="file"
            accept=".lib,.mod,.sub,.cir,.sp,.spi,.txt,.inc"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              const loaded = await f.text();
              setDraft((d) => (d.trim() ? `${d.trimEnd()}\n\n${loaded}` : loaded));
            }}
          />
          <span className="flex-1" />
          <button
            type="button"
            disabled={!dirty}
            onClick={() => onApply(draft)}
            className="h-9 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg hover:brightness-110 disabled:opacity-40"
          >
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}
