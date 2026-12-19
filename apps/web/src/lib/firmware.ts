/**
 * Firmware images of microcontroller parts. Intel HEX is kept as text; ELF
 * and raw binary files (for parts that take them) are kept as
 * `base64:<data>`, which the engine decodes (`crates/stm32/src/image.rs`
 * reads ELF program headers at their physical addresses, a raw binary at
 * the flash base).
 */
import { parseHex } from "./hex";

/** Where a part's program goes and which files it takes. */
export interface FirmwareSpace {
  /** Flash size (bytes of HEX address space). */
  flash: number;
  /** HEX address of the flash start (0x08000000 on an STM32). */
  memStart?: number;
  /** HEX data at or above this address is not program memory. */
  memEnd?: number;
  /** ELF and raw binary files are accepted besides Intel HEX. */
  binary?: boolean;
  /** ELF and binary only (no Intel HEX). */
  noHex?: boolean;
  /**
   * ELF size is the sum of its segments, not their address span (ESP8266:
   * RAM and flash segments are far apart).
   */
  sparse?: boolean;
}

const PREFIX = "base64:";

export const isBinary = (text: string) => text.trimStart().startsWith(PREFIX);

function decode(text: string): Uint8Array {
  const raw = atob(text.trim().slice(PREFIX.length));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function encode(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return PREFIX + btoa(s);
}

const isElf = (b: Uint8Array) => b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46;

/**
 * Program size of a 32-bit little-endian ELF: loaded bytes past `memStart`,
 * or with `sparse` the sum of the segments.
 */
function elfSize(b: Uint8Array, memStart: number, sparse = false): number {
  if (b[4] !== 1 || b[5] !== 1) throw new Error("not a 32-bit little-endian ELF file");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const phoff = v.getUint32(0x1c, true);
  const phentsize = v.getUint16(0x2a, true);
  const phnum = v.getUint16(0x2c, true);
  let size = 0;
  let loads = 0;
  for (let k = 0; k < phnum; k++) {
    const o = phoff + k * phentsize;
    if (o + 32 > b.length) throw new Error("truncated ELF program headers");
    if (v.getUint32(o, true) !== 1) continue;
    const paddr = v.getUint32(o + 12, true);
    const filesz = v.getUint32(o + 16, true);
    if (filesz === 0) continue;
    loads++;
    size = sparse ? size + filesz : Math.max(size, paddr - memStart + filesz);
  }
  if (loads === 0) throw new Error("the ELF file has nothing to load");
  return size;
}

/**
 * Results per image text, then per space: every edit rebuilds the netlist and
 * re-checks the same (often multi-MB) images, which never change once loaded.
 * Holds the last few images only.
 */
const checked = new Map<string, Map<string, { size: number } | { error: unknown }>>();
const CHECKED_IMAGES = 4;

/** Bytes of program memory the image takes; throws saying what is wrong. */
export function firmwareSize(text: string, fw: FirmwareSpace): number {
  let bySpace = checked.get(text);
  if (!bySpace) {
    if (checked.size >= CHECKED_IMAGES) checked.delete(checked.keys().next().value!);
    bySpace = new Map();
    checked.set(text, bySpace);
  }
  const space = [fw.flash, fw.memStart, fw.memEnd, fw.binary, fw.noHex, fw.sparse].join();
  let r = bySpace.get(space);
  if (!r) {
    try {
      r = { size: measure(text, fw) };
    } catch (error) {
      r = { error };
    }
    bySpace.set(space, r);
  }
  if ("error" in r) throw r.error;
  return r.size;
}

function measure(text: string, fw: FirmwareSpace): number {
  const start = fw.memStart ?? 0;
  if (!isBinary(text)) {
    if (fw.noHex) throw new Error("this part takes ELF or .bin files");
    const { size } = parseHex(text, fw.memEnd, start);
    return size;
  }
  if (!fw.binary) throw new Error("this part takes Intel HEX only");
  const b = decode(text);
  return isElf(b) ? elfSize(b, start, fw.sparse) : b.length;
}

/** Read a firmware file as the part's text: HEX as is, ELF / BIN as base64. */
export async function readFirmware(file: File, fw: FirmwareSpace): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hex = !fw.noHex && (bytes[0] === 0x3a || /\.(hex|ihx|ihex)$/i.test(file.name));
  const text = hex ? new TextDecoder().decode(bytes) : encode(bytes);
  firmwareSize(text, fw);
  return text;
}

/** File types the part's loader offers. */
export const firmwareAccept = (fw: FirmwareSpace) =>
  fw.noHex ? ".elf,.bin" : fw.binary ? ".hex,.ihx,.ihex,.elf,.bin" : ".hex,.ihx,.ihex";
