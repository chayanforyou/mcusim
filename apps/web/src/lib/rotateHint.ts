/** Session flag: the user chose to go on in portrait. */
const STORAGE_KEY = "mcusim-portrait-ok";
/** Class on <html> that keeps the hint hidden (see RotateHint.tsx). */
const CLASS = "portrait-ok";

/** Inline script for <head>: applies the flag before first paint, so a dismissed hint never flashes. */
export const rotateHintScript = `try{if(sessionStorage.getItem("${STORAGE_KEY}")==="1")document.documentElement.classList.add("${CLASS}")}catch(e){}`;

/** Hide the hint for the rest of the session. */
export function dismissRotateHint() {
  document.documentElement.classList.add(CLASS);
  try {
    sessionStorage.setItem(STORAGE_KEY, "1");
  } catch {
    // Storage is blocked: hidden until the next load.
  }
}
