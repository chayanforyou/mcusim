import { describe, expect, it } from "vitest";
import { autoMaxStep, documentSpeed, liveSettings, MAX_SPEED, SPEEDS, speedLabel } from "./live";
import type { Netlist } from "./protocol";

describe("speed labels", () => {
  it("names real time and max, and the rest as simulated time per second", () => {
    expect(speedLabel(1)).toBe("Real time");
    expect(speedLabel(MAX_SPEED)).toBe("Max");
    expect(speedLabel(1e-3)).toMatch(/^1 ?ms\/s$/);
    expect(new Set(SPEEDS.map(speedLabel)).size).toBe(SPEEDS.length);
  });
});

describe("live settings", () => {
  const sine: Netlist = {
    elements: [
      {
        kind: "voltageSource",
        id: "V1",
        pos: "a",
        neg: "0",
        volts: { shape: "sine", offset: 0, amplitude: 1, freq: 1e3 },
      },
    ],
  };

  it("limits the step to 200 points per period by default", () => {
    expect(autoMaxStep(sine)).toBeCloseTo(5e-6, 12);
    expect(liveSettings(sine).params).toEqual({ tstep: autoMaxStep(sine), maxStep: autoMaxStep(sine) });
  });

  it("takes the user's max step, keeping the output interval automatic", () => {
    const { params, speed } = liveSettings(sine, 1e-7);
    expect(params).toEqual({ tstep: autoMaxStep(sine), maxStep: 1e-7 });
    expect(speed).toBe(liveSettings(sine).speed);
  });

  it("asks the engine to power on from zero only when chosen", () => {
    expect(liveSettings(sine, undefined, "zero").params).toEqual({
      tstep: autoMaxStep(sine),
      maxStep: autoMaxStep(sine),
      start: "zero",
    });
    expect(liveSettings(sine, undefined, "op").params).toEqual(liveSettings(sine).params);
  });
});

describe("document speed", () => {
  it("reads the saved speed, with max as the engine's whole budget", () => {
    expect(documentSpeed(undefined)).toBeUndefined();
    expect(documentSpeed({})).toBeUndefined();
    expect(documentSpeed({ speed: 0.1 })).toBe(0.1);
    expect(documentSpeed({ speed: "max" })).toBe(MAX_SPEED);
  });
});
