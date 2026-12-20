"use client";

import { Activity, BookOpen, MousePointer2, MousePointerClick, Spline, Tag } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GRID, type Pt } from "@/editor/geometry";
import { emptySchematic, isEmpty, NOTHING, type Selection } from "@/editor/model";
import { partCurrents } from "@/editor/flow";
import { connectivity, GROUND_NET } from "@/editor/netlist";
import { probeKeys, probeMarkers } from "@/editor/probes";
import { copy, paste, type Clip } from "@/editor/ops";
import { samePick, turned, withLastTurn } from "@/editor/placing";
import { downloadSchematic, parseSchematic } from "@/editor/storage";
import { exportSchematic } from "@/lib/export/dom";
import { decodeShare, replacingWork, shareFromHash } from "@/lib/share";
import type { ImportedLibrary } from "@/engine/protocol";
import { PARTS, POSITION, sliderAt, sliderValue, type Placing } from "@/parts/registry";
import { clampMessage } from "@/engine/clamp";
import { autoWindow } from "@/engine/live";
import { keyTip, matchShortcut, normKey, shortcut, type ShortcutId } from "@/lib/shortcuts";
import { BottomDock, type DockTab, type Warning } from "./BottomDock";
import { openingTab } from "./dockTab";
import { logicDecoder, scopeTrigger, withChannelSettings } from "./dockSettings";
import { LogicDecoderBar, ScopeSettingsBar } from "./DockSettingsBars";
import { LOGIC_FULL, SCOPE_FULL, toggleChannel, toggleTrace } from "./probeChannels";
import { RotateHint } from "./RotateHint";
import { EditorCanvas, type ProbeKey, type Tool } from "./EditorCanvas";
import { NoteTools } from "./NoteTools";
import { openWindow, PopOut, type PoppedWindow } from "./scope/PopOut";
import { LogicAnalyzer, MAX_CHANNELS } from "./logic/LogicAnalyzer";
import { logicSupply } from "./logic/analyzer";
import { SerialMonitor } from "./SerialMonitor";
import { browserOwns, TEXT_OUTPUT_ATTR } from "./shortcuts";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { AboutDialog } from "./AboutDialog";
import { shortcutsBlocked, useMac } from "./useKeys";
import { CHANNELS, MAX_TRACES, Scope, type Trace } from "./scope/Scope";
import { ExamplesDialog } from "./ExamplesDialog";
import { PartsPalette } from "./PartsPalette";
import { PropertiesPanel } from "./PropertiesPanel";
import { ShareDialog } from "./ShareDialog";
import { SpiceLibraryDialog } from "./SpiceLibraryDialog";
import { Toolbar } from "./Toolbar";
import { ToolStrip } from "./ToolStrip";
import { usePanes } from "./usePanes";
import { EmptyState, IconButton } from "./ui";
import { useDocument } from "./useDocument";
import { useEngine } from "./useEngine";
import { useLiveRun } from "./useLiveRun";
import { useInstruments } from "./instruments/useInstruments";
import { ammeterIds, useMeters } from "./useMeters";
import { useTheme } from "./useTheme";

type Drawer = "palette" | "properties" | null;

/** Where the page's text selection and focus are, and the text output panel holding them. */
function textContext(target: EventTarget | null) {
  const sel = window.getSelection();
  const node = sel?.anchorNode ?? null;
  const at = node instanceof Element ? node : (node?.parentElement ?? null);
  const output = `[${TEXT_OUTPUT_ATTR}]`;
  const panel = (target instanceof Element ? target.closest(output) : null) ?? at?.closest(output) ?? null;
  return {
    selected: !!sel && !sel.isCollapsed && sel.toString() !== "",
    inCanvas: !!at?.closest('[role="application"]'),
    inOutput: !!panel,
    panel,
  };
}

