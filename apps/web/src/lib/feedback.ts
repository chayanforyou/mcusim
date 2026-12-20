/**
 * Feedback as a GitHub issue. Pure: nothing here sends anything. The dialog opens GitHub's
 * new-issue page with the title, body and label filled in; the user reviews it and submits there.
 */
import { NEW_ISSUE_URL } from "./project";

export const FEEDBACK_KINDS = [
  { id: "bug", label: "Bug", hint: "Something is wrong", ghLabel: "bug" },
  { id: "idea", label: "Idea", hint: "A feature or change", ghLabel: "enhancement" },
  { id: "question", label: "Question", hint: "How do I…?", ghLabel: "question" },
  { id: "other", label: "Other", hint: "Anything else", ghLabel: "" },
] as const;

export type FeedbackKind = (typeof FEEDBACK_KINDS)[number]["id"];

export interface FeedbackInput {
  kind: FeedbackKind;
  /** May be blank: the message's first line stands in. */
  title: string;
  message: string;
  /** Web app version. */
  app: string;
  /** Engine version or state. */
  engine: string;
  userAgent: string;
}

/** Longest URL we hand to the browser; GitHub and browsers accept a little more. */
export const MAX_URL = 7000;
/** Longest issue title (before the kind prefix). */
const TITLE_MAX = 120;
export const CUT_NOTE = "(The message was cut to fit the link; please paste the rest here.)";

const kindOf = (id: FeedbackKind) => FEEDBACK_KINDS.find((k) => k.id === id)!;
/** The first `n` characters of `s`, never splitting a character made of two UTF-16 units. */
const head = (s: string, n: number) => Array.from(s).slice(0, n).join("");

/** `[Kind] title`; a blank title takes the message's first non-empty line. */
export function issueTitle(f: Pick<FeedbackInput, "kind" | "title" | "message">): string {
  const own = f.title.trim() || f.message.trim().split("\n")[0].trim();
  const chars = Array.from(own);
  const short = chars.length > TITLE_MAX ? `${head(own, TITLE_MAX - 1)}…` : own;
  return `[${kindOf(f.kind).label}] ${short}`.trim();
}

/** The message, then what helps to reproduce it. */
export function issueBody(f: FeedbackInput, cut = false): string {
  return [
    f.message.trim(),
    ...(cut ? ["", CUT_NOTE] : []),
    "",
    "---",
    `App: mcusim web ${f.app}`,
    `Engine: ${f.engine}`,
    `Browser: ${f.userAgent}`,
  ].join("\n");
}

const build = (f: FeedbackInput, cut: boolean) => {
  const q = new URLSearchParams({ title: issueTitle(f), body: issueBody(f, cut) });
  const label = kindOf(f.kind).ghLabel;
  if (label) q.set("labels", label);
  return `${NEW_ISSUE_URL}?${q.toString()}`;
};

/**
 * GitHub's new-issue page with everything filled in. A message too long for `max` URL
 * characters is cut at a character boundary (the longest prefix that fits) and says so.
 */
export function issueUrl(f: FeedbackInput, max = MAX_URL): string {
  const full = build(f, false);
  if (full.length <= max) return full;
  const chars = Array.from(f.message.trim());
  let [lo, hi] = [0, chars.length];
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (build({ ...f, message: chars.slice(0, mid).join("") }, true).length <= max) lo = mid;
    else hi = mid - 1;
  }
  return build({ ...f, message: chars.slice(0, lo).join("") }, true);
}
