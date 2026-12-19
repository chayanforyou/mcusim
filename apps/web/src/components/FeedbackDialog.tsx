"use client";

import { Copy, ExternalLink, Mail, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { FEEDBACK_SUBJECT, feedbackTarget, feedbackText, mailtoUrl } from "@/lib/feedback";
import { IconButton } from "./ui";

/** Where feedback goes: unset until the owner picks an address (see `feedbackTarget`). */
const TARGET = feedbackTarget(process.env.NEXT_PUBLIC_FEEDBACK_URL);

const button =
  "flex h-8 items-center gap-1.5 rounded-full px-3 text-sm focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40";
const field =
  "w-full rounded-lg border border-line bg-raised px-2.5 py-1.5 text-sm outline-none focus:border-accent";

/**
 * Write feedback. Nothing is sent from here: the text (with the versions and the browser) is
 * copied, or handed to the mail client or the configured form page for the user to send.
 */
export function FeedbackDialog({ app, engine, onClose }: { app: string; engine: string; onClose(): void }) {
  const [message, setMessage] = useState("");
  const [contact, setContact] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const text = () => feedbackText({ message, contact, app, engine, userAgent: navigator.userAgent });
  const empty = !message.trim();

  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text());
      setNote("Copied to the clipboard.");
      return true;
    } catch {
      setNote("The browser did not allow copying: select the message and copy it yourself.");
      return false;
    }
  };

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-title"
        className="flex max-h-full w-full max-w-lg flex-col gap-3 overflow-y-auto rounded-lg border border-line bg-panel p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2">
          <h2 id="feedback-title" className="flex-1 font-semibold">
            Feedback
          </h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={17} />
          </IconButton>
        </div>
        <textarea
          autoFocus
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          aria-label="Message"
          placeholder="What went wrong, or what would help?"
          className={`${field} min-h-32 resize-y`}
        />
        <input
          value={contact}
          onChange={(e) => setContact(e.target.value)}
          aria-label="Contact (optional)"
          placeholder="Contact (optional): email or name"
          className={field}
        />
        <p className="text-xs text-muted">
          Adds the app version ({app}), the engine version ({engine}) and your browser&apos;s user agent.
          {TARGET.kind === "none" && " No feedback address is configured yet: copy the text and pass it on."}
        </p>
        {note && (
          <p role="status" className="text-xs text-fg">
            {note}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            disabled={empty}
            onClick={copy}
            className={`${button} border border-line text-fg hover:bg-raised`}
          >
            <Copy size={14} /> Copy to clipboard
          </button>
          {TARGET.kind === "mail" && (
            <a
              href={empty ? undefined : mailtoUrl(TARGET.url, FEEDBACK_SUBJECT, text())}
              aria-disabled={empty || undefined}
              className={`${button} bg-accent text-accent-fg hover:opacity-90 aria-disabled:pointer-events-none aria-disabled:opacity-40`}
            >
              <Mail size={14} /> Open in mail app
            </a>
          )}
          {TARGET.kind === "form" && (
            <button
              type="button"
              disabled={empty}
              onClick={async () => {
                // The form page cannot be filled from here: copy first, the user pastes it there.
                await copy();
                window.open(TARGET.url, "_blank", "noopener,noreferrer");
              }}
              className={`${button} bg-accent text-accent-fg hover:opacity-90`}
            >
              <ExternalLink size={14} /> Copy and open the form
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
