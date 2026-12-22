"use client";

import {
  Activity,
  ArrowRightToLine,
  AudioWaveform,
  Binary,
  BookOpen,
  Bot,
  CircuitBoard,
  Cpu,
  LayoutGrid,
  ListOrdered,
  type LucideIcon,
  Plug,
  Radar,
  Search,
  SearchX,
  Sparkles,
  Sprout,
  Timer,
  TrendingUp,
  Triangle,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CATEGORIES, EXAMPLES, type Category, type Example, type Level } from "@/examples";
import {
  categoryCounts,
  filterExamples,
  partCount,
  prepareSearch,
  type ExampleFilter,
} from "@/examples/search";
import { gridStep } from "@/examples/view";
import { ExampleThumbnail, useNear } from "./ExampleThumbnail";
import { EmptyState, IconButton } from "./ui";

interface Props {
  /** Open the chosen example in place of the current circuit. */
  onPick(example: Example): void;
  onClose(): void;
}

const LEVEL_FILTERS: { value: Level | "all"; label: string; icon: LucideIcon }[] = [
  { value: "all", label: "All", icon: BookOpen },
  { value: "basic", label: "Basic", icon: Sprout },
  { value: "intermediate", label: "Intermediate", icon: TrendingUp },
  { value: "advanced", label: "Advanced", icon: Sparkles },
];
const LEVEL_NAME: Record<Level, string> = {
  basic: "Basic",
  intermediate: "Intermediate",
  advanced: "Advanced",
};
// Whole class names, so Tailwind finds them; colours are theme tokens in globals.css.
const LEVEL_BADGE: Record<Level, string> = {
  basic: "bg-[var(--level-basic-bg)] text-[var(--level-basic)]",
  intermediate: "bg-[var(--level-intermediate-bg)] text-[var(--level-intermediate)]",
  advanced: "bg-[var(--level-advanced-bg)] text-[var(--level-advanced)]",
};
const CATEGORY_ICON: Record<Category, LucideIcon> = {
  Basics: Zap,
  RLC: AudioWaveform,
  Diodes: ArrowRightToLine,
  Transistors: CircuitBoard,
  "Op amps": Triangle,
  Timers: Timer,
  Power: Plug,
  Logic: Binary,
  Sequential: ListOrdered,
  "Mixed signal": Activity,
  Sensors: Radar,
  Robotics: Bot,
  Microcontrollers: Cpu,
};

/**
 * Build the examples' search text a few at a time while the browser is idle,
 * so the first search does not build every schematic at once. Returns a stop function.
 */
function prepareWhenIdle(examples: readonly Example[]): () => void {
  let next = 0;
  let handle = 0;
  const idle = typeof requestIdleCallback === "function";
  const step = (deadline?: IdleDeadline) => {
    const until = performance.now() + 8;
    while (next < examples.length && (deadline ? deadline.timeRemaining() > 1 : performance.now() < until))
      prepareSearch(examples[next++]);
    if (next < examples.length) handle = idle ? requestIdleCallback(step) : window.setTimeout(step, 16);
  };
  handle = idle ? requestIdleCallback(step) : window.setTimeout(step, 16);
  return () => (idle ? cancelIdleCallback(handle) : clearTimeout(handle));
}

const FOCUSABLE = "button:not([disabled]), input, [tabindex]:not([tabindex='-1'])";

/**
 * Browse the examples library as a grid of cards with drawn previews, narrowed by
 * difficulty, category and search. Arrow keys move between cards, Enter opens one.
 */
