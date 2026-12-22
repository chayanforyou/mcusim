"use client";

import { Trash2 } from "lucide-react";
import { useState } from "react";
import type { Note, NoteColor } from "@/editor/model";
import { NOTE_COLORS, TEXT_SIZES } from "@/editor/notes";
import type { Edit } from "@/editor/ops";
import { PanelTitle } from "./ui";

const TITLES: Record<Note["kind"], string> = {
  text: "Text note",
  box: "Box",
  ellipse: "Ellipse",
  line: "Line",
};

/** Properties of one selected note: text, size, colour, fill. Every change is one undoable edit. */
export function NoteProperties({
  note,
  onEdit,
  onDelete,
}: {
  note: Note;
  onEdit(edit: Edit): void;
  onDelete(): void;
}) {
  const set = (note: Note) => onEdit({ type: "setNote", note });
  const color = note.color ?? "ink";
  return (
    <>
      <PanelTitle>{TITLES[note.kind]}</PanelTitle>
      <div className="space-y-4 px-3 text-sm">
        {note.kind === "text" && (
          <>
            <NoteText
              key={note.text}
              text={note.text}
              onCommit={(text) => text.trim() && set({ ...note, text })}
            />
            <label className="block">
              <span className="mb-1 block text-xs text-muted">Size</span>
              <select
                value={note.size}
                onChange={(e) => set({ ...note, size: Number(e.target.value) })}
                className="h-9 w-full rounded-md border border-line bg-raised px-2 outline-none focus:border-accent"
              >
                {Object.entries(TEXT_SIZES).map(([name, size]) => (
                  <option key={name} value={size}>
                    {name}
                  </option>
                ))}
                {!Object.values(TEXT_SIZES).includes(note.size as never) && (
                  <option value={note.size}>{note.size}</option>
                )}
              </select>
            </label>
          </>
        )}
        <fieldset>
          <legend className="mb-1 block text-xs text-muted">Colour</legend>
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(NOTE_COLORS) as NoteColor[]).map((c) => (
              <button
                key={c}
                type="button"
                aria-label={NOTE_COLORS[c].label}
                title={NOTE_COLORS[c].label}
                aria-pressed={c === color}
                onClick={() => c !== color && set({ ...note, color: c })}
                className={`size-7 rounded-full border-2 focus-visible:outline-2 focus-visible:outline-accent ${
                  c === color ? "border-fg" : "border-line"
                }`}
                style={{ background: NOTE_COLORS[c].css }}
              />
            ))}
          </div>
        </fieldset>
        {(note.kind === "box" || note.kind === "ellipse") && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={!!note.fill}
              onChange={(e) => set({ ...note, fill: e.target.checked || undefined })}
            />
            Faint fill
          </label>
        )}
        <p className="text-muted">
          Notes are for the reader only; the simulation ignores them.
          {note.kind === "text"
            ? " Double-click the text on the canvas to edit it there."
            : " Drag a handle to resize."}
        </p>
        <button
          type="button"
          onClick={onDelete}
          className="flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-danger hover:bg-raised"
        >
          <Trash2 size={14} /> Delete
        </button>
      </div>
    </>
  );
}

/** The note's text, committed on blur (an empty text is not committed). */
function NoteText({ text, onCommit }: { text: string; onCommit(t: string): void }) {
  const [value, setValue] = useState(text);
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-muted">Text</span>
      <textarea
        value={value}
        rows={Math.min(6, Math.max(2, value.split("\n").length))}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => value !== text && onCommit(value)}
        className="w-full rounded-md border border-line bg-raised px-2 py-1 outline-none focus:border-accent"
      />
    </label>
  );
}
