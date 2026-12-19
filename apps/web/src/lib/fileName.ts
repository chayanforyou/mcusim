/**
 * The schematic's name as shown in the toolbar. Saved names carry an extension
 * (`untitled.mcusim`, written as `untitled.mcusim.json`); the toolbar shows and
 * edits only the bare name and keeps whatever extension the document had. Pure.
 */
const EXTENSION = /(\.mcusim)?(\.json)?$/i;

/** `untitled.mcusim` and `untitled.mcusim.json` both show as `untitled`. */
export const bareName = (name: string) => name.replace(EXTENSION, "") || name;

/** The document name after the user typed `bare`: `previous`'s extension is kept. */
export function renamed(bare: string, previous: string): string {
  const ext = previous.slice(bareName(previous).length);
  return `${bareName(bare.trim())}${ext}`;
}
