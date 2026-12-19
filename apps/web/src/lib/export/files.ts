export type ExportFormat = "svg" | "png" | "pdf";

export const EXPORT_FORMATS: readonly ExportFormat[] = ["svg", "png", "pdf"];

/** What each format is for, shown beside it in the export menu. */
export const EXPORT_HINTS: Record<ExportFormat, string> = {
  svg: "vector, editable",
  png: "image, 2× resolution",
  pdf: "page for printing",
};

export const MIME: Record<ExportFormat, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  pdf: "application/pdf",
};

/** Download name for the schematic `name`: no `.json`, no characters file systems reject. */
export function exportFileName(name: string, format: ExportFormat): string {
  const base = name
    .replace(/\.json$/i, "")
    .replace(/[\u0000-\u001f\\/:*?"<>|]+/g, "-")
    .trim()
    .replace(/^\.+/, "");
  return `${base || "schematic"}.${format}`;
}
