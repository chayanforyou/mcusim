"use client";

import { BookOpen, MousePointerClick } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CanvasTools } from "./CanvasTools";
import { GRID, type Pt } from "@/editor/geometry";
import { emptySchematic, isEmpty, NOTHING, type Selection } from "@/editor/model";
import { partCurrents } from "@/editor/flow";
import { connectivity, GROUND_NET } from "@/editor/netlist";
import { probeKeys, probeSlots, refFor } from "@/editor/probeRefs";
import { mcuPinOn, netTitle, probeMarkers, traceColumns } from "@/editor/probes";
import { copy, paste, type Clip } from "@/editor/ops";
import { flipped, turned, type FlipAxis, type Quarters } from "@/editor/orient";
import { samePick, withLastTurn } from "@/editor/placing";
import { downloadSchematic, parseSchematic } from "@/editor/storage";
import { exportSchematic } from "@/lib/export/dom";
import { decodeShare, replacingWork, shareFromHash } from "@/lib/share";
import type { ImportedLibrary } from "@/engine/protocol";
import { dragFraction, PARTS, POSITION, sliderAt, sliderValue, type Placing } from "@/parts/registry";
import { clampMessage } from "@/engine/clamp";
import { autoWindow } from "@/engine/live";
import { EDIT_SHORTCUTS, matchShortcut, normKey, shortcut, type ShortcutId } from "@/lib/shortcuts";
import { BottomDock, type DockTab, type Warning } from "./BottomDock";
import { openingTab } from "./dockTab";
import { logicDecoder, scopeTrigger, withChannelSettings } from "./dockSettings";
import { LogicDecoderBar, ScopeSettingsBar } from "./DockSettingsBars";
import { LOGIC_FULL, SCOPE_FULL, toggleChannel, toggleTrace } from "./probeChannels";
import { RotateHint } from "./RotateHint";
import {
  EditorCanvas,
  isProbe,
  type ProbeKey,
  type ProbeTool,
  type Tool,
  type ZoomStep,
} from "./EditorCanvas";
import { openWindow, PopOut, type PoppedWindow } from "./scope/PopOut";
import { LogicAnalyzer, MAX_CHANNELS } from "./logic/LogicAnalyzer";
import { logicSupply } from "./logic/analyzer";
import { SerialMonitor } from "./SerialMonitor";
import { serialLines, serialPorts, useSerialTraffic, withSerialDrivers } from "./useSerial";
import { browserOwns, TEXT_OUTPUT_ATTR } from "./shortcuts";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { AboutDialog } from "./AboutDialog";
import { shortcutsBlocked } from "./useKeys";
import { CHANNELS, MAX_TRACES, Scope, type Trace } from "./scope/Scope";
import { ExamplesDialog } from "./ExamplesDialog";
import { PartsPalette } from "./PartsPalette";
import { PropertiesPanel } from "./PropertiesPanel";
import { ShareDialog } from "./ShareDialog";
import { SpiceLibraryDialog } from "./SpiceLibraryDialog";
import { Toolbar } from "./Toolbar";
import { usePanes } from "./usePanes";
import { LogoMark } from "./Logo";
import { EmptyState } from "./ui";
import { useDocument } from "./useDocument";
import { useEngine } from "./useEngine";
import { useBuzzerSound } from "./useBuzzerSound";
import { useLiveRun } from "./useLiveRun";
import { useInstruments } from "./instruments/useInstruments";
import { useMeters } from "./useMeters";
import { watchedSignals } from "./watched";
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

