/**
 * Microcontrollers drawn as their package, and files saved before that: the
 * fixtures in `fixtures/*.v1.mcusim.json` are the built-in examples as saved
 * with the old port-only layout (no `geometry` field).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXAMPLES } from "@/examples";
import {
  ATMEGA328P_DIP,
  ATMEGA328P_PACKAGE,
  ATMEGA328P_PINS,
  boxPins,
  dipPins,
  dipX,
  DSPIC30F2010_PACKAGE,
  DSPIC30F2010_PINS,
  DSPIC30F4013_PACKAGE,
  DSPIC30F4013_PINS,
  type ChipPin,
} from "@/parts/chips";
import { PIC_DEVICES } from "@/parts/picDevices";
import { PARTS, picDevice, picPackage, picPins, pinOffsets } from "@/parts/registry";
import type { Part, Schematic } from "./model";
import { connectivity } from "./netlist";
import { GEOMETRY, parseSchematic, withGeometry } from "./storage";

const OLD = ["pic-pwm-filter", "pic-lcd", "ips-inverter"];
const oldFile = (id: string): Schematic =>
  JSON.parse(readFileSync(new URL(`./fixtures/${id}.v1.mcusim.json`, import.meta.url), "utf8"));
const example = (id: string) => EXAMPLES.find((e) => e.id === id)!.build();

/** Every engine port pin sits on exactly one package pin; the others are not connected. */
function expectPackage(pkg: ChipPin[], ports: ChipPin[], n: number) {
  expect(pkg).toHaveLength(n);
  for (const q of ports)
    expect(
      pkg.filter((p) => p.name === q.name),
      q.name,
    ).toHaveLength(1);
  const portNames = new Set(ports.map((q) => q.name));
  for (const p of pkg) expect(p.nc ?? false, p.name).toBe(!portNames.has(p.name));
}

describe("package pinouts", () => {
  it("ATmega328P: DIP-28, port pins on the datasheet's pin numbers", () => {
    expectPackage(ATMEGA328P_PACKAGE, ATMEGA328P_PINS, 28);
    for (const [name, n] of Object.entries(ATMEGA328P_DIP)) expect(ATMEGA328P_PACKAGE[n - 1].name).toBe(name);
    expect(ATMEGA328P_PACKAGE.filter((p) => p.nc).map((p) => p.name)).toEqual([
      "RESET",
      "VCC",
      "GND",
      "AVCC",
      "GND",
    ]);
    expect(ATMEGA328P_PACKAGE[3].label).toBe("PD2 D2");
    expect(ATMEGA328P_PACKAGE[27].label).toBe("PC5 A5");
  });

  it("dsPIC30F2010 (28 pins) and dsPIC30F4013 (40 pins) carry every port pin once", () => {
    expectPackage(DSPIC30F2010_PACKAGE, DSPIC30F2010_PINS, 28);
    expectPackage(DSPIC30F4013_PACKAGE, DSPIC30F4013_PINS, 40);
  });

  it("every PIC device: its package from picDevices.ts", () => {
    for (const d of PIC_DEVICES) expectPackage(picPackage(d), picPins(d), d.package.length);
  });

  it("lays a package out pin 1 top left, counter-clockwise, one grid step apart", () => {
    expect(dipPins(8)).toEqual([
      [-60, -20],
      [-60, 0],
      [-60, 20],
      [-60, 40],
      [60, 40],
      [60, 20],
      [60, 0],
      [60, -20],
    ]);
  });
});

describe("files saved before package pinouts", () => {
  for (const id of OLD) {
    it(`${id}: keeps the old pin places, so every wire and label stays on its pin`, () => {
      const raw = oldFile(id);
      expect(raw.geometry).toBeUndefined();
      const s = parseSchematic(raw);
      // Microcontrollers are marked, nothing else changes but the removed oscilloscope part
      // and what led only to it (legacyInstruments.ts).
      const byId = new Map(raw.parts.map((p) => [p.id, p]));
      for (const p of s.parts) {
        const { pinout, ...rest } = p;
        expect(pinout).toBe(PARTS[p.kind].portsLayout ? "ports" : undefined);
        expect(rest).toEqual(byId.get(p.id));
      }
      const gone = raw.parts.filter((p) => !s.parts.some((q) => q.id === p.id)).map((p) => p.kind);
      expect(gone.every((k) => ["scope", "label", "ground"].includes(k))).toBe(true);
      expect(raw.wires).toEqual(expect.arrayContaining(s.wires));
      for (const p of s.parts.filter((q) => q.pinout)) {
        const d = PIC_DEVICES.find((x) => x.name === p.model);
        const ports = d ? picPins(d) : DSPIC30F2010_PINS;
        expect(pinOffsets(p)).toEqual(boxPins(ports));
      }
      // The same engine netlist as the example drawn today on the package layout.
      const c = connectivity(s);
      expect(c.warnings).toEqual([]);
      // (The IPS inverter example has since renamed its TLP250s from OC_* to U2–U5.)
      const renamed = JSON.stringify(c.netlist).replace(
        /OC_(ah|al|bh|bl)/g,
        (_, ch: string) => ({ ah: "U2", al: "U3", bh: "U4", bl: "U5" })[ch]!,
      );
      expect(JSON.parse(renamed)).toEqual(connectivity(example(id)).netlist);
    });
  }

  it("keeps the old layout through saving and loading again", () => {
    const s = parseSchematic(oldFile("pic-lcd"));
    const saved = JSON.parse(JSON.stringify(withGeometry(s)));
    expect(saved.geometry).toBe(GEOMETRY);
    expect(parseSchematic(saved)).toEqual(s);
  });

  it("draws microcontrollers of a current file as their package", () => {
    const s = parseSchematic(withGeometry(example("pic-lcd")));
    const pic = s.parts.find((p) => p.kind === "picmid")!;
    expect(pic.pinout).toBeUndefined();
    // The PIC16F628A's box is 120 wide (pins at ±80), so its names fit at full size.
    expect(dipX(picPackage(picDevice(pic)))).toBe(80);
    expect(pinOffsets(pic)).toEqual(dipPins(18, 80));
  });

  it("rejects an unknown pinout", () => {
    const part = { id: "U1", kind: "atmega328p", at: [0, 0], rot: 0, params: {}, pinout: "qfp" };
    const bad = { version: 1, name: "x", parts: [part as unknown as Part], wires: [] };
    expect(() => parseSchematic(bad)).toThrow("part 1: bad pinout");
  });
});
