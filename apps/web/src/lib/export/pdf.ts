/**
 * Minimal single-page PDF writer (PDF 1.4) that places one image over the whole page.
 *
 * The exported PDF is a raster, not vector: the page holds the PNG export's pixels.
 * Converting the schematic's SVG into PDF drawing operators would need a full SVG
 * renderer (paths, text with font embedding, transforms, styles); no library may be
 * added for it, and the raster is drawn at 2× so it prints sharply at the page size.
 */

export interface PdfImage {
  /** Pixel size of the image. */
  width: number;
  height: number;
  /** 8-bit RGB samples, compressed as `filter` says. */
  data: Uint8Array;
  /** FlateDecode: zlib-compressed RGB rows. DCTDecode: a baseline JPEG file. */
  filter: "FlateDecode" | "DCTDecode";
}

/** Points per CSS pixel (72 pt and 96 px to the inch), so the page prints at on-screen size. */
export const PT_PER_PX = 0.75;

const formatNumber = (n: number) => String(Math.round(n * 100) / 100);

/** A PDF file whose single page, `widthPt` × `heightPt` points, is filled by `image`. */
export function pdfWithImage(widthPt: number, heightPt: number, image: PdfImage): Uint8Array<ArrayBuffer> {
  const [w, h] = [formatNumber(widthPt), formatNumber(heightPt)];
  const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q\n`;
  // Objects in order 1..n; each is either a dictionary or a [dictionary, stream] pair.
  const objects: (string | [string, Uint8Array])[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`,
    [
      `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /${image.filter} /Length ${image.data.length} >>`,
      image.data,
    ],
    [`<< /Length ${content.length} >>`, ascii(content)],
  ];

  const parts: Uint8Array[] = [];
  let offset = 0;
  const put = (b: Uint8Array | string) => {
    const bytes = typeof b === "string" ? ascii(b) : b;
    parts.push(bytes);
    offset += bytes.length;
  };

  // The second line's high bytes mark the file as binary for transfer tools.
  put("%PDF-1.4\n");
  put(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(offset);
    put(`${i + 1} 0 obj\n`);
    if (typeof o === "string") put(`${o}\n`);
    else {
      put(`${o[0]}\nstream\n`);
      put(o[1]);
      put("\nendstream\n");
    }
    put("endobj\n");
  });

  const xref = offset;
  // Each xref entry is exactly 20 bytes: 10-digit offset, 5-digit generation, type, EOL.
  put(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  for (const o of offsets) put(`${String(o).padStart(10, "0")} 00000 n \n`);
  put(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const out = new Uint8Array(offset);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Packed RGB from RGBA pixels (the export has an opaque background, so alpha is dropped). */
export function rgbFromRgba(rgba: Uint8ClampedArray | Uint8Array): Uint8Array<ArrayBuffer> {
  const rgb = new Uint8Array((rgba.length / 4) * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }
  return rgb;
}

/** Latin-1 bytes of `s` (the PDF syntax written here is plain ASCII). */
function ascii(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}
