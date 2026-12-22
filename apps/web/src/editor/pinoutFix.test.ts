/**
 * Files saved before pin layouts were corrected: every connection stays on
 * the pin of the same name. The fixtures `fixtures/*.v2.mcusim.json` are
 * documents as revision 2 saved them: the IPS inverter example (labels on RF2
 * and RF3), and a PIC16F887 wired with stubs to labels and to a resistor, a
 * one-step stub, a jumper between two pins, a bus wire through two pins and
 * grounds on pins. `fixtures/*.v3.mcusim.json` are revision-3 documents: a
 * Blue Pill and a Black Pill wired on their (then mirrored) B12…3.3 row with a
 * stub, a label and a ground on pins, a jumper and a bus wire through a pin,
 * and a DS1307 Tiny RTC wired on its 5-pin header. `esp01-wiring.v5` is an
 * ESP-01 and a turned ESP-01S on their 2×4 headers: stubs to labels on TX,
 * RX, VCC and EN, a label and a ground on pins, IO0 wired to a ground.
 * `max7219-dout.v5` is a generic and an FC-16 module with a stub on DOUT.
 * `max7219-default.v8` is a revision-8 module without the wiring setting
 * (FC-16 then), wired on its right-hand input header.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXAMPLES } from "@/examples";
import { pinNamesOf } from "@/parts/registry";
import { addPoints, pointKey, rotate, type Pt } from "./geometry";
import type { Part, Schematic } from "./model";
import { isLegacyKind } from "./legacyInstruments";
import { connectivity, pinPositions } from "./netlist";
import { renamedIps, sorted } from "./fixtures/ipsNames";
import { oldPinPlaces } from "./pinoutFix";
import { BOARD_KINDS } from "@/parts/symbols";
import { GEOMETRY, parseSchematic, withGeometry } from "./storage";

const file = (id: string, revision: number): Schematic =>
  JSON.parse(readFileSync(new URL(`./fixtures/${id}.v${revision}.mcusim.json`, import.meta.url), "utf8"));
const v2File = (id: string) => file(id, 2);
const example = (id: string) => EXAMPLES.find((e) => e.id === id)!.build();

/**
 * For each pin name of `chip`, the other part pins ("R1:0") and chip pins
 * ("U1:RB0") on its net, given where each chip pin sits. Parts not in `only`
 * (labels the migration added) are left out.
 */
function netsByPinName(s: Schematic, chip: string, places: (Pt | null)[], only: Set<string>) {
  const u = s.parts.find((p) => p.id === chip)!;
  const names = pinNamesOf(u)!;
  // The chip swapped for a probe label on each pin place, so its pins join nothing else.
  const probes = places.flatMap((at, k): Part[] =>
    at ? [{ id: `probe${k}`, kind: "label", at, rot: 0, params: {}, text: `probe${k}` }] : [],
  );
  const c = connectivity({ ...s, parts: [...s.parts.filter((p) => p !== u), ...probes] });
  const netOf = places.map((at, k) => (at ? c.nets[`probe${k}`][0] : undefined));
  const out: Record<string, string[]> = {};
  names.forEach((name, k) => {
    const n = netOf[k];
    if (n === undefined) {
      out[`${name}#${k}`] = [];
      return;
    }
    out[`${name}#${k}`] = [
      ...s.parts
        .filter((p) => p !== u && only.has(p.id))
        .flatMap((p) => c.nets[p.id].flatMap((m, i) => (m === n ? [`${p.id}:${i}`] : []))),
      ...names.filter((_, j) => j !== k && netOf[j] === n).map((x) => `${chip}:${x}`),
    ].sort();
  });
  return out;
}

/**
 * Like `netsByPinName` for several chips at once (boards wired to each other):
 * every pin of each chip in `places`, by "id:name#k", and what else is on its net.
 */
function boardNets(s: Schematic, places: Map<string, (Pt | null)[]>, only: Set<string>) {
  const chips = s.parts.filter((p) => places.has(p.id));
  const pins = chips.flatMap((u) =>
    pinNamesOf(u)!.map((name, k) => ({ tag: `${u.id}:${name}#${k}`, at: places.get(u.id)![k] })),
  );
  const probes = pins.flatMap(({ tag, at }): Part[] =>
    at ? [{ id: tag, kind: "label", at, rot: 0, params: {}, text: tag }] : [],
  );
  const c = connectivity({ ...s, parts: [...s.parts.filter((p) => !places.has(p.id)), ...probes] });
  const netOf = (tag: string) => c.nets[tag]?.[0];
  const out: Record<string, string[]> = {};
  for (const { tag } of pins) {
    const n = netOf(tag);
    out[tag] =
      n === undefined
        ? []
        : [
            ...s.parts
              .filter((p) => !places.has(p.id) && only.has(p.id))
              .flatMap((p) => c.nets[p.id].flatMap((m, i) => (m === n ? [`${p.id}:${i}`] : []))),
            ...pins.filter((q) => q.tag !== tag && netOf(q.tag) === n).map((q) => q.tag),
          ].sort();
  }
  return out;
}