/** The simulator shell: toolbar, palette, editor canvas, properties and dock. */
export function Workbench() {
  const engine = useEngine();
  const theme = useTheme();
  const { doc, loaded, opened, edit, undo, redo, replace, canUndo, canRedo, setLayout, storageErrors } =
    useDocument();
  const [selection, setSelection] = useState<Selection>(NOTHING);
  const [tool, setTool] = useState<Tool>("select");
  const [placing, setPlacing] = useState<Placing | null>(null);
  /** Parameters changed by operating parts on the canvas, not (yet) saved: a held button, a dragged wiper. */
  const [held, setHeld] = useState<Record<string, Record<string, number>>>({});
  const [running, setRunning] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<Drawer>(null);
  const panes = usePanes();

  const [library, setLibrary] = useState<{ text: string; lib: ImportedLibrary } | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [examplesOpen, setExamplesOpen] = useState(false);
  const spice = doc.spice ?? "";
  const ready = engine.status.state === "ready";
  const importSpice = engine.importSpice;
  // Parse the document's SPICE library in the engine whenever it changes.
  useEffect(() => {
    if (!spice || !ready) return;
    let stale = false;
    importSpice(spice).then(
      (lib) => !stale && setLibrary({ text: spice, lib }),
      (e: Error) =>
        !stale &&
        setLibrary({
          text: spice,
          lib: { models: [], subcircuits: [], elements: [], warnings: [e.message] },
        }),
    );
    return () => {
      stale = true;
    };
  }, [spice, ready, importSpice]);
  const lib = spice && library?.text === spice ? library.lib : null;

  // The document as operated: held buttons and wipers being dragged.
  const shown = useMemo(
    () =>
      Object.keys(held).length === 0
        ? doc
        : {
            ...doc,
            parts: doc.parts.map((p) => (held[p.id] ? { ...p, params: { ...p.params, ...held[p.id] } } : p)),
          },
    [doc, held],
  );
  const conn = useMemo(() => connectivity(shown, lib), [shown, lib]);

  /** Operate an interactive part (canvas, while running). */
  const actuate = useCallback(
    (id: string, action: "down" | "up" | { drag: number }) => {
      const part = doc.parts.find((p) => p.id === id);
      const how = part && PARTS[part.kind].interactive;
      if (!part || !how) return;
      const hold = (params: Record<string, number> | null) =>
        setHeld((h) => {
          const next = { ...h };
          if (params) next[id] = params;
          else delete next[id];
          return next;
        });
      if (how === "button") hold(action === "down" ? { pressed: 1 } : null);
      else if (how === "toggle" && action === "down") {
        const key = part.kind === "spdt" ? "on" : "closed";
        edit({ type: "setParam", id, key, value: part.params[key] >= 0.5 ? 0 : 1 });
      } else if (how === "slider") {
        const s = PARTS[part.kind].slider ?? POSITION;
        const now = held[id]?.[s.key] ?? part.params[s.key];
        if (typeof action === "object") hold({ [s.key]: sliderValue(s, sliderAt(s, now) + action.drag) });
        else if (action === "up") {
          if (now !== part.params[s.key]) edit({ type: "setParam", id, key: s.key, value: now });
          hold(null);
        }
      }
    },
    [doc, edit, held],
  );
  const [traces, setTraces] = useState<Trace[]>([]);
  const [dockTab, setDockTab] = useState<DockTab>("warnings");
  const [scopeWindow, setScopeWindow] = useState<PoppedWindow | null>(null);
  const [popupBlocked, setPopupBlocked] = useState(false);
  const probes = useMemo(
    () => [
      ...new Set([
        ...traces.filter((t) => t.key.startsWith("i:")).map((t) => t.key.slice(2)),
        ...ammeterIds(doc.parts),
      ]),
    ],
    [traces, doc.parts],
  );
  const live = useLiveRun(engine.live, conn.netlist, running, probes, doc.sim, opened);
  /** Default window of the scope and logic analyzer: the user's, else from the circuit. */
  const span = doc.sim?.window ?? autoWindow(conn.netlist);
  const readings = useMeters(doc.parts, conn.nets, live.buffer, running);
  const setParam = useCallback(
    (id: string, key: string, value: number) => edit({ type: "setParam", id, key, value }),
    [edit],
  );
  const setText = useCallback((id: string, text: string) => edit({ type: "setText", id, text }), [edit]);
  const instruments = useInstruments(
    doc,
    {
      running,
      setParam,
      setInput: live.setInput,
      setText,
      nets: conn.nets,
      buffer: live.buffer,
    },
    setLayout,
  );

  const [channels, setChannels] = useState<string[]>([]);
  /** Why the latest probe was refused (every channel in use), shown with the warnings. */
  const [probeFull, setProbeFull] = useState<string | null>(null);
  const toggleLogic = useCallback(
    (net: string) => {
      const next = toggleChannel(channels, net);
      setChannels(next.channels);
      setProbeFull(next.full ? LOGIC_FULL : null);
    },
    [channels],
  );
  /**
   * Probe tool: add the signal to the scope on its first free channel, or remove it if already
   * there. While the logic analyzer is showing, a net goes to it instead.
   */
  const probe = useCallback(
    (key: ProbeKey) => {
      if (dockTab === "logic") {
        if (key.startsWith("v:")) toggleLogic(key.slice(2));
        return;
      }
      const next = toggleTrace(traces, key);
      setTraces(next.traces);
      setProbeFull(next.full ? SCOPE_FULL : null);
      setDockTab("scope");
    },
    [dockTab, toggleLogic, traces],
  );
  // A different document opened: the scope and logic analyzer show the signals it names (none
  // otherwise), and the dock shows where they are (`openingTab`).
  const shownFor = useRef<number | null>(null);
  useEffect(() => {
    if (!loaded || shownFor.current === opened) return;
    shownFor.current = opened;
    const keys = probeKeys(doc, conn.nets, doc.probes).slice(0, MAX_TRACES);
    const logicNets = probeKeys(doc, conn.nets, doc.logic).flatMap((k) =>
      k.startsWith("v:") ? [k.slice(2)] : [],
    );
    setTraces(keys.map((key, slot) => ({ key, slot })));
    setChannels(logicNets.slice(0, MAX_CHANNELS));
    setProbeFull(null);
    setDockTab(
      (tab) =>
        openingTab(keys.length > 0, logicNets.length > 0) ?? (tab.startsWith("inst:") ? "warnings" : tab),
    );
  }, [loaded, opened, doc, conn.nets]);
  const closeScopeWindow = useCallback(() => setScopeWindow(null), []);
  const markers = useMemo(
    () => probeMarkers(shown, conn, traces, channels, CHANNELS),
    [shown, conn, traces, channels],
  );
  const nets = useMemo(
    () => [...new Set(Object.values(conn.nets).flat())].filter((n) => n !== GROUND_NET).sort(),
    [conn.nets],
  );
  const shownChannels = useMemo(() => channels.filter((c) => nets.includes(c)), [channels, nets]);
  const { logicSettings, scopeSettings } = doc;
  const decode = useMemo(
    () => logicDecoder(logicSettings, shownChannels.length),
    [logicSettings, shownChannels.length],
  );
  const logic = (
    <LogicAnalyzer
      buffer={live.buffer}
      channels={shownChannels}
      nets={nets}
      span={span}
      supply={logicSupply(doc.parts)}
      thresholds={logicSettings?.thresholds}
      onThresholds={(thresholds) =>
        edit({ type: "setLogicSettings", settings: { ...logicSettings, thresholds } })
      }
      decode={decode}
      settings={
        <LogicDecoderBar
          settings={logicSettings}
          channels={shownChannels}
          onChange={(settings) => edit({ type: "setLogicSettings", settings })}
        />
      }
      onAdd={toggleLogic}
      onRemove={toggleLogic}
      onClear={() => setChannels([])}
    />
  );
  const mcus = useMemo(
    () =>
      conn.netlist.elements.flatMap((e) =>
        // Chips whose engine model has a serial console (USART).
        e.kind === "logic" && /^(atmega328p|pic1[26]f|stm32|esp8266|esp32)/i.test(e.chip) ? [e.id] : [],
      ),
    [conn.netlist],
  );
  const serial = (
    <SerialMonitor
      devices={mcus}
      log={live.serial}
      running={running}
      onSend={live.sendSerial}
      onClear={live.clearSerial}
    />
  );
  const shownTraces = useMemo(() => withChannelSettings(traces, scopeSettings), [traces, scopeSettings]);
  const scope = (
    <Scope
      buffer={live.buffer}
      traces={shownTraces}
      span={span}
      trigger={scopeTrigger(shownTraces, scopeSettings)}
      settings={
        <ScopeSettingsBar
          settings={scopeSettings}
          onChange={(settings) => edit({ type: "setScopeSettings", settings })}
        />
      }
      onRemove={(key) => setTraces((ts) => ts.filter((t) => t.key !== key))}
      onClear={() => setTraces([])}
      onPopOut={
        scopeWindow
          ? undefined
          : () => {
              const w = openWindow("Scope · mcusim", "mcusim-scope");
              setScopeWindow(w);
              setPopupBlocked(!w);
            }
      }
    />
  );
  // Engine currents by device -> currents into each part's pins.
  const values = useMemo(
    () => live.values && { ...live.values, currents: partCurrents(shown, live.values.currents, conn.nets) },
    [live.values, shown, conn.nets],
  );
  const runError = live.error;

  // Ids that disappeared (undo, delete) drop out of the selection.
  const liveSelection = useMemo<Selection>(() => {
    const parts = selection.parts.filter((id) => doc.parts.some((p) => p.id === id));
    const wires = selection.wires.filter((id) => doc.wires.some((w) => w.id === id));
    const notes = selection.notes?.filter((id) => doc.notes?.some((n) => n.id === id));
    return parts.length === selection.parts.length &&
      wires.length === selection.wires.length &&
      notes?.length === selection.notes?.length
      ? selection
      : { parts, wires, ...(notes ? { notes } : {}) };
  }, [selection, doc]);

  const select = useCallback((s: Selection) => {
    setSelection(s);
    if (!isEmpty(s)) setDrawer((d) => (d === "palette" ? null : d));
  }, []);

  // Clipboard: each paste lands two grid steps further from the copied parts.
  const clip = useRef<{ clip: Clip; pastes: number } | null>(null);
  const copySelection = useCallback(() => {
    if (!isEmpty(liveSelection)) clip.current = { clip: copy(doc, liveSelection), pastes: 0 };
  }, [doc, liveSelection]);
  const pasteClip = useCallback(() => {
    const c = clip.current;
    if (!c) return;
    c.pastes += 1;
    const delta: Pt = [2 * GRID * c.pastes, 2 * GRID * c.pastes];
    const { selection: pasted } = paste(doc, c.clip, delta);
    edit({ type: "paste", clip: c.clip, delta });
    setSelection(pasted);
  }, [doc, edit]);

  // The last placed part with its turn: picking the same part again starts with that turn.
  const lastPlaced = useRef<Placing | null>(null);
  const pick = (item: Placing) => {
    const next = placing && samePick(placing, item) ? null : withLastTurn(item, lastPlaced.current);
    if (!next || next.rot === undefined) lastPlaced.current = null;
    setPlacing(next);
    setTool("select");
    setDrawer(null);
  };

  const deleteSelection = useCallback(() => {
    if (isEmpty(liveSelection)) return;
    edit({ type: "delete", selection: liveSelection });
    setSelection(NOTHING);
  }, [edit, liveSelection]);

  const rotateSelection = useCallback(() => {
    if (!isEmpty(liveSelection)) edit({ type: "rotate", selection: liveSelection });
  }, [edit, liveSelection]);

  /** R: turn the part being placed, else rotate the selection. */
  const rotateOrTurn = () => (placing ? setPlacing(turned(placing)) : rotateSelection());

  const nudge = useCallback(
    (delta: Pt) => !isEmpty(liveSelection) && edit({ type: "move", selection: liveSelection, delta }),
    [edit, liveSelection],
  );

  const toggleRun = () => setRunning(!running);
  // Space tap: Run when stopped, else pause or resume.
  const runPause = () => (running ? live.togglePause() : ready && setRunning(true));
  const fileInput = useRef<HTMLInputElement>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  // Keyboard shortcuts (table in lib/shortcuts). Zoom, fit and Space belong to the canvas.
  const keyActions = useRef<Partial<Record<ShortcutId, () => void>>>({});
  useEffect(() => {
    const toolKey = (t: Tool) => () => {
      setPlacing(null);
      setTool((cur) => (cur === t ? "select" : t));
    };
    const palette = (then: (el: HTMLElement) => void, selector: string) => () => {
      // On small screens the palette is a closed drawer: open it before focusing inside.
      setDrawer("palette");
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(selector);
        if (el) then(el);
      });
    };
    keyActions.current = {
      select: () => {
        setPlacing(null);
        setTool("select");
      },
      cancel: () => {
        lastPlaced.current = null;
        setPlacing(null);
        setTool("select");
        setSelection(NOTHING);
      },
      wire: toolKey("wire"),
      probe: toolKey("probe"),
      textNote: toolKey("text"),
      boxNote: toolKey("box"),
      ellipseNote: toolKey("ellipse"),
      lineNote: toolKey("line"),
      label: () => pick({ kind: "label" }),
      ground: () => pick({ kind: "ground" }),
      rotate: rotateOrTurn,
      delete: deleteSelection,
      undo,
      redo,
      copy: copySelection,
      cut: () => {
        copySelection();
        deleteSelection();
      },
      paste: pasteClip,
      duplicate: () => {
        copySelection();
        pasteClip();
      },
      selectAll: () =>
        setSelection({
          parts: doc.parts.map((p) => p.id),
          wires: doc.wires.map((w) => w.id),
          notes: doc.notes?.map((n) => n.id),
        }),
      nudgeLeft: () => nudge([-GRID, 0]),
      nudgeRight: () => nudge([GRID, 0]),
      nudgeUp: () => nudge([0, -GRID]),
      nudgeDown: () => nudge([0, GRID]),
      open: () => fileInput.current?.click(),
      save: () => downloadSchematic(doc),
      searchParts: palette((el) => el.focus(), 'input[aria-label="Search parts"]'),
      chipPicker: palette((el) => el.click(), 'button[aria-label="Chip picker"]'),
      step: () => running && live.paused && live.step(),
      stop: () => running && setRunning(false),
      help: () => setShortcutsOpen(true),
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shortcutsBlocked(e.target)) return;
      const id = matchShortcut(e);
      const run = id && keyActions.current[id];
      if (!id || !run) return;
      if (id === "copy" || id === "cut" || id === "selectAll") {
        const text = textContext(e.target);
        if (browserOwns(normKey(e.key), text)) {
          // Select-all in an output panel selects that panel's text, not the whole page.
          if (id === "selectAll" && text.panel) {
            window.getSelection()?.selectAllChildren(text.panel);
            e.preventDefault();
          }
          return;
        }
      }
      e.preventDefault();
      if (!e.repeat || shortcut(id).repeat) run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const open = async (f: File) => {
    try {
      replace(parseSchematic(await f.text()));
      setSelection(NOTHING);
      setFileError(null);
    } catch (e) {
      setFileError(`Could not open ${f.name}: ${(e as Error).message}`);
    }
  };

  const [shareOpen, setShareOpen] = useState(false);
  const docNow = useRef(doc);
  useEffect(() => {
    docNow.current = doc;
  });
  // Open a circuit shared in the URL fragment (`#s=...`) once the autosave is read, like File -> Open
  // (undoable). Real work in the editor is only replaced after asking.
  useEffect(() => {
    if (!loaded) return;
    const openShared = async () => {
      const value = shareFromHash(window.location.hash);
      if (value === null) return;
      // Drop the fragment first, so a reload never reopens the link over later work.
      history.replaceState(history.state, "", window.location.pathname + window.location.search);
      try {
        const shared = await decodeShare(value);
        const ask = `Replace "${docNow.current.name}" with the shared circuit "${shared.name}"? Undo brings it back.`;
        if (replacingWork(docNow.current) && !window.confirm(ask)) return;
        replace(shared);
        setSelection(NOTHING);
        setFileError(null);
      } catch (e) {
        setFileError(`Could not open the shared link: ${(e as Error).message}`);
      }
    };
    openShared();
    window.addEventListener("hashchange", openShared);
    return () => window.removeEventListener("hashchange", openShared);
  }, [loaded, replace]);

  const toggleDrawer = (d: Exclude<Drawer, null>) => setDrawer((cur) => (cur === d ? null : d));

  const warnings: Warning[] = [
    ...(engine.status.state === "failed" ? [{ source: "engine", message: engine.status.message }] : []),
    ...(fileError ? [{ source: "file", message: fileError }] : []),
    ...storageErrors.map((message) => ({ source: "autosave", message })),
    ...(popupBlocked
      ? [{ source: "scope", message: "The browser blocked the scope window; allow pop-ups for this site." }]
      : []),
    ...(runError ? [{ source: "run", message: runError }] : []),
    ...(probeFull ? [{ source: "probe", message: probeFull }] : []),
    ...conn.warnings.map((message) => ({ source: "netlist", message })),
    ...live.clamped.map((c) => ({ source: "run", message: clampMessage(c) })),
    ...(lib?.warnings ?? []).map((message) => ({ source: "spice", message })),
  ];
  // A run that has warnings brings the Warnings tab forward, so a problem is never hidden.
  const runWarnings = running ? warnings.length : 0;
  const seenWarnings = useRef(0);
  useEffect(() => {
    if (runWarnings > seenWarnings.current) setDockTab("warnings");
    seenWarnings.current = runWarnings;
  }, [runWarnings]);

  // On small screens and phones in landscape the side panels become drawers over the canvas.
  const side =
    "absolute inset-y-0 z-20 w-72 max-w-[85vw] bg-panel shadow-xl transition-transform wide:static wide:z-auto wide:translate-x-0 wide:shadow-none";

  // The editing tools live in the movable strip over the canvas.
  const editTools = (
    <EditTools
      tool={placing ? null : tool}
      labelPlacing={placing?.kind === "label"}
      onTool={(t) => {
        setPlacing(null);
        setTool(t);
      }}
      onLabel={() => pick({ kind: "label" })}
      notes={
        <NoteTools
          active={!placing && tool !== "select" && tool !== "wire" && tool !== "probe" ? tool : null}
          onPick={(kind) => {
            setPlacing(null);
            setTool(kind);
          }}
        />
      }
    />
  );

  return (
    <div className="flex h-full flex-col">
      <Toolbar
        fileName={doc.name}
        running={running}
        run={{
          paused: live.paused,
          time: values?.time ?? null,
          ratio: values?.ratio ?? 1,
          speed: live.speed,
          autoSpeed: live.autoSpeed,
        }}
        onTogglePause={live.togglePause}
        onStep={live.step}
        onSpeed={live.setSpeed}
        engine={engine.status}
        dark={theme.dark}
        canUndo={canUndo}
        canRedo={canRedo}
        onRename={(name) => edit({ type: "setName", name })}
        onNew={() => {
          replace(emptySchematic());
          setSelection(NOTHING);
        }}
        onOpen={open}
        fileInput={fileInput}
        onShortcuts={() => setShortcutsOpen(true)}
        onExamples={() => setExamplesOpen(true)}
        onSave={() => downloadSchematic(doc)}
        onLibrary={() => setLibraryOpen(true)}
        onShare={() => setShareOpen(true)}
        onAbout={() => setAboutOpen(true)}
        canExport={doc.parts.length + doc.wires.length + (doc.notes?.length ?? 0) > 0}
        onExport={(f) =>
          exportSchematic(f, doc.name).catch((e) =>
            setFileError(`Could not export ${f.toUpperCase()}: ${(e as Error).message}`),
          )
        }
        onUndo={undo}
        onRedo={redo}
        onToggleRun={toggleRun}
        onToggleTheme={theme.toggle}
        // Wide screens show or hide the side panels; narrow ones open them as drawers.
        paletteOpen={drawer === "palette"}
        propertiesOpen={panes.wide ? panes.shown.properties : drawer === "properties"}
        onTogglePalette={() => toggleDrawer("palette")}
        onToggleProperties={() => (panes.wide ? panes.toggle("properties") : toggleDrawer("properties"))}
      />
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <aside
          className={`${side} left-0 border-r border-line wide:w-60 ${drawer === "palette" ? "" : "-translate-x-full compact:invisible"}`}
        >
          <PartsPalette placing={placing} onPick={pick} />
        </aside>
        <main className="relative min-w-0 flex-1">
          <EditorCanvas
            doc={shown}
            opened={opened}
            running={running}
            onActuate={actuate}
            conn={conn}
            selection={liveSelection}
            tool={tool}
            placing={placing}
            voltages={values?.voltages ?? null}
            currents={values?.currents ?? null}
            screens={live.screens}
            readings={readings}
            onEdit={edit}
            onSelect={select}
            onPlaced={() => {
              lastPlaced.current = placing;
              setPlacing(null);
              setTool("select");
            }}
            onProbe={probe}
            markers={markers}
            onSpaceTap={runPause}
          />
          {/* Only while selecting: any other tool needs the whole canvas for its clicks. */}
          {doc.parts.length + doc.wires.length + (doc.notes?.length ?? 0) === 0 &&
            !placing &&
            tool === "select" && (
              <EmptyState
                icon={<MousePointerClick size={28} />}
                className="pointer-events-none absolute inset-0"
                action={
                  <button
                    type="button"
                    onClick={() => setExamplesOpen(true)}
                    className="pointer-events-auto flex h-8 items-center gap-1.5 rounded-md border border-line bg-raised px-3 text-sm text-fg hover:bg-panel"
                  >
                    <BookOpen size={14} /> Open an example
                  </button>
                }
              >
                Drop parts here, or pick one and click the canvas.
              </EmptyState>
            )}
          <ToolStrip
            tools={editTools}
            hasSelection={!isEmpty(liveSelection)}
            canRotate={!isEmpty(liveSelection) || !!placing}
            onRotate={rotateOrTurn}
            onDuplicate={() => {
              copySelection();
              pasteClip();
            }}
            onDelete={deleteSelection}
          />
        </main>
        <aside
          className={`${side} right-0 border-l border-line wide:w-72 ${drawer === "properties" ? "" : "translate-x-full compact:invisible"} ${panes.shown.properties ? "" : "wide:hidden"}`}
        >
          <PropertiesPanel
            doc={doc}
            conn={conn}
            lib={lib}
            selection={liveSelection}
            live={values}
            onEdit={edit}
            onSelect={select}
          />
        </aside>
        {drawer && (
          <button
            type="button"
            aria-label="Close panel"
            className="absolute inset-0 z-10 bg-black/30 wide:hidden"
            onClick={() => setDrawer(null)}
          />
        )}
      </div>
      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
      {aboutOpen && <AboutDialog engine={engine.status} onClose={() => setAboutOpen(false)} />}
      {shareOpen && <ShareDialog doc={doc} onClose={() => setShareOpen(false)} />}
      {examplesOpen && (
        <ExamplesDialog
          // Same path as File -> Open: an undoable replace.
          onPick={(example) => {
            replace(example.build());
            setSelection(NOTHING);
            setFileError(null);
            setExamplesOpen(false);
          }}
          onClose={() => setExamplesOpen(false)}
        />
      )}
      {libraryOpen && (
        <SpiceLibraryDialog
          text={spice}
          lib={lib}
          onApply={(text) => edit({ type: "setLibrary", spice: text })}
          onClose={() => setLibraryOpen(false)}
        />
      )}
      <BottomDock
        tab={dockTab}
        onTab={setDockTab}
        warnings={warnings}
        scope={scopeWindow ? null : scope}
        logic={logic}
        serial={serial}
        instruments={instruments.tabs}
        engine={engine.status}
      />
      {instruments.windows}
      <RotateHint />
      {scopeWindow && (
        <PopOut popped={scopeWindow} dark={theme.dark} onClose={closeScopeWindow}>
          {scope}
        </PopOut>
      )}
    </div>
  );
}

