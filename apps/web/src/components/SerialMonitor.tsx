"use client";

import { Eraser, Send, Terminal } from "lucide-react";
import { BAUDS } from "@/lib/uart";
import { useEffect, useRef, useState } from "react";
import { DockEmpty } from "./DockEmpty";
import { IconButton } from "./ui";
import type { SerialPort, SerialTraffic } from "./useSerial";

/** Line endings the monitor can append to what is sent. */
export const ENDINGS = [
  { label: "No line ending", short: "None", value: "" },
  { label: "Newline (LF)", short: "LF", value: "\n" },
  { label: "CR + LF", short: "CRLF", value: "\r\n" },
] as const;

interface Props extends SerialTraffic {
  /** The virtual terminals, and the one shown. */
  ports: SerialPort[];
  shown: SerialPort;
  onShow(id: string): void;
  /** What a net is on, to show: the microcontroller pin, else the net's name. */
  wiredTo(net: string): string;
  /** False while nothing runs: sending is off. */
  running: boolean;
  onBaud(baud: number): void;
}

/** Share of unreadable characters that suggests a wrong baud rate; fewer are glitches. */
const ERROR_SHARE = 0.1;

/** Text to bytes, one byte per character (Latin-1, as a UART sees it). */
export const toBytes = (text: string) => [...text].map((c) => c.charCodeAt(0) & 0xff);

/** A terminal's pins, by the chip's pin each goes to. */
const PINS = [
  { pin: "rx", name: "TX", hint: "Wired to the chip's TX: what it sends is shown here" },
  { pin: "tx", name: "RX", hint: "Wired to the chip's RX: what you type goes there" },
] as const;

/**
 * Serial monitor of one virtual terminal: the text a chip sends on its TX, and a field to type into
 * its RX. Each works on its own: with TX alone it only listens, with RX alone it only sends. With
 * several terminals, a button for each picks the one shown.
 */
export function SerialMonitor(props: Props) {
  const { ports, shown: serial, text: received } = props;
  const [text, setText] = useState("");
  const [ending, setEnding] = useState<string>("\n");
  const out = useRef<HTMLPreElement>(null);

  // Keep the newest output in view.
  useEffect(() => {
    const el = out.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [received]);

  const canSend = props.running && serial.tx !== null;
  const send = () => {
    if (!canSend) return;
    props.send(toBytes(text + ending));
    setText("");
  };
  const field =
    "h-8 rounded-full bg-raised text-xs outline-none focus-visible:outline-2 focus-visible:outline-accent";
  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex items-center gap-1">
        {ports.length > 1 && (
          <div role="group" aria-label="Serial port" className="flex shrink-0 rounded-full bg-raised">
            {ports.map(({ id }) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === serial.id}
                onClick={() => props.onShow(id)}
                className={`h-8 rounded-full px-2.5 text-xs whitespace-nowrap focus-visible:outline-2 focus-visible:outline-accent ${
                  id === serial.id ? "bg-accent text-accent-fg" : "text-muted hover:text-fg"
                }`}
              >
                {id}
              </button>
            ))}
          </div>
        )}
        {PINS.map(({ pin, name, hint }) => {
          const net = serial[pin];
          return net ? (
            <span
              key={pin}
              title={hint}
              data-serial-pin={name}
              className="flex h-8 min-w-0 items-center rounded-full border border-line px-2.5 font-mono text-xs text-muted opacity-70"
            >
              <span className="truncate">{`${name} · ${props.wiredTo(net)}`}</span>
            </span>
          ) : null;
        })}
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
                ? `To send, wire ${serial.id}'s RX to the chip's RX`
                : props.running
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
        <select
          value={serial.baud}
          onChange={(e) => props.onBaud(Number(e.target.value))}
          aria-label="Baud rate"
          title="Baud rate"
          className={`${field} px-2.5 font-mono`}
        >
          {BAUDS.map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
        <IconButton label="Clear output" onClick={props.clear} className="size-8">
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
          {received}
        </pre>
        {!received && <DockEmpty icon={Terminal} overlay />}
        {props.errors > ERROR_SHARE * received.length && (
          <p className="absolute right-2 bottom-1.5 rounded bg-panel px-1.5 text-xs text-muted">
            {props.errors} unreadable: check the baud rate
          </p>
        )}
      </div>
    </div>
  );
}