describe("files saved at pin-layout revision 2", () => {
  for (const [id, chip] of [
    ["ips-inverter", "U1"],
    ["pic16f887-wiring", "U1"],
  ]) {
    it(`${id}: every pin keeps its net, by name`, () => {
      const raw = v2File(id);
      expect(raw.geometry).toBe(2);
      const u = raw.parts.find((p) => p.id === chip)!;
      const before = netsByPinName(raw, chip, oldPinPlaces(u)!, new Set(raw.parts.map((p) => p.id)));
      const s = parseSchematic(raw);
      const after = netsByPinName(s, chip, pinPositions(u), new Set(raw.parts.map((p) => p.id)));
      expect(after).toEqual(before);
      // Something is connected, so the check means something.
      expect(Object.values(before).filter((v) => v.length).length).toBeGreaterThan(5);
      expect(connectivity(s).warnings).toEqual([]);
    });
  }

  it("ips-inverter: the labels on the dsPIC's pins move (RF2 and RF3 swap rows), giving the example's netlist", () => {
    const s = parseSchematic(v2File("ips-inverter"));
    const now = connectivity(example("ips-inverter"));
    expect(renamedIps(connectivity(s).netlist, now)).toEqual(sorted(now.netlist));
    const raw = v2File("ips-inverter");
    const moved = s.parts.filter((p, i) => pointKey(p.at) !== pointKey(raw.parts[i].at));
    // Every label on a pin moves out with the widened package (8); only RF2's and RF3's change rows (3).
    const u = raw.parts.find((p) => p.kind === "dspic30f2010")!;
    const onPins = new Set(oldPinPlaces(u)!.flatMap((q) => (q ? [pointKey(q)] : [])));
    const flags = raw.parts.filter((p) => p.kind === "label" && onPins.has(pointKey(p.at)));
    expect(moved.map((p) => p.text).sort()).toEqual(flags.map((p) => p.text).sort());
    const rowChanged = moved.filter((p) => p.at[1] !== raw.parts.find((q) => q.id === p.id)!.at[1]);
    expect(rowChanged.map((p) => p.text).sort()).toEqual(["lcd_d4", "lcd_d5"]);
    expect(s.wires).toEqual(raw.wires);
  });

  it("pic16f887-wiring: wires leave the old pin places, labelled with their net's name", () => {
    const raw = v2File("pic16f887-wiring");
    const s = parseSchematic(raw);
    const u = s.parts.find((p) => p.id === "U1")!;
    const old = new Set(oldPinPlaces(u)!.flatMap((q) => (q ? [pointKey(q)] : [])));
    for (const w of s.wires) expect(old.has(pointKey(w.a)) || old.has(pointKey(w.b)), w.id).toBe(false);
    const added = s.parts.filter((p) => !raw.parts.some((q) => q.id === p.id)).map((p) => p.text);
    // "led" needs no new label: its stub was one step long and the far end is now RB1's place
    // (revision 8 widened the package), so the stub goes and the user's label follows RD0.
    expect(new Set(added)).toEqual(new Set(["vdd", "bus", "U1.RE3"]));
    const rd0 = pinPositions(u)[pinNamesOf(u)!.indexOf("RD0")];
    expect(s.parts.find((p) => p.id === "NL5")!.at).toEqual(rd0);
    expect(s.notes).toBeUndefined();
  });

  it("warns, without moving anything, where another part's pin touched a moved pin", () => {
    const chip: Part = { id: "U1", kind: "dspic30f2010", at: [400, 400], rot: 0, params: {} };
    const rf2 = oldPinPlaces(chip)![pinNamesOf(chip)!.findIndex((n) => n.startsWith("RF2"))]!;
    const r: Part = { id: "R1", kind: "resistor", at: rf2, rot: 0, params: { ohms: 1e3 } };
    const r1 = { ...r, at: [rf2[0] - pinPositions({ ...r, at: [0, 0] })[0][0], rf2[1]] as Pt };
    const s = parseSchematic({ version: 1, geometry: 2, name: "x", parts: [chip, r1], wires: [] });
    expect(s.parts.find((p) => p.id === "R1")!.at).toEqual(r1.at);
    expect(s.notes).toHaveLength(1);
    expect(s.notes![0]).toMatchObject({ kind: "text", color: "red" });
    expect((s.notes![0] as { text: string }).text).toContain("R1");
  });

  it("leaves documents of the current revision alone", () => {
    for (const id of ["ips-inverter", "dspic2010-pot-dimmer"]) {
      const s = example(id);
      const saved = JSON.parse(JSON.stringify(withGeometry(s)));
      expect(saved.geometry).toBe(GEOMETRY);
      const back = parseSchematic(saved);
      expect(back.parts).toEqual(s.parts);
      expect(back.wires).toEqual(s.wires);
    }
  });

  it("leaves revision-2 documents without a moved pin in use alone", () => {
    // pic-lcd: another PIC; the dimmer: a dsPIC30F2010 with pins 17 and 18 open.
    for (const id of ["pic-lcd", "dspic2010-pot-dimmer"]) {
      const s = example(id);
      const back = parseSchematic({ ...JSON.parse(JSON.stringify(s)), geometry: 2 });
      expect(back.parts).toEqual(s.parts);
      expect(back.wires).toEqual(s.wires);
      expect(back.notes).toEqual(s.notes);
    }
  });
});

