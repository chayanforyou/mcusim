"use client";

import { useEffect, useReducer, useRef } from "react";
import type { Schematic, SerialProbes } from "@/editor/model";
import { probeKeys, refFor } from "@/editor/probeRefs";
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

/**
 * The two pins of the Serial tab, wired like a USB-serial adapter: it receives on the net that RX
 * is on (a chip's TX) and transmits on the net that TX is on (a chip's RX). Null: not connected.
 */
export interface SerialNets {
  baud: number;
  rx: string | null;
  tx: string | null;
}

const ID = "serial";
const DEFAULT_BAUD = 9600;

/**
 * The serial probe tool on `net`: puts RX there, or TX when RX is in use; `full` when both are
 * (nothing changes). On a net that has one: RX becomes TX if that is free, else the pin goes.
 */
export function toggleSerial(s: SerialNets, net: string): { serial: SerialNets; full: boolean } {
  const to = (pins: Partial<SerialNets>) => ({ serial: { ...s, ...pins }, full: false });
  if (s.tx === net) return to({ tx: null });
  if (s.rx === net) return to(s.tx ? { rx: null } : { rx: null, tx: net });
  if (!s.rx) return to({ rx: net });
  return s.tx ? { serial: s, full: true } : to({ tx: net });
}

/** 8 data bits, no parity, 1 stop bit. */
const frame = (baud: number, high: number): DrivenLine => ({ baud, bits: 8, parity: "none", stop: 1, high });

/** `netlist` with the Serial tab's transmitter on the net that TX is on. */
export const withSerialDriver = (netlist: Netlist, s: SerialNets, high: number): Netlist =>
  s.tx === null
    ? netlist
    : { ...netlist, elements: [...netlist.elements, ...serialDriver(ID, s.tx, frame(s.baud, high))] };

/** The nets the document's serial probes are on. */
export function serialNets(s: Schematic, nets: Record<string, string[]>): SerialNets {
  const net = (ref?: string) => probeKeys(s, nets, ref ? [ref] : [])[0]?.slice(2) ?? null;
  return { baud: s.serial?.baud ?? DEFAULT_BAUD, rx: net(s.serial?.rx), tx: net(s.serial?.tx) };
}

/** `to` as the document `s` keeps it; undefined with neither pin connected. */
export function serialProbes(
  s: Schematic,
  nets: Record<string, string[]>,
  to: SerialNets,
): SerialProbes | undefined {
  const old = [s.serial?.rx ?? null, s.serial?.tx ?? null];
  const ref = (net: string | null) => (net === null ? null : refFor(s, nets, `v:${net}`, old));
  const [rx, tx] = [ref(to.rx), ref(to.tx)];
  return rx || tx ? { baud: to.baud, ...(rx ? { rx } : {}), ...(tx ? { tx } : {}) } : undefined;
}

/** What was received, and how to send. */
export interface SerialTraffic {
  text: string;
  /** Frames without a proper stop bit: usually a wrong baud rate. */
  errors: number;
  send(bytes: number[]): void;
  clear(): void;
}

/** Reads and feeds the serial pins during a run, whether or not the Serial tab is shown. */
export function useSerialTraffic(
  serial: SerialNets,
  high: number,
  buffer: TraceBuffer,
  running: boolean,
  setInput: (element: string, index: number, value: number) => void,
): SerialTraffic {
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  const latest = useRef({ serial, high });
  useEffect(() => {
    latest.current = { serial, high };
  });
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      const { serial: s, high: h } = latest.current;
      const send = s.tx ? (b: number) => setInput(serialTx(ID), 0, b) : null;
      if (pumpSerial(serialSession(buffer, ID), frame(s.baud, h), s.rx, buffer, send)) redraw();
    }, 100);
    return () => clearInterval(timer);
  }, [running, buffer, setInput]);

  const session = serialSession(buffer, ID);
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
