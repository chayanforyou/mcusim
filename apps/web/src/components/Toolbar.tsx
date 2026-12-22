"use client";

import {
  BookOpen,
  ChevronDown,
  ClipboardPaste,
  Copy,
  FileIcon,
  FileInput,
  FilePlus,
  FolderOpen,
  Gauge,
  ImageDown,
  Info,
  Keyboard,
  Maximize,
  Moon,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Redo2,
  Save,
  Scissors,
  Share2,
  Square,
  StepForward,
  Sun,
  Trash2,
  TriangleAlert,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useRef, useState } from "react";
import type { FlipAxis, Quarters } from "@/editor/orient";
import { MAX_SPEED, SPEEDS, speedLabel } from "@/engine/live";
import { EXPORT_FORMATS, EXPORT_HINTS, type ExportFormat } from "@/lib/export/files";
import { bareName, renamed } from "@/lib/fileName";
import { keyHint, keyTip, type ShortcutId } from "@/lib/shortcuts";
import { formatSI } from "@/lib/units";
import { Logo } from "./Logo";
import { Menu, type MenuEntry } from "./Menu";
import { FlipHorizontalIcon, FlipVerticalIcon, RotateLeftIcon, RotateRightIcon } from "./OrientIcons";
import { IconButton } from "./ui";
import type { EngineStatus } from "./useEngine";
import { useMac } from "./useKeys";
import { useMedia } from "./useMedia";
import type { ZoomStep } from "./EditorCanvas";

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
  /** Advance by one tick, then stay paused (from a running, paused or stopped circuit). */
  onStep(): void;
  /** Null returns to the automatic speed. */
  onSpeed(speed: number | null): void;
  engine: EngineStatus;
  dark: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** Something is selected: it can be copied, cut and deleted. */
  hasSelection: boolean;
  /** Something was copied. */
  canPaste: boolean;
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
  onCopy(): void;
  onCut(): void;
  onPaste(): void;
  onDelete(): void;
  onZoom(step: ZoomStep): void;
  /** A selection or a part being placed can be turned and flipped. */
  canRotate: boolean;
  onRotate(by: Quarters): void;
  onFlip(axis: FlipAxis): void;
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

