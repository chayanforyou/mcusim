"use client";

import {
  Activity,
  AlertTriangle,
  Cpu,
  Ellipsis,
  ExternalLink,
  Maximize,
  MessageSquare,
  PanelBottom,
  PanelBottomClose,
  PanelBottomOpen,
  PictureInPicture2,
  Play,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Snowflake,
  Terminal,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { APP_VERSION, engineSummary } from "@/lib/project";
import { DockEmpty } from "./DockEmpty";
import { FeedbackDialog } from "./FeedbackDialog";
import { defaultLayout, useDesktop } from "./instruments/useInstruments";
import { FloatingPanel } from "./instruments/FloatingPanel";
import { Menu, type MenuEntry } from "./Menu";
import { ViewHost, type ViewControls } from "./scope/viewHost";
import { IconButton } from "./ui";
import { useDockWindows } from "./useDockWindows";
import type { EngineStatus } from "./useEngine";

export interface Warning {
  source: string;
  message: string;
}

const TABS = [
  { id: "scope", label: "Scope", icon: Activity },
  { id: "logic", label: "Logic", icon: Cpu },
  { id: "serial", label: "Serial", icon: Terminal },
  { id: "warnings", label: "Warnings", icon: AlertTriangle },
] as const;
type BuiltIn = (typeof TABS)[number]["id"];

/** A built-in tab, or `inst:<part id>` for a placed instrument's panel. */
export type DockTab = BuiltIn | `inst:${string}`;

/** A placed instrument's panel (one tab per instance). */
export interface InstrumentTab {
  /** Part id. */
  id: string;
  label: string;
  icon: LucideIcon;
  content: ReactNode;
  /** Shown in a floating window instead of here. */
  floating: boolean;
  /** Float it (desktop only; absent where windows are not offered). */
  onFloat?(): void;
  onDock(): void;
  openOnRun: boolean;
  onOpenOnRun?(on: boolean): void;
}

const tabClass =
  "flex h-7 items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:outline-accent";
const activeTab = "bg-surface text-accent-ink shadow-sm";
const idleTab = "text-muted hover:text-fg";

const MIN_H = 96;
const DEFAULT_H = 220;

/** A phone in landscape has little height: the dock starts folded there. */
const SHORT = "(max-height: 500px)";
const isShort = () => matchMedia(SHORT).matches;
const subscribeShort = (cb: () => void) => {
  const m = matchMedia(SHORT);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};

/**
 * Bottom dock: instrument tabs on the left; on the right the active plot's hold and zoom,
 * detach (a floating window over the canvas), the app and engine version, feedback, and
 * collapse. Resizable from its top edge.
 */
export function BottomDock(p: {
  tab: DockTab;
  onTab(t: DockTab): void;
  warnings: Warning[];
  /** Scope panel content (null while the scope is in its own window). */
  scope: ReactNode;
  logic: ReactNode;
  /** Null leaves the Serial tab out: no port is in use. */
  serial: ReactNode;
  instruments: InstrumentTab[];
  engine: EngineStatus;
}) {
  const tabs = TABS.filter((t) => t.id !== "serial" || p.serial !== null);
  const short = useSyncExternalStore(subscribeShort, isShort, () => false);
  const [chosen, setOpen] = useState<boolean | null>(null);
  const open = chosen ?? !short;
  const [height, setHeight] = useState(DEFAULT_H);
  const [feedback, setFeedback] = useState(false);
  const resize = useRef<{ y: number; h: number } | null>(null);
  const desktop = useDesktop();
  const { windows, setWindow } = useDockWindows();

  const inst = p.instruments.find((i) => `inst:${i.id}` === p.tab);
  const current = tabs.find((t) => t.id === p.tab) ?? (inst ? null : tabs[tabs.length - 1]);

  // The active scope or logic view publishes its controls; only `held` is rendered from it.
  const view = useRef<ViewControls | null>(null);
  const [viewState, setViewState] = useState<{ held: boolean } | null>(null);
  const publish = useCallback((c: ViewControls | null) => {
    view.current = c;
    setViewState((s) => (c === null ? null : s?.held === c.held ? s : { held: c.held }));
  }, []);

  const floats = (id: BuiltIn) => desktop && !!windows[id]?.float;
  const float = (id: BuiltIn, on: boolean) => {
    const index = TABS.findIndex((t) => t.id === id);
    // Plots start larger than the text tabs.
    const size = id === "scope" || id === "logic" ? ([640, 400] as const) : [];
    setWindow(id, { ...(windows[id] ?? defaultLayout(index, window.innerWidth, ...size)), float: on });
  };
  const detached = inst ? inst.floating : floats(current!.id);
  const detachable = inst ? !!inst.onFloat || inst.floating : desktop;
  const toggleDetach = () => {
    if (inst) return inst.floating ? inst.onDock() : inst.onFloat?.();
    float(current!.id, !detached);
  };

  const content = (id: BuiltIn): ReactNode =>
    id === "warnings" ? (
      p.warnings.length === 0 ? (
        <DockEmpty icon={AlertTriangle}>No warnings.</DockEmpty>
      ) : (
        <ul data-text-output className="space-y-1 font-mono text-xs">
          {p.warnings.map((w, i) => (
            <li key={i} className="text-danger">
              <span className="text-muted">[{w.source}]</span> {w.message}
            </li>
          ))}
        </ul>
      )
    ) : id === "scope" ? (
      (p.scope ?? <DockEmpty icon={Activity}>The scope is open in its own window.</DockEmpty>)
    ) : id === "logic" ? (
      p.logic
    ) : (
      p.serial
    );

  const engineText = engineSummary(p.engine);
  const held = viewState?.held ?? false;
  const actions = {
    follow: () => view.current?.setHeld(false),
    hold: () => view.current?.setHeld(!view.current.held),
    zoomIn: () => view.current?.zoom(-1),
    zoomOut: () => view.current?.zoom(1),
    fit: () => view.current?.fit(),
  };
  const detachLabel = detached ? "Attach to dock" : "Pop out";
  const moreEntries: MenuEntry[] = [
    ...(viewState
      ? ([
          { label: "Follow live", icon: Play, disabled: !held, run: actions.follow },
          { label: held ? "Release hold" : "Hold", icon: Snowflake, run: actions.hold },
          { label: "Zoom in", icon: ZoomIn, run: actions.zoomIn },
          { label: "Zoom out", icon: ZoomOut, run: actions.zoomOut },
          { label: "Fit", icon: Maximize, run: actions.fit },
        ] as MenuEntry[])
      : []),
    ...(detachable ? [{ label: detachLabel, icon: PictureInPicture2, run: toggleDetach }] : []),
    ...(viewState || detachable ? (["separator"] as MenuEntry[]) : []),
    { label: `Version ${APP_VERSION}`, icon: Cpu, hint: `engine ${engineText}`, disabled: true },
    { label: "Feedback", icon: MessageSquare, more: true, run: () => setFeedback(true) },
  ];

  return (
    <section className="relative flex shrink-0 flex-col border-t border-line bg-panel">
      {open && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize dock"
          className="absolute inset-x-0 -top-1.5 z-10 h-3 cursor-row-resize touch-none"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            resize.current = { y: e.clientY, h: height };
          }}
          onPointerMove={(e) => {
            const r = resize.current;
            if (r) setHeight(Math.min(window.innerHeight * 0.7, Math.max(MIN_H, r.h + r.y - e.clientY)));
          }}
          onPointerUp={() => (resize.current = null)}
        />
      )}
      <div className="flex h-10 items-center gap-1 px-1.5">
        <div
          role="tablist"
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
        >
          {tabs.map((t) => (
            <button
              key={t.id}
              role="tab"
              type="button"
              aria-selected={current === t}
              onClick={() => {
                p.onTab(t.id);
                setOpen(true);
              }}
              className={`${tabClass} ${current === t && open ? activeTab : idleTab}`}
            >
              <t.icon size={14} />
              {t.label}
              {t.id === "warnings" && p.warnings.length > 0 && (
                <span className="rounded-full bg-danger px-1.5 text-[10px] font-semibold text-white">
                  {p.warnings.length}
                </span>
              )}
              {floats(t.id) && <ExternalLink size={11} className="opacity-60" aria-label="(floating)" />}
            </button>
          ))}
          {p.instruments.map((i) => {
            const id: DockTab = `inst:${i.id}`;
            return (
              <button
                key={id}
                role="tab"
                type="button"
                aria-selected={p.tab === id}
                onClick={() => {
                  p.onTab(id);
                  setOpen(true);
                }}
                className={`${tabClass} ${p.tab === id && open ? activeTab : idleTab}`}
              >
                <i.icon size={14} />
                {i.label}
                {i.floating && <ExternalLink size={11} className="opacity-60" aria-label="(floating)" />}
              </button>
            );
          })}
        </div>
        <div role="toolbar" aria-label="Dock" className="flex shrink-0 items-center gap-0.5">
          <div className="hidden items-center gap-0.5 sm:flex">
            {viewState && (
              <>
                <BarButton label="Follow live" off={!held} onClick={actions.follow}>
                  <Play size={16} />
                </BarButton>
                <BarButton
                  label="Hold"
                  title="Hold: freeze the display while the run goes on"
                  active={held}
                  onClick={actions.hold}
                >
                  <Snowflake size={16} />
                </BarButton>
                <BarButton label="Zoom in" onClick={actions.zoomIn}>
                  <ZoomIn size={16} />
                </BarButton>
                <BarButton label="Zoom out" onClick={actions.zoomOut}>
                  <ZoomOut size={16} />
                </BarButton>
                <BarButton label="Fit" title="Fit: automatic time per division" onClick={actions.fit}>
                  <Maximize size={16} />
                </BarButton>
              </>
            )}
            {detachable && (
              <BarButton
                label={detachLabel}
                title={detached ? "Attach to dock" : "Pop out into a window over the canvas"}
                onClick={toggleDetach}
              >
                {detached ? <PanelBottom size={16} /> : <PictureInPicture2 size={16} />}
              </BarButton>
            )}
            <VersionChip engine={p.engine} />
            <button
              type="button"
              onClick={() => setFeedback(true)}
              className="flex h-8 items-center gap-1.5 rounded-full px-3 text-xs whitespace-nowrap text-muted transition-colors hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
            >
              <MessageSquare size={14} aria-hidden />
              Feedback
            </button>
          </div>
          {/* Phones: the same actions in a menu. */}
          <Menu
            label="Dock actions"
            className="sm:hidden"
            menuClassName="right-0 bottom-full top-auto! mt-0! mb-1"
            entries={moreEntries}
            trigger={(t) => (
              <button
                {...t}
                type="button"
                aria-label="More dock actions"
                title="More dock actions"
                className="grid size-8 place-items-center rounded-full text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
              >
                <Ellipsis size={16} />
              </button>
            )}
          />
          <BarButton label={open ? "Collapse dock" : "Expand dock"} onClick={() => setOpen(!open)}>
            {open ? <PanelBottomClose size={16} /> : <PanelBottomOpen size={16} />}
          </BarButton>
        </div>
      </div>
      {open && (
        <div
          role="tabpanel"
          style={{ height, maxHeight: "45dvh" }}
          className="overflow-y-auto border-t border-line px-2 py-1.5 text-sm"
        >
          <ViewHost.Provider value={publish}>
            {inst ? (
              <InstrumentPane tab={inst} />
            ) : floats(current!.id) ? (
              <FloatingNote
                icon={current!.icon}
                label={current!.label}
                onDock={() => float(current!.id, false)}
              />
            ) : (
              content(current!.id)
            )}
          </ViewHost.Provider>
        </div>
      )}
      {tabs
        .filter((t) => floats(t.id))
        .map((t) => (
          <FloatingPanel
            key={t.id}
            title={t.label}
            layout={windows[t.id]}
            onLayout={(layout) => setWindow(t.id, layout)}
            onDock={() => float(t.id, false)}
          >
            {content(t.id)}
          </FloatingPanel>
        ))}
      {feedback && (
        <FeedbackDialog app={APP_VERSION} engine={engineText} onClose={() => setFeedback(false)} />
      )}
    </section>
  );
}

