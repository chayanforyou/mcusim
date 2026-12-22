//! WebAssembly bindings for `engine-core`.
//!
//! Setup crosses the boundary as JSON text (small, debuggable, the same format
//! as the tests). Streamed waveforms cross as `Float64Array`s.

use engine_core::analysis::transient;
use engine_core::digital::{self, Mixed, PinKind};
use engine_core::{operating_point, ModelParams, Netlist, TranParams};
use serde::Serialize;
use wasm_bindgen::prelude::*;

/// Envelope returned to JavaScript: exactly one of `ok` / `error` is set.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Reply<T> {
    Ok(T),
    Error(String),
}

fn to_json<T: Serialize>(reply: &Reply<T>) -> String {
    serde_json::to_string(reply)
        .unwrap_or_else(|e| format!(r#"{{"error":"serialisation failed: {e}"}}"#))
}

/// Engine version (the crate version), for the UI's about box and diagnostics.
#[wasm_bindgen(js_name = engineVersion)]
pub fn engine_version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

/// Solve the DC operating point of a JSON netlist.
///
/// Returns `{"ok": {nodeVoltages, branchCurrents}}` or `{"error": "..."}`.
#[wasm_bindgen(js_name = solveDc)]
pub fn solve_dc(netlist_json: &str) -> String {
    let reply = match serde_json::from_str::<Netlist>(netlist_json) {
        Err(e) => Reply::Error(format!("invalid netlist: {e}")),
        Ok(net) => match operating_point(&net) {
            Ok(sol) => Reply::Ok(sol),
            Err(e) => Reply::Error(e.to_string()),
        },
    };
    to_json(&reply)
}

/// Import SPICE text (`.model`, `.subckt`, `.param`, element lines).
///
/// Returns `{"ok": {models, subcircuits, elements, warnings}}`; import never
/// fails as a whole, problems are listed in `warnings`.
#[wasm_bindgen(js_name = importSpice)]
pub fn import_spice(text: &str) -> String {
    to_json(&Reply::Ok(engine_core::spice::import(text)))
}

/// Pins of digital part `chip` with parameters `params_json` (`{"BITS": 4}`).
///
/// Returns `{"ok": [{name, kind}]}` with kind `in`, `out`, `analogIn`,
/// `analogOut`, `switch` or `io`, or `{"error": "..."}`.
#[wasm_bindgen(js_name = chipPins)]
pub fn chip_pins(chip: &str, params_json: &str) -> String {
    #[derive(Serialize)]
    struct Pin {
        name: String,
        kind: &'static str,
    }
    let reply = match serde_json::from_str::<ModelParams>(params_json)
        .map_err(|e| format!("invalid parameters: {e}"))
        .and_then(|p| digital::build(chip, &p, None))
    {
        Err(e) => Reply::Error(e),
        Ok(def) => Reply::Ok(
            def.pins
                .into_iter()
                .map(|(name, kind)| Pin {
                    name,
                    kind: match kind {
                        PinKind::In => "in",
                        PinKind::Out => "out",
                        PinKind::AnalogIn => "analogIn",
                        PinKind::AnalogOut => "analogOut",
                        PinKind::Switch(_) => "switch",
                        PinKind::Io => "io",
                    },
                })
                .collect::<Vec<_>>(),
        ),
    };
    to_json(&reply)
}

/// Run a transient analysis. `params_json` is `{tstop, tstep, maxStep?,
/// method?, start?}`; `start` is `"op"` (default) or `"zero"`.
///
/// Returns `{"ok": {time, nodeVoltages, branchCurrents}}` or `{"error": "..."}`.
#[wasm_bindgen(js_name = runTransient)]
pub fn run_transient(netlist_json: &str, params_json: &str) -> String {
    let parsed = serde_json::from_str::<Netlist>(netlist_json)
        .map_err(|e| format!("invalid netlist: {e}"))
        .and_then(|net| {
            serde_json::from_str::<TranParams>(params_json)
                .map(|p| (net, p))
                .map_err(|e| format!("invalid transient parameters: {e}"))
        });
    let reply = match parsed {
        Err(e) => Reply::Error(e),
        Ok((net, params)) => match transient::run(&net, &params) {
            Ok(res) => Reply::Ok(res),
            Err(e) => Reply::Error(e.to_string()),
        },
    };
    to_json(&reply)
}

/// A live transient run, advanced in chunks by the worker.
///
/// Each `advance` returns rows of `1 + nodes + probes` numbers: the time, every
/// node voltage (in `nodes()` order), then the current through each probed
/// device (into its first terminal, SPICE sign convention). Digital parts
/// run event-driven alongside (see `engine_core::digital`).
#[wasm_bindgen]
pub struct TransientSession {
    mixed: Mixed,
    probes: Vec<usize>,
}

#[wasm_bindgen]
impl TransientSession {
    /// Compile `netlist_json` and solve the t = 0 point: the operating
    /// point, or the power-on point with `start: "zero"`. `params_json` is
    /// `{tstop, tstep, maxStep?, method?, start?}`; `tstop` may be omitted
    /// for an open-ended run.
    #[wasm_bindgen(constructor)]
    pub fn new(netlist_json: &str, params_json: &str) -> Result<TransientSession, JsError> {
        let net: Netlist = serde_json::from_str(netlist_json)
            .map_err(|e| JsError::new(&format!("invalid netlist: {e}")))?;
        let mut params: serde_json::Value = serde_json::from_str(params_json)
            .map_err(|e| JsError::new(&format!("invalid transient parameters: {e}")))?;
        if params.get("tstop").map_or(true, |t| t.is_null()) {
            // JSON has no infinity; an absent tstop means "run until stopped".
            params["tstop"] = serde_json::json!(f64::MAX);
        }
        let mut params: TranParams = serde_json::from_value(params)
            .map_err(|e| JsError::new(&format!("invalid transient parameters: {e}")))?;
        if params.tstop == f64::MAX {
            params.tstop = f64::INFINITY;
        }
        let mixed = Mixed::new(&net, &params).map_err(|e| JsError::new(&e.to_string()))?;
        Ok(Self {
            mixed,
            probes: Vec::new(),
        })
    }

    /// Node names, in the column order of `advance` rows.
    pub fn nodes(&self) -> Vec<String> {
        self.mixed.circuit().node_names.clone()
    }

    /// Logic input pins as JSON `[[part, pin, device], ...]`: the device
    /// whose current (into the pin) is that input's, so a current beyond
    /// microamps means a clamp diode conducts.
    #[wasm_bindgen(js_name = inputBridges)]
    pub fn input_bridges(&self) -> String {
        serde_json::to_string(self.mixed.input_bridges()).unwrap_or_else(|_| "[]".into())
    }

    /// Device ids in netlist order (the order of `deviceCurrents`). Digital
    /// parts appear as their pin bridges, `chip:pin`.
    pub fn devices(&self) -> Vec<String> {
        self.mixed
            .circuit()
            .devices
            .iter()
            .map(|p| p.device.id().to_owned())
            .collect()
    }

    /// Choose which devices' currents are recorded in each row (by id).
    #[wasm_bindgen(js_name = setProbes)]
    pub fn set_probes(&mut self, ids: Vec<String>) -> Result<(), JsError> {
        self.probes = ids
            .iter()
            .map(|id| {
                self.mixed
                    .circuit()
                    .devices
                    .iter()
                    .position(|p| p.device.id() == id)
                    .ok_or_else(|| JsError::new(&format!("unknown device {id}")))
            })
            .collect::<Result<_, _>>()?;
        Ok(())
    }

    /// Say which nets' waveforms are wanted, besides the probed devices'
    /// currents (until the first call: every net's). Serial transfers between
    /// chips on other nets may then leave those at rest, which is much faster.
    #[wasm_bindgen(js_name = setWatched)]
    pub fn set_watched(&mut self, nets: Vec<String>) {
        let names = &self.mixed.circuit().node_names;
        let nodes: Vec<usize> = (nets.iter())
            .filter_map(|net| names.iter().position(|n| n == net))
            .collect();
        self.mixed.set_watched(&nodes, &self.probes);
    }

    /// Set input `index` of element `id` (switch: 1 closed; potentiometer:
    /// wiper 0..1) from now on.
    #[wasm_bindgen(js_name = setInput)]
    pub fn set_input(&mut self, id: &str, index: usize, value: f64) -> Result<(), JsError> {
        let (first, _) = self
            .mixed
            .circuit()
            .inputs_of(id)
            .filter(|&(_, n)| index < n)
            .ok_or_else(|| JsError::new(&format!("{id} has no input {index}")))?;
        self.mixed.set_input(first + index, value);
        Ok(())
    }

    /// Simulated time of the last accepted point.
    pub fn time(&self) -> f64 {
        self.mixed.time()
    }

    /// The row at the current time point (also valid before the first `advance`).
    pub fn current(&self) -> Vec<f64> {
        let tran = self.mixed.transient();
        let mut row = vec![tran.time()];
        row.extend_from_slice(&tran.solution()[..self.mixed.circuit().node_count()]);
        row.extend(self.probes.iter().map(|_| f64::NAN));
        row
    }

    /// Step to `until` or at most `max_points` points; returns the rows, flattened.
    pub fn advance(&mut self, until: f64, max_points: usize) -> Result<Vec<f64>, JsError> {
        let nodes = self.mixed.circuit().node_count();
        let mut rows = Vec::new();
        self.mixed
            .advance(until, max_points, &self.probes, |t, x, currents| {
                rows.push(t);
                rows.extend_from_slice(&x[..nodes]);
                rows.extend(currents.iter().map(|c| c[0]));
                true
            })
            .map_err(|e| JsError::new(&e.to_string()))?;
        Ok(rows)
    }

    /// Serial output since the last call, as `{"<element id>": [bytes]}`.
    #[wasm_bindgen(js_name = takeSerial)]
    pub fn take_serial(&mut self) -> String {
        let out: std::collections::BTreeMap<_, _> =
            self.mixed.serial_output().into_iter().collect();
        serde_json::to_string(&out).unwrap_or_else(|_| "{}".into())
    }

    /// Character displays whose contents changed since the last call, as
    /// `{"<element id>": {rows, cgram, on, cursor, blink}}`.
    #[wasm_bindgen(js_name = takeScreens)]
    pub fn take_screens(&mut self) -> String {
        let out: std::collections::BTreeMap<_, _> = self.mixed.screens().into_iter().collect();
        serde_json::to_string(&out).unwrap_or_else(|_| "{}".into())
    }

    /// Send `bytes` to the serial port of element `id` (a microcontroller).
    #[wasm_bindgen(js_name = sendSerial)]
    pub fn send_serial(&mut self, id: &str, bytes: &[u8]) -> Result<(), JsError> {
        if self.mixed.serial_input(id, bytes) {
            Ok(())
        } else {
            Err(JsError::new(&format!("{id} has no serial port")))
        }
    }

    /// Terminal currents of every device at the last point, flattened as
    /// `[n0, i0_0, i0_1, ..., n1, i1_0, ...]` (count, then that many currents).
    #[wasm_bindgen(js_name = deviceCurrents)]
    pub fn device_currents(&self) -> Vec<f64> {
        self.mixed
            .transient()
            .device_currents()
            .iter()
            .flat_map(|c| std::iter::once(c.len() as f64).chain(c.iter().copied()))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solves_divider_json() {
        let out = solve_dc(
            r#"{"elements":[
              {"kind":"voltageSource","id":"V1","pos":"in","neg":"0","volts":9},
              {"kind":"resistor","id":"R1","a":"in","b":"out","ohms":2000},
              {"kind":"resistor","id":"R2","a":"out","b":"0","ohms":1000}]}"#,
        );
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        let vout = v["ok"]["nodeVoltages"]["out"].as_f64().unwrap();
        assert!((vout - 3.0).abs() < 1e-9);
    }

    #[test]
    fn runs_transient_json() {
        let out = run_transient(
            r#"{"elements":[
              {"kind":"voltageSource","id":"V1","pos":"in","neg":"0","volts":1},
              {"kind":"resistor","id":"R1","a":"in","b":"out","ohms":1000},
              {"kind":"capacitor","id":"C1","a":"out","b":"0","farads":1e-6}]}"#,
            r#"{"tstop":1e-3,"tstep":1e-5}"#,
        );
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        let out = v["ok"]["nodeVoltages"]["out"].as_array().unwrap();
        // Starts from the DC operating point: the capacitor is already charged.
        assert!(out.iter().all(|x| (x.as_f64().unwrap() - 1.0).abs() < 1e-9));
    }

    #[test]
    fn transient_can_power_on_from_zero() {
        let net = r#"{"elements":[
          {"kind":"voltageSource","id":"V1","pos":"in","neg":"0","volts":1},
          {"kind":"resistor","id":"R1","a":"in","b":"out","ohms":1000},
          {"kind":"capacitor","id":"C1","a":"out","b":"0","farads":1e-6}]}"#;
        let out = run_transient(net, r#"{"tstop":1e-3,"tstep":1e-5,"start":"zero"}"#);
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        let out = v["ok"]["nodeVoltages"]["out"].as_array().unwrap();
        assert!(out[0].as_f64().unwrap().abs() < 1e-9);
        let end = out.last().unwrap().as_f64().unwrap();
        assert!((end - (1.0 - (-1.0f64).exp())).abs() < 2e-3, "{end}");
        let bad = run_transient(net, r#"{"tstop":1e-3,"tstep":1e-5,"start":"cold"}"#);
        assert!(bad.contains("invalid transient parameters"));
    }

    #[test]
    fn imports_spice_text() {
        let out = import_spice(".model D1 D(IS=1n VPK=75)\n.subckt half a b\nR1 a b 1k\n.ends\n");
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["ok"]["models"][0]["kind"], "d");
        assert_eq!(v["ok"]["models"][0]["params"]["IS"], 1e-9);
        assert_eq!(v["ok"]["subcircuits"][0]["ports"][1], "b");
        assert!(v["ok"]["warnings"][0].as_str().unwrap().contains("VPK"));
    }

    #[test]
    fn lists_chip_pins() {
        let v: serde_json::Value =
            serde_json::from_str(&chip_pins("dac", r#"{"BITS":2}"#)).unwrap();
        assert_eq!(v["ok"][2]["name"], "OUT");
        assert_eq!(v["ok"][2]["kind"], "analogOut");
        let v: serde_json::Value = serde_json::from_str(&chip_pins("7499", "{}")).unwrap();
        assert!(v["error"]
            .as_str()
            .unwrap()
            .contains("unknown digital part"));
    }

    #[test]
    fn reports_errors() {
        let v: serde_json::Value = serde_json::from_str(&solve_dc("not json")).unwrap();
        assert!(v["error"].as_str().unwrap().starts_with("invalid netlist"));
    }
}
