"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { historyReducer, initHistory } from "@/editor/history";
import { emptySchematic, type PanelLayout, type Schematic } from "@/editor/model";
import type { Edit } from "@/editor/ops";
import { loadAutosave, saveAutosave } from "@/editor/storage";

const SAVE_DELAY_MS = 400;

/**
 * The open document with undo/redo and IndexedDB autosave. Starts with an
 * empty circuit; the autosave, if any, replaces it once read (that load is not
 * undoable). Nothing is saved before the autosave has been read, nor ever if
 * reading it failed (see `loadAutosave`). A pending save is flushed when the page is hidden.
 */
export function useDocument() {
  const [h, dispatch] = useReducer(historyReducer, undefined, () => initHistory(emptySchematic()));
  const canSave = useRef(false);
  /** The document waiting to be saved. */
  const pending = useRef<Schematic | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** The autosave has been read (and opened, if there was one). */
  const [loaded, setLoaded] = useState(false);
  /** Counts documents opened (the autosave, files, examples, links), so the view can fit each one. */
  const [opened, setOpened] = useState(0);

  useEffect(() => {
    let live = true;
    loadAutosave().then((saved) => {
      if (!live) return;
      if (saved.doc) {
        dispatch({ type: "reset", schematic: saved.doc });
        setOpened((n) => n + 1);
      }
      setLoadError(saved.error ?? null);
      canSave.current = saved.canSave;
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, []);

  const flush = useCallback(() => {
    const s = pending.current;
    if (!s) return;
    pending.current = null;
    saveAutosave(s).then(
      () => setSaveError(null),
      (e: unknown) =>
        setSaveError(
          `Autosave failed (${e instanceof Error ? e.message : String(e)}); save the circuit to a file to keep it`,
        ),
    );
  }, []);

  useEffect(() => {
    if (!canSave.current) return;
    pending.current = h.present;
    const t = setTimeout(flush, SAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [h.present, flush]);

  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && flush();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [flush]);

  return {
    doc: h.present,
    loaded,
    opened,
    /** Problems reading or writing the autosave, for the warnings list. */
    storageErrors: [loadError, saveError].filter((e) => e !== null),
    canUndo: h.past.length > 0,
    canRedo: h.future.length > 0,
    edit: useCallback((edit: Edit) => dispatch({ type: "edit", edit }), []),
    undo: useCallback(() => dispatch({ type: "undo" }), []),
    redo: useCallback(() => dispatch({ type: "redo" }), []),
    /** Set or clear an instrument panel's layout (not undoable). */
    setLayout: useCallback(
      (id: string, layout: PanelLayout | null) => dispatch({ type: "layout", id, layout }),
      [],
    ),
    /** Replace the document (new / open). Undoable. */
    replace: useCallback((schematic: Schematic) => {
      dispatch({ type: "edit", edit: { type: "load", schematic } });
      setOpened((n) => n + 1);
    }, []),
  };
}
