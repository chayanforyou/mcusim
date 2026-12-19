/**
 * Feedback text and where it may go. Pure: nothing here sends anything; the dialog only copies
 * the text or hands it to the user's mail client or a form page they submit themselves.
 */

export interface FeedbackInput {
  message: string;
  /** How to reach the sender (optional). */
  contact: string;
  /** Web app version. */
  app: string;
  /** Engine version or state. */
  engine: string;
  userAgent: string;
}

/** Where feedback goes, from the `NEXT_PUBLIC_FEEDBACK_URL` setting. */
export type FeedbackTarget =
  | { kind: "none" }
  /** A `mailto:` address (may carry its own query). */
  | { kind: "mail"; url: string }
  /** An https page with a form the user fills in. */
  | { kind: "form"; url: string };

export const FEEDBACK_SUBJECT = "mcusim feedback";

/** The message followed by what helps to reproduce it. */
export function feedbackText(f: FeedbackInput): string {
  return [
    f.message.trim(),
    "",
    "---",
    `Contact: ${f.contact.trim() || "(none)"}`,
    `App: mcusim web ${f.app}`,
    `Engine: ${f.engine}`,
    `Browser: ${f.userAgent}`,
  ].join("\n");
}

/** Read the setting: only `mailto:` and `https:` are used; anything else counts as unset. */
export function feedbackTarget(setting: string | undefined): FeedbackTarget {
  const v = setting?.trim();
  if (!v) return { kind: "none" };
  if (/^mailto:[^\s]+$/i.test(v)) return { kind: "mail", url: v };
  try {
    const u = new URL(v);
    if (u.protocol === "https:") return { kind: "form", url: u.href };
  } catch {
    // Not a URL: unset.
  }
  return { kind: "none" };
}

/** `base` (a mailto: URL) with the subject and body added; line breaks as CRLF (RFC 6068). */
export function mailtoUrl(base: string, subject: string, body: string): string {
  const enc = (s: string) => encodeURIComponent(s.replace(/\r?\n/g, "\r\n"));
  return `${base}${base.includes("?") ? "&" : "?"}subject=${enc(subject)}&body=${enc(body)}`;
}
