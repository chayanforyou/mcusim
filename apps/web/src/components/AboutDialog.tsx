"use client";

import { CircleDot, FolderGit2, Info, Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import {
  APP_VERSION,
  AUTHOR,
  AUTHOR_NAME,
  AUTHOR_URL,
  engineSummary,
  initials,
  type EngineState,
  ISSUES_URL,
  REPO_URL,
} from "@/lib/project";
import { Logo } from "./Logo";
import { Modal } from "./Modal";

const link =
  "text-accent-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent";
const ROW_CLASS = "flex items-center gap-2.5 rounded-lg border border-line px-3 py-2 text-sm";

/** A link that opens in a new tab without handing this page to the next one. */
function ExternalAnchor({
  href,
  children,
  label,
}: {
  href: string;
  children: React.ReactNode;
  label?: string;
}) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label} className={link}>
      {children}
    </a>
  );
}

/** What mcusim is, who makes it, where the code and issues are, and the engine's state. */
export function AboutDialog({ engine, onClose }: { engine: EngineState; onClose(): void }) {
  const [Icon, tone, state] =
    engine.state === "ready"
      ? [ShieldCheck, "text-go", "loaded"]
      : engine.state === "loading"
        ? [Shield, "animate-pulse text-muted", "loading"]
        : [ShieldAlert, "text-danger", "failed"];
  return (
    <Modal title="About" icon={<Info size={17} />} onClose={onClose} className="max-w-md">
      <div className="flex items-center gap-3">
        <Logo className="text-xl" />
        <span
          data-testid="about-version"
          className="rounded-full bg-raised px-2 py-0.5 font-mono text-xs text-muted"
        >
          v{APP_VERSION}
        </span>
      </div>
      <p className="text-sm text-muted">
        A circuit simulator in the browser: analog and digital parts and real microcontroller firmware, all
        running on your own computer.
      </p>
      <div data-testid="about-maker" className="flex items-center gap-3 rounded-lg bg-raised p-3">
        <span
          aria-hidden
          className="grid size-11 shrink-0 place-items-center rounded-full bg-accent font-semibold text-accent-fg"
        >
          {initials(AUTHOR_NAME)}
        </span>
        <div className="flex min-w-0 flex-col">
          <span className="text-xs text-muted">Made by</span>
          <span className="truncate text-base font-semibold">{AUTHOR_NAME}</span>
          <ExternalAnchor href={AUTHOR_URL} label={`${AUTHOR_NAME} on GitHub (@${AUTHOR})`}>
            <span className="text-sm">@{AUTHOR}</span>
          </ExternalAnchor>
        </div>
      </div>
      <div className={ROW_CLASS}>
        <FolderGit2 size={18} className="shrink-0 text-muted" aria-hidden />
        <span className="flex-1 text-muted">Source code</span>
        <ExternalAnchor href={REPO_URL} label="Repository on GitHub">
          GitHub repository
        </ExternalAnchor>
      </div>
      <div className={ROW_CLASS}>
        <CircleDot size={18} className="shrink-0 text-muted" aria-hidden />
        <span className="flex-1 text-muted">Bugs and ideas</span>
        <ExternalAnchor href={ISSUES_URL} label="Issues on GitHub">
          Issues
        </ExternalAnchor>
      </div>
      <div className={ROW_CLASS} data-testid="about-engine">
        <Icon size={18} className={`shrink-0 ${tone}`} aria-hidden />
        <span className="flex-1 text-muted">Engine</span>
        <span className="font-mono text-xs">
          {engine.state === "ready" ? `${engineSummary(engine)} · ${state}` : engineSummary(engine)}
        </span>
      </div>
    </Modal>
  );
}
