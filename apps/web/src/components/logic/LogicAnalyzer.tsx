"use client";

import { Cpu, Pause, Play, SlidersHorizontal, Table2, Trash2, X } from "lucide-react";
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { TraceBuffer } from "@/engine/trace";
import { formatSI } from "@/lib/units";
import { niceStep, DIVS_X } from "../scope/view";
import { DockEmpty } from "../DockEmpty";
import { IconButton } from "../ui";
import { useZoomGestures } from "../scope/useZoomGestures";
import { useViewHost, ViewHost } from "../scope/viewHost";
import { useSize } from "../scope/useSize";
import { useTheme } from "../useTheme";
import { GROUND_NET } from "@/editor/netlist";
import type { Annotation } from "@/lib/decoders";
import {
  busValue,
  cmosThresholds,
  digitize,
  edgeStats,
  levelAt,
  type Digital,
  type EdgeStats,
  type Thresholds,
} from "./analyzer";

export const MAX_CHANNELS = 16;

export interface LogicAnalyzerProps {
  buffer: TraceBuffer;
  /** Nets shown, first channel = bus bit 0. */
  channels: string[];
  /** Nets that can be added (with `onAdd`). */
  nets?: string[];
  /** Default visible time span (simulated seconds). */
  span: number;
  /** Present when channels are picked here (the dock's analyser); a part's follow its wiring. */
  onAdd?(net: string): void;
  onRemove?(net: string): void;
  onClear?(): void;
  /** Channel names (default: the nets), e.g. a part's pin names. */
  labels?: string[];
  /** Thresholds kept by the caller (a part's parameters); otherwise kept here. */
  thresholds?: Thresholds;
  onThresholds?(thresholds: Thresholds): void;
  /** Logic supply that sets the thresholds kept here until the user edits them (V, default 5). */
  supply?: number;
  /** Protocol decoder over the shown channels (by index); its annotations are drawn on their rows. */
  decode?(channels: Digital[], t0: number, t1: number): Annotation[];
  /** Decoder settings, shown under the toolbar while its button is on. */
  settings?: ReactNode;
}

/** Channel row height; in a window the rows grow to fill it, up to `MAX_ROW`. */
const ROW = 26;
const MAX_ROW = 72;
const LEFT = 8;
/** From this width on, an analyzer in a window shows its measurements beside the traces. */
const WIDE = 720;
/** Stats refresh this often (ms); the plot redraws on every chunk. */
const STATS_MS = 250;
const TIME_DIVS: number[] = [];
for (let e = -8; e <= 0; e++) for (const m of [1, 2, 5]) TIME_DIVS.push(Number((m * 10 ** e).toPrecision(1)));

interface Summary {
  stats: Record<string, EdgeStats>;
  levels: (boolean | null)[];
  /** Decoded in the window. */
  notes: Annotation[];
}

/** Row height that spreads `n` channels over `height` pixels. */
const rowHeight = (height: number, n: number) =>
  Math.min(MAX_ROW, Math.max(ROW, Math.floor((height - 2) / Math.max(1, n))));

