"use client";

import { type Clamped } from "@/engine/clamp";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SimSettings } from "@/editor/model";
import { documentSpeed, liveInputs, liveSettings, withoutInputs, type LiveInput } from "@/engine/live";
import type { LiveParams, Netlist } from "@/engine/protocol";
import type { Screen, ShownScreen } from "@/engine/runner";
import { mergeScreens } from "@/lib/screens";
import { TraceBuffer } from "@/engine/trace";
import type { LiveControls } from "./useEngine";

/** Values at the latest simulated point. */
export interface LiveValues {
  time: number;
  /** Achieved fraction of the requested speed (1 = keeping up). */
  ratio: number;
  voltages: Record<string, number>;
  /** Terminal currents per part id (into each pin). */
  currents: Record<string, number[]>;
}

/** How often the React UI (wire colours, time, serial, displays) refreshes; the scope redraws on its own. */
const UI_MS = 100;
const NO_SCREENS: Record<string, ShownScreen> = {};
/** Serial output kept per microcontroller (characters). */
const SERIAL_KEEP = 64 * 1024;

/** `log` with `bytes` appended to `id`'s text (Latin-1), trimmed to the newest `SERIAL_KEEP`. */
export function appendSerial(log: Record<string, string>, id: string, bytes: number[]) {
  const text = (log[id] ?? "") + String.fromCharCode(...bytes);
  return { ...log, [id]: text.length > SERIAL_KEEP ? text.slice(-SERIAL_KEEP) : text };
}

/**
 * Runs `netlist` in real time while `active`. A change to the netlist
 * restarts the run from t = 0, except switch and potentiometer positions,
 * which go to the running circuit. Samples land in `buffer`. A new `sim.maxStep` (the user's
 * solver step limit; undefined = automatic) or `sim.start` (operating point or from zero) restarts
 * the run too. The speed is the one chosen in the speed menu, else the document's `sim.speed`, else
 * the circuit's; opening a document (`opened` changes) or changing its speed drops the menu choice.
 */