/** A dock bar button; `off` dims it but keeps it focusable (`aria-disabled`). */
function BarButton({
  label,
  title,
  active,
  off = false,
  onClick,
  children,
}: {
  label: string;
  title?: string;
  active?: boolean;
  off?: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <IconButton
      label={label}
      {...(title ? { title } : {})}
      active={active}
      aria-disabled={off || undefined}
      onClick={() => !off && onClick()}
      className="size-8 aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted"
    >
      {children}
    </IconButton>
  );
}

/** App version, with the engine's state as a shield (green: loaded). */
function VersionChip({ engine }: { engine: EngineStatus }) {
  const [Icon, tone, state] =
    engine.state === "ready"
      ? [ShieldCheck, "text-go", `engine ${engine.version} loaded`]
      : engine.state === "loading"
        ? [Shield, "animate-pulse text-muted", "loading the engine"]
        : [ShieldAlert, "text-danger", `engine failed: ${engine.message}`];
  return (
    <span
      data-testid="version"
      title={`mcusim ${APP_VERSION} · ${state}`}
      className="flex h-8 items-center gap-1.5 px-2 text-xs whitespace-nowrap text-muted"
    >
      <Cpu size={14} aria-hidden />
      Version {APP_VERSION}
      <Icon size={14} className={tone} aria-hidden />
      <span className="sr-only">({state})</span>
    </span>
  );
}

