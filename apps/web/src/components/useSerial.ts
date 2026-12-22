"use client";

import { useEffect, useReducer, useRef } from "react";
import { isGroundName, nominalSupply } from "@/editor/labelNames";
import type { Schematic } from "@/editor/model";
import type { Netlist } from "@/engine/protocol";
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
import { TERMINAL_RX, TERMINAL_TX } from "@/parts/virtualTerminal";

/**
 * A port of the Serial tab: a virtual terminal on the canvas. Like a USB-serial adapter it receives
 * on the net of a chip's TX (`rx`) and transmits on the net of its RX (`tx`). Null: not wired.
 */
export interface SerialPort {
  /** The terminal's part id. */
  id: string;
  baud: number;
  rx: string | null;
  tx: string | null;
}

/** The document's virtual terminals, in their order; a pin on nothing, or on ground, is not wired. */
export function serialPorts(schematic: Schematic, nets: Record<string, string[]>): SerialPort[] {
  return schematic.parts
    .filter((part) => part.kind === "virtualTerminal")
    .map((part) => {
      const at = (pin: number) => {
        const net = nets[part.id][pin];
        const joined = schematic.parts.some((other) => other !== part && nets[other.id].includes(net));
        return joined && !isGroundName(net) ? net : null;
      };
      return { id: part.id, baud: part.params.baud, rx: at(TERMINAL_TX), tx: at(TERMINAL_RX) };
    });
}

/** Logic high (V) of the line on `net`: what the first chip there runs on, else `supply`. */
function highOf(net: string | null, { elements }: Netlist, supply: number): number {
  const chip = elements.find((e) => e.kind === "logic" && e.pins.includes(net ?? "") && nominalSupply(e));
  return (chip && nominalSupply(chip)) ?? supply;
}

/** A port with its lines as they are read and driven: 8 data bits, no parity, 1 stop bit. */
export interface SerialLine {
  port: SerialPort;
  rx: DrivenLine;
  tx: DrivenLine;
}

/** The lines of `ports` in the circuit `netlist`; `supply`: the logic high of a net without a chip. */
export const serialLines = (ports: SerialPort[], netlist: Netlist, supply: number): SerialLine[] =>
  ports.map((port) => {
    const line = (net: string | null): DrivenLine => ({
      baud: port.baud,
      bits: 8,
      parity: "none",
      stop: 1,
      high: highOf(net, netlist, supply),
    });
    return { port, rx: line(port.rx), tx: line(port.tx) };
  });

/** `netlist` with a transmitter for every terminal whose RX is wired. */
export function withSerialDrivers(netlist: Netlist, lines: SerialLine[]): Netlist {
  const drivers = lines.flatMap(({ port, tx }) =>
    port.tx === null ? [] : serialDriver(port.id, port.tx, tx),
  );
  return drivers.length ? { ...netlist, elements: [...netlist.elements, ...drivers] } : netlist;
}

/** What was received, and how to send. */
export interface SerialTraffic {
  text: string;
  /** Frames without a proper stop bit: usually a wrong baud rate. */
  errors: number;
  send(bytes: number[]): void;
  clear(): void;
}

/**
 * Reads and feeds every port during a run, whether or not the Serial tab is shown; returns the
 * traffic of port `shown`.
 */
export function useSerialTraffic(
  lines: SerialLine[],
  shown: string,
  buffer: TraceBuffer,
  running: boolean,
  setInput: (element: string, index: number, value: number) => void,
): SerialTraffic {
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  const latest = useRef(lines);
  useEffect(() => {
    latest.current = lines;
  });
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      let changed = false;
      for (const { port, rx } of latest.current) {
        const send = port.tx ? (b: number) => setInput(serialTx(port.id), 0, b) : null;
        changed = pumpSerial(serialSession(buffer, port.id), rx, port.rx, buffer, send) || changed;
      }
      if (changed) redraw();
    }, 100);
    return () => clearInterval(timer);
  }, [running, buffer, setInput]);

  const session = serialSession(buffer, shown);
  return {
    text: rxText(session.rx),
    errors: session.errors,
    send: (bytes) => typeSerial(session, bytes),
    clear: () => {
      clearSerial(session);
      redraw();
    },
  };
}
