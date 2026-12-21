/**
 * The schematic's name as shown in the toolbar and as saved. Names carry an extension
 * (`untitled.mcusim`; files from before 2026-12-21 end in `.mcusim.json`); the toolbar
 * shows and edits only the bare name and keeps whatever extension the document had. Pure.
 */
const EXTENSION = /(\.mcusim)?(\.json)?$/i;

/** `untitled.mcusim` and `untitled.mcusim.json` both show as `untitled`. */
export const bareName = (name: string) => name.replace(EXTENSION, "") || name;

/** The name `name` is saved under: always `.mcusim`. */
export const saveName = (name: string) => `${bareName(name)}.mcusim`;

/** The document name after the user typed `bare`: `previous`'s extension is kept. */
export function renamed(bare: string, previous: string): string {
  const ext = previous.slice(bareName(previous).length);
  return `${bareName(bare.trim())}${ext}`;
}
