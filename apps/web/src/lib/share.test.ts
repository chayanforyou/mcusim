import { describe, expect, it } from "vitest";
import { DIVIDER } from "@/editor/fixtures";
import { emptySchematic, type Schematic } from "@/editor/model";
import {
  decodeShare,
  encodeShare,
  MAX_ENCODED,
  MAX_JSON,
  replacingWork,
  shareFromHash,
  shareUrl,
} from "./share";

const rich: Schematic = {
  version: 1,
  name: "Ω-Teiler ✓ বিভাজক",
  parts: [
    { id: "R1", kind: "resistor", at: [0, 0], rot: 1, params: { ohms: 4700 } },
    { id: "NL1", kind: "label", at: [40, 0], rot: 0, params: {}, text: "Vout µ" },
  ],
  wires: [{ id: "w1", a: [0, 0], b: [40, 0] }],
  spice: ".model D1 D(IS=4n)\n* ünïcode comment\n",
  notes: [
    { id: "n1", kind: "text", at: [10, 10], text: "Hallo, 世界", size: 16 },
    { id: "n2", kind: "box", a: [0, 0], b: [80, 40], color: "teal", fill: true },
  ],
};

/** Deflate `bytes` the same way `encodeShare` does, as a share value. */
async function pack(bytes: Uint8Array): Promise<string> {
  const z = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const out = new Uint8Array(await new Response(z).arrayBuffer());
  return "1." + Buffer.from(out).toString("base64url");
}

describe("share links", () => {
  it("round-trips the divider and a circuit with notes, SPICE text and unicode", async () => {
    for (const s of [DIVIDER, rich]) {
      const value = await encodeShare(s);
      expect(value).toMatch(/^1\.[A-Za-z0-9_-]+$/);
      expect(await decodeShare(value)).toEqual(s);
    }
  });

  it("reads the share from a fragment and builds a link", async () => {
    const url = await shareUrl("https://example.test/app", rich);
    expect(url.startsWith("https://example.test/app#s=1.")).toBe(true);
    const hash = new URL(url).hash;
    expect(await decodeShare(shareFromHash(hash)!)).toEqual(rich);
    expect(shareFromHash("")).toBeNull();
    expect(shareFromHash("#other=1")).toBeNull();
  });

  it("rejects corrupted, truncated and foreign input with a ShareError", async () => {
    const value = await encodeShare(rich);
    const bad = [
      value.slice(0, value.length - 8), // cut short
      value.slice(0, 2) + "AAAA" + value.slice(6), // bytes changed
      "1.@@@", // not base64url
      "2." + value.slice(2), // unknown version
      "",
      await pack(new TextEncoder().encode("{not json")),
      await pack(new Uint8Array([0xff, 0xfe, 0xfd])), // not UTF-8
      await pack(new TextEncoder().encode(JSON.stringify({ ...rich, parts: [{ id: "X" }] }))),
    ];
    for (const v of bad) await expect(decodeShare(v), v.slice(0, 20)).rejects.toThrow(/./);
    for (const v of bad) await expect(decodeShare(v)).rejects.toHaveProperty("name", "ShareError");
    await expect(decodeShare(bad[7])).rejects.toThrow("part 1: unknown kind undefined");
  });

  it("asks before replacing only real work", () => {
    expect(replacingWork(emptySchematic())).toBe(false);
    expect(replacingWork({ ...emptySchematic(), notes: rich.notes })).toBe(true);
    expect(replacingWork(DIVIDER)).toBe(true);
    expect(replacingWork(rich)).toBe(true);
  });

  it("caps the link length and the inflated size", async () => {
    await expect(decodeShare("1." + "A".repeat(MAX_ENCODED))).rejects.toThrow("too long");
    // A tiny link that would inflate past the cap (a decompression bomb).
    const bomb = await pack(new Uint8Array(MAX_JSON + 1).fill(32));
    expect(bomb.length).toBeLessThan(40_000);
    await expect(decodeShare(bomb)).rejects.toThrow("larger than 16 MiB");
  });
});
