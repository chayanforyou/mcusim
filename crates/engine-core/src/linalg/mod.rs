//! Sparse linear algebra for the MNA system.
//!
//! - [`Triplets`]: (row, col, value) assembly buffer; duplicates are summed.
//! - [`CscMatrix`]: compressed sparse column matrix built from triplets
//!   (by [`CscBuilder`], which reuses the sort while the pattern repeats).
//! - [`SparseLu`]: left-looking LU (Gilbert–Peierls) with threshold partial
//!   pivoting and a minimum-degree column ordering that is reused while the
//!   sparsity pattern stays the same.

mod lu;
mod order;
mod sparse;

pub use lu::{LuError, SparseLu};
pub use order::minimum_degree;
pub use sparse::{CscBuilder, CscMatrix, Triplets};
