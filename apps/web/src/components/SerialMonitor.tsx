"use client";

import { Eraser, Send, Terminal, X } from "lucide-react";
import { BAUDS } from "@/lib/serialLink";
import { useEffect, useRef, useState } from "react";
import { DockEmpty } from "./DockEmpty";
import { IconButton } from "./ui";
import type { SerialNets, SerialTraffic } from "./useSerial";

/** Line endings the monitor can append to what is sent. */
export const ENDINGS = [
  { label: "No line ending", short: "None", value: "" },
  { label: "Newline (LF)", short: "LF", value: "\n" },
  { label: "CR + LF", short: "CRLF", value: "\r\n" },
] as const;

interface Props extends SerialTraffic {
  /** Where the monitor's RX and TX are connected. */
  serial: SerialNets;
  /** A net's name to show. */
  title(net: string): string;
  /** False while nothing runs: sending is off. */
  running: boolean;
  onChange(to: Partial<SerialNets>): void;
}

/** Share of unreadable characters that suggests a wrong baud rate; fewer are glitches. */
const ERROR_SHARE = 0.1;

/** Text to bytes, one byte per character (Latin-1, as a UART sees it). */
export const toBytes = (text: string) => [...text].map((c) => c.charCodeAt(0) & 0xff);

/** Where each pin goes on the circuit's side. */
const PINS = [
  { pin: "rx", name: "RX", color: "text-(--probe-rx)", hint: "Receives: what the chip sends on its TX" },
  { pin: "tx", name: "TX", color: "text-(--probe-tx)", hint: "Transmits: what you type, to the chip's RX" },
] as const;

/**
 * Serial monitor: the text received on its RX pin, and a field to type into its TX pin. Each pin
 * works on its own, so with RX alone it only listens and with TX alone it only sends.
 */
export function SerialMonitor(p: Props) {
  const { serial, text: shown } = p;
  const [text, setText] = useState("");
  const [ending, setEnding] = useState<string>("\n");
  const out = useRef<HTMLPreElement>(null);

  // Keep the newest output in view.
  useEffect(() => {
    const el = out.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown]);

  if (!serial.rx && !serial.tx) {
    return <DockEmpty icon={Terminal}>Serial probe (U): click a chip&apos;s TX, then its RX</DockEmpty>;
  }
  const canSend = p.running && serial.tx !== null;
  const send = () => {
    if (!canSend) return;
    p.send(toBytes(text + ending));
    setText("");
  };
  const field =
    "h-8 rounded-full bg-raised text-xs outline-none focus-visible:outline-2 focus-visible:outline-accent";
  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex items-center gap-1">
        {PINS.map(({ pin, name, color, hint }) => {
          const net = serial[pin];
          return net ? (
            <span
              key={pin}
              title={hint}
              data-serial-pin={pin}
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-raised pl-2.5 font-mono text-xs"
            >
              <b className={color}>{name}</b>
              {p.title(net)}
              <button
                type="button"
                aria-label={`Remove ${name} probe`}
                className="grid size-7 place-items-center rounded-full text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
                onClick={() => p.onChange({ [pin]: null })}
              >
                <X size={12} />
              </button>
            </span>
          ) : null;
        })}
        <select
          value={serial.baud}
          onChange={(e) => p.onChange({ baud: Number(e.target.value) })}
          aria-label="Baud rate"
          title="Baud rate"
          className={`${field} px-2.5 font-mono`}
        >
          {BAUDS.map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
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
              !serial.tx
                ? "To send, click the chip's RX with the serial probe (U)"
                : p.running
                  ? "Type to send"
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
        <IconButton label="Clear output" onClick={p.clear} className="size-8">
          <Eraser size={15} />
        </IconButton>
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
        {p.errors > ERROR_SHARE * shown.length && (
          <p className="absolute right-2 bottom-1.5 rounded bg-panel px-1.5 text-xs text-muted">
            {p.errors} unreadable: check the baud rate
          </p>
        )}
      </div>
    </div>
  );
}