/** The dock tab of each probe tool's instrument. */
const PROBE_TAB: Record<ProbeTool, DockTab> = {
  scopeProbe: "scope",
  logicProbe: "logic",
};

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
            parts: doc.parts.map((part) =>
              held[part.id] ? { ...part, params: { ...part.params, ...held[part.id] } } : part,
            ),
          },
    [doc, held],
  );
  const conn = useMemo(() => connectivity(shown, lib), [shown, lib]);

  /** Value the slider part being dragged is at. */
  const slid = useRef(0);
  /** Operate an interactive part (canvas, while running). */
  const actuate = useCallback(
    (id: string, action: "down" | "up" | { drag: Pt }) => {
      const hold = (params: Record<string, number> | null) =>
        setHeld((h) => {
          const next = { ...h };
          if (params) next[id] = params;
          else delete next[id];
          return next;
        });
      const part = doc.parts.find((part) => part.id === id);
      const how = part && PARTS[part.kind].interactive;
      // Deleted or undone away while held: nothing stays held for a later part with its id.
      if (!part || !how) return hold(null);
      if (how === "button") hold(action === "down" ? { pressed: 1 } : null);
      else if (how === "toggle" && action === "down") {
        const key = part.kind === "spdt" ? "on" : "closed";
        edit({ type: "setParam", id, key, value: part.params[key] >= 0.5 ? 0 : 1 });
      } else if (how === "slider") {
        const s = PARTS[part.kind].slider ?? POSITION;
        // The document keeps the value it was grabbed at until it is let go.
        const start = part.params[s.key];
        if (typeof action === "object") {
          slid.current = sliderValue(s, sliderAt(s, start) + dragFraction(s, action.drag, part.rot));
          hold({ [s.key]: slid.current });
        } else if (action === "down") slid.current = start;
        else {
          if (slid.current !== start) edit({ type: "setParam", id, key: s.key, value: slid.current });
          hold(null);
        }
      }
    },
    [doc, edit],
  );
  // The probes are the document's: saved, undone and copied to a link with it.
  const traces = useMemo(
    (): Trace[] => probeSlots(doc, conn.nets, doc.probes?.slice(0, MAX_TRACES)),
    [doc, conn.nets],
  );
  const setTraces = useCallback(
    (ts: Trace[]) => {
      const probes = CHANNELS.slice(0, MAX_TRACES).map((_, slot) => {
        const t = ts.find((x) => x.slot === slot);
        return t ? refFor(doc, conn.nets, t.key, doc.probes) : null;
      });
      edit({ type: "setProbes", probes: { probes } });
    },
    [doc, conn.nets, edit],
  );
  const [dockTab, setDockTab] = useState<DockTab>("warnings");
  const [scopeWindow, setScopeWindow] = useState<PoppedWindow | null>(null);
  const [popupBlocked, setPopupBlocked] = useState(false);
  const nets = useMemo(
    () => [...new Set(Object.values(conn.nets).flat())].filter((n) => n !== GROUND_NET).sort(),
    [conn.nets],
  );
  const supply = logicSupply(doc.parts);
  const ports = useMemo(() => serialPorts(doc, conn.nets), [doc, conn.nets]);
  const lines = useMemo(() => serialLines(ports, conn.netlist, supply), [ports, conn.netlist, supply]);
  /** The terminal chosen in the Serial tab; the first one while that one is not there. */
  const [chosenPort, choosePort] = useState("");
  const shownPort = ports.find((p) => p.id === chosenPort) ?? ports[0];
  /** The circuit, with the Serial tab's transmitters. */
  const runNetlist = useMemo(() => withSerialDrivers(conn.netlist, lines), [conn.netlist, lines]);
  const channels = useMemo(
    () =>
      probeKeys(doc, conn.nets, doc.logic)
        .flatMap((k) => (k.startsWith("v:") ? [k.slice(2)] : []))
        .slice(0, MAX_CHANNELS),
    [doc, conn.nets],
  );
  const watched = useMemo(() => {
    const columns = traceColumns(traces, doc.parts).map((trace) => trace.col ?? trace.key);
    return watchedSignals(doc.parts, conn.nets, columns, channels, ports);
  }, [traces, doc.parts, conn.nets, channels, ports]);
  const live = useLiveRun(engine.live, runNetlist, running, watched, doc.sim, opened);
  /** Default window of the scope and logic analyzer: the user's, else from the circuit. */
  const span = doc.sim?.window ?? autoWindow(conn.netlist);
  const readings = useMeters(doc.parts, conn.nets, live.buffer, running);
  useBuzzerSound(doc.parts, conn.nets, live.buffer, running && !live.paused && !live.error);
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
      setText,
    },
    setLayout,
  );

  const setChannels = useCallback(
    (cs: string[]) => {
      const logic = cs.flatMap((net) => refFor(doc, conn.nets, `v:${net}`, doc.logic) ?? []);
      edit({ type: "setProbes", probes: { logic } });
    },
    [doc, conn.nets, edit],
  );
  /** Why the latest probe was refused (every channel in use), shown with the warnings. */
  const [probeFull, setProbeFull] = useState<string | null>(null);
  const toggleLogic = useCallback(
    (net: string) => {
      const next = toggleChannel(channels, net);
      setChannels(next.channels);
      setProbeFull(next.full ? LOGIC_FULL : null);
    },
    [channels, setChannels],
  );
  /**
   * A probe tool on a signal: adds it to the scope or the logic analyzer on its first free channel,
   * or removes it if already there, and shows that instrument.
   */
  const probe = useCallback(
    (key: ProbeKey, tool: ProbeTool) => {
      setDockTab(PROBE_TAB[tool]);
      if (tool === "logicProbe") return toggleLogic(key.slice(2));
      const next = toggleTrace(traces, key);
      setTraces(next.traces);
      setProbeFull(next.full ? SCOPE_FULL : null);
    },
    [toggleLogic, traces, setTraces],
  );
  // A different document opened: the dock shows where its signals are (`openingTab`).
  const shownFor = useRef<number | null>(null);
  useEffect(() => {
    if (!loaded || shownFor.current === opened) return;
    shownFor.current = opened;
    setProbeFull(null);
    setDockTab(
      (tab) =>
        openingTab(traces.length > 0, channels.length > 0, ports.length > 0) ??
        (tab.startsWith("inst:") ? "warnings" : tab),
    );
  }, [loaded, opened, traces, channels, ports]);
  // A virtual terminal just placed comes forward.
  const terminals = useRef<{ opened: number; ids: string[] } | null>(null);
  useEffect(() => {
    const before = terminals.current;
    terminals.current = { opened, ids: ports.map((p) => p.id) };
    const added = ports.find((p) => !before?.ids.includes(p.id));
    if (!loaded || !added || before?.opened !== opened) return;
    setDockTab("serial");
    choosePort(added.id);
  }, [loaded, opened, ports]);
  const closeScopeWindow = useCallback(() => setScopeWindow(null), []);
  const markers = useMemo(
    () => probeMarkers(shown, conn, traces, channels, CHANNELS),
    [shown, conn, traces, channels],
  );
  const { logicSettings, scopeSettings } = doc;
  const decode = useMemo(
    () => logicDecoder(logicSettings, channels.length),
    [logicSettings, channels.length],
  );
  const logic = (
    <LogicAnalyzer
      buffer={live.buffer}
      channels={channels}
      nets={nets}
      span={span}
      supply={supply}
      thresholds={logicSettings?.thresholds}
      onThresholds={(thresholds) =>
        edit({ type: "setLogicSettings", settings: { ...logicSettings, thresholds } })
      }
      decode={decode}
      settings={
        <LogicDecoderBar
          settings={logicSettings}
          channels={channels}
          onChange={(settings) => edit({ type: "setLogicSettings", settings })}
        />
      }
      onAdd={running ? undefined : toggleLogic}
      onRemove={running ? undefined : toggleLogic}
      onClear={running ? undefined : () => setChannels([])}
    />
  );
  const traffic = useSerialTraffic(lines, shownPort?.id ?? "", live.buffer, running, live.setInput);
  const serialMonitor = shownPort && (
    <SerialMonitor
      key={shownPort.id}
      {...traffic}
      ports={ports}
      shown={shownPort}
      onShow={choosePort}
      wiredTo={(net) => mcuPinOn(doc, conn.nets, net) ?? netTitle(doc, conn.nets, net)}
      running={running}
      onBaud={(baud) => setParam(shownPort.id, "baud", baud)}
    />
  );
  const shownTraces = useMemo(
    () => withChannelSettings(traceColumns(traces, doc.parts), scopeSettings),
    [traces, doc.parts, scopeSettings],
  );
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
      onRemove={running ? undefined : (key) => setTraces(traces.filter((trace) => trace.key !== key))}
      onClear={running ? undefined : () => setTraces([])}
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
    const parts = selection.parts.filter((id) => doc.parts.some((part) => part.id === id));
    const wires = selection.wires.filter((id) => doc.wires.some((wire) => wire.id === id));
    const notes = selection.notes?.filter((id) => doc.notes?.some((note) => note.id === id));
    return parts.length === selection.parts.length &&
      wires.length === selection.wires.length &&
      notes?.length === selection.notes?.length
      ? selection
      : { parts, wires, ...(notes ? { notes } : {}) };
  }, [selection, doc]);

  const select = useCallback((selection: Selection) => {
    setSelection(selection);
    if (!isEmpty(selection)) setDrawer((d) => (d === "palette" ? null : d));
  }, []);

  // Clipboard: each paste lands two grid steps further from the copied parts.
  const clip = useRef<{ clip: Clip; pastes: number } | null>(null);
  const [canPaste, setCanPaste] = useState(false);
  const copySelection = useCallback(() => {
    if (isEmpty(liveSelection)) return;
    clip.current = { clip: copy(doc, liveSelection), pastes: 0 };
    setCanPaste(true);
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
    if (!next || (next.rot === undefined && !next.flip)) lastPlaced.current = null;
    setPlacing(next);
    setTool("select");
    setDrawer(null);
  };

  const deleteSelection = useCallback(() => {
    if (isEmpty(liveSelection)) return;
    edit({ type: "delete", selection: liveSelection });
    setSelection(NOTHING);
  }, [edit, liveSelection]);

  const cutSelection = () => {
    copySelection();
    deleteSelection();
  };
  const duplicateSelection = () => {
    copySelection();
    pasteClip();
  };

  /** Turn or flip the part being placed, else the selection. */
  const rotate = (by: Quarters = 1) => {
    if (placing) setPlacing(turned(placing, by));
    else if (!isEmpty(liveSelection)) edit({ type: "rotate", selection: liveSelection, by });
  };
  const flip = (axis: FlipAxis) => {
    if (placing) setPlacing(flipped(placing, axis));
    else if (!isEmpty(liveSelection)) edit({ type: "flip", selection: liveSelection, axis });
  };
  const canRotate = !isEmpty(liveSelection) || !!placing;

  const nudge = useCallback(
    (delta: Pt) => !isEmpty(liveSelection) && edit({ type: "move", selection: liveSelection, delta }),
    [edit, liveSelection],
  );

  /** Runs the circuit. It cannot be edited until it stops, so whatever is in hand is put away. */
  const start = () => {
    setSelection(NOTHING);
    setPlacing(null);
    setTool("select");
    setRunning(true);
  };
  const toggleRun = () => (running ? setRunning(false) : start());
  // Space tap: Run when stopped, else pause or resume.
  const runPause = () => (running ? live.togglePause() : ready && start());
  /** One tick on, then paused: from a running, paused or stopped circuit. */
  const step = () => {
    if (!running && !ready) return;
    live.step();
    if (!running) start();
  };
  const fileInput = useRef<HTMLInputElement>(null);
  const zoom = useRef<(step: ZoomStep) => void>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  /** Takes tool `t` in hand; a probe tool brings its instrument forward in the dock. */
  const takeTool = (t: Tool) => {
    setTool(t);
    if (isProbe(t)) setDockTab(PROBE_TAB[t]);
  };

  // Keyboard shortcuts (table in lib/shortcuts). Zoom, fit and Space belong to the canvas.
  const keyActions = useRef<Partial<Record<ShortcutId, () => void>>>({});
  useEffect(() => {
    const toolKey = (t: Tool) => () => {
      setPlacing(null);
      takeTool(tool === t ? "select" : t);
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
      scopeProbe: toolKey("scopeProbe"),
      logicProbe: toolKey("logicProbe"),
      textNote: toolKey("text"),
      boxNote: toolKey("box"),
      ellipseNote: toolKey("ellipse"),
      lineNote: toolKey("line"),
      label: () => pick({ kind: "label" }),
      ground: () => pick({ kind: "ground" }),
      rotate: () => rotate(),
      rotateLeft: () => rotate(-1),
      flipHorizontal: () => flip("horizontal"),
      flipVertical: () => flip("vertical"),
      delete: deleteSelection,
      undo,
      redo,
      copy: copySelection,
      cut: cutSelection,
      paste: pasteClip,
      duplicate: duplicateSelection,
      selectAll: () =>
        setSelection({
          parts: doc.parts.map((part) => part.id),
          wires: doc.wires.map((wire) => wire.id),
          notes: doc.notes?.map((note) => note.id),
        }),
      nudgeLeft: () => nudge([-GRID, 0]),
      nudgeRight: () => nudge([GRID, 0]),
      nudgeUp: () => nudge([0, -GRID]),
      nudgeDown: () => nudge([0, GRID]),
      open: () => fileInput.current?.click(),
      save: () => downloadSchematic(doc),
      searchParts: palette((el) => el.focus(), 'input[aria-label="Search parts"]'),
      chipPicker: palette((el) => el.click(), 'button[aria-label="Chip picker"]'),
      step,
      stop: () => running && setRunning(false),
      help: () => setShortcutsOpen(true),
    };
    if (running) for (const id of EDIT_SHORTCUTS) keyActions.current[id] = () => {};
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
        onStep={step}
        onSpeed={live.setSpeed}
        engine={engine.status}
        dark={theme.dark}
        canUndo={canUndo && !running}
        canRedo={canRedo && !running}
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
        hasSelection={!isEmpty(liveSelection)}
        canPaste={canPaste && !running}
        onCopy={copySelection}
        onCut={cutSelection}
        onPaste={pasteClip}
        onDelete={deleteSelection}
        canRotate={canRotate}
        onRotate={rotate}
        onFlip={flip}
        onZoom={(step) => zoom.current?.(step)}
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
          <PartsPalette placing={placing} locked={running} onPick={pick} />
        </aside>
        <main className="relative min-w-0 flex-1">
          <EditorCanvas
            doc={shown}
            opened={opened}
            running={running}
            paused={live.paused}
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
              // A picked part stays in hand for the next click; a note is drawn once.
              if (placing) lastPlaced.current = placing;
              else setTool("select");
            }}
            onProbe={probe}
            markers={markers}
            onSpaceTap={runPause}
            zoomRef={zoom}
          />
          {/* Until the autosave is read, nobody knows yet whether the canvas is empty. */}
          {!loaded && (
            <div
              role="status"
              aria-label="Opening the circuit"
              className="pointer-events-none absolute inset-0 grid place-items-center"
            >
              <LogoMark className="size-12 opacity-60 motion-safe:animate-pulse" />
            </div>
          )}
          {/* Only while selecting: any other tool needs the whole canvas for its clicks. */}
          {loaded &&
            doc.parts.length + doc.wires.length + (doc.notes?.length ?? 0) === 0 &&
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
          <CanvasTools
            locked={running}
            tool={placing ? null : tool}
            labelPlacing={placing?.kind === "label"}
            onTool={(t) => {
              setPlacing(null);
              takeTool(t);
            }}
            onLabel={() => pick({ kind: "label" })}
            hasSelection={!isEmpty(liveSelection)}
            canRotate={canRotate}
            onRotate={rotate}
            onFlip={flip}
            onDuplicate={duplicateSelection}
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
        serial={serialMonitor ?? null}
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