const dockHere =
  "pointer-events-auto flex h-7 items-center gap-1 rounded-full border border-line px-2.5 text-xs text-fg hover:bg-raised";

/** Where a floating panel's tab was: a note and the way back. */
function FloatingNote(p: { icon: LucideIcon; label: string; onDock(): void }) {
  return (
    <DockEmpty
      icon={p.icon}
      action={
        <button type="button" onClick={p.onDock} className={dockHere}>
          <PanelBottom size={13} /> Dock it here
        </button>
      }
    >
      {p.label} is open in a floating window.
    </DockEmpty>
  );
}

/** An instrument's tab: its panel, or a note while it floats. */
function InstrumentPane({ tab }: { tab: InstrumentTab }) {
  if (tab.floating) return <FloatingNote icon={tab.icon} label={tab.label} onDock={tab.onDock} />;
  return (
    <div className="flex h-full flex-col gap-1.5">
      {tab.onOpenOnRun && (
        <label className="flex items-center justify-end gap-1.5 text-xs text-muted">
          <input
            type="checkbox"
            checked={tab.openOnRun}
            onChange={(e) => tab.onOpenOnRun!(e.target.checked)}
          />
          Open in a window on Run
        </label>
      )}
      <div className="min-h-0 flex-1">{tab.content}</div>
    </div>
  );
}
