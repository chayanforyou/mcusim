import { describe, expect, it } from "vitest";
import type { Digital } from "@/components/logic/analyzer";
import { byteLabel, i2cAnnotations, spiAnnotations, uartAnnotations } from "./decoders";

/** A channel from its level changes: [time, level] pairs after a start level. */
const chan = (start: boolean, changes: [number, boolean][]): Digital => ({
  start,
  edges: changes.map(([t, high]) => ({ t, high })),
});

/** SPI mode 0 transfer of `out` / `inp`, clock period 2 µs, CS low around it. */
function spi(out: number[], inp: number[], cpol = false) {
  const sck: [number, boolean][] = [];
  const mosi: [number, boolean][] = [];
  const miso: [number, boolean][] = [];
  let t = 10e-6;
  let [mo, mi] = [false, false];
  out.forEach((b, i) => {
    for (let k = 7; k >= 0; k--) {
      const [o, n] = [((b >> k) & 1) === 1, ((inp[i] >> k) & 1) === 1];
      if (o !== mo) mosi.push([t, (mo = o)]);
      if (n !== mi) miso.push([t, (mi = n)]);
      sck.push([t + 1e-6, !cpol], [t + 2e-6, cpol]);
      t += 2e-6;
    }
  });
  return {
    sck: chan(cpol, sck),
    mosi: chan(false, mosi),
    miso: chan(false, miso),
    cs: chan(true, [
      [5e-6, false],
      [t + 5e-6, true],
    ]),
  };
}

/** I2C write of `bytes` to `addr`, each acknowledged, with start and stop. */
function i2c(addr: number, bytes: number[], read = false) {
  const scl: [number, boolean][] = [];
  const sda: [number, boolean][] = [];
  let t = 10e-6;
  let level = true;
  const setSda = (v: boolean) => {
    if (v !== level) sda.push([t, (level = v)]);
  };
  setSda(false); // start: SDA falls, SCL high
  t += 2e-6;
  scl.push([t, false]);
  for (const b of [(addr << 1) | (read ? 1 : 0), ...bytes]) {
    for (let k = 8; k >= 0; k--) {
      t += 1e-6;
      setSda(k === 0 ? false : ((b >> (k - 1)) & 1) === 1);
      t += 1e-6;
      scl.push([t, true]);
      t += 2e-6;
      scl.push([t, false]);
    }
  }
  t += 1e-6;
  setSda(false);
  t += 1e-6;
  scl.push([t, true]);
  t += 2e-6;
  setSda(true); // stop
  return { scl: chan(true, scl), sda: chan(true, sda) };
}

describe("decoders", () => {
  it("labels bytes", () => {
    expect(byteLabel(0x41)).toBe("0x41 'A'");
    expect(byteLabel(0x0a)).toBe("0x0A");
  });

  it("SPI mode 0: MOSI and MISO bytes under chip select", () => {
    const ch = spi([0x9f, 0x00], [0xff, 0xef]);
    const a = spiAnnotations(ch, 0);
    expect(a.filter((x) => x.row === 1).map((x) => x.text)).toEqual(["0x9F", "0x00"]);
    expect(a.filter((x) => x.row === 2).map((x) => x.text)).toEqual(["0xFF", "0xEF"]);
    // Without CS, the same bytes; deselected, nothing.
    expect(spiAnnotations({ ...ch, cs: undefined }, 0)).toHaveLength(4);
    expect(spiAnnotations({ ...ch, cs: chan(true, []) }, 0)).toHaveLength(0);
  });

  it("SPI: a byte cut off by the chip select leaves nothing in the next one", () => {
    const [sck, mosi, cs]: [number, boolean][][] = [[], [], [[0, false]]];
    const send = (t: number, bits: number[]) =>
      bits.forEach((bit, k) => {
        mosi.push([t + k, bit === 1]);
        sck.push([t + k + 0.3, true], [t + k + 0.7, false]);
      });
    send(1, [1, 1, 1]);
    cs.push([5, true], [6, false]);
    send(7, [0, 1, 0, 1, 1, 0, 1, 0]);
    const channels = { sck: chan(false, sck), mosi: chan(false, mosi), cs: chan(true, cs) };
    expect(spiAnnotations(channels, 0).map((x) => x.text)).toEqual([byteLabel(0x5a)]);
    expect(spiAnnotations(channels, 0, true).map((x) => x.text)).toEqual([byteLabel(0x5a)]);
  });

  it("SPI mode 2 (idle-high clock) samples on the falling edge", () => {
    const a = spiAnnotations(spi([0xa5], [0x3c], true), 2);
    expect(a.map((x) => x.text)).toEqual(["0xA5", "0x3C '<'"]);
  });

  it("I2C: start, address with direction, data, acknowledges, stop", () => {
    const { scl, sda } = i2c(0x3c, [0x00, 0xaf]);
    const a = i2cAnnotations(scl, sda);
    expect(a.map((x) => x.text)).toEqual(["S", "W 0x3C ACK", "0x00 ACK", "0xAF ACK", "P"]);
    const r = i2cAnnotations(...(Object.values(i2c(0x68, [], true)) as [Digital, Digital]));
    expect(r.map((x) => x.text)).toEqual(["S", "R 0x68 ACK", "P"]);
  });

  it("UART annotations mark errors", () => {
    const rx = chan(true, [
      [1e-3, false],
      [2e-3, true],
      [3e-3, false],
    ]);
    // Start bit, d0 high, then low for good: 0x01 with its stop bit low.
    const a = uartAnnotations(rx, 0, 20e-3, { baud: 1000, bits: 8, parity: "none", stop: 1 });
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ text: "0x01 framing", error: true, row: 0 });
  });
});
