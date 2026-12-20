/**
 * Where the project lives, in one place: the About dialog and the feedback dialog read it.
 * Nothing here talks to the network; these are plain links the user opens.
 */

/** The web app's version, set from package.json at build time (next.config). */
export const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "dev";

/** The maker: name and GitHub handle, the only personal details the app shows. */
export const AUTHOR_NAME = "Chayan Mistry";
export const AUTHOR = "chayanforyou";
export const AUTHOR_URL = `https://github.com/${AUTHOR}`;

export const REPO_URL = `${AUTHOR_URL}/mcusim`;
export const ISSUES_URL = `${REPO_URL}/issues`;
/** GitHub's new-issue page; it reads `title`, `body` and `labels` from the query. */
export const NEW_ISSUE_URL = `${ISSUES_URL}/new`;

/** The engine's load state, as `useEngine` reports it. */
export type EngineState =
  { state: "loading" } | { state: "ready"; version: string } | { state: "failed"; message: string };

/** One short line for the engine's state: its version once loaded. */
export function engineSummary(e: EngineState): string {
  return e.state === "ready" ? e.version : e.state === "loading" ? "loading" : `failed: ${e.message}`;
}

/** "Chayan Mistry" → "CM": the first letters of the first and last words, for an avatar. */
export function initials(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean);
  if (!w.length) return "";
  return (w[0][0] + (w.length > 1 ? w[w.length - 1][0] : "")).toUpperCase();
}
