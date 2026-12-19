/** Rows allocated at first; storage grows `GROWTH`-fold up to `capacity` as samples arrive. */
const INITIAL_ROWS = 4096;
const GROWTH = 4;

/**
 * Ring buffer of streamed samples: one time column plus named value columns
 * (`v:<net>`, `i:<part>`). Columns may appear mid-run (a new probe); their
 * earlier samples read as NaN. Readers poll `version` to know when to redraw.
 */
export class TraceBuffer {
  private t: Float64Array;
  private cols = new Map<string, Float64Array>();
  private head = 0;
  private count = 0;
  private listeners = new Set<() => void>();
  /** Bumped on every change. */
  version = 0;
  /** Bumped by `clear()`: readers keeping their own state per run start over when it changes. */
  epoch = 0;

  constructor(readonly capacity = 200_000) {
    this.t = new Float64Array(Math.min(capacity, INITIAL_ROWS));
  }

  get length() {
    return this.count;
  }

  columns(): string[] {
    return [...this.cols.keys()];
  }

  has(col: string) {
    return this.cols.has(col);
  }

  /** Append rows (flattened, `columns.length` wide, first column the time). */
  append(columns: string[], rows: Float64Array) {
    const w = columns.length;
    if (w < 1 || rows.length === 0) return;
    this.reserve(this.count + Math.floor(rows.length / w));
    const targets = columns.slice(1).map((c) => this.column(c));
    const listed = new Set(columns);
    const missing = [...this.cols].filter(([c]) => !listed.has(c)).map(([, a]) => a);
    for (let r = 0; r + w <= rows.length; r += w) {
      const at = (this.head + this.count) % this.capacity;
      this.t[at] = rows[r];
      for (let c = 1; c < w; c++) targets[c - 1][at] = rows[r + c];
      for (const a of missing) a[at] = NaN;
      if (this.count < this.capacity) this.count++;
      else this.head = (this.head + 1) % this.capacity;
    }
    this.changed();
  }

  clear() {
    this.epoch++;
    this.head = 0;
    this.count = 0;
    this.t = new Float64Array(Math.min(this.capacity, INITIAL_ROWS));
    this.cols.clear();
    this.changed();
  }

  /** Time of sample `i` (0 = oldest kept). */
  time(i: number) {
    return this.t[(this.head + i) % this.capacity];
  }

  /** Value of `col` at sample `i`; NaN if the column is unknown. */
  value(col: string, i: number) {
    const a = this.cols.get(col);
    return a ? a[(this.head + i) % this.capacity] : NaN;
  }

  /** First sample index with time >= `t` (binary search; `length` if none). */
  indexAt(t: number) {
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.time(mid) < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Value of `col` at time `t`, linearly interpolated (NaN outside the data). */
  sample(col: string, t: number) {
    const i = this.indexAt(t);
    if (i >= this.count || (i === 0 && this.time(0) > t)) return NaN;
    if (i === 0 || this.time(i) === t) return this.value(col, i);
    const [t0, t1] = [this.time(i - 1), this.time(i)];
    const [v0, v1] = [this.value(col, i - 1), this.value(col, i)];
    return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  }

  get start() {
    return this.count ? this.time(0) : 0;
  }

  get end() {
    return this.count ? this.time(this.count - 1) : 0;
  }

  /** Call `fn` after every change; returns the unsubscribe function. */
  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  /**
   * Grow storage to hold `rows` (at most `capacity`). Storage is shorter than
   * `capacity` only before the ring first fills, while `head` is 0, so indices
   * modulo `capacity` stay valid and the kept rows are a prefix.
   */
  private reserve(rows: number) {
    const have = this.t.length;
    if (rows <= have || have === this.capacity) return;
    let size = have;
    while (size < rows && size < this.capacity) size *= GROWTH;
    size = Math.min(size, this.capacity);
    // New rows are written in every column before they are read: no NaN fill needed.
    const grow = (a: Float64Array) => {
      const b = new Float64Array(size);
      b.set(a);
      return b;
    };
    this.t = grow(this.t);
    for (const [c, a] of this.cols) this.cols.set(c, grow(a));
  }

  private column(name: string) {
    let a = this.cols.get(name);
    if (!a) {
      a = new Float64Array(this.t.length).fill(NaN);
      this.cols.set(name, a);
    }
    return a;
  }

  private changed() {
    this.version++;
    for (const fn of this.listeners) fn();
  }
}
