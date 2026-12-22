//! Reading SPICE-style model parameters (`IS=1e-14 N=1.8 ...`).
//!
//! Parameters are stored by name; names are case-insensitive. Every model
//! lists the names it knows (with aliases) and their defaults, so a typo is an
//! error instead of a silently ignored value.

use std::collections::BTreeMap;

/// Model parameters by (any-case) SPICE name.
pub type ModelParams = BTreeMap<String, f64>;

/// One known parameter: its names (first is canonical) and default value.
pub struct Param {
    /// SPICE names, canonical first, then aliases.
    pub names: &'static [&'static str],
    /// Default when not given. `NaN` means "not given" for optional parameters.
    pub default: f64,
}

/// Shorthand for a parameter table entry.
pub const fn param(names: &'static [&'static str], default: f64) -> Param {
    Param { names, default }
}

/// True if `name` (any case) is one of `table`'s names or aliases.
pub fn accepts(table: &[Param], name: &str) -> bool {
    table
        .iter()
        .any(|p| p.names.iter().any(|n| n.eq_ignore_ascii_case(name)))
}

/// Look up `table` in `given`; values come back in table order.
/// Errors name the first unknown or non-finite parameter.
pub fn read<const N: usize>(
    model: &str,
    table: &[Param; N],
    given: &ModelParams,
) -> Result<[f64; N], String> {
    let mut out = table.each_ref().map(|p| p.default);
    for (name, &value) in given {
        let upper = name.to_ascii_uppercase();
        let k = table
            .iter()
            .position(|p| p.names.contains(&upper.as_str()))
            .ok_or_else(|| format!("unknown {model} parameter {name}"))?;
        if !value.is_finite() {
            return Err(format!("{model} parameter {name} must be a finite number"));
        }
        out[k] = value;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: [Param; 2] = [param(&["IS"], 1e-14), param(&["CJO", "CJ0", "CJ"], 0.0)];

    #[test]
    fn reads_with_aliases_and_defaults() {
        let given = ModelParams::from([("cj0".into(), 2e-12)]);
        assert_eq!(read("diode", &T, &given).unwrap(), [1e-14, 2e-12]);
        let bad = ModelParams::from([("XX".into(), 1.0)]);
        assert_eq!(
            read("diode", &T, &bad).unwrap_err(),
            "unknown diode parameter XX"
        );
    }
}
