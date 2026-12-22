"use client";

import {
  Activity,
  Crosshair,
  ExternalLink,
  Pause,
  Play,
  SlidersHorizontal,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { SCOPE_CHANNELS } from "@/editor/model";
import type { TraceBuffer } from "@/engine/trace";
import { measure, type Measurements } from "@/lib/measure";
import { formatSI } from "@/lib/units";
import { useZoomGestures } from "./useZoomGestures";
import { useViewHost } from "./viewHost";
import { useSize } from "./useSize";
import { useTheme } from "../useTheme";
import { DockEmpty } from "../DockEmpty";
import { IconButton } from "../ui";
import {
  columnPath,
  decimate,
  DIVS_X,
  DIVS_Y,
  extent,
  findTrigger,
  niceRange,
  niceStep,
  signalReader,
} from "./view";

/**
 * A signal on the scope and its colour slot (`--trace-<slot>`). Probed signals
 * have a `ProbeKey` as `key`, which is also their column unless `col` names it
 * (a part built from several engine elements).
 */
export interface Trace {
  key: string;
  slot: number;
  /** Buffer column (default: `key`). */
  col?: string;
  /** Column subtracted from `col` (a differential channel). */
  ref?: string;
  /** Display name (default from the key: `V(net)`, `I(part)`). */
  name?: string;
  /** Fixed scale per division (absent or 0: autoscale with the others of its unit). */
  div?: number;
  /** Added before drawing with a fixed scale (moves the trace up). */
  offset?: number;
  /** AC coupling: drawn without its mean over the window. */
  ac?: boolean;
}

/** Trigger: the window centres on the latest such crossing of trace `key`. */
export interface Trigger {
  key: string;
  level: number;
  rising: boolean;
}

/** Movement around zero that is solver noise, not a signal. */
const NOISE = { volts: 1e-9, amps: 1e-12 };

/** The scope's channels; a trace's `slot` is its channel (and colour). */
export const CHANNELS = SCOPE_CHANNELS;
export const MAX_TRACES = CHANNELS.length;

/** A channel's letter on a round badge in its colour, as its marker on the canvas shows it. */
export function ChannelBadge({ slot }: { slot: number }) {
  return (
    <span
      aria-hidden
      className="grid size-4 shrink-0 place-items-center rounded-full font-sans text-[10px] font-bold text-surface"
      style={{ background: `var(--trace-${slot})` }}
    >
      {CHANNELS[slot]}
    </span>
  );
}

interface Props {
  buffer: TraceBuffer;
  traces: Trace[];
  /** Default visible time span (simulated seconds). */
  span: number;
  /** Present when traces can be removed (probed signals). */
  onRemove?(key: string): void;
  onClear?(): void;
  trigger?: Trigger | null;
  /** Shown when there are no traces (a few words). */
  emptyHint?: string;
  /** Channel and trigger settings, shown under the toolbar while its settings button is on. */
  settings?: ReactNode;
  /** Present when the scope can move to its own window. */
  onPopOut?: () => void;
}

/** How the visible time window is chosen. */
interface TimeWindow {
  /** Time per division; null follows the circuit (`span / DIVS_X`). */
  div: number | null;
  /** Right edge in simulated time; null follows the newest sample. */
  end: number | null;
}

const colOf = (trace: Trace) => trace.col ?? trace.key;
const unitOf = (trace: Trace) => (colOf(trace).startsWith("i:") ? "A" : "V");
const nameOf = (trace: Trace) => {
  const c = trace.key;
  return trace.name ?? (c.startsWith("i:") ? `I(${c.slice(2)})` : `V(${c.slice(2)})`);
};
/** How far back the trigger search looks, in screen widths. */
const TRIGGER_LOOKBACK = 4;
const MARGIN = { left: 52, right: 52, top: 8, bottom: 20 };
/** From this width on, a scope in a window has room for its measurements beside the plot. */
const WIDE = 900;
/** Measurements refresh this often (ms); the plot redraws on every chunk. */
const STATS_MS = 250;

/** Oscilloscope over the live run's samples. */
export function Scope(props: Props) {
  const [win, setWin] = useState<TimeWindow>({ div: null, end: null });
  const [cursors, setCursors] = useState<[number, number] | null>(null);
  const [stats, setStats] = useState<Record<string, Measurements | null>>({});
  const [readout, setReadout] = useState<{ t: [number, number]; v: Record<string, [number, number]> } | null>(
    null,
  );
  const [triggered, setTriggered] = useState<boolean | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  /** Measurements shown or hidden by the user; null: by the room there is. */
  const [measures, setMeasures] = useState<boolean | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const { width } = useSize(root);
  const canvas = useRef<HTMLCanvasElement>(null);
  const div = win.div ?? niceStep(props.span / DIVS_X);
  const hold = win.end !== null;

  // The draw loop reads the latest props and view through this ref.
  const state = useRef({ ...props, div, win, cursors });
  useEffect(() => {
    state.current = { ...props, div, win, cursors };
  });
  const view = (s: typeof state.current) => ({
    div: s.div,
    heldEnd: s.win.end,
    cursors: s.cursors,
    trigger: s.trigger,
  });

  useEffect(() => {
    const el = canvas.current!;
    const win = el.ownerDocument.defaultView!;
    let frame = 0;
    let lastStats = 0;
    const draw = () => {
      frame = 0;
      const s = state.current;
      const now = win.performance.now();
      // Measurements cost more than the plot: compute them only when they are published.
      const publish = now - lastStats > STATS_MS;
      const result = render(el, win, s.buffer, s.traces, { ...view(s), withStats: publish });
      if (publish) {
        lastStats = now;
        setStats(result.stats);
        setReadout(result.readout);
        setTriggered(result.triggered);
      }
    };
    const request = () => (frame ||= win.requestAnimationFrame(draw));
    const off = props.buffer.subscribe(request);
    const ro = new win.ResizeObserver(request);
    ro.observe(el);
    request();
    return () => {
      off();
      ro.disconnect();
      if (frame) win.cancelAnimationFrame(frame);
    };
  }, [props.buffer]);

  // Redraw at once when the view or the theme (the canvas has its colours) changes, not only on
  // the next chunk.
  const { dark } = useTheme();
  useEffect(() => {
    const w = canvas.current!.ownerDocument.defaultView!;
    const id = w.requestAnimationFrame(() => {
      const s = state.current;
      render(canvas.current!, w, s.buffer, s.traces, view(s));
    });
    return () => w.cancelAnimationFrame(id);
  }, [div, win, cursors, props.traces, props.trigger, dark]);

  const zoom = (dir: 1 | -1, at = 0.5) => {
    const next = dir > 0 ? niceStep(div * 1.01) : prevStep(div);
    const end = win.end ?? props.buffer.end;
    // Keep the time under the pointer in place while held.
    const anchor = end - (1 - at) * div * DIVS_X;
    setWin({ div: next, end: win.end === null ? null : anchor + (1 - at) * next * DIVS_X });
  };
  // In the dock, hold and zoom live in the dock's bar.
  const hosted = useViewHost({
    held: hold,
    setHeld: (on) => setWin({ ...win, end: on ? props.buffer.end : null }),
    zoom,
    fit: () => setWin({ ...win, div: null }),
  });

  // In a window the plot comes first: a narrow one shows the numbers on request (or for the
  // cursors), below the plot.
  const beside = !hosted && width >= WIDE;
  const showMeasures = measures ?? (hosted || beside || cursors !== null);

  // Drag pans (and holds); with cursors on, dragging near one moves it.
  const drag = useRef<{ x: number; end: number; cursor: 0 | 1 | null } | null>(null);
  const fraction = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.min(
      1,
      Math.max(0, (e.clientX - r.left - MARGIN.left) / (r.width - MARGIN.left - MARGIN.right)),
    );
  };
  const onPointerDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const f = fraction(e);
    const near = cursors?.findIndex((c) => Math.abs(c - f) < 0.03);
    drag.current = {
      x: e.clientX,
      end: win.end ?? props.buffer.end,
      cursor: near !== undefined && near >= 0 ? (near as 0 | 1) : null,
    };
  };
  const pinching = useZoomGestures(canvas, zoom, {
    plainWheel: true,
    at: (el, x) => {
      const r = el.getBoundingClientRect();
      return Math.min(1, Math.max(0, (x - r.left - MARGIN.left) / (r.width - MARGIN.left - MARGIN.right)));
    },
  });
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (pinching.current) {
      drag.current = null;
      return;
    }
    if (d.cursor !== null && cursors) {
      const next: [number, number] = [...cursors];
      next[d.cursor] = fraction(e);
      setCursors(next);
    } else if (Math.abs(e.clientX - d.x) > 3) {
      const width = e.currentTarget.getBoundingClientRect().width - MARGIN.left - MARGIN.right;
      const end = d.end - ((e.clientX - d.x) / width) * div * DIVS_X;
      setWin({ ...win, end: Math.min(end, props.buffer.end) });
    }
  };

  return (
    <div ref={root} className="flex h-full min-h-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1">
        {props.traces.map((trace) => (
          <span
            key={trace.key}
            className="flex h-7 items-center gap-1.5 rounded-md border border-line pr-0.5 pl-2 font-mono text-xs"
            style={{ color: `var(--trace-${trace.slot})` }}
            data-channel={CHANNELS[trace.slot]}
          >
            <ChannelBadge slot={trace.slot} />
            {nameOf(trace)}
            {trace.div ? <span className="text-muted">{formatSI(trace.div, unitOf(trace))}/div</span> : null}
            {trace.ac && <span className="text-muted">AC</span>}
            {props.onRemove ? (
              <button
                type="button"
                aria-label={`Remove ${nameOf(trace)}`}
                className="grid size-6 place-items-center rounded text-muted hover:bg-raised hover:text-fg"
                onClick={() => props.onRemove!(trace.key)}
              >
                <X size={12} />
              </button>
            ) : (
              <span className="w-1.5" />
            )}
          </span>
        ))}
        <div className="ml-auto flex items-center gap-0.5">
          {props.trigger && triggered !== null && (
            <span
              data-testid="trigger-status"
              className={`mr-1 font-mono text-xs ${triggered ? "text-accent-ink" : "text-muted"}`}
              title={triggered ? "Triggered" : "No trigger in view: free running"}
            >
              {triggered ? "TRIG'D" : "AUTO"}
            </span>
          )}
          <select
            aria-label="Time per division"
            value={win.div === null ? "auto" : String(win.div)}
            onChange={(e) =>
              setWin({ ...win, div: e.target.value === "auto" ? null : Number(e.target.value) })
            }
            className="h-8 rounded-md bg-raised px-1.5 font-mono text-xs text-muted outline-none hover:text-fg"
          >
            <option value="auto">auto ({formatSI(niceStep(props.span / DIVS_X), "s")}/div)</option>
            {TIME_DIVS.map((d) => (
              <option key={d} value={String(d)}>
                {formatSI(d, "s")}/div
              </option>
            ))}
          </select>
          {!hosted && (
            <IconButton
              label={hold ? "Follow live (hold off)" : "Hold"}
              active={hold}
              onClick={() => setWin({ ...win, end: hold ? null : props.buffer.end })}
            >
              {hold ? <Play size={15} /> : <Pause size={15} />}
            </IconButton>
          )}
          <IconButton
            label="Cursors"
            active={cursors !== null}
            onClick={() => setCursors(cursors ? null : [1 / 3, 2 / 3])}
          >
            <Crosshair size={15} />
          </IconButton>
          {!hosted && props.traces.length > 0 && (
            <IconButton label="Measurements" active={showMeasures} onClick={() => setMeasures(!showMeasures)}>
              <Table2 size={15} />
            </IconButton>
          )}
          {props.settings && (
            <IconButton
              label="Channel and trigger settings"
              active={showSettings}
              onClick={() => setShowSettings(!showSettings)}
            >
              <SlidersHorizontal size={15} />
            </IconButton>
          )}
          {props.onClear && (
            <IconButton
              label="Remove all traces"
              disabled={props.traces.length === 0}
              onClick={props.onClear}
            >
              <Trash2 size={15} />
            </IconButton>
          )}
          {props.onPopOut && (
            <IconButton label="Open in a new window" onClick={props.onPopOut}>
              <ExternalLink size={15} />
            </IconButton>
          )}
        </div>
      </div>
      {showSettings && props.settings}
      <div
        className={`flex min-h-0 flex-1 gap-2 ${hosted ? "flex-col md:flex-row" : beside ? "" : "flex-col"}`}
      >
        <div className="relative min-h-24 min-w-0 flex-1">
          <canvas
            ref={canvas}
            data-testid="scope"
            className="absolute inset-0 h-full w-full touch-none rounded-md bg-surface"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={() => (drag.current = null)}
            onDoubleClick={() => setWin({ ...win, end: null })}
          />
          {(props.traces.length === 0 || props.buffer.length === 0) && (
            <DockEmpty icon={Activity} overlay>
              {props.traces.length === 0 ? (props.emptyHint ?? "Add probes (P)") : "Run (Space)"}
            </DockEmpty>
          )}
        </div>
        {props.traces.length > 0 && showMeasures && (
          <MeasureTable
            className={hosted ? "md:w-[26rem]" : beside ? "w-[26rem]" : "max-h-1/2"}
            traces={props.traces}
            stats={stats}
            readout={cursors ? readout : null}
          />
        )}
      </div>
    </div>
  );
}

