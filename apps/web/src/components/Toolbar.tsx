"use client";

import {
  BookOpen,
  FileInput,
  FilePlus,
  FileText,
  FolderOpen,
  Gauge,
  ImageDown,
  Info,
  Keyboard,
  Moon,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Redo2,
  Save,
  Share2,
  Square,
  StepForward,
  Sun,
  Undo2,
} from "lucide-react";
import { useRef, useState, useSyncExternalStore } from "react";
import { MAX_SPEED, SPEEDS, speedLabel } from "@/engine/live";
import { EXPORT_FORMATS, EXPORT_HINTS, type ExportFormat } from "@/lib/export/files";
import { bareName, renamed } from "@/lib/fileName";
import { keyHint, keyTip } from "@/lib/shortcuts";
import { formatSI } from "@/lib/units";
import { Logo } from "./Logo";
import { Menu, type MenuEntry } from "./Menu";
import { IconButton } from "./ui";
import type { EngineStatus } from "./useEngine";
import { useMac } from "./useKeys";

/** State of the live run shown in the toolbar. */
export interface RunState {
  paused: boolean;
  /** Simulated time, or null before the first point. */
  time: number | null;
  /** Achieved fraction of the requested speed. */
  ratio: number;
  speed: number;
  autoSpeed: boolean;
}

interface Props {
  fileName: string;
  running: boolean;
  run: RunState;
  onTogglePause(): void;
  /** Advance a paused run by one tick. */
  onStep(): void;
  /** Null returns to the automatic speed. */
  onSpeed(speed: number | null): void;
  engine: EngineStatus;
  dark: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onRename(name: string): void;
  onNew(): void;
  onOpen(file: File): void;
  /** The hidden file input behind Open, so the Ctrl/⌘+O shortcut can click it too. */
  fileInput?: React.RefObject<HTMLInputElement | null>;
  /** Open the keyboard shortcuts list. */
  onShortcuts(): void;
  /** Open the examples library. */
  onExamples(): void;
  onSave(): void;
  /** Open the SPICE library dialog. */
  onLibrary(): void;
  /** Open the share-link dialog. */
  onShare(): void;
  /** Open the About dialog. */
  onAbout(): void;
  /** False when the schematic is empty. */
  canExport: boolean;
  onExport(format: ExportFormat): void;
  onUndo(): void;
  onRedo(): void;
  onToggleRun(): void;
  onToggleTheme(): void;
  onTogglePalette(): void;
  onToggleProperties(): void;
  /** Whether the parts / properties panel is showing (beside the canvas, or as a drawer). */
  paletteOpen?: boolean;
  propertiesOpen?: boolean;
}

/** Below Tailwind's `sm`: phones held upright. */
const NARROW = "(max-width: 639px)";
const isNarrow = () => matchMedia(NARROW).matches;
const subscribeNarrow = (cb: () => void) => {
  const m = matchMedia(NARROW);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};

