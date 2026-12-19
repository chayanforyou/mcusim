"use client";

import { Send, Trash2 } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";
import type { Part } from "@/editor/model";
import { GROUND_NET } from "@/editor/netlist";
import type { TraceBuffer } from "@/engine/trace";
import { decodeUart, frameBits } from "@/lib/uart";
import { terminalLine, terminalTx } from "@/parts/terminal";
import { digitize } from "../logic/analyzer";
import { ENDINGS, toBytes } from "../SerialMonitor";
import { IconButton } from "../ui";
import { wiredNets } from "./ScopePanels";

/** Received bytes kept per terminal. */
const KEEP = 64 * 1024;
/** Frames the panel lets the engine queue ahead of simulated time (its queue holds 256). */
const AHEAD = 128;
const REFRESH_MS = 100;

/** A terminal's state for one run: survives the panel being closed or redocked. */
export interface TermSession {
  rx: number[];
  /** Frames with a parity or framing error. */
  errors: number;
  /** Decoding continues from here (simulated s). */
  resume: number;
  /** Typed bytes not yet handed to the engine (held by CTS or the queue limit). */
  queue: number[];
  /** Estimated end of the last byte handed to the engine. */
  sentUntil: number;
  /** The buffer's `epoch` this state belongs to. */
  epoch: number;
}

const sessions = new WeakMap<TraceBuffer, Map<string, TermSession>>();
const fresh = (epoch = 0): TermSession => ({ rx: [], errors: 0, resume: 0, queue: [], sentUntil: 0, epoch });

export function termSession(buffer: TraceBuffer, id: string): TermSession {
  let m = sessions.get(buffer);
  if (!m) sessions.set(buffer, (m = new Map()));
  let s = m.get(id);
  if (!s) m.set(id, (s = fresh(buffer.epoch)));
  return s;
}

/**
 * Bring `s` up to the buffer's latest sample: decode RX, then hand queued
 * bytes to `send` while CTS allows and the engine's queue has room.
 * Returns whether anything changed.
 */
export function pumpTerminal(
  s: TermSession,
  part: Part,
  nets: (string | null)[],
  buffer: TraceBuffer,
  send: ((byte: number) => void) | null,
): boolean {
  const n = buffer.length;
  if (n === 0) return false;
  const now = buffer.time(n - 1);
  const l = terminalLine(part);
  let changed = false;
  if (buffer.epoch !== s.epoch) {
    // A new run: start over (typed bytes not yet sent still go out).
    Object.assign(s, fresh(buffer.epoch), { queue: s.queue });
    changed = true;
  }
  const [rx, , , cts] = nets;
  if (rx && rx !== GROUND_NET && buffer.has(`v:${rx}`)) {
    const th = { low: 0.3 * l.high, high: 0.7 * l.high };
    const d = digitize(buffer, `v:${rx}`, Math.max(s.resume, buffer.time(0)), now, th);
    const { frames, resume } = decodeUart(d, s.resume, now, l);
    if (frames.length) {
      s.rx.push(...frames.map((f) => f.value));
      if (s.rx.length > KEEP) s.rx.splice(0, s.rx.length - KEEP);
      s.errors += frames.filter((f) => f.error).length;
      changed = true;
    }
    s.resume = resume;
  }
  if (send && s.queue.length) {
    const v = cts && buffer.has(`v:${cts}`) ? buffer.value(`v:${cts}`, n - 1) : null;
    const clear = v === null || (l.invert ? v > l.high / 2 : v < l.high / 2);
    const frame = frameBits(l) / l.baud;
    while (clear && s.queue.length && Math.max(s.sentUntil, now) - now < AHEAD * frame) {
      send(s.queue.shift()!);
      s.sentUntil = Math.max(s.sentUntil, now) + frame;
      changed = true;
    }
  }
  return changed;
}

/** Forget what was received. */
export function clearTerminal(s: TermSession) {
  s.rx = [];
  s.errors = 0;
}

/** Queue typed bytes for sending. */
export function typeTerminal(s: TermSession, bytes: number[]) {
  s.queue.push(...bytes);
}

