//! Sparse matrix storage.

/// Assembly buffer of `(row, col, value)` entries for an `n x n` matrix.
#[derive(Debug, Clone, Default)]
pub struct Triplets {
    size: usize,
    entries: Vec<(usize, usize, f64)>,
}

impl Triplets {
    /// An empty `n x n` buffer.
    pub fn new(size: usize) -> Self {
        Self {
            size,
            entries: Vec::new(),
        }
    }

    /// Dimension.
    pub fn size(&self) -> usize {
        self.size
    }

    /// Add `v` at `(r, c)`. Entries at the same position are summed.
    pub fn add(&mut self, r: usize, c: usize, v: f64) {
        debug_assert!(
            r < self.size && c < self.size,
            "entry ({r}, {c}) outside {0}x{0}",
            self.size
        );
        self.entries.push((r, c, v));
    }

    /// The raw entries (duplicates not summed).
    pub fn entries(&self) -> &[(usize, usize, f64)] {
        &self.entries
    }

    /// Remove all entries, keeping the allocation.
    pub fn clear(&mut self) {
        self.entries.clear();
    }

    /// Compress into column-major form. Explicit zeros are kept so the
    /// sparsity pattern only depends on which positions were stamped.
    pub fn to_csc(&self) -> CscMatrix {
        let mut b = CscBuilder::default();
        b.build(self);
        b.matrix
    }
}

/// Builds [`CscMatrix`]es from [`Triplets`], reusing the previous sort while
/// the triplets arrive at the same positions in the same order (as they do on
/// every Newton iteration, since devices stamp deterministically). Values are
/// summed in the same order either way, so the result is bit-identical.
#[derive(Debug, Clone, Default)]
pub struct CscBuilder {
    /// `(row, col)` of every triplet of the last full build, in stamp order.
    keys: Vec<(usize, usize)>,
    /// `(triplet index, value slot)` of each triplet in column-major order.
    order: Vec<(usize, usize)>,
    matrix: CscMatrix,
}

impl CscBuilder {
    /// Compress `t`; the matrix stays available until the next call.
    pub fn build(&mut self, triplets: &Triplets) -> &CscMatrix {
        let entries = &triplets.entries;
        let same = self.matrix.size == triplets.size
            && self.keys.len() == entries.len()
            && self
                .keys
                .iter()
                .zip(entries)
                .all(|(&k, &(r, c, _))| k == (r, c));
        if !same {
            self.analyse(triplets);
        }
        let values = &mut self.matrix.values;
        let mut last = usize::MAX;
        for &(i, slot) in &self.order {
            if slot == last {
                values[slot] += entries[i].2;
            } else {
                values[slot] = entries[i].2;
                last = slot;
            }
        }
        &self.matrix
    }

    /// Sort the positions of `t` and lay out the matrix pattern.
    fn analyse(&mut self, triplets: &Triplets) {
        // Sort the triplets themselves, tagged with their index in place of
        // the value: the same element type and keys give the same order of
        // duplicates as sorting the values would.
        let mut tagged: Vec<(usize, usize, f64)> = (triplets.entries.iter().enumerate())
            .map(|(i, &(r, c, _))| (r, c, f64::from_bits(i as u64)))
            .collect();
        tagged.sort_unstable_by_key(|&(r, c, _)| (c, r));
        self.keys.clear();
        self.keys
            .extend(triplets.entries.iter().map(|&(r, c, _)| (r, c)));
        self.order.clear();
        let matrix = &mut self.matrix;
        matrix.size = triplets.size;
        matrix.col_ptr.clear();
        matrix.col_ptr.resize(triplets.size + 1, 0);
        matrix.row_idx.clear();
        let mut last = None;
        for (r, c, tag) in tagged {
            if last != Some((r, c)) {
                matrix.row_idx.push(r);
                matrix.col_ptr[c + 1] += 1;
                last = Some((r, c));
            }
            self.order
                .push((tag.to_bits() as usize, matrix.row_idx.len() - 1));
        }
        for c in 0..triplets.size {
            matrix.col_ptr[c + 1] += matrix.col_ptr[c];
        }
        matrix.values.clear();
        matrix.values.resize(matrix.row_idx.len(), 0.0);
    }
}

/// Square compressed-sparse-column matrix with sorted row indices.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct CscMatrix {
    size: usize,
    col_ptr: Vec<usize>,
    row_idx: Vec<usize>,
    values: Vec<f64>,
}

impl CscMatrix {
    /// Dimension.
    pub fn size(&self) -> usize {
        self.size
    }

    /// Stored entries of column `c` as `(row, value)`.
    pub fn col(&self, c: usize) -> impl Iterator<Item = (usize, f64)> + '_ {
        let range = self.col_ptr[c]..self.col_ptr[c + 1];
        self.row_idx[range.clone()]
            .iter()
            .copied()
            .zip(self.values[range].iter().copied())
    }

    /// Stored values, column by column.
    pub(crate) fn values(&self) -> &[f64] {
        &self.values
    }

    pub(crate) fn values_mut(&mut self) -> &mut [f64] {
        &mut self.values
    }

    /// True if both matrices store entries at exactly the same positions.
    pub fn same_pattern(&self, other: &Self) -> bool {
        self.size == other.size && self.col_ptr == other.col_ptr && self.row_idx == other.row_idx
    }

    /// `y = A x`.
    pub fn mul_vec(&self, x: &[f64]) -> Vec<f64> {
        let mut y = vec![0.0; self.size];
        for (c, &xc) in x.iter().enumerate() {
            for (r, v) in self.col(c) {
                y[r] += v * xc;
            }
        }
        y
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sums_duplicates_and_sorts() {
        let mut t = Triplets::new(2);
        t.add(1, 0, 2.0);
        t.add(0, 0, 1.0);
        t.add(1, 0, 3.0);
        t.add(0, 1, 0.0);
        let a = t.to_csc();
        assert_eq!(a.col(0).collect::<Vec<_>>(), vec![(0, 1.0), (1, 5.0)]);
        assert_eq!(a.col(1).collect::<Vec<_>>(), vec![(0, 0.0)]);
        assert_eq!(a.mul_vec(&[1.0, 1.0]), vec![1.0, 5.0]);
    }

    #[test]
    fn builder_reuses_the_sort_only_for_the_same_positions() {
        let mut t = Triplets::new(2);
        let mut b = CscBuilder::default();
        for (r, c, v) in [(1, 0, 2.0), (0, 0, 1.0), (1, 0, 3.0)] {
            t.add(r, c, v);
        }
        assert_eq!(*b.build(&t), t.to_csc());
        // Same positions, new values: only the values change.
        t.clear();
        for (r, c, v) in [(1, 0, 4.0), (0, 0, -1.0), (1, 0, 0.5)] {
            t.add(r, c, v);
        }
        assert_eq!(*b.build(&t), t.to_csc());
        // Same count, different positions: the pattern is rebuilt.
        t.clear();
        for (r, c, v) in [(1, 0, 4.0), (0, 1, -1.0), (1, 1, 0.5)] {
            t.add(r, c, v);
        }
        assert_eq!(*b.build(&t), t.to_csc());
        assert_eq!(
            b.build(&t).col(1).collect::<Vec<_>>(),
            [(0, -1.0), (1, 0.5)]
        );
    }
}
