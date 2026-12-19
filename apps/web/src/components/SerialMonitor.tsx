"use client";

import { Eraser, Send, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DockEmpty } from "./DockEmpty";
import { IconButton } from "./ui";

/** Line endings the monitor can append to what is sent. */
export const ENDINGS = [
  { label: "No line ending", short: "None", value: "" },
  { label: "Newline (LF)", short: "LF", value: "\n" },
  { label: "CR + LF", short: "CRLF", value: "\r\n" },
] as const;

interface Props {
  /** Microcontrollers in the circuit (element ids). */
  devices: string[];
  /** Received text per device. */
  log: Record<string, string>;
  /** False while nothing runs: sending is off. */
  running: boolean;
  onSend(device: string, bytes: number[]): void;
  onClear(device: string): void;
}

/** Text to bytes, one byte per character (Latin-1, as a UART sees it). */
export const toBytes = (text: string) => [...text].map((c) => c.charCodeAt(0) & 0xff);

/** Serial monitor: what each microcontroller's USART sent, and a line to type into it. */
export function SerialMonitor(p: Props) {
  const [picked, setPicked] = useState<string | null>(null);
  const device = picked && p.devices.includes(picked) ? picked : (p.devices[0] ?? null);
  const [text, setText] = useState("");
  const [ending, setEnding] = useState<string>("\n");
  const out = useRef<HTMLPreElement>(null);
  const shown = device ? (p.log[device] ?? "") : "";

  // Keep the newest output in view.
  useEffect(() => {
    const el = out.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown]);

  if (!device) {
    return <DockEmpty icon={Terminal}>Add a microcontroller</DockEmpty>;
  }
  const send = () => {
    if (!p.running) return;
    p.onSend(device, toBytes(text + ending));
    setText("");
  };
  const field =
    "h-8 rounded-full bg-raised text-xs outline-none focus-visible:outline-2 focus-visible:outline-accent";
  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex items-center gap-1">
        {p.devices.length > 1 && (
          <select
            value={device}
            onChange={(e) => setPicked(e.target.value)}
            aria-label="Serial device"
            className={`${field} px-2.5`}
          >
            {p.devices.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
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
            placeholder={p.running ? `Send to ${device}` : "Run to send"}
            aria-label="Serial input"
            disabled={!p.running}
            className={`${field} min-w-0 flex-1 px-3 font-mono disabled:opacity-60`}
          />
          <IconButton label="Send" type="submit" disabled={!p.running} className="size-8">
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
        <IconButton label="Clear output" onClick={() => p.onClear(device)} className="size-8">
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
      </div>
    </div>
  );
}
