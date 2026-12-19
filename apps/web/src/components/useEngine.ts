"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createEngine, type EngineClient } from "@/engine/client";
import type {
  DcSolution,
  ImportedLibrary,
  LiveAction,
  LiveEvent,
  LiveParams,
  Netlist,
} from "@/engine/protocol";

export type EngineStatus =
  { state: "loading" } | { state: "ready"; version: string } | { state: "failed"; message: string };

/** Live-run controls of the engine (see `EngineClient`). */
export interface LiveControls {
  start(netlist: Netlist, params: LiveParams, speed: number, probes: string[]): Promise<void>;
  control(action: LiveAction): Promise<void>;
  setSpeed(speed: number): Promise<void>;
  setProbes(probes: string[]): Promise<void>;
  /** Set an input of the running circuit (a switch position, a wiper). */
  setInput(element: string, index: number, value: number): Promise<void>;
  /** Send bytes to a microcontroller's serial port. */
  sendSerial(element: string, bytes: number[]): Promise<void>;
  /** Receive the live run's events; returns the unsubscribe function. */
  listen(fn: (e: LiveEvent) => void): () => void;
}

/** Owns the engine worker for the lifetime of the component. */
export function useEngine() {
  const client = useRef<EngineClient | null>(null);
  const [status, setStatus] = useState<EngineStatus>({ state: "loading" });

  useEffect(() => {
    const c = createEngine();
    client.current = c;
    // The worker cannot be trusted after an uncaught error: show it as an engine failure.
    c.onError = (message) => setStatus({ state: "failed", message });
    c.init().then(
      (version) => setStatus({ state: "ready", version }),
      (e: Error) => setStatus({ state: "failed", message: e.message }),
    );
    return () => {
      c.dispose();
      client.current = null;
    };
  }, []);

  const get = useCallback(() => {
    if (!client.current) throw new Error("engine not started");
    return client.current;
  }, []);

  const solveDc = useCallback((netlist: Netlist): Promise<DcSolution> => get().solveDc(netlist), [get]);
  const importSpice = useCallback((text: string): Promise<ImportedLibrary> => get().importSpice(text), [get]);

  const live = useMemo<LiveControls>(
    () => ({
      start: (netlist, params, speed, probes) => get().startLive(netlist, params, speed, probes),
      control: async (action) => client.current?.controlLive(action),
      setSpeed: async (speed) => client.current?.setLiveSpeed(speed),
      setProbes: async (probes) => client.current?.setLiveProbes(probes),
      setInput: async (element, index, value) => client.current?.setLiveInput(element, index, value),
      sendSerial: async (element, bytes) => client.current?.sendLiveSerial(element, bytes),
      listen: (fn) => {
        const c = get();
        c.onLive = fn;
        return () => {
          if (c.onLive === fn) c.onLive = null;
        };
      },
    }),
    [get],
  );

  return { status, solveDc, importSpice, live };
}
