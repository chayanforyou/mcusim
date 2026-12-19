import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * The one empty state of the dock's panels (scope, logic, serial, warnings, instruments): the
 * panel's icon and at most one short line naming the next step. `overlay` lays it over a plot
 * without catching its pointer events.
 */
export function DockEmpty({
  icon: Icon,
  children,
  action,
  overlay = false,
}: {
  icon: LucideIcon;
  children?: ReactNode;
  action?: ReactNode;
  overlay?: boolean;
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-1.5 p-3 text-center text-muted ${
        overlay ? "pointer-events-none absolute inset-0" : "h-full min-h-20"
      }`}
    >
      <Icon size={24} strokeWidth={1.75} aria-hidden className="opacity-70" />
      {children && <p className="max-w-72 text-xs">{children}</p>}
      {action}
    </div>
  );
}
