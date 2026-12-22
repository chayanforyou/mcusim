//! Fill-reducing ordering.

use std::collections::BTreeSet;

use super::CscMatrix;

/// Minimum-degree ordering of the pattern of `A + Aᵀ`.
///
/// Returns a permutation `q`: column `q[k]` is eliminated k-th. This is the
/// plain (non-approximate) algorithm with explicit clique updates. It is
/// O(n · d²) and fine for circuits up to a few thousand unknowns; an
/// approximate-minimum-degree variant can replace it behind the same call.
/// Ties are broken by the lowest index, so the result is deterministic.
pub fn minimum_degree(a: &CscMatrix) -> Vec<usize> {
    let size = a.size();
    let mut neighbours_of = vec![BTreeSet::new(); size];
    for c in 0..size {
        for (r, _) in a.col(c) {
            if r != c {
                neighbours_of[r].insert(c);
                neighbours_of[c].insert(r);
            }
        }
    }

    // Buckets by degree; `BTreeSet<(degree, node)>` gives min-degree, lowest index.
    let mut queue: BTreeSet<(usize, usize)> =
        (0..size).map(|i| (neighbours_of[i].len(), i)).collect();
    let mut order = Vec::with_capacity(size);
    while let Some((_, node)) = queue.pop_first() {
        order.push(node);
        let neighbours: Vec<usize> = std::mem::take(&mut neighbours_of[node])
            .into_iter()
            .collect();
        for &u in &neighbours {
            queue.remove(&(neighbours_of[u].len(), u));
            neighbours_of[u].remove(&node);
            neighbours_of[u].extend(neighbours.iter().copied().filter(|&w| w != u));
            queue.insert((neighbours_of[u].len(), u));
        }
    }
    order
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::linalg::Triplets;

    #[test]
    fn star_eliminates_leaves_first() {
        // Node 0 is connected to all others: eliminating it first would fill the matrix.
        let mut t = Triplets::new(5);
        for i in 0..5 {
            t.add(i, i, 1.0);
            if i > 0 {
                t.add(0, i, 1.0);
                t.add(i, 0, 1.0);
            }
        }
        let q = minimum_degree(&t.to_csc());
        assert_eq!(q.len(), 5);
        assert_ne!(q[0], 0);
        let mut sorted = q.clone();
        sorted.sort_unstable();
        assert_eq!(sorted, vec![0, 1, 2, 3, 4]);
    }
}