/** Logic analyzer over the live run's net voltages. */
export function LogicAnalyzer(props: LogicAnalyzerProps) {
  const [ownTh, setOwnTh] = useState<Thresholds | null>(null);
  // One object per pair of values: the redraw effect below depends on it.
  const { low, high } = props.thresholds ?? ownTh ?? cmosThresholds(props.supply ?? 5);
  const th = useMemo(() => ({ low, high }), [low, high]);
  const setTh = props.onThresholds ?? setOwnTh;
  const [div, setDiv] = useState<number | null>(null);
  const [heldEnd, setHeldEnd] = useState<number | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  /** Measurements shown or hidden by the user; null: by the room there is. */
  const [measures, setMeasures] = useState<boolean | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const { width } = useSize(root);
  const area = useRef<HTMLDivElement>(null);
  const { height } = useSize(area);
  const [summary, setSummary] = useState<Summary>({ stats: {}, levels: [], notes: [] });
  const canvas = useRef<HTMLCanvasElement>(null);
  const perDiv = div ?? niceStep(props.span / DIVS_X);

  const hosted = useContext(ViewHost) !== null;
  const row = hosted ? ROW : rowHeight(height, props.channels.length);

  const state = useRef({ ...props, th, perDiv, heldEnd, row });
  useEffect(() => {
    state.current = { ...props, th, perDiv, heldEnd, row };
  });

  useEffect(() => {
    const el = canvas.current!;
    const view = el.ownerDocument.defaultView!;
    let frame = 0;
    let lastStats = 0;
    const draw = () => {
      frame = 0;
      const s = state.current;
      const result = render(el, view, s.buffer, s.channels, s.th, s.perDiv, s.heldEnd, s.row, s.decode);
      const now = view.performance.now();
      if (now - lastStats > STATS_MS) {
        lastStats = now;
        setSummary(result);
      }
    };
    const request = () => (frame ||= view.requestAnimationFrame(draw));
    const off = props.buffer.subscribe(request);
    const ro = new view.ResizeObserver(request);
    ro.observe(el);
    request();
    return () => {
      off();
      ro.disconnect();
      if (frame) view.cancelAnimationFrame(frame);
    };
  }, [props.buffer]);

  // Redraw at once when the view or the theme (the canvas has its colours) changes.
  const { dark } = useTheme();
  useEffect(() => {
    const view = canvas.current!.ownerDocument.defaultView!;
    const id = view.requestAnimationFrame(() => {
      const s = state.current;
      setSummary(
        render(canvas.current!, view, s.buffer, s.channels, s.th, s.perDiv, s.heldEnd, s.row, s.decode),
      );
    });
    return () => view.cancelAnimationFrame(id);
  }, [perDiv, heldEnd, th, row, props.channels, props.decode, dark]);

  const zoom = (dir: 1 | -1, at = 0.5) => {
    const next = dir > 0 ? niceStep(perDiv * 1.01) : niceStep(perDiv / 2.6);
    if (next === perDiv) return;
    setDiv(next);
    // While held, keep the time under the pointer in place.
    if (heldEnd !== null) {
      const t = heldEnd - (1 - at) * perDiv * DIVS_X;
      setHeldEnd(t + (1 - at) * next * DIVS_X);
    }
  };
  // Ctrl/⌘ + wheel or a pinch changes the time per division (the wheel alone scrolls the rows).
  useZoomGestures(canvas, zoom);
  // In the dock, hold and zoom live in the dock's bar.
  useViewHost({
    held: heldEnd !== null,
    setHeld: (on) => setHeldEnd(on ? props.buffer.end : null),
    zoom,
    fit: () => setDiv(null),
  });

  // In a narrow window the traces come first: only the levels stay beside them.
  const showMeasures = measures ?? (hosted || width >= WIDE);

  const bus = busValue(summary.levels);
  const free = (props.nets ?? []).filter((n) => !props.channels.includes(n));
  const thresholdInput = (key: keyof Thresholds, label: string) => (
    <label className="flex items-center gap-1 text-xs text-muted">
      {label}
      <input
        type="number"
        step={0.1}
        aria-label={`${label} threshold (V)`}
        value={th[key]}
        onChange={(e) => {
          const v = Number(e.target.value);
          const next = { ...th, [key]: v };
          if (Number.isFinite(v) && next.low <= next.high) setTh(next);
        }}
        className="h-7 w-14 rounded-md bg-raised px-1.5 font-mono text-xs text-fg outline-none"
      />
      V
    </label>
  );

  return (
    <div ref={root} className="flex h-full min-h-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        {props.onAdd && (
          <select
            aria-label="Add channel"
            value=""
            disabled={free.length === 0 || props.channels.length >= MAX_CHANNELS}
            onChange={(e) => e.target.value && props.onAdd!(e.target.value)}
            className="h-8 rounded-md bg-raised px-1.5 text-xs text-muted outline-none hover:text-fg"
          >
            <option value="">Add channel…</option>
            {free.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        )}
        {thresholdInput("low", "Low ≤")}
        {thresholdInput("high", "High ≥")}
        <span className="font-mono text-xs text-muted" data-testid="logic-bus">
          {props.channels.length > 1 &&
            (bus === null
              ? "bus –"
              : `bus 0x${bus
                  .toString(16)
                  .toUpperCase()
                  .padStart(Math.ceil(props.channels.length / 4), "0")} (${bus})`)}
        </span>
        <div className="ml-auto flex items-center gap-0.5">
          <select
            aria-label="Logic time per division"
            value={div === null ? "auto" : String(div)}
            onChange={(e) => setDiv(e.target.value === "auto" ? null : Number(e.target.value))}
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
              label={heldEnd !== null ? "Follow live (hold off)" : "Hold"}
              active={heldEnd !== null}
              onClick={() => setHeldEnd(heldEnd !== null ? null : props.buffer.end)}
            >
              {heldEnd !== null ? <Play size={15} /> : <Pause size={15} />}
            </IconButton>
          )}
          {!hosted && props.channels.length > 0 && (
            <IconButton label="Measurements" active={showMeasures} onClick={() => setMeasures(!showMeasures)}>
              <Table2 size={15} />
            </IconButton>
          )}
          {props.settings && (
            <IconButton
              label="Protocol decoder"
              active={showSettings}
              onClick={() => setShowSettings(!showSettings)}
            >
              <SlidersHorizontal size={15} />
            </IconButton>
          )}
          {props.onClear && (
            <IconButton
              label="Remove all channels"
              disabled={props.channels.length === 0}
              onClick={props.onClear}
            >
              <Trash2 size={15} />
            </IconButton>
          )}
        </div>
      </div>
      {showSettings && props.settings}
      <div ref={area} className="flex min-h-0 flex-1 gap-2 overflow-y-auto">
        <ul className="shrink-0 pt-px font-mono text-xs" aria-label="Logic channels">
          {props.channels.map((n, k) => (
            <li
              key={`${k}:${n}`}
              style={{ height: row }}
              className="flex items-center gap-1"
              data-channel={n}
            >
              <span
                aria-hidden
                className="grid size-4 shrink-0 place-items-center rounded-sm bg-probe-logic font-sans text-[10px] font-bold text-surface"
              >
                {k}
              </span>
              <span className="w-16 truncate" title={props.labels ? `${props.labels[k]}: ${n}` : n}>
                {props.labels?.[k] ?? n}
              </span>
              {props.onRemove && (
                <button
                  type="button"
                  aria-label={`Remove channel ${n}`}
                  className="grid size-5 place-items-center rounded text-muted hover:bg-raised hover:text-fg"
                  onClick={() => props.onRemove!(n)}
                >
                  <X size={11} />
                </button>
              )}
            </li>
          ))}
        </ul>
        <div
          className="relative min-w-0 flex-1"
          style={{ minHeight: Math.max(row * props.channels.length, 64) }}
        >
          <canvas
            ref={canvas}
            data-testid="logic"
            className="absolute inset-0 h-full w-full touch-pan-y rounded-md bg-surface"
          />
          {(props.channels.length === 0 || props.buffer.length === 0) && (
            <DockEmpty icon={Cpu} overlay>
              {props.channels.length > 0
                ? "Run (Space)"
                : props.onAdd
                  ? "Add channels (Shift+P)"
                  : "No channels"}
            </DockEmpty>
          )}
        </div>
        {props.channels.length > 0 && (
          <table
            className="shrink-0 self-start font-mono text-xs tabular-nums"
            aria-label="Logic measurements"
          >
            <tbody>
              {props.channels.map((n, k) => {
                const s = summary.stats[n];
                const level = summary.levels[k];
                return (
                  <tr key={`${k}:${n}`} style={{ height: row }} data-channel={n}>
                    <td className="px-1 text-center" data-level={level === null ? "?" : level ? 1 : 0}>
                      {level === null ? "?" : level ? "1" : "0"}
                    </td>
                    {showMeasures && (
                      <>
                        <td className="px-1 text-right">{s?.freq ? formatSI(s.freq, "Hz", 3) : "–"}</td>
                        <td className="px-1 text-right">
                          {s?.duty !== null && s ? `${(100 * s.duty).toFixed(1)} %` : "–"}
                        </td>
                        <td className="px-1 text-right text-muted">
                          {s ? `↑${s.rising} ↓${s.falling}` : ""}
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {props.decode && (
        <p
          className="max-h-12 shrink-0 overflow-y-auto font-mono text-xs break-words text-muted"
          aria-label="Decoded"
          data-testid="logic-decoded"
        >
          {summary.notes.length ? summary.notes.map((n) => n.text).join("  ") : "Nothing decoded in view."}
        </p>
      )}
    </div>
  );
}

/** Draw one row per channel; returns the window's stats and the newest levels. */
function render(
  el: HTMLCanvasElement,
  view: Window & typeof globalThis,
  buffer: TraceBuffer,
  channels: string[],
  thresholds: Thresholds,
  perDiv: number,
  heldEnd: number | null,
  row: number,
  decode?: LogicAnalyzerProps["decode"],
): Summary {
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
  if (channels.length === 0) return { stats: {}, levels: [], notes: [] };
  const t1 = heldEnd ?? buffer.end;
  const t0 = t1 - perDiv * DIVS_X;
  const width = w - 2 * LEFT;
  const x = (t: number) => LEFT + ((t - t0) / (t1 - t0)) * width;

  // Time grid.
  ctx.strokeStyle = color("--plot-grid");
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let k = 0; k <= DIVS_X; k++) {
    const gx = Math.round(LEFT + (k * width) / DIVS_X) + 0.5;
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, h);
  }
  ctx.stroke();

  const stats: Summary["stats"] = {};
  const levels: Summary["levels"] = [];
  // Ground has no column: it is a steady low.
  const digital = channels.map((net): Digital =>
    net === GROUND_NET ? { start: false, edges: [] } : digitize(buffer, `v:${net}`, t0, t1, thresholds),
  );
  channels.forEach((net, k) => {
    const d = digital[k];
    stats[net] = edgeStats(d, Math.max(t0, buffer.start), t1);
    levels.push(levelAt(d, t1));
    const [hi, lo] = [k * row + 5, k * row + row - 5];
    ctx.strokeStyle = color("--probe-logic");
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let level = d.start;
    let at = Math.max(t0, buffer.start);
    const y = (l: boolean | null) => (l ? hi : lo);
    // Undecided stretches (no data yet, or between the thresholds) stay blank.
    const segment = (to: number) => {
      if (level === null) return;
      ctx.moveTo(x(at), y(level));
      ctx.lineTo(x(to), y(level));
    };
    for (const e of d.edges) {
      segment(e.t);
      ctx.moveTo(x(e.t), hi);
      ctx.lineTo(x(e.t), lo);
      [level, at] = [e.high, e.t];
    }
    if (buffer.length > 0) segment(t1);
    ctx.stroke();
  });
  const notes = decode && buffer.length > 0 ? decode(digital, Math.max(t0, buffer.start), t1) : [];
  drawNotes(ctx, notes, row, x, color);
  return { stats, levels, notes };
}

/** Annotations as labelled boxes over their rows (a mark for instants such as I2C start). */
function drawNotes(
  ctx: CanvasRenderingContext2D,
  notes: Annotation[],
  row: number,
  x: (t: number) => number,
  color: (name: string) => string,
) {
  ctx.font = "10px ui-monospace, monospace";
  ctx.textBaseline = "middle";
  for (const n of notes) {
    const [a, b] = [x(n.t0), Math.max(x(n.t1), x(n.t0) + 2)];
    const top = n.row * row + 3;
    const fill = n.error ? color("--danger") || "#c0392b" : color("--accent");
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = fill;
    ctx.fillRect(a, top, b - a, row - 6);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = fill;
    ctx.lineWidth = 1;
    ctx.strokeRect(a + 0.5, top + 0.5, b - a - 1, row - 7);
    // The label only where it fits (or for instants, beside the mark).
    const w = ctx.measureText(n.text).width;
    const mid = top + (row - 6) / 2;
    const tx = b - a > w + 6 ? (a + b) / 2 - w / 2 : n.t0 === n.t1 ? b + 2 : null;
    if (tx === null) continue;
    // On a plate of the background, so the waveform under it does not garble it.
    ctx.fillStyle = color("--surface") || "#fff";
    ctx.fillRect(tx - 2, mid - 6, w + 4, 12);
    ctx.fillStyle = color("--fg") || fill;
    ctx.fillText(n.text, tx, mid);
  }
}