export function ExamplesDialog({ onPick, onClose }: Props) {
  const [filter, setFilter] = useState<ExampleFilter>({ level: "all", category: "all", query: "" });
  const [active, setActive] = useState(0);
  const found = useMemo(() => filterExamples(EXAMPLES, filter), [filter]);
  const counts = useMemo(() => categoryCounts(EXAMPLES, filter, CATEGORIES), [filter]);
  const grid = useRef<HTMLUListElement>(null);
  const current = Math.min(active, found.length - 1);
  const set = (change: Partial<ExampleFilter>) => {
    setFilter((f) => ({ ...f, ...change }));
    setActive(0);
  };

  // Where focus was when the dialog opened (read during the first render, before autofocus).
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement));
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Focus the search once the opener is done: a closing menu hands focus back to
    // its button in the same event, after `autoFocus` has run.
    const frame = requestAnimationFrame(() => search.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);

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

  const focusCard = (k: number) => {
    setActive(k);
    grid.current?.querySelectorAll<HTMLElement>("[data-example]")[k]?.focus();
  };

  useEffect(() => prepareWhenIdle(EXAMPLES), []);

  const onGridKey = (e: React.KeyboardEvent) => {
    const cols = grid.current ? getComputedStyle(grid.current).gridTemplateColumns.split(" ").length : 1;
    const next = gridStep(e.key, current, found.length, cols);
    if (next === null) return;
    e.preventDefault();
    focusCard(next);
  };

  // Keep Tab inside the modal: wrap from the last control to the first and back.
  const trapTab = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const [first, last] = [all[0], all[all.length - 1]];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  };

  return (
    <div
      // Flex, not grid: the dialog's height needs a definite parent to shrink the list.
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="examples-title"
        className="flex h-full max-h-[56rem] w-full max-w-5xl flex-col gap-3 rounded-xl border border-line bg-panel p-3 shadow-xl sm:p-5"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={trapTab}
      >
        <div className="flex items-center gap-2">
          <BookOpen size={18} aria-hidden className="shrink-0" />
          <h2 id="examples-title" className="flex-1 text-lg font-semibold">
            Examples
          </h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={17} />
          </IconButton>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Difficulty"
            // One row on a phone, scrolling sideways, so the cards keep the height.
            className="-m-0.5 flex gap-2 overflow-x-auto p-0.5 max-sm:w-full sm:flex-wrap"
          >
            {LEVEL_FILTERS.map(({ value, label, icon: Icon }) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter.level === value}
                onClick={() => set({ level: value })}
                className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
                  filter.level === value
                    ? "border-fg/25 bg-fg/10 text-fg"
                    : "border-line bg-raised text-fg hover:bg-fg/5"
                }`}
              >
                <Icon size={15} aria-hidden />
                {label}
              </button>
            ))}
          </div>
          <label className="flex h-9 w-full items-center gap-2 rounded-md border border-line bg-raised px-2.5 focus-within:border-accent sm:ml-auto sm:w-72">
            <Search size={16} aria-hidden className="shrink-0 text-muted" />
            <input
              ref={search}
              autoFocus
              type="search"
              value={filter.query}
              onChange={(e) => set({ query: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && found[0]) {
                  e.preventDefault();
                  onPick(found[0]);
                } else if (e.key === "ArrowDown" && found.length) {
                  e.preventDefault();
                  focusCard(0);
                }
              }}
              placeholder={`Search ${EXAMPLES.length} examples`}
              aria-label="Search examples"
              className="min-w-0 flex-1 bg-transparent text-sm outline-none"
            />
          </label>
        </div>

        <div
          role="group"
          aria-label="Category"
          className="-m-1 flex gap-1.5 overflow-x-auto p-1 sm:flex-wrap"
        >
          {(["all", ...CATEGORIES] as const).map((c) => {
            const Icon = c === "all" ? LayoutGrid : CATEGORY_ICON[c];
            const on = filter.category === c;
            return (
              <button
                key={c}
                type="button"
                aria-pressed={on}
                aria-label={`${c === "all" ? "All" : c}, ${counts[c]}`}
                onClick={() => set({ category: c })}
                className={`flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
                  on
                    ? "border-accent bg-accent text-accent-fg"
                    : `border-line bg-raised text-fg hover:bg-fg/5 ${counts[c] ? "" : "opacity-50"}`
                }`}
              >
                <Icon size={13} aria-hidden />
                {c === "all" ? "All" : c}
                <span className={on ? "opacity-80" : "text-muted"}>{counts[c]}</span>
              </button>
            );
          })}
        </div>

        <p aria-live="polite" className="sr-only">
          {found.length} {found.length === 1 ? "example" : "examples"}
        </p>
        <div data-scroll-root className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pt-1 pb-1">
          {found.length ? (
            <ul
              ref={grid}
              aria-label="Examples"
              onKeyDown={onGridKey}
              className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-3"
            >
              {found.map((example, k) => (
                <li key={example.id}>
                  <ExampleCard
                    example={example}
                    tabbable={k === current}
                    onFocus={() => setActive(k)}
                    onPick={onPick}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<SearchX size={28} />} className="h-full">
              No example matches these filters.
            </EmptyState>
          )}
        </div>
        <p className="text-xs text-muted">
          Opening an example replaces the circuit on the canvas; Undo brings it back.
        </p>
      </div>
    </div>
  );
}

function ExampleCard({
  example: e,
  tabbable,
  onFocus,
  onPick,
}: {
  example: Example;
  /** Only one card is in the Tab order; arrow keys move between them. */
  tabbable: boolean;
  onFocus(): void;
  onPick(example: Example): void;
}) {
  const Icon = CATEGORY_ICON[e.category];
  // Counting parts builds the schematic: only for cards near the visible list.
  const [ref, near] = useNear<HTMLButtonElement>();
  const parts = near ? partCount(e) : null;
  return (
    <button
      ref={ref}
      type="button"
      data-example={e.id}
      tabIndex={tabbable ? 0 : -1}
      aria-label={`${e.title}, ${LEVEL_NAME[e.level]}${parts === null ? "" : `, ${parts} parts`}`}
      title={e.description}
      onFocus={onFocus}
      onClick={() => onPick(e)}
      className="flex h-full w-full flex-col overflow-hidden rounded-lg border border-line bg-raised text-left transition-colors hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
    >
      <ExampleThumbnail example={e} near={near} />
      <span className="flex flex-1 flex-col gap-2 p-2.5">
        <span className="flex items-start gap-1.5 text-sm font-medium">
          <Icon size={14} aria-hidden className="mt-0.5 shrink-0 text-muted" />
          <span className="line-clamp-2">{e.title}</span>
        </span>
        <span className="mt-auto flex flex-wrap items-center gap-1 text-[11px] leading-4">
          <span className={`rounded-full px-2 py-0.5 font-medium ${LEVEL_BADGE[e.level]}`}>
            {LEVEL_NAME[e.level]}
          </span>
          {e.tags.slice(0, 3).map((t) => (
            <span key={t} className="rounded bg-fg/5 px-1.5 py-0.5 text-muted">
              {t}
            </span>
          ))}
          {parts !== null && (
            <span className="ml-auto pl-1 font-mono whitespace-nowrap text-muted">{parts} parts</span>
          )}
        </span>
      </span>
    </button>
  );
}
