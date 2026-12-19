/**
 * Contact sheet of the examples sweep (`examples-sweep.spec.ts`): writes
 * `test-results/examples-sweep/index.html` with every screenshot, grouped by
 * category folder, each with its example id. Run from `apps/web`.
 */
import { readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.join(process.cwd(), "test-results/examples-sweep");
const esc = (s) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

let dirs = [];
try {
  dirs = readdirSync(root)
    .filter((d) => statSync(path.join(root, d)).isDirectory())
    .sort();
} catch {
  console.error(`No screenshots in ${root}: run the sweep first.`);
  process.exit(1);
}

let count = 0;
const sections = dirs.map((dir) => {
  const shots = readdirSync(path.join(root, dir))
    .filter((f) => f.endsWith(".png"))
    .sort();
  count += shots.length;
  const figures = shots.map((f) => {
    const src = esc(`${dir}/${f}`);
    return `<figure><a href="${src}"><img src="${src}" loading="lazy" alt=""></a><figcaption>${esc(f.slice(0, -4))}</figcaption></figure>`;
  });
  return `<h2>${esc(dir)} (${shots.length})</h2>\n<div class="grid">\n${figures.join("\n")}\n</div>`;
});

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Examples sweep</title>
<style>
  body { font: 14px system-ui, sans-serif; margin: 1.5rem; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1rem; }
  figure { margin: 0; }
  img { width: 100%; border: 1px solid #ccc; }
  figcaption { font-family: ui-monospace, monospace; margin-top: 0.25rem; }
</style>
</head>
<body>
<h1>Examples sweep: ${count} screenshots</h1>
${sections.join("\n")}
</body>
</html>
`;
writeFileSync(path.join(root, "index.html"), html);
console.log(`Wrote ${path.join(root, "index.html")} (${count} screenshots).`);
