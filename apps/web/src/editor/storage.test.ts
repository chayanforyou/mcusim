import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ipsExample } from "@/examples/ips";
import { DIVIDER } from "./fixtures";
import type { Part } from "./model";
import { connectivity, pinPositions } from "./netlist";
import {
  AUTOSAVE_BACKUP,
  GEOMETRY,
  loadAutosave,
  parseSchematic,
  withGeometry,
  type KeyStore,
} from "./storage";

const FIXTURES = new URL("../../e2e/fixtures/", import.meta.url);

const base = () => ({
  version: 1,
  name: "t",
  parts: [
    { id: "R1", kind: "resistor", at: [0, 0], rot: 0, params: { ohms: 1 } },
    { id: "NL1", kind: "label", at: [40, 0], rot: 0, params: {}, text: "x" },
    { id: "X1", kind: "subckt", at: [200, 0], rot: 0, params: {}, model: "amp", ports: ["a", "b"] },
  ],
  wires: [{ id: "w1", a: [-40, 0], b: [-40, 40] }],
});

describe("parseSchematic", () => {
  it("accepts every e2e fixture and built-in example", () => {
    const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".mcusim.json"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files)
      expect(() => parseSchematic(readFileSync(new URL(f, FIXTURES), "utf8")), f).not.toThrow();
    for (const s of [DIVIDER, ipsExample()])
      expect(parseSchematic(JSON.stringify(withGeometry(s)))).toEqual(s);
  });

  it("rejects a non-string text", () => {
    const s = base();
    Object.assign(s.parts[1], { text: 5 });
    expect(() => parseSchematic(s)).toThrow("part 2: text must be a string");
  });

  it("rejects empty and duplicate ids", () => {
    const empty = base();
    empty.parts[0].id = "";
    expect(() => parseSchematic(empty)).toThrow("part 1: missing or duplicate id");
    const dupPart = base();
    dupPart.parts[1].id = "R1";
    expect(() => parseSchematic(dupPart)).toThrow("part 2: missing or duplicate id");
    const dupWire = base();
    dupWire.wires.push({ ...dupWire.wires[0] });
    expect(() => parseSchematic(dupWire)).toThrow("wire 2: missing or duplicate id");
    const emptyWire = base();
    emptyWire.wires[0].id = "";
    expect(() => parseSchematic(emptyWire)).toThrow("wire 1: missing or duplicate id");
  });

  it("keeps a document's run speed (simulated seconds per second, or max) and drops bad ones", () => {
    const sim = (speed: unknown) => parseSchematic({ ...base(), sim: { speed } }).sim;
    expect(sim(0.1)).toEqual({ speed: 0.1 });
    expect(sim("max")).toEqual({ speed: "max" });
    for (const bad of [0, -1, Infinity, NaN, "fast", null]) expect(sim(bad), String(bad)).toBeUndefined();
  });

  it("keeps the probes and logic channels a document opens with, dropping bad entries", () => {
    const s = parseSchematic({ ...base(), probes: ["R1.2", "x", "i:R1", "x", "", 5], logic: ["x"] });
    expect(s.probes).toEqual(["R1.2", "x", "i:R1"]);
    expect(s.logic).toEqual(["x"]);
    const channels = parseSchematic({ ...base(), probes: [null, "x", 5, null, "x"] });
    expect(channels.probes).toEqual([null, "x", null]);
    for (const serial of [
      { baud: 9600, rx: "x" },
      { baud: 4800, rx: "R1.1", tx: "x" },
      { baud: 300, tx: "x" },
    ])
      expect(parseSchematic({ ...base(), serial }).serial).toEqual(serial);
    for (const serial of [[3], { baud: 0, rx: "x" }, { rx: "x" }, { baud: 9600, tx: "" }])
      expect(parseSchematic({ ...base(), serial }).serial).toBeUndefined();
    expect(parseSchematic(JSON.stringify(withGeometry(s)))).toEqual(s);
    for (const bad of [[], "x", null, { a: 1 }, [1, ""]])
      expect(parseSchematic({ ...base(), probes: bad }).probes).toBeUndefined();
  });

  it("keeps the dock's scope and logic settings, dropping bad entries", () => {
    const scopeSettings = {
      channels: { A: { div: 0.5, offset: -1, ac: true }, C: { ac: true } },
      trigger: { channel: "C", rising: false, level: 2.5 },
    };
    const logicSettings = {
      thresholds: { low: 0.8, high: 2 },
      decoder: { name: "SPI", inputs: [0, 2, -1, 1], spiMode: 3 },
    };
    const s = parseSchematic({ ...base(), scopeSettings, logicSettings });
    expect(s.scopeSettings).toEqual(scopeSettings);
    expect(s.logicSettings).toEqual(logicSettings);
    expect(parseSchematic(JSON.stringify(withGeometry(s)))).toEqual(s);
    const junk = parseSchematic({
      ...base(),
      scopeSettings: {
        channels: { A: { div: -1, ac: "yes" }, E: { div: 1 } },
        trigger: { channel: "E", level: 1 },
      },
      logicSettings: { thresholds: { low: 3, high: 1 }, decoder: { name: "CAN", inputs: [] } },
    });
    expect(junk.scopeSettings).toBeUndefined();
    expect(junk.logicSettings).toBeUndefined();
    // A decoder's missing or bad inputs are "none".
    expect(
      parseSchematic({ ...base(), logicSettings: { decoder: { name: "I2C", inputs: [1.5] } } }).logicSettings,
    ).toEqual({ decoder: { name: "I2C", inputs: [-1, -1] } });
  });

  // Wrong types anywhere must give a validation error, never a TypeError,
  // and whatever is accepted must be safe to use.
  it("survives wrong types in every field", () => {
    const junk: unknown[] = [null, undefined, 5, NaN, "", "x", true, [], {}, [1], [1, "a"], { a: 1 }];
    const cases: ((s: ReturnType<typeof base>, v: unknown) => void)[] = [
      ...[
        "version",
        "name",
        "parts",
        "wires",
        "spice",
        "panels",
        "sim",
        "probes",
        "logic",
        "scopeSettings",
        "logicSettings",
      ].map((k) => (s: object, v: unknown) => Object.assign(s, { [k]: v })),
      (s, v) => (s.parts[0] = v as never),
      (s, v) => (s.wires[0] = v as never),
      ...["id", "kind", "at", "rot", "params", "text", "model", "ports"].flatMap((k) =>
        [0, 1, 2].map(
          (i) => (s: ReturnType<typeof base>, v: unknown) => Object.assign(s.parts[i], { [k]: v }),
        ),
      ),
      ...["id", "a", "b"].map(
        (k) => (s: ReturnType<typeof base>, v: unknown) => Object.assign(s.wires[0], { [k]: v }),
      ),
    ];
    for (const [n, mutate] of cases.entries()) {
      for (const v of junk) {
        const s = base();
        mutate(s, v);
        let parsed;
        try {
          parsed = parseSchematic(s);
        } catch (e) {
          expect(e, `case ${n}, value ${JSON.stringify(v)}`).not.toBeInstanceOf(TypeError);
          continue;
        }
        for (const p of parsed.parts) {
          expect(p.id).toBeTruthy();
          expect(["string", "undefined"]).toContain(typeof p.text);
        }
        expect(() => connectivity(parsed)).not.toThrow();
      }
    }
  });
});