export function Toolbar(props: Props) {
  const own = useRef<HTMLInputElement>(null);
  const file = props.fileInput ?? own;
  const mac = useMac();
  const narrow = useMedia(NARROW);
  const fileMenu: MenuEntry[] = [
    { label: "New", icon: FilePlus, run: props.onNew },
    { label: "Open", icon: FolderOpen, hint: keyHint("open", mac), run: () => file.current?.click() },
    { label: "Save", icon: Save, hint: keyHint("save", mac), run: props.onSave },
    {
      label: "Export",
      icon: ImageDown,
      disabled: !props.canExport,
      submenu: EXPORT_FORMATS.map((f) => ({
        label: f.toUpperCase(),
        hint: EXPORT_HINTS[f],
        run: () => props.onExport(f),
      })),
    },
    { label: "Import SPICE", icon: FileInput, run: props.onLibrary },
    "separator",
    { label: "Examples", icon: BookOpen, more: true, run: props.onExamples },
    { label: "Keyboard shortcuts", icon: Keyboard, hint: keyHint("help", mac), run: props.onShortcuts },
    // Phones have no room for the toolbar's share and about buttons.
    ...(narrow
      ? ([
          "separator",
          { label: "Share link", icon: Share2, run: props.onShare },
          { label: "About", icon: Info, more: true, run: props.onAbout },
        ] as MenuEntry[])
      : []),
  ];
  return (
    // With room for the editing buttons they sit at the left and the simulation's at the right.
    // Below that, three columns from lg up centre the run controls in the window; narrower, the
    // groups flow in a row with the run controls between.
    <header className="relative z-30 flex h-12 items-center gap-1 border-b max-sm:gap-0.5 border-line bg-chrome px-2 lg:grid lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] roomy:flex">
      <div className="flex min-w-0 items-center gap-1 max-sm:gap-0.5">
        {/* Only where the palette is a drawer; on wide screens it is always shown. */}
        <IconButton
          label="Parts"
          title={props.paletteOpen ? "Hide parts" : "Show parts"}
          aria-expanded={props.paletteOpen}
          className="wide:hidden"
          onClick={props.onTogglePalette}
        >
          <PanelLeft size={18} />
        </IconButton>
        <Logo className="mr-4 hidden shrink-0 min-[1200px]:flex" />
        <Menu
          label="File"
          entries={fileMenu}
          className="shrink-0"
          trigger={(t) => (
            <button
              {...t}
              type="button"
              aria-label="File menu"
              title="File menu"
              className="flex h-8 items-center gap-1 rounded-md bg-raised px-2.5 max-sm:px-1.5 text-muted hover:bg-line hover:text-fg focus-visible:outline-2 focus-visible:outline-accent aria-expanded:bg-accent/12 aria-expanded:text-accent-ink"
            >
              <FileIcon size={17} aria-hidden />
              <ChevronDown size={14} aria-hidden />
            </button>
          )}
        />
        {/* A run's time takes the name's place on phones held upright. */}
        <div className={props.running ? "contents max-sm:hidden" : "contents"}>
          <FileName key={props.fileName} name={props.fileName} onRename={props.onRename} />
        </div>
        <input
          ref={file}
          type="file"
          accept=".mcusim,.json,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) props.onOpen(f);
            e.target.value = "";
          }}
        />
        <IconButton
          label="Undo (Ctrl+Z)"
          {...keyTip("undo", "Undo", mac)}
          className="max-sm:size-8"
          onClick={props.onUndo}
          disabled={!props.canUndo}
        >
          <Undo2 size={17} />
        </IconButton>
        <IconButton
          label="Redo (Ctrl+Shift+Z)"
          {...keyTip("redo", "Redo", mac)}
          className="max-sm:size-8"
          onClick={props.onRedo}
          disabled={!props.canRedo}
        >
          <Redo2 size={17} />
        </IconButton>
        <EditButtons {...props} />
      </div>

      <div className="mx-auto flex items-center gap-1 pl-1 max-sm:gap-0.5 lg:mx-0 lg:pl-0 roomy:ml-auto">
        <RunControls {...props} />
        <SpeedMenu run={props.run} running={props.running} onSpeed={props.onSpeed} />
        <span className="mx-1 hidden h-5 w-px bg-line roomy:block" />
      </div>

      <div className="flex items-center justify-end gap-1 max-sm:gap-0.5">
        <div className="hidden sm:block">
          <IconButton label="Share link" onClick={props.onShare}>
            <Share2 size={17} />
          </IconButton>
        </div>
        <IconButton label={props.dark ? "Light theme" : "Dark theme"} onClick={props.onToggleTheme}>
          {props.dark ? <Sun size={18} /> : <Moon size={18} />}
        </IconButton>
        <div className="hidden sm:block">
          <IconButton label="About" onClick={props.onAbout}>
            <Info size={18} />
          </IconButton>
        </div>
        <IconButton
          label="Properties"
          title={props.propertiesOpen ? "Hide properties" : "Show properties"}
          aria-expanded={props.propertiesOpen}
          className={props.propertiesOpen ? "wide:bg-raised wide:text-fg" : ""}
          onClick={props.onToggleProperties}
        >
          <PanelRight size={18} />
        </IconButton>
      </div>
    </header>
  );
}

/** Clipboard, delete, zoom, turn and flip, where the toolbar has room (`ROOMY`, `SPACIOUS`). */
function EditButtons(props: Props) {
  const mac = useMac();
  const button = (id: ShortcutId, name: string, icon: React.ReactNode, run: () => void, enabled = true) => (
    <IconButton label={name} {...keyTip(id, name, mac)} className="size-8" disabled={!enabled} onClick={run}>
      {icon}
    </IconButton>
  );
  return (
    <div className="hidden items-center gap-0.5 roomy:flex">
      {button("copy", "Copy", <Copy size={16} />, props.onCopy, props.hasSelection)}
      {button("cut", "Cut", <Scissors size={16} />, props.onCut, props.hasSelection)}
      {button("paste", "Paste", <ClipboardPaste size={16} />, props.onPaste, props.canPaste)}
      {button("delete", "Delete", <Trash2 size={16} />, props.onDelete, props.hasSelection)}
      <span className="mx-1 h-5 w-px bg-line" />
      {button("zoomOut", "Zoom out", <ZoomOut size={16} />, () => props.onZoom("out"))}
      {button("zoomIn", "Zoom in", <ZoomIn size={16} />, () => props.onZoom("in"))}
      {button("fit", "Fit to view", <Maximize size={16} />, () => props.onZoom("fit"))}
      <div className="hidden items-center gap-0.5 spacious:flex">
        <span className="mx-1 h-5 w-px bg-line" />
        {button(
          "rotateLeft",
          "Rotate left",
          <RotateLeftIcon size={16} />,
          () => props.onRotate(-1),
          props.canRotate,
        )}
        {button(
          "rotate",
          "Rotate right",
          <RotateRightIcon size={16} />,
          () => props.onRotate(1),
          props.canRotate,
        )}
        {button(
          "flipHorizontal",
          "Flip horizontal",
          <FlipHorizontalIcon size={16} />,
          () => props.onFlip("horizontal"),
          props.canRotate,
        )}
        {button(
          "flipVertical",
          "Flip vertical",
          <FlipVerticalIcon size={16} />,
          () => props.onFlip("vertical"),
          props.canRotate,
        )}
      </div>
    </div>
  );
}

