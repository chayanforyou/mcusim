//! Sparse LU factorisation (left-looking, Gilbert–Peierls).
//!
//! For each column (in the fill-reducing `column_order`) we solve a sparse lower
//! triangular system with the columns of `L` computed so far. The nonzero
//! pattern of the result is found by a depth-first search in the graph of `L`,
//! so the work is proportional to the floating-point operations, not to `n`.
//! A pivot is then chosen among the not-yet-pivoted rows: the "diagonal" row
//! `column_order[k]` is kept if it is within `PIVOT_THRESHOLD` of the largest candidate
//! (this preserves the ordering's sparsity), otherwise the largest one wins.
//!
//! The next matrix of the same pattern (the next Newton iteration) keeps the
//! pattern of the factors and the pivots, and only its numbers are computed
//! anew, without the search. Should one of those pivots have become too small
//! beside its column (`PIVOT_THRESHOLD`), the matrix is factored from scratch.

use std::fmt;

use super::{minimum_degree, CscMatrix};

/// A diagonal pivot is accepted if `|diag| >= PIVOT_THRESHOLD * max |candidate|`.
const PIVOT_THRESHOLD: f64 = 1e-3;
/// Candidates below this fraction of the column's largest input entry count as zero.
const SINGULAR_EPS: f64 = 1e-14;

/// Factorisation failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LuError {
    /// No acceptable pivot in elimination step `step` (column `col` of `A`).
    Singular {
        /// Elimination step.
        step: usize,
        /// Original column index.
        col: usize,
    },
    /// The matrix holds an infinite or NaN entry (in column `col` of `A`).
    NonFinite {
        /// Original column index.
        col: usize,
    },
}

impl fmt::Display for LuError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Singular { col, .. } => write!(f, "matrix is singular at column {col}"),
            Self::NonFinite { col } => write!(f, "matrix has a non-finite entry in column {col}"),
        }
    }
}

impl std::error::Error for LuError {}

/// One triangular factor, column by column. Entries that happen to be zero
/// are kept, so that the pattern holds for every matrix of the same pattern.
#[derive(Debug, Clone, Default)]
struct Factor {
    /// Column `k` is `entries[ends[k - 1]..ends[k]]`.
    ends: Vec<usize>,
    entries: Vec<(usize, f64)>,
}

impl Factor {
    fn clear(&mut self) {
        self.ends.clear();
        self.entries.clear();
    }

    /// End the column whose entries were pushed last.
    fn close_column(&mut self) {
        self.ends.push(self.entries.len());
    }

    fn range(&self, column: usize) -> std::ops::Range<usize> {
        let start = match column {
            0 => 0,
            _ => self.ends[column - 1],
        };
        start..self.ends[column]
    }

    fn column(&self, column: usize) -> &[(usize, f64)] {
        &self.entries[self.range(column)]
    }
}

/// Reusable sparse LU solver. Call [`SparseLu::factor`] then [`SparseLu::solve`].
/// The column ordering is recomputed only when the sparsity pattern changes,
/// factoring the same matrix again is free, and all storage is reused from
/// one factorisation to the next.
#[derive(Debug, Clone, Default)]
pub struct SparseLu {
    /// The matrix last factored successfully (`None` after a failure).
    factored: Option<CscMatrix>,
    column_order: Vec<usize>,
    /// `step_of_row[row] = k` once `row` is the k-th pivot.
    step_of_row: Vec<usize>,
    /// `pivot_row[k]` = original row of the k-th pivot.
    pivot_row: Vec<usize>,
    /// Strictly lower part of `L` by column; row indices are original rows.
    lower: Factor,
    /// Strictly upper part of `U` by column; row indices are pivot steps, in
    /// the order in which they are eliminated.
    upper: Factor,
    diag: Vec<f64>,
    work: Work,
}

/// Scratch space of [`SparseLu::factor`] and [`SparseLu::solve_into`].
#[derive(Debug, Clone, Default)]
struct Work {
    /// Dense work vector, indexed by original row.
    column: Vec<f64>,
    /// Row is in the current pattern.
    seen: Vec<bool>,
    pattern: Vec<usize>,
    /// Pivot steps in topological order.
    topo: Vec<usize>,
    /// DFS mark per pivot step: last k that visited it.
    visited: Vec<usize>,
    stack: Vec<(usize, usize)>,
    /// Forward-substitution vectors of the solve.
    forward: Vec<f64>,
    backward: Vec<f64>,
}

/// Reset `v` to `n` copies of `value`, keeping its allocation.
fn reset<T: Clone>(v: &mut Vec<T>, n: usize, value: T) {
    v.clear();
    v.resize(n, value);
}

const UNSET: usize = usize::MAX;

impl SparseLu {
    /// A solver with no factorisation yet.
    pub fn new() -> Self {
        Self::default()
    }

