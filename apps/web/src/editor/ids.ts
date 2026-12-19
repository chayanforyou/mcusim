/** Next free id with `prefix`: R1, R2, ... (and w1, w2, ... for wires). */
export function nextId(prefix: string, taken: Iterable<string>): string {
  const re = new RegExp(`^${prefix}(\\d+)$`);
  let max = 0;
  for (const id of taken) {
    const m = re.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${max + 1}`;
}