const runButton =
  "size-8 shrink-0 place-items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40";

/**
 * One button that runs, pauses and resumes, then step and stop. Stop looks dimmed when it can do
 * nothing but stays focusable (`aria-disabled`), so focus is not lost when the state flips.
 */
function RunControls(props: Props) {
  const live = props.running && !props.run.paused;
  const mac = useMac();
  const action = live ? "Pause" : props.running ? "Resume" : "Run";
  return (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        aria-label={action}
        title={`${action} (${keyHint("runPause", mac)})`}
        aria-keyshortcuts="Space"
        onClick={props.running ? props.onTogglePause : props.onToggleRun}
        disabled={props.engine.state !== "ready" && !props.running}
        className={`${runButton} grid text-go ${props.running ? "bg-raised" : "hover:bg-raised"}`}
      >
        {live ? <Pause size={18} /> : <Play size={18} />}
      </button>
      <button
        type="button"
        aria-label="Step"
        title={`Step: advance by one tick, then pause (${keyHint("step", mac)})`}
        aria-keyshortcuts="."
        onClick={props.onStep}
        disabled={props.engine.state !== "ready" && !props.running}
        // On phones only while paused: the toolbar is full there.
        className={`${runButton} text-fg hover:bg-raised ${props.running && props.run.paused ? "grid" : "hidden sm:grid"}`}
      >
        <StepForward size={17} />
      </button>
      <button
        type="button"
        aria-label="Stop"
        {...keyTip("stop", "Stop", mac)}
        onClick={() => props.running && props.onToggleRun()}
        aria-disabled={!props.running || undefined}
        className={`${runButton} grid ${props.running ? "text-danger hover:bg-raised" : "cursor-default text-muted opacity-50"}`}
      >
        <Square size={15} />
      </button>
    </div>
  );
}

/** Below this fraction of the requested speed a run counts as slow. */
const SLOW = 0.9;

/**
 * Simulated seconds per real second: automatic (from the circuit's sources), a fixed one, or max.
 * While running, its button shows the simulated time and the speed; a run that cannot keep up
 * shows the speed it reaches, with a warning.
 */
function SpeedMenu({
  run,
  running,
  onSpeed,
}: {
  run: RunState;
  running: boolean;
  onSpeed(s: number | null): void;
}) {
  const { speed, autoSpeed: auto } = run;
  const slow = running && run.ratio < SLOW;
  const time = run.time === null ? "…" : formatSI(run.time, "s", 3);
  const reached = slow ? `${formatSI(speed * run.ratio, "s", 2)}/s` : speedLabel(speed);
  const Icon = slow ? TriangleAlert : Gauge;
  const title = !running
    ? "Simulated time per real second"
    : slow
      ? `Simulated time ${time}. Running at ${reached} instead of ${speedLabel(speed)}: the circuit needs more CPU`
      : `Simulated time ${time}, running at ${reached}`;
  const choice = (s: number): MenuEntry => ({
    label: speedLabel(s),
    checked: !auto && speed === s,
    run: () => onSpeed(s),
  });
  return (
    <Menu
      label="Simulation speed"
      // Phones held upright have room for the running time only.
      className={running ? "" : "hidden sm:block"}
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
          title={title}
          // One width in every state, so starting a run moves nothing beside it.
          className={`flex h-8 items-center justify-center gap-1.5 rounded-full bg-raised/60 px-3 max-sm:px-1.5 font-mono text-xs whitespace-nowrap tabular-nums hover:bg-raised focus-visible:outline-2 focus-visible:outline-accent sm:w-46 ${slow ? "text-danger" : "text-fg"}`}
        >
          <Icon size={15} className={slow ? "" : "text-muted max-sm:hidden"} aria-hidden />
          {running ? (
            <>
              <span data-testid="sim-time" className="w-[7ch] text-right">
                {time}
              </span>
              <span className="hidden h-3.5 w-px bg-line sm:block" />
              <span className="hidden min-w-[8ch] text-left sm:block">{reached}</span>
            </>
          ) : auto ? (
            `Auto · ${speedLabel(speed)}`
          ) : (
            speedLabel(speed)
          )}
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
      title="Rename"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      // As wide as the name (a fixed-width font), within limits.
      style={{ width: `calc(${text.length + 1}ch + 1rem)` }}
      className="max-w-24 min-w-16 shrink truncate rounded-md bg-transparent px-2 py-1 font-mono text-sm text-muted outline-none hover:bg-raised focus:bg-raised focus:text-fg sm:max-w-32 roomy:max-xl:max-w-24"
    />
  );
}
