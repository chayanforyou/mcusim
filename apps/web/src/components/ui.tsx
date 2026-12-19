import type { ButtonHTMLAttributes } from "react";

/**
 * Icon button used across toolbars: a circle, or a rounded tile in tool strips.
 * Always pass an accessible `label`.
 */
export function IconButton({
  label,
  active,
  shape = "round",
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean; shape?: "round" | "tile" }) {
  // Tiles sit on a raised strip, so their hover is a step down instead of up.
  const idle = `text-muted hover:text-fg disabled:hover:bg-transparent ${shape === "tile" ? "hover:bg-panel" : "hover:bg-raised"}`;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={`grid size-9 shrink-0 place-items-center transition-colors focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40 ${
        shape === "tile" ? "rounded-lg" : "rounded-full"
      } ${active ? "bg-accent/12 text-accent" : idle} ${className}`}
      {...rest}
    />
  );
}

/** Side panel heading, with an optional leading icon. */
export function PanelTitle({ icon, children }: { icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <h2 className="flex items-center gap-2 px-3 pt-3.5 pb-3 text-sm font-medium text-fg">
      {icon && <span className="shrink-0 text-muted">{icon}</span>}
      <span className="min-w-0 truncate">{children}</span>
    </h2>
  );
}

/** Quiet centred placeholder for an empty area: an icon, one line, and an optional action. */
export function EmptyState({
  icon,
  children,
  action,
  className = "",
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-2 p-4 text-center text-muted ${className}`}
    >
      <span aria-hidden className="opacity-70">
        {icon}
      </span>
      <p className="max-w-80 text-sm">{children}</p>
      {action}
    </div>
  );
}

/** A keyboard key, as named in hints. */
export function Key({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="rounded border border-line bg-raised px-1 font-mono text-[11px] text-fg">{children}</kbd>
  );
}

/** Small uppercase heading for a group inside a side panel. */
export function SectionLabel({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-1.5 text-[11px] font-medium tracking-wide text-muted uppercase">{children}</h3>;
}

/** Label on the left, control on the right: one row of a side panel form. */
export function FieldRow({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="grid grid-cols-[minmax(4.5rem,38%)_1fr] items-center gap-x-2">
      <span className="leading-tight break-words text-muted">{label}</span>
      <span className="min-w-0">{children}</span>
    </label>
  );
}
