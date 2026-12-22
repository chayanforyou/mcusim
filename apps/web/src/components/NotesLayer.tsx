import type { Pt } from "@/editor/geometry";
import type { Note } from "@/editor/model";
import { handles, noteBounds, noteColor } from "@/editor/notes";
import { MARKED } from "@/parts/symbols";

/** Marks selection-only decoration that an SVG export leaves out. */
const SKIP = { "data-export": "skip" } as const;

/**
 * The notes as plain SVG shapes. They ignore the pointer: the canvas hit-tests
 * them itself, after parts and wires, so a note never blocks what lies on top.
 */
export function NotesLayer({
  notes,
  marked = [],
}: {
  notes: readonly Note[];
  /** Selected or hovered notes: drawn in `--selected` (the `marked` class). */
  marked?: readonly string[];
}) {
  return (
    <g className="pointer-events-none" data-notes="">
      {notes.map((note) => (
        <NoteShape key={note.id} note={note} marked={marked.includes(note.id)} />
      ))}
    </g>
  );
}

function NoteShape({ note: n, marked }: { note: Note; marked: boolean }) {
  // `--note-ink` is set only by the `marked` class; otherwise the note's own colour shows.
  const color = `var(--note-ink, ${noteColor(n)})`;
  const className = marked ? MARKED : undefined;
  if (n.kind === "text") {
    return (
      <text
        data-note={n.id}
        className={className}
        x={n.at[0]}
        y={n.at[1]}
        fill={color}
        fontSize={n.size}
        // Large text reads as a title, small text as a caption.
        fontWeight={n.size >= 18 ? 700 : 400}
        fontFamily="ui-sans-serif, system-ui, sans-serif"
      >
        {n.text.split("\n").map((line, i) => (
          // Lines are positional; an empty line still takes its height.
          <tspan key={i} x={n.at[0]} dy={i === 0 ? "1em" : "1.25em"}>
            {line || " "}
          </tspan>
        ))}
      </text>
    );
  }
  if (n.kind === "line") {
    return (
      <line
        data-note={n.id}
        className={className}
        x1={n.a[0]}
        y1={n.a[1]}
        x2={n.b[0]}
        y2={n.b[1]}
        stroke={color}
        strokeWidth={1.5}
        strokeLinecap="round"
      />
    );
  }
  const [[x0, y0], [x1, y1]] = noteBounds(n);
  const paint = {
    stroke: color,
    strokeWidth: 1.5,
    fill: n.fill ? color : "none",
    fillOpacity: n.fill ? 0.12 : undefined,
  };
  return n.kind === "box" ? (
    <rect
      data-note={n.id}
      className={className}
      x={x0}
      y={y0}
      width={x1 - x0}
      height={y1 - y0}
      rx={2}
      {...paint}
    />
  ) : (
    <ellipse
      data-note={n.id}
      className={className}
      cx={(x0 + x1) / 2}
      cy={(y0 + y1) / 2}
      rx={(x1 - x0) / 2}
      ry={(y1 - y0) / 2}
      {...paint}
    />
  );
}

/** Selection outline for the selected notes and resize handles on a lone one (drawn over parts). */
export function NoteSelection({ notes, k }: { notes: readonly Note[]; k: number }) {
  const pad = 3 / k;
  const r = 4 / k;
  return (
    <g className="pointer-events-none" {...SKIP}>
      {notes.map((note) => {
        const [[x0, y0], [x1, y1]] = noteBounds(note);
        return (
          <rect
            key={note.id}
            {...SKIP}
            x={x0 - pad}
            y={y0 - pad}
            width={x1 - x0 + 2 * pad}
            height={y1 - y0 + 2 * pad}
            fill="none"
            stroke="var(--selected)"
            strokeWidth={1 / k}
            strokeDasharray={`${4 / k} ${3 / k}`}
          />
        );
      })}
      {notes.length === 1 &&
        handles(notes[0]).map(([x, y]: Pt, i) => (
          <rect
            key={i}
            {...SKIP}
            data-handle={i}
            x={x - r}
            y={y - r}
            width={2 * r}
            height={2 * r}
            fill="var(--panel)"
            stroke="var(--selected)"
            strokeWidth={1.5 / k}
          />
        ))}
    </g>
  );
}