/** An in-memory key store; `fail` makes reads or writes throw. */
const memStore = (init: Record<string, unknown> = {}, fail: { get?: boolean; put?: boolean } = {}) => {
  const data = new Map(Object.entries(init));
  const store: KeyStore = {
    get: async (k) => {
      if (fail.get) throw new Error("blocked");
      return data.get(k);
    },
    put: async (k, v) => {
      if (fail.put) throw new Error("quota exceeded");
      data.set(k, v);
    },
  };
  return { data, store };
};

describe("the side of a part's name", () => {
  it("is kept, and dropped when it is not a side", () => {
    const side = (nameSide: unknown) => {
      const s = base();
      return parseSchematic({ ...s, parts: s.parts.map((p) => ({ ...p, nameSide })) }).parts[0].nameSide;
    };
    expect(side("left")).toBe("left");
    expect(side("up")).toBeUndefined();
  });
});

describe("a tri-state buffer's enable pin", () => {
  it("stays below in files from before it moved, and is above in new ones", () => {
    const u: Part = { id: "U1", kind: "tristate", at: [0, 0], rot: 0, params: { vcc: 5 } };
    const enable = (geometry: number) =>
      pinPositions(parseSchematic({ ...base(), geometry, parts: [u] }).parts[0])[1];
    expect(enable(10)).toEqual([0, 40]);
    expect(enable(GEOMETRY)).toEqual([0, -40]);
  });
});

describe("loadAutosave", () => {
  it("opens a valid autosave", async () => {
    const { store } = memStore({ autosave: DIVIDER });
    expect(await loadAutosave(store)).toEqual({ doc: DIVIDER, canSave: true });
  });

  it("starts empty and saves when there is no autosave", async () => {
    expect(await loadAutosave(memStore().store)).toEqual({ doc: null, canSave: true });
  });

  it("keeps a rejected autosave as a backup and says so", async () => {
    const bad = { version: 1, name: "t", parts: [{ id: "" }], wires: [] };
    const { data, store } = memStore({ autosave: bad });
    const r = await loadAutosave(store);
    expect(r.doc).toBeNull();
    expect(r.canSave).toBe(true);
    expect(r.error).toMatch(/could not be opened.*part 1/);
    expect(data.get(AUTOSAVE_BACKUP)).toEqual(bad);
  });

  it("turns autosave off when a rejected autosave cannot be backed up", async () => {
    const { store } = memStore({ autosave: { version: 9 } }, { put: true });
    const r = await loadAutosave(store);
    expect(r).toMatchObject({ doc: null, canSave: false });
    expect(r.error).toMatch(/Autosave is off/);
  });

  it("turns autosave off when the storage cannot be read", async () => {
    const r = await loadAutosave(memStore({}, { get: true }).store);
    expect(r).toMatchObject({ doc: null, canSave: false });
    expect(r.error).toMatch(/Autosave is off.*blocked/);
  });
});