describe("files saved at pin-layout revision 3", () => {
  const cases: [string, string, number][] = [
    ["pill-wiring", "U1", 3],
    ["pill-wiring", "U2", 3],
    ["rtc-wiring", "RTC1", 3],
    // A revision-2 file goes through the revision-3 and revision-4 corrections.
    ["pill-wiring", "U1", 2],
    ["rtc-wiring", "RTC1", 2],
  ];
  for (const [id, chip, revision] of cases) {
    it(`${id} ${chip} (saved as revision ${revision}): every pin keeps its net, by name`, () => {
      const raw = { ...file(id, 3), geometry: revision };
      const u = raw.parts.find((p) => p.id === chip)!;
      const all = new Set(raw.parts.map((p) => p.id));
      const before = netsByPinName(raw, chip, oldPinPlaces(u, revision)!, all);
      const s = parseSchematic(raw);
      const after = netsByPinName(s, chip, pinPositions(u), all);
      expect(after).toEqual(before);
      expect(connectivity(s).warnings).toEqual([]);
      expect(s.notes).toBeUndefined();
    });
  }

  it("pill-wiring: every pin moves (the row mirrored at 4, leads out at 7), wires leave the old places", () => {
    const raw = file("pill-wiring", 3);
    const s = parseSchematic(raw);
    const old = new Set(
      ["U1", "U2"].flatMap((id) => {
        const u = s.parts.find((p) => p.id === id)!;
        const now = pinPositions(u).map(pointKey);
        return oldPinPlaces(u, 3)!.flatMap((q, k) => (q && pointKey(q) !== now[k] ? [pointKey(q)] : []));
      }),
    );
    expect(old.size).toBe(2 * 44);
    for (const w of s.wires) expect(old.has(pointKey(w.a)) || old.has(pointKey(w.b)), w.id).toBe(false);
    // The user's "led" label, plus one on the cut-back C13 wire and one on the C13 pin.
    expect(s.parts.filter((p) => p.kind === "label" && p.text === "led")).toHaveLength(3);
  });

  it("rtc-wiring: the new DS and BAT pins are left open", () => {
    const s = parseSchematic(file("rtc-wiring", 3));
    const nets = connectivity(s).nets.RTC1;
    const names = pinNamesOf(s.parts.find((p) => p.id === "RTC1")!)!;
    const open = new Set(nets.filter((n, k) => nets.indexOf(n) === k && nets.lastIndexOf(n) === k));
    expect(open.has(nets[names.indexOf("DS")])).toBe(true);
    expect(open.has(nets[names.indexOf("BAT")])).toBe(true);
  });

  it("leaves documents of the current revision alone", () => {
    for (const id of ["stm32-pot-dimmer", "avr-rtc-clock"]) {
      const s = example(id);
      const back = parseSchematic(JSON.parse(JSON.stringify(withGeometry(s))));
      expect(back.parts).toEqual(s.parts);
      expect(back.wires).toEqual(s.wires);
    }
  });
});

