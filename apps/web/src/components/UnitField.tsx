"use client";

import { useRef, useState } from "react";
import { isBare, pickScale, readScaled, scaledText, type Scale } from "@/lib/unitScale";

/**
 * A number with its unit list beside it ("4.7" [kΩ ▾]). A plain number is read in the chosen
 * unit; text with its own prefix ("4.7k", "10m") is read as written. Commits on Enter or blur;
 * picking another unit keeps the number and commits the new value. Remount (a `key` on the
 * value) to show a value changed elsewhere.
 */
export function UnitField(p: {
  /** Null shows an empty field (only with `optional`). */
  value: number | null;
  scales: Scale[];
  /** A value whose unit an empty field starts in (the automatic value it stands for). */
  typical?: number;
  onCommit(v: number | null): void;
  /** Why a value is refused (null if accepted). */
  check?(v: number): string | null;
  /** An empty field commits null ("automatic"). */
  optional?: boolean;
  placeholder?: string;
  disabled?: boolean;
  /** For a field not inside its row's <label>. */
  "aria-label"?: string;
  /** Shown when the text is not a number. */
  hint: string;
}) {
  const [scale, setScale] = useState(() => pickScale(p.value ?? p.typical ?? 0, p.scales));
  const [text, setText] = useState(p.value === null ? "" : scaledText(p.value, scale));
  // The (rounded) text as shown or last committed: leaving it as is must not change the value.
  const shown = useRef(text);
  const empty = text.trim() === "";
  const parsed = empty ? null : readScaled(text, scale);
  const problem = empty
    ? p.optional
      ? null
      : p.hint
    : parsed === null
      ? p.hint
      : (p.check?.(parsed) ?? null);

  const send = (v: number | null) => {
    if (v !== p.value) p.onCommit(v);
  };
  const commit = () => {
    if (problem || text.replace(/\s+/g, "") === shown.current.replace(/\s+/g, "")) return;
    shown.current = text;
    send(parsed);
  };
  const rescale = (next: Scale) => {
    setScale(next);
    // A plain number keeps its digits in the new unit; anything else already says its scale.
    if (!isBare(text)) return;
    const v = readScaled(text, next)!;
    if (!p.check?.(v)) send(v);
  };

  return (
    <span className="block">
      <span
        className={`flex h-8 w-full min-w-0 rounded-md border bg-raised focus-within:border-accent ${
          problem ? "border-danger" : "border-line"
        } ${p.disabled ? "opacity-50" : ""}`}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && commit()}
          inputMode="decimal"
          placeholder={p.placeholder}
          disabled={p.disabled}
          aria-label={p["aria-label"]}
          aria-invalid={!!problem}
          className="w-full min-w-0 flex-1 rounded-l-md bg-transparent px-2 font-mono outline-none placeholder:font-sans placeholder:text-muted"
        />
        <select
          aria-label="Unit"
          value={scale.exp}
          disabled={p.disabled}
          onChange={(e) => rescale(p.scales.find((s) => s.exp === Number(e.target.value))!)}
          className="w-14 shrink-0 rounded-r-md border-l border-line bg-raised pl-1.5 text-xs text-muted outline-none hover:text-fg focus-visible:text-fg"
        >
          {p.scales.map((s) => (
            <option key={s.exp} value={s.exp}>
              {s.label}
            </option>
          ))}
        </select>
      </span>
      {problem && <span className="mt-1 block text-xs text-danger">{problem}</span>}
    </span>
  );
}
