/**
 * Intel HEX checks for firmware files, mirroring the engine's parser
 * (`crates/avr/src/hex.rs`): record types 00 (data), 01 (end), 02 and 04
 * (segment and linear base addresses); 03 and 05 (start address) are ignored.
 */

export interface HexInfo {
  /** Bytes of program image (highest data address + 1 − `memStart`). */
  size: number;
}

/**
 * Check `text` and measure its image; throws an `Error` saying what is wrong.
 * Data at or above `memEnd` (HEX address) belongs to other memories (a
 * dsPIC's configuration words and data EEPROM) and is not counted, nor is
 * data below `memStart` (where flash starts, 0x08000000 on an STM32).
 */
export function parseHex(text: string, memEnd = Infinity, memStart = 0): HexInfo {
  let base = 0;
  let size = 0;
  let records = 0;
  const lines = text.split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n].trim();
    if (!line) continue;
    const where = `line ${n + 1}`;
    if (!line.startsWith(":") || line.length < 11 || line.length % 2 === 0) {
      throw new Error(`${where}: not an Intel HEX record`);
    }
    const bytes: number[] = [];
    for (let i = 1; i < line.length; i += 2) {
      const b = Number.parseInt(line.slice(i, i + 2), 16);
      if (Number.isNaN(b) || !/^[0-9a-fA-F]{2}$/.test(line.slice(i, i + 2))) {
        throw new Error(`${where}: bad hex digits`);
      }
      bytes.push(b);
    }
    const [len, hi, lo, type] = bytes;
    if (bytes.length !== len + 5) throw new Error(`${where}: length does not match`);
    if (bytes.reduce((s, b) => (s + b) & 0xff, 0) !== 0) throw new Error(`${where}: checksum mismatch`);
    records++;
    const data = bytes.slice(4, 4 + len);
    switch (type) {
      case 0:
        {
          const at = base + ((hi << 8) | lo);
          if (len > 0 && at < memEnd && at >= memStart) size = Math.max(size, at - memStart + len);
        }
        break;
      case 1:
        return { size };
      case 2:
        base = ((data[0] << 8) | data[1]) * 16;
        break;
      case 4:
        base = ((data[0] << 8) | data[1]) * 0x10000;
        break;
      case 3:
      case 5:
        break;
      default:
        throw new Error(`${where}: unknown record type ${type}`);
    }
  }
  if (records === 0) throw new Error("no records");
  return { size };
}