/** Select, wire, net label, probe and the note tools. */
function EditTools(p: {
  tool: Tool | null;
  labelPlacing: boolean;
  onTool(t: Tool): void;
  onLabel(): void;
  /** The note tools button. */
  notes: React.ReactNode;
}) {
  const mac = useMac();
  // Labels stay as they are (tests and screen readers find the buttons by them); keys go in the tooltip.
  const keys = (id: ShortcutId, name: string) => keyTip(id, name, mac);
  return (
    <>
      <IconButton
        label="Select (Esc)"
        title="Select (V, Esc)"
        aria-keyshortcuts="V Escape"
        shape="tile"
        active={p.tool === "select"}
        onClick={() => p.onTool("select")}
      >
        <MousePointer2 size={16} />
      </IconButton>
      <IconButton
        label="Wire (W)"
        {...keys("wire", "Wire")}
        shape="tile"
        active={p.tool === "wire"}
        onClick={() => p.onTool("wire")}
      >
        <Spline size={16} />
      </IconButton>
      <IconButton
        label="Net label"
        {...keys("label", "Net label")}
        shape="tile"
        active={p.labelPlacing}
        onClick={p.onLabel}
      >
        <Tag size={16} />
      </IconButton>
      <IconButton
        label="Probe (P)"
        {...keys("probe", "Probe")}
        shape="tile"
        active={p.tool === "probe"}
        onClick={() => p.onTool("probe")}
      >
        <Activity size={16} />
      </IconButton>
      {p.notes}
    </>
  );
}
