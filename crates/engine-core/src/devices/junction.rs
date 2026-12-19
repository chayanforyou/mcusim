//! PN-junction maths shared by semiconductor models (SPICE conventions).

/// Boltzmann constant over electron charge, in V/K (CODATA 2018, exact).
pub const K_OVER_Q: f64 = 1.380_649e-23 / 1.602_176_634e-19;
/// Thermal voltage at 27 °C (300.15 K), the SPICE default temperature.
pub const VT_300K: f64 = K_OVER_Q * 300.15;

/// Junction voltage above which Newton updates are damped.
pub fn vcrit(is: f64, vte: f64) -> f64 {
    vte * (vte / (std::f64::consts::SQRT_2 * is)).ln()
}

/// Limit a junction voltage update so the exponential cannot overflow
/// (logarithmic damping, SPICE `pnjlim`). Returns the voltage and whether it
/// was limited.
pub fn limit(v_new: f64, v_old: f64, vte: f64, vcrit: f64) -> (f64, bool) {
    if v_new > vcrit && (v_new - v_old).abs() > 2.0 * vte {
        let v = if v_old > 0.0 {
            let arg = 1.0 + (v_new - v_old) / vte;
            if arg > 0.0 {
                v_old + vte * arg.ln()
            } else {
                vcrit
            }
        } else {
            vte * (v_new / vte).ln()
        };
        (v, true)
    } else {
        (v_new, false)
    }
}

/// Limit a FET gate voltage update around the threshold `vto` (SPICE `fetlim`).
pub fn fetlim(v_new: f64, v_old: f64, vto: f64) -> f64 {
    let vtsthi = (2.0 * (v_old - vto)).abs() + 2.0;
    let vtstlo = vtsthi / 2.0 + 2.0;
    let vtox = vto + 3.5;
    let delv = v_new - v_old;
    if v_old >= vto {
        if v_old >= vtox {
            if delv <= 0.0 {
                if v_new >= vtox {
                    if -delv > vtstlo {
                        return v_old - vtstlo;
                    }
                } else {
                    return v_new.max(vto + 2.0);
                }
            } else if delv >= vtsthi {
                return v_old + vtsthi;
            }
        } else if delv <= 0.0 {
            return v_new.max(vto - 0.5);
        } else {
            return v_new.min(vto + 4.0);
        }
    } else if delv <= 0.0 {
        if -delv > vtsthi {
            return v_old - vtsthi;
        }
    } else {
        let vtemp = vto + 0.5;
        if v_new <= vtemp {
            if delv > vtstlo {
                return v_old + vtstlo;
            }
        } else {
            return vtemp;
        }
    }
    v_new
}

/// Limit a FET drain-source voltage update (SPICE `limvds`).
pub fn limvds(v_new: f64, v_old: f64) -> f64 {
    if v_old >= 3.5 {
        if v_new > v_old {
            v_new.min(3.0 * v_old + 2.0)
        } else if v_new < 3.5 {
            v_new.max(2.0)
        } else {
            v_new
        }
    } else if v_new > v_old {
        v_new.min(4.0)
    } else {
        v_new.max(-0.5)
    }
}

/// Ideal junction current and conductance at `v` (`is` saturation current,
/// `vte` = emission coefficient × thermal voltage). Below `-3·vte` the
/// reverse current approaches `-is` smoothly (SPICE's cubic form) instead of
/// following the exponential.
pub fn pn(v: f64, is: f64, vte: f64) -> (f64, f64) {
    if v >= -3.0 * vte {
        let e = (v / vte).exp();
        (is * (e - 1.0), is * e / vte)
    } else {
        let a = 3.0 * vte / (v * std::f64::consts::E);
        let a3 = a * a * a;
        (-is * (1.0 + a3), is * 3.0 * a3 / v)
    }
}

/// Depletion charge and capacitance of a junction at voltage `v`
/// (`cj0` zero-bias capacitance, `vj` built-in potential, `m` grading).
/// Above `fc * vj` the capacitance continues linearly, as in SPICE.
pub fn depletion(v: f64, cj0: f64, vj: f64, m: f64, fc: f64) -> (f64, f64) {
    if cj0 == 0.0 {
        return (0.0, 0.0);
    }
    let vfc = fc * vj;
    if v < vfc {
        let arg = 1.0 - v / vj;
        let sarg = arg.powf(-m);
        (vj * cj0 * (1.0 - arg * sarg) / (1.0 - m), cj0 * sarg)
    } else {
        let f1 = vj * (1.0 - (1.0 - fc).powf(1.0 - m)) / (1.0 - m);
        let f2 = (1.0 - fc).powf(1.0 + m);
        let f3 = 1.0 - fc * (1.0 + m);
        let q = cj0 * f1 + cj0 / f2 * (f3 * (v - vfc) + m / (2.0 * vj) * (v * v - vfc * vfc));
        (q, cj0 / f2 * (f3 + m * v / vj))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limiting_damps_large_steps() {
        let (v, limited) = limit(5.0, 0.6, VT_300K, 0.6);
        assert!(limited && v < 0.8);
        assert_eq!(limit(0.3, 0.0, VT_300K, 0.6), (0.3, false));
    }

    #[test]
    fn depletion_charge_is_continuous_with_its_derivative() {
        let (cj0, vj, m, fc) = (1e-12, 0.7, 0.4, 0.5);
        for v in [-5.0, -0.5, 0.0, 0.3, 0.349_999, 0.35, 0.6] {
            let h = 1e-7;
            let (q1, _) = depletion(v - h, cj0, vj, m, fc);
            let (q2, _) = depletion(v + h, cj0, vj, m, fc);
            let (_, c) = depletion(v, cj0, vj, m, fc);
            assert!(((q2 - q1) / (2.0 * h) - c).abs() < 1e-6 * cj0, "v = {v}");
        }
        assert_eq!(depletion(0.0, cj0, vj, m, fc), (0.0, cj0));
    }
}