export function Toolbar(p: Props) {
  const own = useRef<HTMLInputElement>(null);
  const file = p.fileInput ?? own;
  const mac = useMac();
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow, () => false);
  const fileMenu: MenuEntry[] = [
    { label: "New", icon: FilePlus, run: p.onNew },
    { label: "Open", icon: FolderOpen, hint: keyHint("open", mac), run: () => file.current?.click() },
    { label: "Save", icon: Save, hint: keyHint("save", mac), run: p.onSave },
    {
      label: "Export",
      icon: ImageDown,
      disabled: !p.canExport,
      submenu: EXPORT_FORMATS.map((f) => ({
        label: f.toUpperCase(),
        hint: EXPORT_HINTS[f],
        run: () => p.onExport(f),
      })),
    },
    { label: "Import SPICE", icon: FileInput, run: p.onLibrary },
    "separator",
    { label: "Examples", icon: BookOpen, more: true, run: p.onExamples },
    { label: "Keyboard shortcuts", icon: Keyboard, hint: keyHint("help", mac), run: p.onShortcuts },
    // Phones have no room for the toolbar's share and about buttons.
    ...(narrow
      ? ([
          "separator",
          { label: "Share link", icon: Share2, run: p.onShare },
          { label: "About", icon: Info, more: true, run: p.onAbout },
        ] as MenuEntry[])
      : []),
  ];
  return (
    // Three columns from lg up, so the run controls sit in the window's true centre whatever
    // the side groups hold; narrower, the groups flow in a row with the run controls between.
    <header className="relative z-30 flex h-12 items-center gap-1 border-b border-line bg-chrome px-2 lg:grid lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
      <div className="flex min-w-0 items-center gap-1">
        {/* Only where the palette is a drawer; on wide screens it is always shown. */}
        <IconButton
          label="Parts"
          title={p.paletteOpen ? "Hide parts" : "Show parts"}
          aria-expanded={p.paletteOpen}
          className="wide:hidden"
          onClick={p.onTogglePalette}
        >
          <PanelLeft size={18} />
        </IconButton>
        <Logo className="mr-2 hidden shrink-0 lg:flex" />
        {/* The icon opens the file menu; the name beside it is edited in place. */}
        <div className="flex min-w-0 items-center rounded-full hover:bg-raised">
          <Menu
            label="File"
            entries={fileMenu}
            trigger={(t) => (
              <button
                {...t}
                type="button"
                aria-label="File menu"
                title="File menu"
                className="grid size-8 shrink-0 place-items-center rounded-full text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
              >
                <FileText size={16} />
              </button>
            )}
          />
          <FileName key={p.fileName} name={p.fileName} onRename={p.onRename} />
        </div>
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) p.onOpen(f);
            e.target.value = "";
          }}
        />
        <IconButton
          label="Undo (Ctrl+Z)"
          {...keyTip("undo", "Undo", mac)}
          onClick={p.onUndo}
          disabled={!p.canUndo}
        >
          <Undo2 size={17} />
        </IconButton>
        <IconButton
          label="Redo (Ctrl+Shift+Z)"
          {...keyTip("redo", "Redo", mac)}
          onClick={p.onRedo}
          disabled={!p.canRedo}
        >
          <Redo2 size={17} />
        </IconButton>
      </div>

      <div className="mx-auto flex items-center gap-1 pl-1 lg:mx-0 lg:pl-0">
        <RunControls {...p} />
        {p.running && (
          <span
            data-testid="sim-time"
            title={
              p.run.ratio < 0.9
                ? "Running slower than requested: the circuit needs more CPU"
                : "Simulated time"
            }
            className={`w-20 font-mono text-xs whitespace-nowrap tabular-nums ${p.run.ratio < 0.9 ? "text-danger" : "text-muted"}`}
          >
            {p.run.time === null ? "…" : `t = ${formatSI(p.run.time, "s", 3)}`}
          </span>
        )}
        <SpeedMenu speed={p.run.speed} auto={p.run.autoSpeed} onSpeed={p.onSpeed} />
      </div>

      <div className="flex items-center justify-end gap-1">
        <div className="hidden sm:block">
          <IconButton label="Share link" onClick={p.onShare}>
            <Share2 size={17} />
          </IconButton>
        </div>
        <IconButton label={p.dark ? "Light theme" : "Dark theme"} onClick={p.onToggleTheme}>
          {p.dark ? <Sun size={18} /> : <Moon size={18} />}
        </IconButton>
        <div className="hidden sm:block">
          <IconButton label="About" onClick={p.onAbout}>
            <Info size={18} />
          </IconButton>
        </div>
        <IconButton
          label="Properties"
          title={p.propertiesOpen ? "Hide properties" : "Show properties"}
          aria-expanded={p.propertiesOpen}
          className={p.propertiesOpen ? "wide:bg-raised wide:text-fg" : ""}
          onClick={p.onToggleProperties}
        >
          <PanelRight size={18} />
        </IconButton>
      </div>
    </header>
  );
}

const runButton =
  "size-8 shrink-0 place-items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40";

/**
 * Run, pause / resume, step and stop. A button that does nothing in the current state looks
 * dimmed but stays focusable (`aria-disabled`), so focus is not lost when the state flips.
 */