describe("files saved at pin-layout revision 4", () => {
  it("max7219-wiring: a part without the wiring setting keeps the generic layout and its wires", () => {
    const raw = file("max7219-wiring", 4);
    expect(raw.parts[0].params.wiring).toBeUndefined();
    const s = parseSchematic(raw);
    const ds = s.parts.find((p) => p.id === "DS1")!;
    expect(ds.params.wiring).toBe(0);
    const nets = connectivity(s).nets;
    const label = (text: string) => nets[s.parts.find((p) => p.text === text)!.id][0];
    // VCC GND DIN CS CLK on the labels, as wired; DOUT open.
    expect(nets.DS1.slice(0, 5)).toEqual(["5v", "gnd", "din", "load", "clk"].map(label));
    expect(s.wires).toEqual(raw.wires);
    // Saved again, the old value is written out and survives the next load.
    const back = parseSchematic(JSON.parse(JSON.stringify(withGeometry(s))));
    expect(back.parts.find((p) => p.id === "DS1")!.params.wiring).toBe(0);
  });

  it("max7219-wiring: a current-revision part without the setting is a generic module", () => {
    const raw = { ...file("max7219-wiring", 4), geometry: GEOMETRY };
    expect(parseSchematic(raw).parts.find((p) => p.id === "DS1")!.params.wiring).toBe(0);
  });
});

describe("files saved at pin-layout revision 8", () => {
  it("max7219-default: a part without the wiring setting stays FC-16, with its wires and nets", () => {
    const raw = file("max7219-default", 8);
    expect(raw.parts[0].params.wiring).toBeUndefined();
    const s = parseSchematic(raw);
    expect(s.parts.find((p) => p.id === "DS1")!.params.wiring).toBe(1);
    const nets = connectivity(s).nets;
    const label = (text: string) => nets[s.parts.find((p) => p.text === text)!.id][0];
    // VCC GND DIN CS CLK on the labels, as wired on the FC-16 input header (right); DOUT open.
    expect(nets.DS1.slice(0, 5)).toEqual(["5v", "gnd", "din", "load", "clk"].map(label));
    expect(s.wires).toEqual(raw.wires);
    expect(s.parts.map((p) => p.at)).toEqual(raw.parts.map((p) => p.at));
    // Saved again, the explicit value survives the next load.
    const back = parseSchematic(JSON.parse(JSON.stringify(withGeometry(s))));
    expect(back.parts.find((p) => p.id === "DS1")!.params.wiring).toBe(1);
  });
});

