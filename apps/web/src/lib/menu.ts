/** Keyboard movement in a menu. Pure, so it can be tested without a DOM. */

/**
 * Index of the next usable entry from `from` in direction `dir` (wrapping), or -1 if none.
 * `from` = -1 with `dir` = 1 finds the first, `from` = length with `dir` = -1 the last.
 */
export function nextUsable(usable: boolean[], from: number, dir: 1 | -1): number {
  const n = usable.length;
  for (let k = 1; k <= n; k++) {
    const i = (((from + dir * k) % n) + n) % n;
    if (usable[i]) return i;
  }
  return -1;
}
