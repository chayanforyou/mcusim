"use client";

import { ChevronRight, Microchip, Search } from "lucide-react";
import { useMemo, useState, useSyncExternalStore } from "react";
import { PRESETS } from "@/parts/models";
import {
  isOpen,
  OPEN_STATE_KEY,
  paletteGroups,
  parseOpenState,
  placeableCount,
  placeableIn,
} from "@/parts/palette";
import { CATALOG, PARTS, type CatalogItem, type Placing } from "@/parts/registry";
import { SymbolIcon } from "@/parts/icons";
import { ChipPicker } from "./ChipPicker";
import { LOCKED_TIP } from "./CanvasTools";
import { PART_MIME } from "./EditorCanvas";
import { IconButton } from "./ui";

/**
 * Parts placed with a specific model whose name contains `q` ("irfz44" →
 * IRFZ44N N-channel MOSFET), for type-number searches of two or more characters.
 */
export function matchingTypes(q: string): CatalogItem[] {
  if (q.length < 2) return [];
  const seen = new Set<string>();
  return CATALOG.flatMap((g) => g.items).flatMap((i) => {
    const family = i.kind && PARTS[i.kind].family;
    if (!family || i.model || seen.has(family)) return [];
    seen.add(family);
    return PRESETS[family]
      .filter((p) => p.name.toLowerCase().includes(q))
      .map((p) => ({ name: `${p.name} · ${i.name}`, kind: i.kind, model: p.name, keywords: p.note }));
  });
}

const openListeners = new Set<() => void>();
const subscribeOpen = (cb: () => void) => {
  openListeners.add(cb);
  return () => openListeners.delete(cb);
};
const readOpen = () => {
  try {
    return localStorage.getItem(OPEN_STATE_KEY);
  } catch {
    return null;
  }
};

/** Which categories are open, remembered across visits. */
function useOpenState() {
  const raw = useSyncExternalStore(subscribeOpen, readOpen, () => null);
  const state = useMemo(() => parseOpenState(raw), [raw]);
  const toggle = (category: string) => {
    const next = { ...state, [category]: !isOpen(state, category) };
    try {
      localStorage.setItem(OPEN_STATE_KEY, JSON.stringify(next));
    } catch {
      // Storage unavailable (private mode): the choice lasts until reload only.
    }
    openListeners.forEach((l) => l());
  };
  return { state, toggle };
}

const PART_COUNT = placeableCount();

/**
 * Left panel: searchable, collapsible part categories. Click (or tap) a part
 * and then the canvas to place it, or drag it onto the canvas.
 */
export function PartsPalette({
  placing,
  locked,
  onPick,
}: {
  placing: Placing | null;
  /** The circuit runs: no part can be placed. */
  locked: boolean;
  onPick(p: Placing): void;
}) {
  const [query, setQuery] = useState("");
  const open = useOpenState();
  const [picker, setPicker] = useState(false);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const found = paletteGroups(q);
    const types = matchingTypes(q);
    return types.length ? [{ category: "Matching types", items: types }, ...found] : found;
  }, [query]);

  return (
    <div className="flex h-full flex-col">
      <h2 className="sr-only">Parts</h2>
      <div className="flex items-center gap-1 p-2">
        <label className="flex h-8 flex-1 items-center gap-2 rounded-md border border-line bg-raised px-2 focus-within:border-accent">
          <Search size={15} className="shrink-0 text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${PART_COUNT} parts`}
            aria-label="Search parts"
            className="w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-muted"
          />
        </label>
        <IconButton label="Chip picker" className="size-8" disabled={locked} onClick={() => setPicker(true)}>
          <Microchip size={17} />
        </IconButton>
      </div>
      {picker && (
        <ChipPicker
          onClose={() => setPicker(false)}
          // Picking the part already being placed would cancel it.
          onPlace={(p) => (placing?.kind === p.kind && placing.model === p.model ? null : onPick(p))}
        />
      )}
      <nav aria-label="Part categories" className="flex-1 overflow-y-auto pb-3">
        {groups.map((g) => {
          const shown = query !== "" || isOpen(open.state, g.category);
          return (
            <section key={g.category}>
              <button
                type="button"
                onClick={() => open.toggle(g.category)}
                aria-expanded={shown}
                className="flex h-7 w-full items-center gap-1.5 px-2.5 text-left text-xs font-medium tracking-wide text-muted uppercase hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                <ChevronRight
                  size={14}
                  className={`shrink-0 transition-transform ${shown ? "rotate-90" : ""}`}
                />
                <span className="min-w-0 flex-1 truncate">{g.category}</span>
                <span
                  aria-hidden
                  title={`${placeableIn(g.items)} parts`}
                  className="shrink-0 rounded-full bg-chrome px-1.5 font-mono text-[10px] leading-4 tracking-normal text-muted tabular-nums"
                >
                  {placeableIn(g.items)}
                </span>
              </button>
              {shown && (
                <ul className="pb-1.5">
                  {g.items.map((i) => {
                    const item: Placing | null = i.kind ? { kind: i.kind, model: i.model } : null;
                    const active = !!item && placing?.kind === item.kind && placing.model === item.model;
                    return (
                      <li key={i.name}>
                        {item ? (
                          <button
                            type="button"
                            disabled={locked}
                            draggable={!locked}
                            onDragStart={(e) => {
                              e.dataTransfer.setData(PART_MIME, JSON.stringify(item));
                              e.dataTransfer.effectAllowed = "copy";
                            }}
                            onClick={() => onPick(item)}
                            aria-pressed={active}
                            title={
                              locked ? LOCKED_TIP : "Click, then click the canvas, or drag onto the canvas"
                            }
                            className={`flex h-9 w-full items-center gap-2.5 px-3 text-left text-sm hover:bg-raised disabled:opacity-40 disabled:hover:bg-transparent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                              active ? "bg-raised text-accent" : "text-fg"
                            }`}
                          >
                            <SymbolIcon kind={item.kind} size="size-5" />
                            <span className="min-w-0 flex-1 truncate">{i.name}</span>
                            <span aria-hidden className="shrink-0 font-mono text-[11px] text-muted">
                              {PARTS[item.kind].prefix}
                            </span>
                          </button>
                        ) : (
                          <span
                            title={`Planned for phase ${i.phase}`}
                            className="flex h-9 items-center justify-between gap-2 px-3 pl-[2.625rem] text-sm text-muted"
                          >
                            <span className="truncate">{i.name}</span>
                            <span className="text-[10px] tracking-wide uppercase">soon</span>
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
        {groups.length === 0 && <p className="px-3 text-sm text-muted">No parts match “{query}”.</p>}
      </nav>
    </div>
  );
}
