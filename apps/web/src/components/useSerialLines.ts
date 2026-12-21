"use client";

import { useEffect, useReducer, useRef } from "react";
import type { Schematic, SerialProbe } from "@/editor/model";
import { probeKeys, refFor } from "@/editor/probeRefs";
import type { ElementSpec, Netlist } from "@/engine/protocol";
import type { TraceBuffer } from "@/engine/trace";
import {
  clearSerial,
  pumpSerial,
  rxText,
  serialDriver,
  serialSession,
  serialTx,
  typeSerial,
  type DrivenLine,
} from "@/lib/serialLink";

/** A net the Serial tab listens to (a serial probe on it), 8 data bits, no parity, 1 stop bit. */
export interface SerialLine {
  net: string;
  baud: number;
  /** Net that typed text is sent on; null only listens. */
  sendTo: string | null;
}

/** The serial probe tool on `net`: stops listening when it is there already, else adds it. */
export const toggleLine = (ls: SerialLine[], net: string): SerialLine[] =>
  ls.some((l) => l.net === net)
    ? ls.filter((l) => l.net !== net)
    : [...ls, { net, baud: 9600, sendTo: null }];

/** Name of the line at `index`, on its marker and in the Serial tab. */
export const lineName = (index: number) => `S${index + 1}`;

const lineId = (l: SerialLine) => `serial:${l.net}`;
const frame = (l: SerialLine, high: number): DrivenLine => ({
  baud: l.baud,
  bits: 8,
  parity: "none",
  stop: 1,
  high,
});

/** `netlist` with a transmitter on each net that a line sends to. */
export function withSerialDrivers(netlist: Netlist, lines: SerialLine[], high: number): Netlist {
  const drivers = lines.flatMap((l): ElementSpec[] =>
    l.sendTo ? serialDriver(lineId(l), l.sendTo, frame(l, high)) : [],
  );
  return drivers.length ? { ...netlist, elements: [...netlist.elements, ...drivers] } : netlist;
}

/** The lines `s` asks for, those whose nets are there. */
export function serialLines(s: Schematic, nets: Record<string, string[]>): SerialLine[] {
  const net = (ref?: string) => probeKeys(s, nets, ref ? [ref] : [])[0]?.slice(2) ?? null;
  const lines = (s.serial ?? []).flatMap(({ at, baud, sendTo }) => {
    const on = net(at);
    return on ? [{ net: on, baud, sendTo: net(sendTo) }] : [];
  });
  return lines.filter((l, k) => lines.findIndex((m) => m.net === l.net) === k);
}

/** `lines` as the document `s` keeps them. */
export function serialProbes(
  s: Schematic,
  nets: Record<string, string[]>,
  lines: SerialLine[],
): SerialProbe[] {
  const old = (s.serial ?? []).flatMap((l) => [l.at, l.sendTo ?? null]);
  const ref = (net: string | null) => (net === null ? null : refFor(s, nets, `v:${net}`, old));
  return lines.flatMap((l) => {
    const [at, sendTo] = [ref(l.net), ref(l.sendTo)];
    return at ? [{ at, baud: l.baud, ...(sendTo ? { sendTo } : {}) }] : [];
  });
}

/** What one line received, and how to send on it. */
export interface LineTraffic {
  text: string;
  /** Frames without a proper stop bit: usually a wrong baud rate. */
  errors: number;
  send(bytes: number[]): void;
  clear(): void;
}

/** Reads and feeds `lines` during a run, whether or not the Serial tab is shown. */
export function useSerialTraffic(
  lines: SerialLine[],
  high: number,
  buffer: TraceBuffer,
  running: boolean,
  setInput: (element: string, index: number, value: number) => void,
): LineTraffic[] {
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  const latest = useRef({ lines, high });
  useEffect(() => {
    latest.current = { lines, high };
  });
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      const c = latest.current;
      const changed = c.lines.map((l) => {
        const id = lineId(l);
        const send = l.sendTo ? (b: number) => setInput(serialTx(id), 0, b) : null;
        return pumpSerial(serialSession(buffer, id), frame(l, c.high), l.net, buffer, send);
      });
      if (changed.some(Boolean)) redraw();
    }, 100);
    return () => clearInterval(timer);
  }, [running, buffer, setInput]);

  return lines.map((l) => {
    const s = serialSession(buffer, lineId(l));
    return {
      text: rxText(s.rx),
      errors: s.errors,
      send: (bytes) => typeSerial(s, bytes),
      clear: () => {
        clearSerial(s);
        redraw();
      },
    };
  });
}