function RunControls(p: Props) {
  const canRun = p.engine.state === "ready";
  const canStep = p.running && p.run.paused;
  const mac = useMac();
  const space = keyHint("runPause", mac);
  return (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        aria-label="Run"
        title={p.running ? "Running" : `Run (${space})`}
        aria-keyshortcuts="Space"
        onClick={() => !p.running && p.onToggleRun()}
        disabled={!canRun && !p.running}
        aria-disabled={p.running || undefined}
        className={`${runButton} grid text-go ${p.running ? "cursor-default bg-raised" : "hover:bg-raised"}`}
      >
        <Play
          size={18}
          fill={p.running ? "currentColor" : "none"}
          className={p.running && !p.run.paused ? "animate-pulse" : ""}
        />
      </button>
      {p.running && (
        <IconButton
          label={p.run.paused ? "Resume" : "Pause"}
          title={`${p.run.paused ? "Resume" : "Pause"} (${space})`}
          aria-keyshortcuts="Space"
          active={p.run.paused}
          className="size-8"
          onClick={p.onTogglePause}
        >
          {p.run.paused ? <Play size={16} /> : <Pause size={16} />}
        </IconButton>
      )}
      <button
        type="button"
        aria-label="Step"
        title={`Step: advance a paused run by one tick (${keyHint("step", mac)})`}
        aria-keyshortcuts="."
        onClick={() => canStep && p.onStep()}
        aria-disabled={!canStep || undefined}
        // Hidden on phones until it can act: the toolbar is full there.
        className={`${runButton} ${canStep ? "grid text-fg hover:bg-raised" : "hidden cursor-default text-muted opacity-50 sm:grid"}`}
      >
        <StepForward size={17} />
      </button>
      <button
        type="button"
        aria-label="Stop"
        {...keyTip("stop", "Stop", mac)}
        onClick={() => p.running && p.onToggleRun()}
        aria-disabled={!p.running || undefined}
        className={`${runButton} grid ${p.running ? "text-danger hover:bg-raised" : "cursor-default text-muted opacity-50"}`}
      >
        <Square size={15} fill={p.running ? "currentColor" : "none"} />
      </button>
    </div>
  );
}

/** Simulated seconds per real second: automatic (from the circuit's sources), a fixed one, or max. */
function SpeedMenu({
  speed,
  auto,
  onSpeed,
}: {
  speed: number;
  auto: boolean;
  onSpeed(s: number | null): void;
}) {
  const choice = (s: number): MenuEntry => ({
    label: speedLabel(s),
    checked: !auto && speed === s,
    run: () => onSpeed(s),
  });
  return (
    <Menu
      label="Simulation speed"
      className="hidden sm:block"
      menuClassName="left-1/2 -translate-x-1/2 max-h-[min(26rem,70vh)] overflow-y-auto"
      entries={[
        {
          label: "Auto",
          hint: auto ? speedLabel(speed) : undefined,
          checked: auto,
          run: () => onSpeed(null),
        },
        "separator",
        ...SPEEDS.map(choice),
        "separator",
        choice(MAX_SPEED),
      ]}
      trigger={(t) => (
        <button
          {...t}
          type="button"
          aria-label="Simulation speed"
          title="Simulated time per real second"
          className="flex h-8 items-center gap-1.5 rounded-full bg-raised/60 px-3 font-mono whitespace-nowrap text-xs text-fg hover:bg-raised focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Gauge size={15} className="text-muted" aria-hidden />
          {auto ? `Auto · ${speedLabel(speed)}` : speedLabel(speed)}
        </button>
      )}
    />
  );
}

/** Editable file name, shown without its extension; commits on Enter or blur. */
function FileName({ name, onRename }: { name: string; onRename(n: string): void }) {
  const [text, setText] = useState(bareName(name));
  const commit = () => {
    const next = text.trim() ? renamed(text, name) : name;
    if (next !== name) onRename(next);
    else setText(bareName(name));
  };
  return (
    <input
      aria-label="File name"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      className="w-24 min-w-16 shrink truncate rounded-full bg-transparent px-2 py-1 font-mono text-sm text-muted outline-none hover:bg-raised focus:bg-raised focus:text-fg sm:w-40"
    />
  );
}