export function useLiveRun(
  live: LiveControls,
  netlist: Netlist | null,
  active: boolean,
  probes: string[],
  sim?: SimSettings,
  opened = 0,
) {
  const maxStep = sim?.maxStep;
  const start: LiveParams["start"] = sim?.start;
  const preset = documentSpeed(sim);
  const [buffer] = useState(() => new TraceBuffer());
  const [values, setValues] = useState<LiveValues | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  /** The next run takes one tick, then waits paused (Step pressed while stopped). */
  const [stepIn, setStepIn] = useState(false);
  const [speedOverride, setSpeedOverride] = useState<number | null>(null);
  const [serial, setSerial] = useState<Record<string, string>>({});
  const [screens, setScreens] = useState<Record<string, ShownScreen>>({});
  /** Inputs driven beyond their supply during this run (`engine/clamp.ts`). */
  const [clamped, setClamped] = useState<Clamped[]>([]);

  // Restart only when the circuit really changes, not on every layout edit
  // or a flipped switch. Memoised: the key holds the firmware images (MBs for an ESP32).
  const key = useMemo(
    () => (netlist && netlist.elements.length > 0 ? JSON.stringify(withoutInputs(netlist)) : null),
    [netlist],
  );
  const inputs = useMemo(() => (netlist ? liveInputs(netlist) : []), [netlist]);
  const inputsKey = JSON.stringify(inputs);
  const settings = useMemo(
    () => (key ? liveSettings(JSON.parse(key) as Netlist, maxStep, start) : null),
    [key, maxStep, start],
  );
  const [chosenFor, setChosenFor] = useState({ opened, preset });
  if (chosenFor.opened !== opened || chosenFor.preset !== preset) {
    // Another document, or a new speed saved with this one: the menu choice no longer applies.
    setChosenFor({ opened, preset });
    setSpeedOverride(null);
  }
  const speed = speedOverride ?? preset ?? settings?.speed ?? 1e-2;

  // Latest values for the start effect, without restarting on their change.
  const latest = useRef({ speed, probes, netlist, paused });
  useEffect(() => {
    latest.current = { speed, probes, netlist, paused };
  });

  const [run, setRun] = useState<{ key: string | null; active: boolean }>({ key, active });
  if (run.key !== key || run.active !== active) {
    // A new run: reset what the previous one reported (render-time adjustment). An edit to a
    // paused circuit leaves it paused.
    setRun({ key, active });
    setValues(null);
    setError(null);
    setPaused(active && (stepIn || paused));
    if (!active) setStepIn(false);
    setSerial({});
    setScreens({});
    setClamped([]);
  }

  useEffect(() => {
    if (!active || !key || !settings) return;
    buffer.clear();
    let pending: LiveValues | null = null;
    // Serial output and display changes since the last flush, in arrival order.
    let sent: Record<string, number[]>[] = [];
    let shown: Record<string, Screen>[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      if (pending) setValues(pending);
      const [s, d] = [sent, shown];
      [sent, shown] = [[], []];
      if (s.length > 0) {
        setSerial((log) =>
          s.flatMap(Object.entries).reduce((l, [id, bytes]) => appendSerial(l, id, bytes), log),
        );
      }
      if (d.length > 0) setScreens((old) => d.reduce(mergeScreens, old));
    };
    const off = live.listen((e) => {
      if (e.type === "liveError") {
        setError(e.message);
        return;
      }
      buffer.append(e.columns, e.rows);
      if (e.serial) sent.push(e.serial);
      if (e.screens) shown.push(e.screens);
      if (e.clamped) {
        const found = e.clamped;
        setClamped((old) => [...old, ...found]);
      }
      const n = e.columns.length;
      const last = e.rows.length >= n ? e.rows.subarray(e.rows.length - n) : null;
      const voltages: Record<string, number> = {};
      if (last) e.columns.forEach((c, i) => c.startsWith("v:") && (voltages[c.slice(2)] = last[i]));
      pending = last ? { time: e.time, ratio: e.ratio, voltages, currents: e.currents } : pending;
      timer ??= setTimeout(flush, UI_MS);
    });
    const { speed: s, probes: p, netlist: n, paused: wait } = latest.current;
    live
      .start(n ?? (JSON.parse(key) as Netlist), settings.params, s, p)
      .catch((e: Error) => setError(e.message));
    if (wait) {
      // The worker takes messages in order: these follow the start, before its first tick.
      void live.control("pause");
      void live.control("step");
    }
    return () => {
      off();
      if (timer) clearTimeout(timer);
      void live.control("stop");
    };
  }, [active, key, settings, live, buffer]);

  useEffect(() => {
    if (active) void live.setSpeed(speed);
  }, [active, speed, live]);

  // Flipped switches and turned wipers go to the running circuit.
  useEffect(() => {
    if (!active) return;
    for (const i of JSON.parse(inputsKey) as LiveInput[]) void live.setInput(i.element, i.index, i.value);
  }, [active, inputsKey, live]);

  const probeKey = probes.join("\n");
  useEffect(() => {
    if (active) void live.setProbes(probeKey ? probeKey.split("\n") : []);
  }, [active, probeKey, live]);

  const togglePause = () => {
    void live.control(paused ? "resume" : "pause");
    setPaused(!paused);
    setStepIn(false);
  };
  const step = () => {
    if (!active) return setStepIn(true);
    if (!paused) void live.control("pause");
    void live.control("step");
    setPaused(true);
  };

  return {
    buffer,
    serial,
    screens: active ? screens : NO_SCREENS,
    sendSerial: (element: string, bytes: number[]) => void live.sendSerial(element, bytes),
    setInput: useCallback(
      (element: string, index: number, value: number) => void live.setInput(element, index, value),
      [live],
    ),
    clearSerial: (element: string) => setSerial((log) => ({ ...log, [element]: "" })),
    clamped: active ? clamped : [],
    values: active ? values : null,
    error: active ? error : null,
    paused,
    togglePause,
    /** Advance by one tick and stay paused; while stopped, the next run starts that way. */
    step,
    speed,
    autoSpeed: speedOverride === null,
    setSpeed: setSpeedOverride,
  };
}