describe("files saved at pin-layout revision 5", () => {
  const raw = file("esp01-wiring", 5);
  const all = new Set(raw.parts.map((p) => p.id));

  for (const chip of ["ESP1", "ESPS1"])
    it(`esp01-wiring ${chip}: GPIO0, GPIO2, TX and RX keep their nets, GPIO1 and GPIO3 are new`, () => {
      const u = raw.parts.find((p) => p.id === chip)!;
      const before = netsByPinName(raw, chip, oldPinPlaces(u, 5)!, all);
      const s = parseSchematic(raw);
      const after = netsByPinName(s, chip, pinPositions(u), all);
      expect(after).toEqual(before);
      expect(after["GPIO1#1"]).toEqual([]);
      expect(after["GPIO3#5"]).toEqual([]);
    });

  for (const chip of ["DS1", "DS2"])
    it(`max7219-dout ${chip}: DOUT keeps its net in the output header, the input header stays`, () => {
      const raw = file("max7219-dout", 5);
      const u = raw.parts.find((p) => p.id === chip)!;
      const ids = new Set(raw.parts.map((p) => p.id));
      const before = netsByPinName(raw, chip, oldPinPlaces(u, 5)!, ids);
      const s = parseSchematic(raw);
      expect(netsByPinName(s, chip, pinPositions(u), ids)).toEqual(before);
      expect(before["DOUT#5"]).toHaveLength(1);
      expect(s.wires.find((w) => w.id === "W2")).toEqual(raw.wires.find((w) => w.id === "W2"));
      expect(s.notes).toBeUndefined();
    });

  // e2e files with boards carry no revision: their board pins come out to the leads' ends at load.
  for (const id of [
    "bluepill-echo",
    "esp32-devkit",
    "glcd",
    "nodemcu-echo",
    "tft",
    "uno-echo",
    "uno-i2c",
    "uno-spi",
    "uno-terminal",
  ]) {
    it(`the e2e ${id} file (no revision): every board pin keeps its net, by name`, () => {
      const raw: Schematic = JSON.parse(
        readFileSync(new URL(`../../e2e/fixtures/${id}.mcusim.json`, import.meta.url), "utf8"),
      );
      expect(raw.geometry).toBeUndefined();
      const s = parseSchematic(raw);
      // The removed logic analyser part (uno-i2c, uno-spi) and its labels are not compared.
      const ids = new Set(s.parts.map((p) => p.id));
      const known = { ...raw, parts: raw.parts.filter((p) => !isLegacyKind(p.kind)) };
      const boards = raw.parts.filter((p) => BOARD_KINDS.includes(p.kind));
      expect(boards.length).toBeGreaterThan(0);
      const before = boardNets(known, new Map(boards.map((u) => [u.id, oldPinPlaces(u, 1)!])), ids);
      const after = boardNets(s, new Map(boards.map((u) => [u.id, pinPositions(u)])), ids);
      expect(after).toEqual(before);
      expect(connectivity(s).warnings).toEqual([]);
      expect(s.notes).toBeUndefined();
    });
  }

  it("the e2e MAX7219 file (no revision, generic wiring) keeps its labels on the input header", () => {
    const raw: Schematic = JSON.parse(
      readFileSync(new URL("../../e2e/fixtures/max7219.mcusim.json", import.meta.url), "utf8"),
    );
    const s = parseSchematic(raw);
    const nets = connectivity(s).nets;
    const flag = (id: string) => nets[id][0];
    expect(nets.DS2.slice(0, 5)).toEqual(["L_DS2_0", "G_DS2_1", "L_DS2_2", "L_DS2_3", "L_DS2_4"].map(flag));
    expect(s.parts).toEqual(
      raw.parts.map((p) => ({ ...p, params: s.parts.find((q) => q.id === p.id)!.params })),
    );
  });

  it("max7219: an old wire across the new output header's places gets a note on each new pin it touches", () => {
    const raw = file("max7219-dout", 5);
    const s = parseSchematic({ ...raw, wires: [...raw.wires, { id: "W9", a: [720, 300], b: [720, 200] }] });
    expect(s.notes?.map((n) => (n.kind === "text" ? n.text : "")).sort()).toEqual([
      "DS1 pin GND OUT is new here: check the wire",
      "DS1 pin VCC OUT is new here: check the wire",
    ]);
  });

  it("esp01-wiring: wires on the removed pins are cut back, with a note on each", () => {
    const s = parseSchematic(raw);
    const gone = (
      [
        [320, 360],
        [320, 400],
        [340, 340],
        [600, 220],
      ] as Pt[]
    ).map(pointKey);
    for (const w of s.wires)
      expect(gone.includes(pointKey(w.a)) || gone.includes(pointKey(w.b)), w.id).toBe(false);
    expect(s.wires.find((w) => w.id === "W3")).toEqual({ id: "W3", a: [260, 400], b: [300, 400] });
    expect(s.notes?.map((n) => (n.kind === "text" ? n.text : "")).sort()).toEqual([
      "ESP1 pin EN no longer exists: check the wire here",
      "ESP1 pin GND no longer exists: check GND1 here",
      "ESP1 pin VCC no longer exists: check the wire here",
      "ESPS1 pin VCC no longer exists: check the wire here",
    ]);
    expect(s.notes!.every((n) => n.color === "red")).toBe(true);
  });
});

describe("files saved at pin-layout revision 9", () => {
  // Straight out of the part from each old pin, in pin order.
  const [up, down, left, right]: Pt[] = [
    [0, -60],
    [0, 60],
    [-60, 0],
    [60, 0],
  ];
  const cases = ([0, 1, 2, 3] as const).flatMap((rot) => [
    ["relay", rot, [up, down, down, up, up]] as const,
    ["timer555", rot, [down, left, right, up, right, left, left, up]] as const,
  ]);
  it.each(cases)("%s at rot %i: every pin keeps its net, by name", (kind, rot, outward) => {
    const part: Part = { id: "X1", kind, at: [400, 400], rot, params: {} };
    const old = oldPinPlaces(part, 9) as Pt[];
    // A wire from each old pin to a named net.
    const ends = old.map((at, k) => addPoints(at, rotate(outward[k], rot)));
    const raw: Schematic = {
      version: 1,
      geometry: 9,
      name: kind,
      parts: [
        part,
        ...ends.map((at, k): Part => ({
          id: `NL${k + 1}`,
          kind: "label",
          at,
          rot: 0,
          params: {},
          text: `net${k}`,
        })),
      ],
      wires: ends.map((b, k) => ({ id: `W${k + 1}`, a: old[k], b })),
    };
    const s = parseSchematic(raw);
    const nets = connectivity(s).nets;
    expect(nets.X1).toEqual(ends.map((_, k) => nets[`NL${k + 1}`][0]));
    expect(new Set(nets.X1).size).toBe(ends.length);
    expect(s.notes).toBeUndefined();
  });
});
