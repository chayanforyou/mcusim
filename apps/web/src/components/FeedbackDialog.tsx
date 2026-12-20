"use client";

import { ExternalLink, MessageSquare } from "lucide-react";
import { useState } from "react";
import { FEEDBACK_KINDS, type FeedbackKind, issueUrl } from "@/lib/feedback";
import { Modal } from "./Modal";

const field =
  "w-full rounded-lg border border-line bg-raised px-2.5 py-1.5 text-sm outline-none focus:border-accent";

/**
 * Write feedback as a GitHub issue. Nothing is sent from here: Send opens GitHub's new-issue
 * page in a new tab with the kind, title and message (plus versions and browser) filled in,
 * and the user submits it there.
 */
export function FeedbackDialog({ app, engine, onClose }: { app: string; engine: string; onClose(): void }) {
  const [kind, setKind] = useState<FeedbackKind>("bug");
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const empty = !message.trim();

  const send = () => {
    if (empty) return;
    const url = issueUrl({ kind, title, message, app, engine, userAgent: navigator.userAgent });
    window.open(url, "_blank", "noopener,noreferrer");
    onClose();
  };

  return (
    <Modal title="Feedback" icon={<MessageSquare size={17} />} onClose={onClose}>
      <fieldset className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <legend className="mb-1.5 text-xs font-medium text-muted">Kind</legend>
        {FEEDBACK_KINDS.map((k) => (
          <label
            key={k.id}
            className="flex cursor-pointer flex-col rounded-lg border border-line px-2.5 py-1.5 text-sm hover:bg-raised has-checked:border-accent has-checked:bg-accent/10 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent"
          >
            <input
              type="radio"
              name="feedback-kind"
              value={k.id}
              checked={kind === k.id}
              onChange={() => setKind(k.id)}
              className="sr-only"
            />
            <span className="font-medium">{k.label}</span>
            <span className="text-xs text-muted">{k.hint}</span>
          </label>
        ))}
      </fieldset>
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        aria-label="Title"
        placeholder="Title (optional: the first line of the message)"
        className={field}
      />
      <textarea
        data-autofocus
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        aria-label="Message"
        placeholder="What happened, or what would help? Steps to reproduce are welcome."
        className={`${field} min-h-32 resize-y`}
      />
      <p className="text-xs text-muted">
        Adds the app version ({app}), the engine version ({engine}) and your browser&apos;s user agent.
      </p>
      <p className="text-xs text-fg">
        Send opens a public GitHub issue to review and submit; it needs a GitHub account.
      </p>
      <div className="flex justify-end">
        <button
          type="button"
          disabled={empty}
          onClick={send}
          className="flex h-8 items-center gap-1.5 rounded-full bg-accent px-3 text-sm text-accent-fg hover:opacity-90 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40"
        >
          <ExternalLink size={14} aria-hidden /> Send on GitHub
        </button>
      </div>
    </Modal>
  );
}
