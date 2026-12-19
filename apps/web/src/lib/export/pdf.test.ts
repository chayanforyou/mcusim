import { deflateSync, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { pdfWithImage, rgbFromRgba } from "./pdf";

const latin1 = (b: Uint8Array) => Buffer.from(b).toString("latin1");

function samplePdf() {
  const rgb = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9]); // 2×2 pixels
  const data = new Uint8Array(deflateSync(rgb));
  return { rgb, data, pdf: pdfWithImage(150.5, 75, { width: 2, height: 2, data, filter: "FlateDecode" }) };
}

describe("pdfWithImage", () => {
  it("starts with a header and a binary marker and ends with %%EOF", () => {
    const text = latin1(samplePdf().pdf);
    expect(text.startsWith("%PDF-1.4\n%")).toBe(true);
    expect([...samplePdf().pdf.slice(10, 14)].every((b) => b >= 128)).toBe(true);
    expect(text.endsWith("%%EOF\n")).toBe(true);
  });

  it("has a startxref that points at the xref table, whose offsets point at each object", () => {
    const text = latin1(samplePdf().pdf);
    const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
    expect(text.slice(startxref, startxref + 5)).toBe("xref\n");
    const table = /^xref\n0 (\d+)\n((?:.{18} \n)+)trailer/.exec(text.slice(startxref))!;
    const count = Number(table[1]);
    const entries = table[2].match(/.{18} \n/g)!;
    expect(entries).toHaveLength(count);
    expect(entries[0]).toBe("0000000000 65535 f \n");
    entries.slice(1).forEach((e, i) => {
      expect(e).toMatch(/^\d{10} 00000 n \n$/);
      expect(text.slice(Number(e.slice(0, 10))).startsWith(`${i + 1} 0 obj\n`)).toBe(true);
    });
    expect(text).toContain(`/Size ${count} /Root 1 0 R`);
  });

  it("gives each stream its exact /Length and keeps the image bytes intact", () => {
    const { rgb, pdf } = samplePdf();
    const text = latin1(pdf);
    const streams = [...text.matchAll(/\/Length (\d+) >>\nstream\n/g)];
    expect(streams).toHaveLength(2);
    for (const m of streams) {
      const start = m.index + m[0].length;
      const length = Number(m[1]);
      expect(text.slice(start + length, start + length + 10)).toBe("\nendstream");
    }
    const img = streams[0];
    const start = img.index + img[0].length;
    expect(new Uint8Array(inflateSync(pdf.slice(start, start + Number(img[1]))))).toEqual(rgb);
  });

  it("sizes the page and draws the image over all of it", () => {
    const text = latin1(samplePdf().pdf);
    expect(text).toContain("/MediaBox [0 0 150.5 75]");
    expect(text).toContain(
      "/Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode",
    );
    expect(text).toContain("q 150.5 0 0 75 0 0 cm /Im0 Do Q");
  });
});

describe("rgbFromRgba", () => {
  it("drops the alpha channel", () => {
    expect(rgbFromRgba(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 0]))).toEqual(
      new Uint8Array([1, 2, 3, 4, 5, 6]),
    );
  });
});
