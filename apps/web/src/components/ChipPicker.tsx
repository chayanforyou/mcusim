"use client";

import { Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { pinPositions } from "@/editor/netlist";
import { CHIP_FAMILIES, previewPart, searchChips, type ChipEntry, type ChipFamily } from "@/parts/chipIndex";
import type { Placing } from "@/parts/registry";
import { bodyCorners, PartView } from "@/parts/symbols";
import { IconButton } from "./ui";

interface Props {
  onPlace(p: Placing): void;
  onClose(): void;
}

const pinLimit = (s: string) => (s.trim() && Number.isFinite(+s) ? +s : undefined);

/**
 * Find an IC or microcontroller by type number or function, look at its
 * symbol and pins, and place it. Rendered into `body`: the palette that opens
 * it is a transformed drawer on small screens, which would trap a fixed overlay.
 */
export function ChipPicker({ onPlace, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [families, setFamilies] = useState<ChipFamily[]>([]);
  const [minPins, setMinPins] = useState("");
  const [maxPins, setMaxPins] = useState("");
  const [active, setActive] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const results = useMemo(
    () => searchChips(query, { families, minPins: pinLimit(minPins), maxPins: pinLimit(maxPins) }),
    [query, families, minPins, maxPins],
  );
  const current: ChipEntry | undefined = results[Math.min(active, results.length - 1)];

  useEffect(() => search.current?.focus(), []);
  // Escape also closes when focus has left the dialog (a click on the detail pane).
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const onEscape = (e: globalThis.KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, []);
  useEffect(() => {
    if (current) document.getElementById(optionId(current))?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const toggleFamily = (f: ChipFamily) => {
    setFamilies((fs) => (fs.includes(f) ? fs.filter((x) => x !== f) : [...fs, f]));
    setActive(0);
  };
  const place = (e: ChipEntry | undefined) => {
    if (!e) return;
    onClose();
    onPlace(e.placing);
  };

  // Keys stay in the dialog: the editor's own shortcuts (arrows nudge, Delete) must not fire.
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") return onClose();
    const inList = e.target === search.current || list.current?.contains(e.target as Node);
    if (!inList) return;
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key];
    if (step) {
      e.preventDefault();
      setActive((a) => Math.max(0, Math.min(results.length - 1, Math.min(a, results.length - 1) + step)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      place(current);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/40 p-2 sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="chip-picker-title"
        className="flex h-full max-h-[44rem] w-full max-w-4xl flex-col gap-3 rounded-lg border border-line bg-panel p-3 shadow-xl sm:p-4"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <div className="flex items-center gap-2">
          <h2 id="chip-picker-title" className="flex-1 font-semibold">
            Chip picker
          </h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={17} />
          </IconButton>
        </div>
        <label className="flex items-center gap-2 rounded-md border border-line bg-raised px-2 focus-within:border-accent">
          <Search size={14} className="text-muted" />
          <input
            ref={search}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            placeholder="Type number or function: 74HC595, atmega328, shift register"
            aria-label="Search chips"
            role="combobox"
            aria-expanded="true"
            aria-controls="chip-results"
            aria-activedescendant={current ? optionId(current) : undefined}
            className="h-9 w-full bg-transparent text-sm outline-none placeholder:text-muted"
          />
        </label>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Families">
          {CHIP_FAMILIES.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={families.includes(f)}
              onClick={() => toggleFamily(f)}
              className={`rounded-full border px-2.5 py-0.5 text-xs ${
                families.includes(f)
                  ? "border-accent bg-accent text-accent-fg"
                  : "border-line text-muted hover:bg-raised hover:text-fg"
              }`}
            >
              {f}
            </button>
          ))}
          <span className="ml-auto flex items-center gap-1 text-xs text-muted">
            Pins
            <PinInput label="Fewest pins" value={minPins} onChange={setMinPins} />–
            <PinInput label="Most pins" value={maxPins} onChange={setMaxPins} />
          </span>
        </div>
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,2fr)_minmax(0,3fr)] gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:grid-rows-1">
          <ul
            ref={list}
            id="chip-results"
            role="listbox"
            aria-label={`${results.length} chips`}
            className="min-h-0 overflow-y-auto rounded-md border border-line"
          >
            {results.map((e) => (
              <li
                key={e.id}
                id={optionId(e)}
                role="option"
                aria-selected={e === current}
                // Keep focus in the search box, so the arrow keys keep working.
                onMouseDown={(ev) => ev.preventDefault()}
                onClick={() => setActive(results.indexOf(e))}
                onDoubleClick={() => place(e)}
                className={`cursor-pointer px-3 py-1.5 text-sm ${e === current ? "bg-raised" : "hover:bg-raised/60"}`}
              >
                <div className="flex items-baseline gap-2">
                  <span className={`font-medium ${e === current ? "text-accent" : ""}`}>{e.name}</span>
                  <span className="ml-auto shrink-0 text-[10px] text-muted">{e.family}</span>
                </div>
                <div className="truncate text-xs text-muted">{e.description}</div>
              </li>
            ))}
            {results.length === 0 && <li className="p-3 text-sm text-muted">No chips match.</li>}
          </ul>
          {current ? <Detail entry={current} onPlace={() => place(current)} /> : <div />}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const optionId = (e: ChipEntry) => `chip-${e.id.replace(/[^\w-]/g, "_")}`;

function PinInput({ label, value, onChange }: { label: string; value: string; onChange(v: string): void }) {
  return (
    <input
      type="number"
      min={1}
      inputMode="numeric"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-6 w-12 rounded border border-line bg-raised px-1 text-fg outline-none focus:border-accent"
    />
  );
}

/** The highlighted chip: symbol, facts and pin table. */
function Detail({ entry, onPlace }: { entry: ChipEntry; onPlace(): void }) {
  const part = useMemo(() => previewPart(entry), [entry]);
  const pkg = entry.pinSource === "package";
  const points = [...pinPositions(part), ...bodyCorners(part), [-40, -40], [40, 40]];
  const xs = points.map((q) => q[0]);
  const ys = points.map((q) => q[1]);
  const [x0, y0] = [Math.min(...xs) - 50, Math.min(...ys) - 40];
  const [w, h] = [Math.max(...xs) + 50 - x0, Math.max(...ys) + 40 - y0];
  return (
    <section
      aria-label={`${entry.name} details`}
      className="flex min-h-0 flex-col gap-2 overflow-y-auto rounded-md border border-line p-3"
      data-testid="chip-detail"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">{entry.name}</h3>
          <p className="text-sm text-muted">
            {entry.family} · {entry.description}
          </p>
        </div>
        <button
          type="button"
          onClick={onPlace}
          className="h-9 shrink-0 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg hover:brightness-110"
        >
          Place
        </button>
      </div>
      <svg
        viewBox={`${x0} ${y0} ${w} ${h}`}
        className="h-40 w-full shrink-0 text-fg sm:h-56"
        role="img"
        aria-label={`${entry.name} symbol`}
      >
        <PartView part={part} bare />
      </svg>
      {entry.facts.length + entry.peripherals.length > 0 && (
        <ul className="text-sm">
          {entry.facts.map((f) => (
            <li key={f}>{f}</li>
          ))}
          {entry.peripherals.length > 0 && <li>Pin functions: {entry.peripherals.join(", ")}</li>}
        </ul>
      )}
      <table className="w-full text-left text-xs">
        <caption className="pb-1 text-left text-muted">
          {pkg
            ? `Package pins, pin 1 first${entry.pinDoc ? ` (${entry.pinDoc})` : ""}`
            : "Pins of the symbol in its order (package pin numbers differ by package)"}
        </caption>
        <thead className="text-muted">
          <tr>
            {pkg && <th className="w-10 font-medium">#</th>}
            <th className="font-medium">Name</th>
            <th className="font-medium">Other functions</th>
          </tr>
        </thead>
        <tbody className="font-mono">
          {entry.pins.map((p) => (
            <tr key={p.number} className="border-t border-line">
              {pkg && <td>{p.number}</td>}
              <td>{p.name}</td>
              <td className="text-muted">{p.functions.join(", ")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
