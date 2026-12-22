/**
 * Protocol decoders for the logic analyser: UART, SPI and I2C over
 * digitised channels. Each returns annotations (a time span on a channel row
 * with a label), as a bench analyser draws them over the waveforms.
 */
import type { Digital } from "@/components/logic/analyzer";
import { decodeUart, type UartLine } from "./uart";

export interface Annotation {
  t0: number;
  t1: number;
  /** Index into the decoder's channel list (which row it is drawn on). */
  row: number;
  text: string;
  error?: boolean;
}

/** A byte as hex, with its character when printable. */
export function byteLabel(v: number): string {
  const hex = `0x${v.toString(16).toUpperCase().padStart(2, "0")}`;
  return v >= 32 && v < 127 ? `${hex} '${String.fromCharCode(v)}'` : hex;
}

/** Level at `t` (null if undecided). Edges are in time order. */
function levelAt(digital: Digital, t: number): boolean | null {
  let lo = 0;
  let hi = digital.edges.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (digital.edges[m].t <= t) lo = m + 1;
    else hi = m;
  }
  return lo === 0 ? digital.start : digital.edges[lo - 1].high;
}

/** UART frames on `rx` (row 0). */
export function uartAnnotations(rx: Digital, t0: number, t1: number, line: UartLine): Annotation[] {
  return decodeUart(rx, t0, t1, line).frames.map((f) => ({
    t0: f.t,
    t1: f.end,
    row: 0,
    text: f.error ? `${byteLabel(f.value)} ${f.error}` : byteLabel(f.value),
    ...(f.error ? { error: true } : {}),
  }));
}

export interface SpiChannels {
  sck: Digital;
  mosi?: Digital;
  miso?: Digital;
  /** Chip select, active low; without it every 8 clocks make a byte. */
  cs?: Digital;
}

/**
 * SPI bytes (MSB first) in `mode` 0–3 (CPOL = bit 1, CPHA = bit 0). Rows:
 * 0 SCK, 1 MOSI, 2 MISO, 3 CS. Bytes go on the MOSI and MISO rows.
 */
export function spiAnnotations(ch: SpiChannels, mode: number, lsbFirst = false): Annotation[] {
  const cpol = (mode & 2) !== 0;
  const cpha = (mode & 1) !== 0;
  // Data is sampled on the leading edge (CPHA 0) or the trailing edge (CPHA 1).
  const sampleRising = cpol === cpha;
  const out: Annotation[] = [];
  let bits = 0;
  let mosi = 0;
  let miso = 0;
  let first = 0;
  const csEdges = ch.cs?.edges ?? [];
  let csAt = 0;
  for (const e of ch.sck.edges) {
    // A deselect between clocks drops a partial byte.
    while (csAt < csEdges.length && csEdges[csAt].t <= e.t) {
      if (csEdges[csAt].high) bits = mosi = miso = 0;
      csAt++;
    }
    if (ch.cs && levelAt(ch.cs, e.t) !== false) continue;
    if (e.high !== sampleRising) continue;
    if (bits === 0) first = e.t;
    const bit = (d?: Digital) => (d && levelAt(d, e.t) ? 1 : 0);
    if (lsbFirst) {
      mosi |= bit(ch.mosi) << bits;
      miso |= bit(ch.miso) << bits;
    } else {
      mosi = (mosi << 1) | bit(ch.mosi);
      miso = (miso << 1) | bit(ch.miso);
    }
    if (++bits === 8) {
      if (ch.mosi) out.push({ t0: first, t1: e.t, row: 1, text: byteLabel(mosi) });
      if (ch.miso) out.push({ t0: first, t1: e.t, row: 2, text: byteLabel(miso) });
      bits = mosi = miso = 0;
    }
  }
  return out;
}

/**
 * I2C on rows 0 SCL and 1 SDA: start and stop conditions, the address byte
 * (7-bit address and R/W), data bytes, and each byte's ACK or NAK.
 */
export function i2cAnnotations(scl: Digital, sda: Digital): Annotation[] {
  const events = [
    ...scl.edges.map((e) => ({ ...e, line: "scl" as const })),
    ...sda.edges.map((e) => ({ ...e, line: "sda" as const })),
  ].sort((a, b) => a.t - b.t);
  const out: Annotation[] = [];
  let bits = -1; // −1: bus idle (no start seen)
  let value = 0;
  let first = 0;
  let addressNext = false;
  for (const e of events) {
    if (e.line === "sda") {
      if (levelAt(scl, e.t) !== true) continue;
      // SDA changing while SCL is high: start (falling) or stop (rising).
      out.push({ t0: e.t, t1: e.t, row: 1, text: e.high ? "P" : bits >= 0 ? "Sr" : "S" });
      bits = e.high ? -1 : 0;
      value = 0;
      addressNext = !e.high;
      continue;
    }
    if (!e.high || bits < 0) continue;
    // SCL rising: sample SDA.
    const bit = levelAt(sda, e.t) ? 1 : 0;
    if (bits === 0) first = e.t;
    if (bits < 8) {
      value = (value << 1) | bit;
      bits++;
      continue;
    }
    // Ninth clock: acknowledge.
    const ack = bit === 0 ? "ACK" : "NAK";
    const text = addressNext
      ? `${value & 1 ? "R" : "W"} 0x${(value >> 1).toString(16).toUpperCase().padStart(2, "0")} ${ack}`
      : `${byteLabel(value)} ${ack}`;
    out.push({ t0: first, t1: e.t, row: 1, text });
    addressNext = false;
    bits = 0;
    value = 0;
  }
  return out;
}