const TIME_DIVS: number[] = [];
for (let e = -7; e <= 0; e++) for (const m of [1, 2, 5]) TIME_DIVS.push(Number((m * 10 ** e).toPrecision(1)));

/** The 1-2-5 step below `x`. */
function prevStep(x: number) {
  return niceStep(x / 2.6);
}

function MeasureTable(p: {
  className: string;
  traces: Trace[];
  stats: Record<string, Measurements | null>;
  readout: { t: [number, number]; v: Record<string, [number, number]> } | null;
}) {
  const cols = p.readout ? ["C1", "C2", "Δ"] : ["Min", "Max", "Avg", "RMS", "Freq"];
  return (
    <div className={`shrink-0 overflow-auto ${p.className}`}>
      <table className="w-full font-mono text-xs tabular-nums">
        <thead className="text-muted">
          <tr>
            <th className="py-0.5 pr-2 text-left font-normal">
              {p.readout ? `Δt ${formatSI(p.readout.t[1] - p.readout.t[0], "s", 3)}` : "visible"}
            </th>
            {cols.map((c) => (
              <th key={c} className="px-1 py-0.5 text-right font-normal">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {p.traces.map((trace) => {
            const u = unitOf(trace);
            const m = p.stats[trace.key];
            const cells = p.readout
              ? (() => {
                  const [a, b] = p.readout.v[trace.key] ?? [NaN, NaN];
                  return [a, b, b - a].map((x) => (Number.isFinite(x) ? formatSI(x, u, 3) : "–"));
                })()
              : m
                ? [
                    formatSI(m.min, u, 3),
                    formatSI(m.max, u, 3),
                    formatSI(m.avg, u, 3),
                    formatSI(m.rms, u, 3),
                    m.freq === null ? "–" : formatSI(m.freq, "Hz", 3),
                  ]
                : cols.map(() => "–");
            return (
              <tr key={trace.key}>
                <td className="py-0.5 pr-2" style={{ color: `var(--trace-${trace.slot})` }}>
                  <span className="flex items-center gap-1.5">
                    <ChannelBadge slot={trace.slot} />
                    {nameOf(trace)}
                  </span>
                </td>
                {cells.map((c, i) => (
                  <td key={i} className="px-1 py-0.5 text-right whitespace-nowrap">
                    {c}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {p.readout && (
        <p className="mt-1 font-mono text-xs text-muted">
          1/Δt = {formatSI(1 / Math.abs(p.readout.t[1] - p.readout.t[0]), "Hz", 3)}
        </p>
      )}
    </div>
  );
}

/**
 * Draw the plot; returns the visible window's measurements (with `withStats`)
 * and the cursor readout. Voltages scale on the left axis, currents on the right.
 */
function render(
  el: HTMLCanvasElement,
  view: Window & typeof globalThis,
  buffer: TraceBuffer,
  traces: Trace[],
  {
    div,
    heldEnd,
    cursors,
    trigger,
    withStats = false,
  }: {
    div: number;
    heldEnd: number | null;
    cursors: [number, number] | null;
    trigger?: Trigger | null;
    withStats?: boolean;
  },
) {
  const dpr = view.devicePixelRatio || 1;
  const [w, h] = [el.clientWidth, el.clientHeight];
  if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
    el.width = Math.round(w * dpr);
    el.height = Math.round(h * dpr);
  }
  const ctx = el.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const css = view.getComputedStyle(el);
  const color = (name: string) => css.getPropertyValue(name).trim();
  // Empty: a clean area for the empty-state hint.
  if (traces.length === 0) return { stats: {}, readout: null, triggered: null };

  const plot = {
    x: MARGIN.left,
    y: MARGIN.top,
    w: Math.max(10, w - MARGIN.left - MARGIN.right),
    h: Math.max(10, h - MARGIN.top - MARGIN.bottom),
  };
  // Following live with a trigger: centre the latest crossing that has half a screen after it.
  const width = div * DIVS_X;
  let t1 = heldEnd ?? buffer.end;
  let triggered: boolean | null = null;
  const tt = trigger && traces.find((trace) => trace.key === trigger.key);
  if (tt && heldEnd === null) {
    const latest = buffer.end - width / 2;
    const at = findTrigger(
      buffer,
      colOf(tt),
      tt.ref,
      trigger!.level,
      trigger!.rising,
      latest - TRIGGER_LOOKBACK * width,
      latest,
      Math.max(Math.abs(trigger!.level) * 0.01, 1e-3),
    );
    triggered = at !== null;
    if (at !== null) t1 = at + width / 2;
  }
  const t0 = t1 - width;
  const cols = Math.max(1, Math.floor(plot.w));

  // Grid.
  ctx.lineWidth = 1;
  ctx.strokeStyle = color("--plot-grid");
  ctx.beginPath();
  for (let i = 0; i <= DIVS_X; i++) {
    const x = Math.round(plot.x + (plot.w * i) / DIVS_X) + 0.5;
    ctx.moveTo(x, plot.y);
    ctx.lineTo(x, plot.y + plot.h);
  }
  for (let j = 0; j <= DIVS_Y; j++) {
    const y = Math.round(plot.y + (plot.h * j) / DIVS_Y) + 0.5;
    ctx.moveTo(plot.x, y);
    ctx.lineTo(plot.x + plot.w, y);
  }
  ctx.stroke();

  ctx.font = "10px ui-monospace, Menlo, Consolas, monospace";
  ctx.fillStyle = color("--muted");
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillText(formatSI(t0, "s", 4), plot.x, plot.y + plot.h + 5);
  ctx.textAlign = "right";
  ctx.fillText(formatSI(t1, "s", 4), plot.x + plot.w, plot.y + plot.h + 5);
  ctx.textAlign = "center";
  ctx.fillText(`${formatSI(div, "s")}/div`, plot.x + plot.w / 2, plot.y + plot.h + 5);

  const data = traces.map((trace) => {
    const d = decimate(buffer, colOf(trace), t0, t1, cols, trace.ref);
    if (trace.ac) {
      // AC coupling: remove the mean over the window (of the column centres).
      let [sum, n] = [0, 0];
      for (let x = 0; x < cols; x++) {
        if (Number.isNaN(d.lo[x])) continue;
        sum += (d.lo[x] + d.hi[x]) / 2;
        n++;
      }
      const mean = n ? sum / n : 0;
      for (const a of [d.lo, d.hi, d.first, d.last]) for (let x = 0; x < cols; x++) a[x] -= mean;
    }
    return { t: trace, ...d };
  });
  const stats: Record<string, Measurements | null> = {};

  const drawTrace = (d: (typeof data)[number], yOf: (v: number) => number) => {
    ctx.strokeStyle = color(`--trace-${d.t.slot}`);
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    ctx.beginPath();
    let started = false;
    for (let x = 0; x < cols; x++) {
      if (Number.isNaN(d.lo[x])) continue;
      const px = plot.x + x + 0.5;
      for (const v of columnPath(d.lo[x], d.hi[x], d.first[x], d.last[x])) {
        if (!started) ctx.moveTo(px, yOf(v));
        else ctx.lineTo(px, yOf(v));
        started = true;
      }
    }
    ctx.stroke();
  };

  // Channels with a fixed scale: zero at the centre plus their offset, a marker at the left edge.
  for (const d of data.filter((d) => d.t.div)) {
    const scale = d.t.div!;
    const off = d.t.offset ?? 0;
    const yOf = (v: number) => plot.y + plot.h * (0.5 - (v + off) / (scale * DIVS_Y));
    drawTrace(d, yOf);
    const y0 = Math.min(plot.y + plot.h, Math.max(plot.y, yOf(0)));
    ctx.fillStyle = color(`--trace-${d.t.slot}`);
    ctx.beginPath();
    ctx.moveTo(plot.x - 1, y0);
    ctx.lineTo(plot.x - 9, y0 - 5);
    ctx.lineTo(plot.x - 9, y0 + 5);
    ctx.fill();
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(nameOf(d.t), plot.x - 11, y0);
  }

  for (const unit of ["V", "A"] as const) {
    const group = data.filter((d) => unitOf(d.t) === unit && !d.t.div);
    if (group.length === 0) continue;
    const [lo, hi] = group.reduce<[number, number]>(
      ([a, b], d) => {
        const [x, y] = extent(d.lo, d.hi);
        return [Math.min(a, x), Math.max(b, y)];
      },
      [Infinity, -Infinity],
    );
    const range = niceRange(lo, hi);
    const yOf = (v: number) => plot.y + plot.h * (1 - (v - range.min) / (range.max - range.min));

    // Axis labels: voltages left, currents right.
    ctx.fillStyle = color("--muted");
    ctx.textBaseline = "middle";
    ctx.textAlign = unit === "V" ? "right" : "left";
    for (let j = 0; j <= DIVS_Y; j += 2) {
      const v = range.min + j * range.div;
      const x = unit === "V" ? plot.x - 4 : plot.x + plot.w + 4;
      ctx.fillText(formatSI(Math.abs(v) < range.div * 1e-6 ? 0 : v, unit, 3), x, yOf(v));
    }

    for (const d of group) drawTrace(d, yOf);
  }

  // Trigger point: a mark at the top of the centre line.
  if (triggered) {
    const x = Math.round(plot.x + plot.w / 2) + 0.5;
    ctx.fillStyle = color("--accent");
    ctx.beginPath();
    ctx.moveTo(x - 5, plot.y);
    ctx.lineTo(x + 5, plot.y);
    ctx.lineTo(x, plot.y + 7);
    ctx.fill();
  }

  // Measurements use every sample in view, not the decimated columns.
  if (withStats) {
    const i0 = buffer.indexAt(t0);
    const i1 = buffer.indexAt(t1 + 1e-15);
    const n = Math.max(0, i1 - i0);
    const ts = new Float64Array(n);
    const time = buffer.reader();
    for (let i = 0; i < n; i++) ts[i] = time(i0 + i);
    for (const trace of traces) {
      const vs = new Float64Array(n);
      const value = signalReader(buffer, colOf(trace), trace.ref);
      for (let i = 0; i < n; i++) vs[i] = value(i0 + i);
      stats[trace.key] = measure(ts, vs, trace.key.startsWith("i:") ? NOISE.amps : NOISE.volts);
    }
  }

  let readout: { t: [number, number]; v: Record<string, [number, number]> } | null = null;
  if (cursors) {
    const times = cursors.map((f) => t0 + f * (t1 - t0)) as [number, number];
    ctx.strokeStyle = color("--fg");
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    cursors.forEach((f, i) => {
      const x = Math.round(plot.x + f * plot.w) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, plot.y);
      ctx.lineTo(x, plot.y + plot.h);
      ctx.stroke();
      ctx.fillStyle = color("--fg");
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(`C${i + 1}`, x + 3, plot.y + 2);
    });
    ctx.setLineDash([]);
    readout = {
      t: times,
      v: Object.fromEntries(
        traces.map((trace) => [
          trace.key,
          times.map(
            (x) => buffer.sample(colOf(trace), x) - (trace.ref ? buffer.sample(trace.ref, x) : 0),
          ) as [number, number],
        ]),
      ),
    };
  }
  return { stats, readout, triggered };
}