/** Received bytes as text, with control characters other than line breaks and tabs shown as hex. */
export function rxText(bytes: number[], hex: boolean): string {
  if (hex) return bytes.map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
  return bytes
    .map((b) =>
      b === 10 || b === 9 || (b >= 32 && b !== 127)
        ? String.fromCharCode(b)
        : b === 13
          ? ""
          : `[${b.toString(16).padStart(2, "0")}]`,
    )
    .join("");
}

interface Props {
  part: Part;
  nets: Record<string, string[]>;
  buffer: TraceBuffer;
  running: boolean;
  setInput(element: string, index: number, value: number): void;
}

/** Virtual terminal panel: what arrived on RX, and a line to send on TX. */
export function TerminalPanel({ part, nets, buffer, running, setInput }: Props) {
  const wired = wiredNets(part, nets);
  const session = termSession(buffer, part.id);
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  const [text, setText] = useState("");
  const [ending, setEnding] = useState<string>("\r\n");
  const [hex, setHex] = useState(false);
  const out = useRef<HTMLPreElement>(null);
  const canSend = running && !!wired[1];

  const latest = useRef({ part, wired, setInput, canSend });
  useEffect(() => {
    latest.current = { part, wired, setInput, canSend };
  });

  useEffect(() => {
    const tick = () => {
      const c = latest.current;
      const send = c.canSend ? (b: number) => c.setInput(terminalTx(c.part.id), 0, b) : null;
      if (pumpTerminal(session, c.part, c.wired, buffer, send)) redraw();
    };
    tick();
    if (!running) return;
    const timer = setInterval(tick, REFRESH_MS);
    return () => clearInterval(timer);
  }, [running, buffer, session]);

  const shown = rxText(session.rx, hex);
  useEffect(() => {
    const el = out.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown]);

  const l = terminalLine(part);
  const submit = () => {
    if (!canSend) return;
    typeTerminal(
      session,
      toBytes(text + ending).map((b) => b & ((1 << l.bits) - 1)),
    );
    setText("");
    redraw();
  };
  const status = [
    `${l.baud} ${l.bits}${l.parity[0].toUpperCase()}${l.stop}${l.invert ? " inverted" : ""}`,
    wired[0] ? `RX ${wired[0]}` : "RX open",
    wired[1] ? `TX ${wired[1]}` : "TX open",
    session.errors ? `${session.errors} frame errors` : "",
    session.queue.length ? `${session.queue.length} waiting${wired[3] ? " (CTS)" : ""}` : "",
  ].filter(Boolean);

  return (
    <div className="flex h-full flex-col gap-1.5" data-testid={`panel-${part.id}`}>
      <div className="flex items-center gap-2">
        <form
          className="flex flex-1 items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={canSend ? `Send on TX` : running ? "Wire TX to send" : "Run the circuit to send"}
            aria-label="Terminal input"
            disabled={!canSend}
            className="h-7 min-w-0 flex-1 rounded-md border border-line bg-raised px-2 font-mono text-xs outline-none focus:border-accent disabled:opacity-60"
          />
          <select
            value={ending}
            onChange={(e) => setEnding(e.target.value)}
            aria-label="Line ending"
            className="h-7 rounded-md border border-line bg-raised px-2 text-xs"
          >
            {ENDINGS.map((x) => (
              <option key={x.label} value={x.value}>
                {x.label}
              </option>
            ))}
          </select>
          <IconButton label="Send" type="submit" disabled={!canSend}>
            <Send size={14} />
          </IconButton>
        </form>
        <label className="flex items-center gap-1 text-xs">
          <input type="checkbox" checked={hex} onChange={(e) => setHex(e.target.checked)} />
          Hex
        </label>
        <IconButton
          label="Clear output"
          onClick={() => {
            clearTerminal(session);
            redraw();
          }}
        >
          <Trash2 size={14} />
        </IconButton>
      </div>
      <pre
        ref={out}
        aria-label="Terminal output"
        data-testid={`terminal-${part.id}`}
        data-text-output
        className="min-h-0 flex-1 overflow-auto rounded-md border border-line bg-raised p-2 font-mono text-xs whitespace-pre-wrap"
      >
        {shown}
      </pre>
      <p className="text-xs text-muted">{status.join(" · ")}</p>
    </div>
  );
}
