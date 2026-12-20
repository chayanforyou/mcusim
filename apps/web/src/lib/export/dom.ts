/**
 * Browser glue for exporting the schematic. It copies the editor canvas's own SVG, so every
 * part symbol and drawn layer is included without per-part code, and leaves out what only
 * makes sense while editing or running. The pure steps live in the sibling modules.
 *
 * Conventions this relies on (from `EditorCanvas`): the drawing sits in top-level `<g>`
 * layers carrying the pan/zoom transform; editing and live overlays are marked
 * `data-export="skip"` (a few older ones are matched by their own markers below); selected
 * and hovered parts, wires and notes carry the `marked` class, and selected wires are
 * `[data-wire]` lines.
 */
import { type ExportFormat, MIME, exportFileName } from "./files";
import { type Box, EXPORT_MARGIN, padBox, rasterScale, unionBoxes } from "./geometry";
import { PT_PER_PX, pdfWithImage, rgbFromRgba } from "./pdf";
import { STYLE_PROPS, type StyleMap, inlineStyle } from "./styles";

const CANVAS = 'svg[data-testid="canvas"]';
/** Overlays that belong to editing or to a run, not to the drawing. */
const TRANSIENT = [
  '[data-export="skip"]',
  '[data-testid="current-flow"]',
  '[data-testid="led-glow"]',
  '[data-part=""]', // the ghost of a part being placed has no id yet
  'rect[fill="url(#grid)"]',
  "pattern#grid",
].join(",");
const SVG_NS = "http://www.w3.org/2000/svg";
/** Live screens are HTML canvases in a foreignObject: blank when copied, so drawn as an off screen. */
const SCREEN_OFF = "#111";

/** Export the schematic on the page as `format` and download it under the schematic's name. */
export async function exportSchematic(format: ExportFormat, name: string): Promise<void> {
  const canvas = document.querySelector<SVGSVGElement>(CANVAS);
  if (!canvas) throw new Error("the schematic canvas is not on the page");
  const { svg, box } = standaloneSvg(canvas);
  const file = exportFileName(name, format);
  if (format === "svg") return download(new Blob([serialise(svg, box, 1)], { type: MIME.svg }), file);

  const raster = await rasterise(svg, box);
  if (format === "png") return download(await canvasBlob(raster, MIME.png), file);

  const pixels = raster.getContext("2d")!.getImageData(0, 0, raster.width, raster.height).data;
  const pdf = pdfWithImage(box.w * PT_PER_PX, box.h * PT_PER_PX, {
    width: raster.width,
    height: raster.height,
    data: await deflate(rgbFromRgba(pixels)),
    filter: "FlateDecode",
  });
  download(new Blob([pdf], { type: MIME.pdf }), file);
}

/** A detached copy of `canvas` with styles inlined, cropped to the drawing, on a solid background. */
function standaloneSvg(canvas: SVGSVGElement): { svg: SVGSVGElement; box: Box } {
  const svg = canvas.cloneNode(true) as SVGSVGElement;
  svg.querySelectorAll(TRANSIENT).forEach((e) => e.remove());
  for (const part of svg.querySelectorAll("[data-part]")) {
    part.classList.replace("text-accent", "text-[var(--part)]");
  }
  svg.querySelectorAll(".marked").forEach((e) => e.classList.remove("marked"));
  for (const wire of svg.querySelectorAll("[data-wire]")) {
    wire.removeAttribute("style"); // the live voltage tint
    wire.setAttribute("stroke", "var(--wire)");
    wire.setAttribute("stroke-width", "1.5");
  }
  for (const fo of svg.querySelectorAll("foreignObject")) {
    const off = document.createElementNS(SVG_NS, "rect");
    for (const a of ["x", "y", "width", "height"]) off.setAttribute(a, fo.getAttribute(a) ?? "0");
    off.setAttribute("fill", SCREEN_OFF);
    off.setAttribute("stroke", "none");
    fo.replaceWith(off);
  }
  const layers = [...svg.children].filter((e): e is SVGGElement => e instanceof SVGGElement);
  layers.forEach((g) => g.removeAttribute("transform"));

  // Computed styles and boxes exist only for elements in the document (under the theme class).
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-100000px;top:0;width:0;height:0;overflow:hidden";
  host.append(svg);
  document.body.append(host);
  try {
    const drawn = unionBoxes(
      layers.map((g) => g.getBBox()).map(({ x, y, width, height }) => ({ x, y, w: width, h: height })),
    );
    if (!drawn) throw new Error("the schematic is empty");
    const box = padBox(drawn, EXPORT_MARGIN);
    inlineStyles(svg);
    for (const a of [...svg.attributes]) if (a.name !== "style") svg.removeAttribute(a.name);
    svg.setAttribute("viewBox", `${box.x} ${box.y} ${box.w} ${box.h}`);
    const bg = document.createElementNS(SVG_NS, "rect");
    Object.entries({ x: box.x, y: box.y, width: box.w, height: box.h }).forEach(([k, v]) =>
      bg.setAttribute(k, String(v)),
    );
    bg.setAttribute("style", `fill:${getComputedStyle(document.body).backgroundColor};stroke:none`);
    svg.prepend(bg);
    return { svg, box };
  } finally {
    host.remove();
  }
}

/** Replace classes, CSS variables and presentation attributes by computed values. */
function inlineStyles(root: SVGSVGElement) {
  const all = [root, ...root.querySelectorAll("*")];
  const computed = new Map<Element, StyleMap>();
  const hidden: Element[] = [];
  // Read everything first: changing classes would change what later reads return.
  for (const e of all) {
    const cs = getComputedStyle(e);
    if (cs.display === "none") hidden.push(e);
    computed.set(e, Object.fromEntries(STYLE_PROPS.map((p) => [p, cs.getPropertyValue(p)])));
  }
  for (const e of all) {
    for (const p of [...STYLE_PROPS, "class", "style"]) e.removeAttribute(p);
    const parent = e === root ? null : computed.get(e.parentElement!)!;
    const style = inlineStyle(computed.get(e)!, parent);
    if (style) e.setAttribute("style", style);
  }
  hidden.forEach((e) => e.remove());
}

function serialise(svg: SVGSVGElement, box: Box, scale: number): string {
  svg.setAttribute("width", String(box.w * scale));
  svg.setAttribute("height", String(box.h * scale));
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(svg)}`;
}

/** Draw the SVG at the raster scale; the SVG is sized to the canvas so it renders sharp, not scaled up. */
async function rasterise(svg: SVGSVGElement, box: Box): Promise<HTMLCanvasElement> {
  const scale = rasterScale(box.w, box.h);
  const canvas = Object.assign(document.createElement("canvas"), {
    width: Math.round(box.w * scale),
    height: Math.round(box.h * scale),
  });
  const url = URL.createObjectURL(new Blob([serialise(svg, box, scale)], { type: MIME.svg }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function canvasBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("the image is too large"))), type),
  );
}

/** zlib-wrapped deflate, which is what PDF's FlateDecode expects. */
async function deflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  // Some browsers read the URL only after click() returns; revoke once the download has it.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