    /// Factor `a`. On error the previous factorisation is discarded.
    pub fn factor(&mut self, a: &CscMatrix) -> Result<(), LuError> {
        // NaN fails every comparison in the pivot search, so it would look singular.
        if a.values().iter().any(|v| !v.is_finite()) {
            self.factored = None;
            let finite = |col: &usize| a.col(*col).all(|(_, v)| v.is_finite());
            let col = (0..a.size()).find(|col| !finite(col)).unwrap_or(0);
            return Err(LuError::NonFinite { col });
        }
        let mut work = std::mem::take(&mut self.work);
        let result = match &mut self.factored {
            // The same matrix as last time (a linear circuit at an unchanged
            // step; ±0 entries factor alike): the factors are still valid.
            Some(p) if p.values() == a.values() && p.same_pattern(a) => Ok(()),
            Some(p) if p.same_pattern(a) => {
                p.values_mut().copy_from_slice(a.values());
                if self.refactor(a, &mut work) {
                    Ok(())
                } else {
                    self.eliminate(a, &mut work)
                }
            }
            _ => {
                self.column_order = minimum_degree(a);
                self.factored = Some(a.clone());
                self.eliminate(a, &mut work)
            }
        };
        self.work = work;
        result
    }

    /// The numbers of `a`'s factors in the pattern and with the pivots of the
    /// previous ones; false if a pivot no longer serves.
    fn refactor(&mut self, a: &CscMatrix, work: &mut Work) -> bool {
        let x = &mut work.column;
        reset(x, a.size(), 0.0);
        for step in 0..a.size() {
            let mut scale = 0.0_f64;
            for (row, value) in a.col(self.column_order[step]) {
                x[row] = value;
                scale = scale.max(value.abs());
            }
            for entry in self.upper.range(step) {
                let eliminated = self.upper.entries[entry].0;
                let pivot_value = std::mem::take(&mut x[self.pivot_row[eliminated]]);
                self.upper.entries[entry].1 = pivot_value;
                if pivot_value != 0.0 {
                    for &(row, factor) in self.lower.column(eliminated) {
                        x[row] -= factor * pivot_value;
                    }
                }
            }
            let pivot = std::mem::take(&mut x[self.pivot_row[step]]);
            let mut largest = 0.0_f64;
            let column = self.lower.range(step);
            for entry in &mut self.lower.entries[column] {
                let value = std::mem::take(&mut x[entry.0]);
                largest = largest.max(value.abs());
                entry.1 = value / pivot;
            }
            let least = SINGULAR_EPS * scale.max(f64::MIN_POSITIVE);
            if pivot.abs() <= least || pivot.abs() < PIVOT_THRESHOLD * largest {
                return false;
            }
            self.diag[step] = pivot;
        }
        true
    }

    /// The numeric factorisation of `a` in `column_order`.
    fn eliminate(&mut self, a: &CscMatrix, work: &mut Work) -> Result<(), LuError> {
        let size = a.size();
        reset(&mut self.step_of_row, size, UNSET);
        reset(&mut self.pivot_row, size, UNSET);
        reset(&mut self.diag, size, 0.0);
        self.lower.clear();
        self.upper.clear();
        reset(&mut work.column, size, 0.0);
        reset(&mut work.seen, size, false);
        reset(&mut work.visited, size, UNSET);
        let Work {
            column: x,
            seen,
            pattern,
            topo,
            visited,
            stack,
            ..
        } = work;

        for step in 0..size {
            let col = self.column_order[step];
            pattern.clear();
            topo.clear();
            let mut scale = 0.0_f64;
            for (row, value) in a.col(col) {
                x[row] = value;
                scale = scale.max(value.abs());
                if !seen[row] {
                    seen[row] = true;
                    pattern.push(row);
                }
            }

            // Reach: pivot steps whose L columns update x, in topological order.
            for i in 0..pattern.len() {
                let j = self.step_of_row[pattern[i]];
                if j != UNSET && visited[j] != step {
                    self.dfs(j, step, visited, stack, topo);
                }
            }

            // Sparse forward substitution x := L⁻¹ x over the reach.
            for &j in topo.iter().rev() {
                let pivot_value = x[self.pivot_row[j]];
                self.upper.entries.push((j, pivot_value));
                for &(i, factor) in self.lower.column(j) {
                    if !seen[i] {
                        seen[i] = true;
                        pattern.push(i);
                    }
                    x[i] -= factor * pivot_value;
                }
            }

            // Pivot choice among unpivoted rows.
            let mut best = UNSET;
            let mut best_abs = 0.0;
            for &row in pattern.iter() {
                if self.step_of_row[row] == UNSET && x[row].abs() > best_abs {
                    best = row;
                    best_abs = x[row].abs();
                }
            }
            if self.step_of_row[col] == UNSET
                && seen[col]
                && x[col].abs() >= PIVOT_THRESHOLD * best_abs
            {
                best = col;
            }
            if best == UNSET || x[best].abs() <= SINGULAR_EPS * scale.max(f64::MIN_POSITIVE) {
                self.factored = None;
                return Err(LuError::Singular { step, col });
            }
            let pivot = x[best];
            self.step_of_row[best] = step;
            self.pivot_row[step] = best;
            self.diag[step] = pivot;

            for &row in pattern.iter() {
                if self.step_of_row[row] == UNSET {
                    self.lower.entries.push((row, x[row] / pivot));
                }
                x[row] = 0.0;
                seen[row] = false;
            }
            self.lower.close_column();
            self.upper.close_column();
        }
        Ok(())
    }

