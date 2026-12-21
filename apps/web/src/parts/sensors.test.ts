/** Sensors in the real wasm engine: analog readings and an Uno reading the digital ones. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { liveInputs, withoutInputs } from "@/engine/live";
import { initSync, TransientSession } from "@/engine/wasm/engine";
import { circuit, dc, netlistOf, partCurrentsAt, R, V } from "./fixtures";
import { UNO_PINS, sliderAt, sliderValue } from "./registry";
import { gasResistance, SLIDERS, soilResistance } from "./sensors";

initSync({ module: readFileSync(fileURLToPath(new URL("../engine/wasm/engine_bg.wasm", import.meta.url))) });

describe("sensors", () => {
  it("analog sensors give their datasheet values", () => {
    const s = circuit([
      V(5, "vcc"),
      { kind: "lm35", nets: ["vcc", "t", "0"], params: { temp: 37 } },
      R(10e3, "vcc", "n"),
      { kind: "ntc", nets: ["n", "0"], params: { temp: 25 } },
      R(10e3, "vcc", "l"),
      { kind: "ldr", nets: ["l", "0"], params: { lux: 10 } },
    ]);
    const v = dc(netlistOf(s)).nodeVoltages;
    expect(v.t).toBeCloseTo(0.37, 4);
    expect(v.n).toBeCloseTo(2.5, 4);
    expect(v.l).toBeCloseTo(2.5, 4);
  });

  // What the canvas animates and `Bench.current` reads: currents into every pin, balancing to zero.
  it("modules report the current into each pin, supply included", () => {
    const at = (specs: Parameters<typeof circuit>[0]) => {
      const i = partCurrentsAt(circuit(specs), 1e-4).X1;
      expect(i.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 9);
      return i;
    };
    const lm35 = at([V(5, "vcc"), { kind: "lm35", id: "X1", nets: ["vcc", "t", "0"] }, R(1e3, "t", "0")]);
    expect(lm35[0]).toBeCloseTo(60e-6, 9);
    expect(lm35[1]).toBeCloseTo(-0.25e-3, 6);
    const pir = at([
      V(5, "vcc"),
      { kind: "pir", id: "X1", nets: ["vcc", "o", "0"], params: { closed: 1 } },
      R(10e3, "o", "0"),
    ]);
    expect(pir[0]).toBeCloseTo(65e-6, 9);
    expect(pir[1]).toBeCloseTo(-3.3 / 10.1e3, 6);
    const gas = at([
      V(5, "vcc"),
      { kind: "gasSensor", id: "X1", nets: ["vcc", "ao", "0"], params: { ppm: 1000 } },
    ]);
    expect(gas[0]).toBeCloseTo(0.15 + 5 / 20e3, 6);
    expect(at([V(5, "vcc"), { kind: "dht", id: "X1", nets: ["vcc", "d", "0"] }])[0]).toBeGreaterThan(1.5e-3);
    expect(at([V(5, "vcc"), { kind: "hcsr04", id: "X1", nets: ["vcc", "", "", "0"] }])[0]).toBeCloseTo(
      15e-3,
      6,
    );
    const pv = at([{ kind: "solar", id: "X1", nets: ["p", "0"] }, R(10, "p", "0")]);
    expect(pv[0]).toBeLessThan(-0.3);
  });

  it("a sensor's reading is a live input, so changing it does not restart the run", () => {
    const a = netlistOf(circuit([{ kind: "ntc", id: "TH1", nets: ["a", "0"], params: { temp: 25 } }]));
    const b = netlistOf(circuit([{ kind: "ntc", id: "TH1", nets: ["a", "0"], params: { temp: 60 } }]));
    expect(withoutInputs(a)).toEqual(withoutInputs(b));
    expect(liveInputs(b)[0].value).toBeCloseTo(10e3 * Math.exp(3950 * (1 / 333.15 - 1 / 298.15)), 6);
  });

  it("the LDR's slider is logarithmic", () => {
    const s = SLIDERS.ldr;
    expect(sliderAt(s, 100)).toBeCloseTo(0.5, 6);
    expect(sliderValue(s, 0.5)).toBeCloseTo(100, 6);
    expect(sliderValue(s, 2)).toBe(s.max);
  });

  // The modules follow their own supply: with a 3.3 V board, on its 3.3 V or (HC-SR04) on 5 V.
  it.each([
    [5, "vcc"],
    [3.3, "vcc"],
    [3.3, "v5"],
  ])(
    "an Uno at %s V times an HC-SR04 (on %s) echo and reads a DHT22",
    (vcc, ranger) => {
      const hex = readFileSync(
        fileURLToPath(new URL("../../../../crates/avr/tests/firmware/sensors.hex", import.meta.url)),
        "utf8",
      );
      const nets = UNO_PINS.map(
        (n) => ({ D8: "echo", D9: "trig", D2: "data", GND: "0", "5V": "vcc" })[n] ?? `${n}_n`,
      );
      const s = circuit([
        V(5, "v5"),
        { kind: "arduinoUno", nets, text: hex, params: { vcc } },
        { kind: "hcsr04", nets: [ranger, "trig", "echo", "0"], params: { cm: 123 } },
        { kind: "dht", model: "dht22", nets: ["vcc", "data", "0"], params: { temp: -10.1, hum: 65.2 } },
      ]);
      const session = new TransientSession(JSON.stringify(netlistOf(s)), JSON.stringify({ tstep: 2e-6 }));
      session.advance(0.025, 1e9);
      const out = JSON.parse(session.takeSerial()) as Record<string, number[]>;
      expect(String.fromCharCode(...Object.values(out)[0])).toBe("cm 123\nT -101 H 652 ok\n");
    },
    60_000,
  );

  it("a reverse-biased photodiode passes its photocurrent, 50 nA per lux", () => {
    const vout = (lux: number) =>
      dc(
        netlistOf(
          circuit([
            V(5, "vcc"),
            R(100e3, "k", "0"),
            { kind: "photodiode", nets: ["k", "vcc"], params: { lux } },
          ]),
        ),
      ).nodeVoltages.k;
    // Anode to 100 kΩ, cathode to 5 V: the photocurrent flows out of the anode into the resistor.
    expect(vout(100)).toBeCloseTo(100 * 50e-9 * 100e3, 2);
    expect(vout(0.1)).toBeLessThan(0.01);
  });

  it("a PIR module's output follows the motion setting, 3.3 V when it sees motion", () => {
    const out = (closed: number) =>
      dc(
        netlistOf(
          circuit([
            V(5, "vcc"),
            R(10e3, "out", "0"),
            { kind: "pir", nets: ["vcc", "out", "0"], params: { closed } },
          ]),
        ),
      ).nodeVoltages.out;
    expect(out(1)).toBeCloseTo((3.3 * 10e3) / 10.1e3, 3);
    expect(out(0)).toBeCloseTo(0, 6);
  });

  it("the gas module's analog output rises with the concentration", () => {
    const ao = (ppm: number) =>
      dc(netlistOf(circuit([V(5, "vcc"), { kind: "gasSensor", nets: ["vcc", "ao", "0"], params: { ppm } }])))
        .nodeVoltages.ao;
    expect(ao(1000)).toBeCloseTo(2.5, 3);
    expect(ao(10)).toBeCloseTo((5 * 10e3) / (10e3 + gasResistance(10)), 3);
    expect(ao(10)).toBeLessThan(0.6);
    expect(ao(5000)).toBeGreaterThan(3.3);
    expect(gasResistance(1)).toBe(98e3);
  });

  it("the soil probe runs from 500 kΩ dry to 1 kΩ wet", () => {
    expect(soilResistance(0)).toBeCloseTo(500e3, 3);
    expect(soilResistance(100)).toBeCloseTo(1e3, 6);
    const v = dc(
      netlistOf(
        circuit([
          V(5, "vcc"),
          R(10e3, "vcc", "p"),
          { kind: "soilProbe", nets: ["p", "0"], params: { moisture: 50 } },
        ]),
      ),
    ).nodeVoltages.p;
    expect(v).toBeCloseTo((5 * soilResistance(50)) / (soilResistance(50) + 10e3), 4);
    expect(
      partCurrentsAt(circuit([V(5, "a"), { kind: "soilProbe", id: "SP1", nets: ["a", "0"] }]), 1e-4).SP1[0],
    ).toBeCloseTo(5 / soilResistance(50), 9);
  });
});
