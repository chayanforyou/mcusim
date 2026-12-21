"use client";

import { Eraser, Send, Terminal, X } from "lucide-react";
import { BAUDS } from "@/lib/serialLink";
import { useEffect, useRef, useState } from "react";
import { DockEmpty } from "./DockEmpty";
import { IconButton } from "./ui";
import type { SerialLine } from "./useSerialLines";

/** Line endings the monitor can append to what is sent. */
export const ENDINGS = [
  { label: "No line ending", short: "None", value: "" },
  { label: "Newline (LF)", short: "LF", value: "\n" },
  { label: "CR + LF", short: "CRLF", value: "\r\n" },
] as const;

/** One thing the monitor can show: a microcontroller's own port, or a line with a serial probe on it. */
export interface SerialSource {
  id: string;
  label: string;
  /** Received text. */
  text: string;
  /** Frames read wrong (a line's). */
  errors?: number;
  send(bytes: number[]): void;
  clear(): void;
  /** A probed line's settings; a microcontroller's port has none. */
  line?: SerialLine;
  change?(to: Partial<SerialLine>): void;
  remove?(): void;
}

interface Props {
  sources: SerialSource[];
  /** The source chosen; the first one while it is not there. */
  picked: string | null;
  onPick(id: string): void;
  /** Nets a line can send on. */
  nets: { net: string; title: string }[];
  /** False while nothing runs: sending is off. */
  running: boolean;
}

/** Text to bytes, one byte per character (Latin-1, as a UART sees it). */
export const toBytes = (text: string) => [...text].map((c) => c.charCodeAt(0) & 0xff);

/**
 * Serial monitor: what each microcontroller's USART and each probed line sent, and a field to type
 * into it. A probed line has its baud rate and the net that typed text goes out on.
 */
export function SerialMonitor(p: Props) {
  const source = p.sources.find((s) => s.id === p.picked) ?? p.sources[0];
  const [text, setText] = useState("");
  const [ending, setEnding] = useState<string>("\n");
  const out = useRef<HTMLPreElement>(null);
  const shown = source?.text ?? "";

  // Keep the newest output in view.
  useEffect(() => {
    const el = out.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown]);

  if (!source) {
    return <DockEmpty icon={Terminal}>Add a microcontroller, or put a serial probe on a wire</DockEmpty>;
  }
  const { line } = source;
  const canSend = p.running && (!line || line.sendTo !== null);
  const send = () => {
    if (!canSend) return;
    source.send(toBytes(text + ending));
    setText("");
  };
  const field =
    "h-8 rounded-full bg-raised text-xs outline-none focus-visible:outline-2 focus-visible:outline-accent";
  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex items-center gap-1">
        {(p.sources.length > 1 || line) && (
          <select
            value={source.id}
            onChange={(e) => p.onPick(e.target.value)}
            aria-label="Serial device"
            className={`${field} px-2.5`}
          >
            {p.sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        )}
        {line && (
          <>
            <select
              value={line.baud}
              onChange={(e) => source.change?.({ baud: Number(e.target.value) })}
              aria-label="Baud rate"
              title="Baud rate"
              className={`${field} px-2.5 font-mono`}
            >
              {BAUDS.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
            <select
              value={line.sendTo ?? ""}
              onChange={(e) => source.change?.({ sendTo: e.target.value || null })}
              aria-label="Send on"
              title="The net typed text goes out on (the receiving pin); choosing one restarts the run"
              className={`${field} px-2.5`}
            >
              <option value="">Listen only</option>
              {p.nets
                .filter((n) => n.net !== line.net)
                .map((n) => (
                  <option key={n.net} value={n.net}>
                    Send on {n.title}
                  </option>
                ))}
            </select>
          </>
        )}
        <form
          className="flex min-w-0 flex-1 items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={
              line && !line.sendTo
                ? "Choose a net to send on"
                : p.running
                  ? `Send to ${line?.sendTo ?? source.id}`
                  : "Run to send"
            }
            aria-label="Serial input"
            disabled={!canSend}
            className={`${field} min-w-0 flex-1 px-3 font-mono disabled:opacity-60`}
          />
          <IconButton label="Send" type="submit" disabled={!canSend} className="size-8">
            <Send size={15} />
          </IconButton>
          <select
            value={ending}
            onChange={(e) => setEnding(e.target.value)}
            aria-label="Line ending"
            title="Line ending added to what is sent"
            className={`${field} px-2.5 font-mono`}
          >
            {ENDINGS.map((x) => (
              <option key={x.label} value={x.value}>
                {x.short}
              </option>
            ))}
          </select>
        </form>
        <IconButton label="Clear output" onClick={source.clear} className="size-8">
          <Eraser size={15} />
        </IconButton>
        {source.remove && (
          <IconButton label="Remove line" onClick={source.remove} className="size-8">
            <X size={15} />
          </IconButton>
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        <pre
          ref={out}
          aria-label="Serial output"
          data-testid="serial-output"
          data-text-output
          className="h-full overflow-auto rounded-lg bg-surface p-2 font-mono text-xs whitespace-pre-wrap"
        >
          {shown}
        </pre>
        {!shown && <DockEmpty icon={Terminal} overlay />}
        {!!source.errors && (
          <p className="absolute right-2 bottom-1.5 rounded bg-panel px-1.5 text-xs text-muted">
            {source.errors} unreadable: check the baud rate
          </p>
        )}
      </div>
    </div>
  );
}