    /// Iterative DFS from pivot step `start`, appending steps in postorder.
    fn dfs(
        &self,
        start: usize,
        step: usize,
        visited: &mut [usize],
        stack: &mut Vec<(usize, usize)>,
        topo: &mut Vec<usize>,
    ) {
        visited[start] = step;
        stack.push((start, 0));
        while let Some((pivot_step, next)) = stack.last_mut() {
            let pivot_step = *pivot_step;
            let column = self.lower.column(pivot_step);
            let child = column[*next..]
                .iter()
                .position(|&(r, _)| {
                    let s = self.step_of_row[r];
                    s != UNSET && visited[s] != step
                })
                .map(|p| p + *next);
            match child {
                Some(p) => {
                    *next = p + 1;
                    let s = self.step_of_row[column[p].0];
                    visited[s] = step;
                    stack.push((s, 0));
                }
                None => {
                    topo.push(pivot_step);
                    stack.pop();
                }
            }
        }
    }

    /// Solve `A x = b` with the last factorisation.
    pub fn solve(&self, b: &[f64]) -> Vec<f64> {
        let (mut y, mut z, mut x) = (Vec::new(), Vec::new(), Vec::new());
        self.substitute(b, &mut y, &mut z, &mut x);
        x
    }

    /// Like [`Self::solve`], into `x`, without allocating once warmed up.
    pub fn solve_into(&mut self, b: &[f64], x: &mut Vec<f64>) {
        let Work {
            forward: y,
            backward: z,
            ..
        } = &mut self.work;
        let (mut y, mut z) = (std::mem::take(y), std::mem::take(z));
        self.substitute(b, &mut y, &mut z, x);
        (self.work.forward, self.work.backward) = (y, z);
    }

    fn substitute(
        &self,
        b: &[f64],
        forward: &mut Vec<f64>,
        backward: &mut Vec<f64>,
        x: &mut Vec<f64>,
    ) {
        let size = self.diag.len();
        assert_eq!(b.len(), size, "rhs length must match matrix size");
        forward.clear();
        forward.extend_from_slice(b);
        reset(backward, size, 0.0);
        for step in 0..size {
            let solved = forward[self.pivot_row[step]];
            backward[step] = solved;
            if solved != 0.0 {
                for &(i, l) in self.lower.column(step) {
                    forward[i] -= l * solved;
                }
            }
        }
        for step in (0..size).rev() {
            let solved_back = backward[step] / self.diag[step];
            backward[step] = solved_back;
            for &(j, u) in self.upper.column(step) {
                backward[j] -= u * solved_back;
            }
        }
        reset(x, size, 0.0);
        for step in 0..size {
            x[self.column_order[step]] = backward[step];
        }
    }

