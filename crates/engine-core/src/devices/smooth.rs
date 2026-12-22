//! Smooth (continuously differentiable) building blocks for macro-models.
//! Each returns the value and its derivative, so Newton sees no corners.

/// Logistic function `1 / (1 + e^-x)` and its derivative.
pub fn sigmoid(x: f64) -> (f64, f64) {
    let s = 1.0 / (1.0 + (-x).exp());
    (s, s * (1.0 - s))
}

/// Softplus `ln(1 + e^x)` (a smooth `max(x, 0)`) and its derivative.
pub fn softplus(x: f64) -> (f64, f64) {
    let v = if x > 30.0 { x } else { x.exp().ln_1p() };
    (v, sigmoid(x).0)
}

/// Smooth `min(a, b)` with corner width `w`, and its partials (∂a, ∂b).
pub fn smooth_min(a: f64, b: f64, w: f64) -> (f64, f64, f64) {
    let (v, da, db) = smooth_max(-a, -b, w);
    (-v, da, db)
}

/// Smooth `max(a, b)` with corner width `w`, and its partials (∂a, ∂b).
pub fn smooth_max(a: f64, b: f64, w: f64) -> (f64, f64, f64) {
    let (sp, s) = softplus((a - b) / w);
    (b + w * sp, s, 1.0 - s)
}

/// `limit·tanh(x / limit)`: linear for small `x`, saturating at ±`limit`.
pub fn saturate(x: f64, limit: f64) -> (f64, f64) {
    let t = (x / limit).tanh();
    (limit * t, 1.0 - t * t)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derivatives_match_finite_differences() {
        let h = 1e-6;
        let fd = |f: &dyn Fn(f64) -> f64, x: f64| (f(x + h) - f(x - h)) / (2.0 * h);
        for x in [-3.0, -0.2, 0.0, 0.7, 4.0] {
            assert!((fd(&|x| sigmoid(x).0, x) - sigmoid(x).1).abs() < 1e-8);
            assert!((fd(&|x| softplus(x).0, x) - softplus(x).1).abs() < 1e-8);
            assert!((fd(&|x| saturate(x, 2.0).0, x) - saturate(x, 2.0).1).abs() < 1e-8);
            assert!(
                (fd(&|a| smooth_min(a, 0.5, 0.1).0, x) - smooth_min(x, 0.5, 0.1).1).abs() < 1e-8
            );
            assert!(
                (fd(&|b| smooth_max(0.5, b, 0.1).0, x) - smooth_max(0.5, x, 0.1).2).abs() < 1e-8
            );
        }
        assert!((smooth_max(5.0, 0.0, 0.01).0 - 5.0).abs() < 1e-12);
        assert!((smooth_min(5.0, 3.0, 0.01).0 - 3.0).abs() < 1e-12);
        assert_eq!(softplus(1e3).0, 1e3);
    }
}