    /// Number of stored nonzeros in `L + U` (fill diagnostics).
    pub fn nnz(&self) -> usize {
        self.diag.len() + self.lower.entries.len() + self.upper.entries.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::linalg::Triplets;

    /// Deterministic pseudo-random numbers (xorshift) so tests need no dependency.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> f64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 >> 11) as f64 / (1u64 << 53) as f64
        }
    }

    fn residual(a: &CscMatrix, x: &[f64], b: &[f64]) -> f64 {
        a.mul_vec(x)
            .iter()
            .zip(b)
            .map(|(ax, b)| (ax - b).abs())
            .fold(0.0, f64::max)
    }

    #[test]
    fn zero_diagonal_needs_pivoting() {
        // MNA of a voltage source: [[g, 1], [1, 0]].
        let mut t = Triplets::new(2);
        t.add(0, 0, 1e-3);
        t.add(0, 1, 1.0);
        t.add(1, 0, 1.0);
        let a = t.to_csc();
        let mut lu = SparseLu::new();
        lu.factor(&a).unwrap();
        let x = lu.solve(&[0.0, 5.0]);
        assert!((x[0] - 5.0).abs() < 1e-12 && (x[1] + 5e-3).abs() < 1e-15);
    }

    #[test]
    fn refactors_when_only_values_change() {
        let mut t = Triplets::new(2);
        t.add(0, 0, 2.0);
        t.add(1, 1, 4.0);
        let mut lu = SparseLu::new();
        lu.factor(&t.to_csc()).unwrap();
        lu.factor(&t.to_csc()).unwrap();
        assert_eq!(lu.solve(&[2.0, 2.0]), [1.0, 0.5]);
        t.clear();
        t.add(0, 0, 1.0);
        t.add(1, 1, 2.0);
        lu.factor(&t.to_csc()).unwrap();
        assert_eq!(lu.solve(&[2.0, 2.0]), [2.0, 1.0]);
        // A failed factorisation is not mistaken for valid factors.
        t.add(1, 1, -2.0);
        assert!(lu.factor(&t.to_csc()).is_err());
        t.clear();
        t.add(0, 0, 1.0);
        t.add(1, 1, 2.0);
        lu.factor(&t.to_csc()).unwrap();
        assert_eq!(lu.solve(&[2.0, 2.0]), [2.0, 1.0]);
    }

    #[test]
    fn random_sparse_systems() {
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
        let mut lu = SparseLu::new();
        for n in [1, 3, 10, 40, 120] {
            let mut t = Triplets::new(n);
            for i in 0..n {
                t.add(i, i, 0.5 + rng.next()); // keep it comfortably non-singular
                for _ in 0..3 {
                    let j = (rng.next() * n as f64) as usize;
                    t.add(i, j.min(n - 1), rng.next() - 0.5);
                }
            }
            let a = t.to_csc();
            let b: Vec<f64> = (0..n).map(|_| rng.next() - 0.5).collect();
            lu.factor(&a).unwrap();
            let x = lu.solve(&b);
            assert!(residual(&a, &x, &b) < 1e-10, "n = {n}");
        }
    }

    #[test]
    fn detects_singular() {
        let mut t = Triplets::new(3);
        t.add(0, 0, 1.0);
        t.add(1, 1, 1.0);
        t.add(1, 2, 1.0);
        t.add(2, 1, 2.0);
        t.add(2, 2, 2.0);
        assert!(matches!(
            SparseLu::new().factor(&t.to_csc()),
            Err(LuError::Singular { .. })
        ));
    }

    #[test]
    fn non_finite_entry_is_not_singular() {
        let mut t = Triplets::new(2);
        t.add(0, 0, 1.0);
        t.add(1, 1, f64::NAN);
        assert_eq!(
            SparseLu::new().factor(&t.to_csc()),
            Err(LuError::NonFinite { col: 1 })
        );
    }

    #[test]
    fn ladder_has_no_fill() {
        // Tridiagonal (resistor ladder): minimum degree keeps L+U tridiagonal.
        let n = 200;
        let mut t = Triplets::new(n);
        for i in 0..n {
            t.add(i, i, 2.0);
            if i + 1 < n {
                t.add(i, i + 1, -1.0);
                t.add(i + 1, i, -1.0);
            }
        }
        let mut lu = SparseLu::new();
        lu.factor(&t.to_csc()).unwrap();
        assert_eq!(lu.nnz(), 3 * n - 2);
    }
    /// The factors of a matrix met with the pattern and pivots of an earlier
    /// one solve as well as fresh ones, also when a pivot has to change.
    #[test]
    fn refactoring_solves_like_a_fresh_factorisation() {
        let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
        let n = 30;
        // A fixed pattern: the diagonal and some entries, a few of them zero at times.
        let cells: Vec<(usize, usize)> = (0..n)
            .map(|i| (i, i))
            .chain((0..90).map(|_| {
                let mut index = || (rng.next() * n as f64) as usize;
                (index(), index())
            }))
            .collect();
        let mut reused = SparseLu::new();
        for round in 0..200 {
            let mut t = Triplets::new(n);
            for (k, &(r, c)) in cells.iter().enumerate() {
                let value = match (rng.next(), k < n) {
                    (u, false) if u < 0.2 => 0.0,
                    // At times a diagonal too small to be the pivot.
                    (u, true) if u < 0.05 => 1e-9,
                    (u, _) => (u - 0.5) * 10f64.powf(6.0 * rng.next() - 3.0),
                };
                t.add(r, c, value);
            }
            let a = t.to_csc();
            let b: Vec<f64> = (0..n).map(|_| rng.next()).collect();
            let mut fresh = SparseLu::new();
            let (was, is) = (fresh.factor(&a), reused.factor(&a));
            assert_eq!(was.is_ok(), is.is_ok(), "round {round}");
            if is.is_ok() {
                let (x, y) = (fresh.solve(&b), reused.solve(&b));
                let worst = residual(&a, &x, &b).max(1e-12);
                assert!(residual(&a, &y, &b) < 1e4 * worst, "round {round}");
            }
        }
    }
}
