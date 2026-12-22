/**
 * Motors, drivers and the simple analog brains of small robots.
 * Add an example here and its simulation check in `tests/robotics.sim.test.ts`.
 */
import type { Pt } from "@/editor/geometry";
import type { Example } from "./types";
import { Sketch } from "./build";

/** A supply at `at` (a bench source, or a battery) with − grounded; the caller wires its + pin. */
function supply(sketch: Sketch, at: Pt, volts: number, id = "V1") {
  const kind = id.startsWith("BAT") ? "battery" : "dcVoltage";
  return sketch.add(id, kind, at, { params: { volts } }).ground(`${id}.2`);
}

/**
 * A DC motor hanging from the supply rail at y = `top` above a low-side switch's drain or
 * collector at `[x, y]`, with its flyback diode close beside it (cathode to the supply). The motor's
 * name is on its left. The caller runs the rail through [x, top] and [x + 80, top].
 */
function motorAbove(
  sketch: Sketch,
  [x, y]: Pt,
  top: number,
  model: string,
  m = "M1",
  d = "D1",
  diode = "1N5819",
) {
  return sketch
    .add(m, "dcMotor", [x, y - 80], { rot: 1, model, nameSide: "left" })
    .add(d, "diode", [x + 80, y - 80], { rot: 3, model: diode })
    .wire([x, top], `${m}.1`)
    .wire(`${m}.2`, [x, y])
    .wire([x + 80, top], `${d}.cathode`)
    .wire(`${d}.anode`, [x + 80, y - 20], [x, y - 20]);
}

/** An LED and its resistor from the rail at y = `top` down to point `[x, y]` (a comparator's output). */
function ledFrom(sketch: Sketch, [x, y]: Pt, top: number, ohms: number) {
  return sketch
    .add("R5", "resistor", [x, y - 180], { rot: 1, params: { ohms } })
    .add("D1", "led", [x, y - 80], { rot: 1, model: "Red" })
    .wire([x, top], "R5.1")
    .wire("R5.2", "D1.anode")
    .wire("D1.cathode", [x, y]);
}

/**
 * One side of the line follower at height `y`, under its supply rail at y − 140: LDR `k`
 * looking at the floor over 10 kΩ, compared with `ref`; while it sees white the comparator lets
 * its pull-up turn the MOSFET and the motor on. Returns the rail's points, left to right.
 */
function followerSide(sketch: Sketch, k: number, y: number): Pt[] {
  const [ldr, r, u, rp, q] = [`LDR${k}`, `R${k}`, `U${k}`, `R${k + 2}`, `Q${k}`];
  const top = y - 140;
  sketch
    .add(ldr, "ldr", [200, y], { rot: 1, params: { lux: 200 } })
    .add(r, "resistor", [200, y + 120], { rot: 1, params: { ohms: 10e3 } })
    .add(u, "comparator", [340, y + 60], { model: "LM393" })
    .add(rp, "resistor", [420, y - 20], { rot: 1, params: { ohms: 10e3 } })
    .add(q, "nmos", [640, y + 60], { model: "BS170" })
    .wire([200, top], `${ldr}.1`)
    .wire(`${ldr}.2`, `${r}.1`)
    .ground(`${r}.2`)
    .wire([200, y + 60], `${u}.1`)
    .label([200, y + 60], `eye${k}`, 2)
    .label(`${u}.2`, "ref")
    .wire([340, top], `${u}.4`)
    .ground(`${u}.5`)
    .wire([420, top], `${rp}.1`)
    .wire(`${u}.out`, `${q}.gate`)
    .wire(`${rp}.2`, [420, y + 60])
    .ground(`${q}.source`);
  motorAbove(sketch, [660, y + 20], top, "tt", `M${k}`, `D${k}`);
  return [200, 340, 420, 660, 740].map((x): Pt => [x, top]);
}

/**
 * One eye of the light seeker at height `y`, under its supply rail at y − 80: LDR `eye` over
 * 4.7 kΩ sets the base of a TIP120 emitter follower that drives motor `m` (on the other side),
 * whose + side is named `net`. Returns the rail's points, left to right.
 */
function seekerSide(
  sketch: Sketch,
  eye: string,
  q: string,
  m: string,
  d: string,
  [x, y]: Pt,
  net: string,
): Pt[] {
  const [r, top] = [`R${eye.slice(-1)}`, y - 80];
  sketch
    .add(eye, "ldr", [x, y], { rot: 1, params: { lux: 100 } })
    .add(r, "resistor", [x, y + 120], { rot: 1, params: { ohms: 4.7e3 } })
    .add(q, "darlington", [x + 220, y + 60], { model: "TIP120" })
    .add(m, "dcMotor", [x + 240, y + 160], { rot: 1, model: "tt", nameSide: "left" })
    .add(d, "diode", [x + 320, y + 160], { rot: 3, model: "1N4007" })
    .wire([x, top], `${eye}.1`)
    .wire(`${eye}.2`, `${r}.1`)
    .ground(`${r}.2`)
    .wire([x, y + 60], `${q}.base`)
    .wire([x + 240, top], `${q}.collector`)
    .wire(`${q}.emitter`, `${m}.1`)
    .ground(`${m}.2`)
    .wire(`${d}.cathode`, [x + 320, y + 120], `${m}.1`)
    .label([x + 320, y + 120], net, 0)
    .ground(`${d}.anode`);
  return [x, x + 240].map((at): Pt => [at, top]);
}

export const ROBOTICS: Example[] = [
  {
    id: "motor-and-servo",
    title: "DC motor and servo",
    description:
      "Close S1 and the 3 V toy motor spins up to about 11 500 rpm. A 555 sends the servo a pulse about every 18 ms, and RV1 sets how long it is: the servo turns with it (0.54 ms is 0°, 2.4 ms is 180°).",
    category: "Robotics",
    keywords: "dc motor servo sg90 tester knob potentiometer 555 pwm pulse width angle battery switch rpm",
    level: "basic",
    tags: ["motor", "servo", "pulse"],
    caption: [
      "Close S1 and the motor spins up to full speed; the scope shows its start-up current.",
      "Drag RV1: the 555's pulses get shorter or longer and the servo turns left or right.",
    ],
    build: () =>
      new Sketch("motor-and-servo.mcusim")
        .add("BAT1", "battery", [80, 240], { params: { volts: 3 } })
        .add("S1", "switch", [200, 160])
        .add("M1", "dcMotor", [320, 240], { rot: 1, model: "130" })
        .wire("BAT1.1", [80, 160], "S1.1")
        .wire("S1.2", [320, 160], "M1.1")
        .wire("M1.2", [320, 320], [80, 320], "BAT1.2")
        .ground([200, 320])
        // The servo tester: a 555 whose high time RV1 sets.
        .add("V2", "dcVoltage", [520, 300])
        .add("R1", "resistor", [620, 140], { rot: 1, params: { ohms: 6.8e3 } })
        .add("RV1", "potentiometer", [620, 260], { rot: 1, params: { ohms: 20e3, position: 0.5 } })
        .add("D1", "diode", [620, 360], { rot: 1, model: "1N4148" })
        .add("R2", "resistor", [700, 360], { rot: 1, params: { ohms: 240e3 } })
        .add("C1", "capacitor", [700, 460], { rot: 1, params: { farads: 100e-9 } })
        .add("U1", "timer555", [840, 320], { model: "NE555" })
        .add("C2", "capacitor", [940, 400], { rot: 1, params: { farads: 10e-9 } })
        .add("SV1", "servo", [1120, 340], { rot: 1, model: "sg90" })
        // The 5 V rail and what drops from it.
        .wire("V2.1", [520, 80], [620, 80], "R1.1")
        .wire([620, 80], [760, 80], [760, 280], "U1.reset")
        .wire([760, 80], [840, 80], "U1.vcc")
        .wire([840, 80], [1100, 80], "SV1.VCC")
        // Charge through R1, RV1 and D1; discharge through R2.
        .wire("R1.2", "RV1.end 1")
        .wire("RV1.wiper", [660, 300], [620, 300])
        .wire("RV1.end 2", "D1.anode")
        .wire([660, 300], [700, 300], "U1.dis")
        .wire([700, 300], "R2.1")
        .wire("D1.cathode", "R2.2")
        .wire("R2.2", "C1.1")
        .wire("R2.2", [760, 400], [760, 340], "U1.trig")
        .wire([760, 340], [760, 320], "U1.thr")
        .wire("U1.ctrl", [940, 340], "C2.1")
        // The pulses to the servo.
        .wire("U1.out", [1080, 300], "SV1.SIG")
        .wire("SV1.GND", [1120, 320], [1260, 320])
        .ground([1260, 320])
        .ground("V2.2")
        .ground("C1.2")
        .ground("U1.gnd")
        .ground("C2.2")
        .label([1000, 300], "sig", 3)
        .probes("i:M1", "sig")
        .settings({ speed: 1, window: 0.2, maxStep: 2e-4 })
        .done(),
  },
  {
    id: "motor-driver-transistor",
    title: "Transistor motor driver",
    description:
      "S1 drives a TIP120 Darlington that switches a 6 V gear motor; it runs a little slower than on 6 V because the Darlington drops about 0.8 V. Open S1 while running: D1 clamps the motor's kick to a diode drop above the supply.",
    category: "Robotics",
    keywords: "motor driver darlington tip120 low side switch flyback diode transistor",
    level: "basic",
    tags: ["motor", "darlington", "flyback"],
    caption: [
      "Close S1: the TIP120 switches the motor on its low side.",
      "Open it while running: D1 clamps the motor's kick to a diode drop above 6 V.",
    ],
    build: () =>
      supply(new Sketch("motor-driver-transistor.mcusim"), [80, 320], 6)
        .add("S1", "switch", [180, 280])
        .add("R1", "resistor", [300, 280], { params: { ohms: 1e3 } })
        .add("Q1", "darlington", [420, 280], { model: "TIP120" })
        .add("M1", "dcMotor", [440, 160], { rot: 1, model: "tt", nameSide: "left" })
        .add("D1", "diode", [520, 160], { rot: 3, model: "1N4007" })
        // The 6 V rail, and the motor and its flyback diode side by side under it.
        .wire("V1.1", [80, 80], [440, 80], "M1.1")
        .wire([440, 80], [520, 80], "D1.cathode")
        .wire("M1.2", "Q1.collector")
        .wire("D1.anode", [520, 220], [440, 220])
        // The switched base.
        .wire("V1.1", "S1.1")
        .wire("S1.2", "R1.1")
        .wire("R1.2", "Q1.base")
        .ground("Q1.emitter")
        .label([440, 220], "low", 2)
        .probes("low")
        .settings({ speed: 1, window: 1, maxStep: 2e-4 })
        .done(),
  },
  {
    id: "pwm-motor-speed",
    title: "PWM motor speed",
    description:
      "A 5 kHz, 0–10 V square wave switches an IRF540N; the 12 V motor's speed follows the duty cycle. Change the generator's duty and the speed settles to about duty × full speed.",
    category: "Robotics",
    keywords: "pwm pulse width modulation motor speed mosfet irf540n duty cycle low side flyback",
    level: "intermediate",
    tags: ["pwm", "motor", "mosfet"],
    caption: [
      "FG1's 5 kHz square wave switches Q1; the motor's speed follows the duty cycle.",
      "Change the generator's duty and watch the speed settle.",
    ],
    build: () =>
      motorAbove(
        supply(new Sketch("pwm-motor-speed.mcusim"), [80, 240], 12)
          .add("FG1", "funcGen", [200, 380], {
            params: { wave: 1, freq: 5e3, amplitude: 5, offset: 5, duty: 50 },
          })
          .add("R1", "resistor", [300, 340], { params: { ohms: 100 } })
          .add("R2", "resistor", [380, 420], { rot: 1, params: { ohms: 10e3 } })
          .add("Q1", "nmos", [440, 340], { model: "IRF540N" })
          .wire("V1.1", [80, 140], [460, 140], [540, 140])
          .wire("FG1.out", "R1.1")
          .ground("FG1.com")
          .wire("R1.2", "Q1.gate")
          .wire([380, 340], "R2.1")
          .ground("R2.2")
          .ground("Q1.source"),
        [460, 300],
        140,
        "rs385",
      )
        .label([380, 340], "gate", 3)
        .label([460, 260], "drain", 2)
        .probes("gate", "drain")
        .settings({ speed: "max", window: 1e-3 })
        .done(),
  },
  {
    id: "h-bridge-switches",
    title: "H-bridge with switches",
    description:
      "Two changeover switches put either end of the motor on 6 V or ground. Flip S2 and it runs forward, flip S1 instead and it runs backward; with both the same way it stops.",
    category: "Robotics",
    keywords: "h bridge motor direction reverse forward spdt changeover switch polarity",
    level: "basic",
    tags: ["h-bridge", "motor", "switch"],
    hint: "Flip S1 or S2 to run the motor either way",
    caption: [
      "Each switch puts one end of the motor on 6 V or on ground.",
      "Flip S2 to run forward, S1 to run backward: the current changes sign.",
    ],
    build: () =>
      supply(new Sketch("h-bridge-switches.mcusim"), [80, 260], 6, "BAT1")
        .add("S1", "spdt", [240, 260], { rot: 2 })
        .add("M1", "dcMotor", [360, 260], { model: "tt" })
        .add("S2", "spdt", [480, 260])
        .wire("BAT1.1", [80, 160], [200, 160], [600, 160], [600, 280], "S2.NC")
        .wire([200, 160], "S1.NC")
        .ground("S1.NO")
        .wire("S1.common", "M1.1")
        .wire("M1.2", "S2.common")
        .wire("S2.NO", [560, 240])
        .ground([560, 240])
        .probes("i:M1")
        .settings({ speed: 1, window: 1, maxStep: 2e-4 })
        .done(),
  },
  {
    id: "mosfet-h-bridge",
    title: "MOSFET H-bridge",
    description:
      "Each leg is an IRF9540N over an IRF540N with their gates tied, so one signal sets a side high or low and only one transistor of a leg conducts. Set B high to run forward, A high to run backward; equal inputs brake the motor.",
    category: "Robotics",
    keywords: "h bridge mosfet pmos nmos irf540n irf9540n motor direction brake full bridge",
    level: "advanced",
    tags: ["h-bridge", "mosfet", "motor"],
    caption: [
      "A and B each set one side high or low; only one transistor of a side conducts.",
      "Set B high to run forward, A high to run backward; equal inputs brake the motor.",
    ],
    build: () =>
      supply(new Sketch("mosfet-h-bridge.mcusim"), [40, 240], 12)
        .add("S1", "spdt", [220, 320], { rot: 2 })
        .add("Q1", "pmos", [400, 200], { rot: 2, model: "IRF9540N" })
        .add("Q2", "nmos", [360, 320], { model: "IRF540N" })
        .add("M1", "dcMotor", [510, 260], { model: "rs385" })
        .add("Q3", "pmos", [660, 200], { rot: 2, model: "IRF9540N" })
        .add("Q4", "nmos", [620, 320], { model: "IRF540N" })
        .add("S2", "spdt", [800, 200])
        // The rail along the top feeds the P-channel sources and each switch's high throw.
        .wire("V1.1", [40, 100], [120, 100], [380, 100], [640, 100], [880, 100], [880, 180], "S2.NO")
        .wire([120, 100], [120, 340], "S1.NO")
        .wire([380, 100], "Q1.source")
        .wire([640, 100], "Q3.source")
        .wire("S1.NC", [160, 300])
        .ground([160, 300])
        .wire("S2.NC", [880, 220])
        .ground([880, 220])
        .wire("Q1.drain", [380, 260], "Q2.drain")
        .wire("Q3.drain", [640, 260], "Q4.drain")
        .ground("Q2.source")
        .ground("Q4.source")
        .wire([380, 260], "M1.1")
        .wire("M1.2", [640, 260])
        // Each switch drives both gates of its side: the net labels A and B join the far one.
        .wire("S1.common", "Q2.gate")
        .label("Q1.gate", "A")
        .wire("S2.common", "Q3.gate")
        .label("Q4.gate", "B")
        .label([300, 320], "A", 3)
        .label([720, 200], "B", 3)
        .probes("A", "B", "i:M1")
        .settings({ speed: 1, window: 1, maxStep: 2e-4 })
        .done(),
  },
  {
    id: "relay-motor-switch",
    title: "Relay motor switch",
    description:
      "A small switch and a 2N2222A energise a 5 V relay whose contact connects the motor to its own 6 V battery, so the control side never carries the motor's current. D1 catches the coil's kick.",
    category: "Robotics",
    keywords: "relay motor switch coil npn transistor flyback diode isolation contact battery",
    level: "basic",
    tags: ["relay", "motor", "bjt"],
    caption: [
      "Close S1: Q1 energises the relay, whose contact runs the motor from its own battery.",
      "D1 catches the coil's kick when Q1 lets go.",
    ],
    build: () =>
      supply(supply(new Sketch("relay-motor-switch.mcusim"), [80, 300], 5), [540, 480], 6, "BAT1")
        .add("S1", "switch", [200, 340])
        .add("R1", "resistor", [320, 340], { params: { ohms: 1e3 } })
        .add("Q1", "npn", [440, 340], { model: "2N2222A" })
        .add("K1", "relay", [540, 340])
        .add("D1", "diode", [460, 180], { rot: 3, model: "1N4148" })
        .add("M1", "dcMotor", [680, 440], { rot: 1, model: "tt" })
        .wire("V1.1", [80, 140], "D1.cathode", [560, 140], "K1.coil 2")
        .wire("V1.1", [160, 260], "S1.1")
        .wire("S1.2", "R1.1")
        .wire("R1.2", "Q1.base")
        .ground("Q1.emitter")
        .wire("D1.anode", "Q1.collector")
        .wire("D1.anode", [520, 220], "K1.coil 1")
        .wire("BAT1.1", "K1.common")
        .wire("K1.NO", [560, 400], "M1.1")
        .ground("M1.2")
        .label([460, 260], "coil", 2)
        .label("M1.1", "motor", 0)
        .probes("coil", "motor")
        .settings({ speed: 1, window: 1, maxStep: 2e-4 })
        .done(),
  },
  {
    id: "stepper-motor-steps",
    title: "Stepper motor half steps",
    description:
      "The pattern generator plays the eight half-step words (A, AB, B, BC, C, CD, D, DA) at 500 steps/s into a ULN2003A, which sinks the 28BYJ-48's coils: 4096 half-steps make one turn of its geared shaft. Reverse the words to turn the other way.",
    category: "Robotics",
    keywords: "stepper motor 28byj-48 uln2003 half step sequence unipolar coil pattern generator",
    level: "advanced",
    tags: ["stepper", "uln2003", "sequence"],
    caption: [
      "PG1 plays the eight half-step words; the ULN2003A sinks one or two coils at a time.",
      "4096 half-steps make one turn of the geared shaft.",
    ],
    build: () =>
      supply(new Sketch("stepper-motor-steps.mcusim"), [60, 320], 5)
        .add("PG1", "patternGen", [200, 320], { params: { rate: 500 }, text: "01 03 02 06 04 0C 08 09" })
        .add("U1", "uln", [460, 300], { model: "ULN2003A" })
        .add("ST1", "stepper", [640, 220])
        // The rail runs over the chips to the motor's common and along the bottom to COM.
        .wire("V1.1", [60, 160], [120, 160], [600, 160], [600, 220], "ST1.1")
        .wire([120, 160], [120, 460], [540, 460], [540, 380], "U1.COM")
        .wire("PG1.D0", "U1.IN1")
        .wire("PG1.D1", "U1.IN2")
        .wire("PG1.D2", "U1.IN3")
        .wire("PG1.D3", "U1.IN4")
        .ground("U1.GND")
        .wire("U1.OUT1", "ST1.2")
        .wire("U1.OUT2", "ST1.3")
        .wire("U1.OUT3", "ST1.4")
        .wire("U1.OUT4", "ST1.5")
        .logic("PG1.D0", "PG1.D1", "PG1.D2", "PG1.D3")
        .settings({ speed: 1, window: 0.1 })
        .done(),
  },
  {
    id: "solenoid-kicker",
    title: "Solenoid kicker",
    description:
      "Press the button: the 555 one-shot fires the solenoid through an IRF540N for 1.1 × 10 kΩ × 10 µF ≈ 110 ms however long you hold it, so every kick is the same. D1 absorbs the coil's energy when it lets go.",
    category: "Robotics",
    keywords: "solenoid kicker 555 monostable one shot pulse mosfet flyback push button",
    level: "intermediate",
    tags: ["solenoid", "555", "one-shot"],
    caption: [
      "Press SW1: the 555 one-shot fires the solenoid for about 110 ms, however long you hold it.",
      "D1 absorbs the coil's energy when Q1 lets go.",
    ],
    build: () =>
      supply(new Sketch("solenoid-kicker.mcusim"), [40, 300], 12)
        .add("U1", "timer555", [360, 300], { model: "NE555" })
        .add("R1", "resistor", [220, 200], { rot: 1, params: { ohms: 10e3 } })
        .add("C1", "capacitor", [160, 360], { rot: 1, params: { farads: 10e-6 } })
        .add("R2", "resistor", [120, 200], { rot: 1, params: { ohms: 10e3 } })
        .add("SW1", "pushButton", [260, 520], { rot: 1 })
        .add("C2", "capacitor", [460, 380], { rot: 1, params: { farads: 10e-9 } })
        .add("R3", "resistor", [540, 280], { params: { ohms: 100 } })
        .add("Q1", "nmos", [660, 280], { model: "IRF540N" })
        .add("L1", "solenoid", [680, 160], { rot: 1 })
        .add("D1", "diode", [760, 160], { rot: 3, model: "1N4007" })
        .wire("V1.1", [40, 120], [120, 120], "R2.1")
        .wire([120, 120], [220, 120], "R1.1")
        .wire([220, 120], [300, 120], "U1.reset")
        .wire([300, 120], [360, 120], "U1.vcc")
        .wire([360, 120], [680, 120], "L1.1")
        .wire([680, 120], [760, 120], "D1.cathode")
        .wire("R1.2", [220, 280], "U1.dis")
        .wire([220, 280], [220, 300], "U1.thr")
        .wire([220, 300], [160, 300], "C1.1")
        .ground("C1.2")
        .wire("U1.trig", [260, 320], "SW1.1")
        .wire("R2.2", [120, 440], [260, 440])
        .ground("SW1.2")
        .ground("U1.gnd")
        .wire("U1.ctrl", [460, 320], "C2.1")
        .ground("C2.2")
        .wire("U1.out", "R3.1")
        .wire("R3.2", "Q1.gate")
        .ground("Q1.source")
        .wire("L1.2", "Q1.drain")
        .wire("D1.anode", [760, 220], [680, 220])
        .label([180, 300], "cap", 3)
        .label([460, 280], "out", 3)
        .probes("cap", "out")
        .settings({ speed: 0.1, window: 0.3 })
        .done(),
  },
  {
    id: "line-follower-brain",
    title: "Line follower brain",
    description:
      "Each LDR looks at the floor (white is bright, the black line dark) and stands in for an IR reflectance sensor. Darken LDR1, as if the left sensor drifted onto the line: the left motor stops and the robot turns back; LDR2 does the same on the right.",
    category: "Robotics",
    keywords: "line follower robot comparator lm393 ldr reflectance sensor motor mosfet steering",
    level: "advanced",
    tags: ["robot", "comparator", "motor"],
    hint: "Darken LDR1 or LDR2 to steer",
    caption: [
      "Each comparator runs its motor while its LDR sees the bright floor, above RV1's ref.",
      "Darken one LDR, as if it were over the line: that side's motor stops.",
    ],
    build: () => {
      const sketch = supply(new Sketch("line-follower-brain.mcusim"), [40, 300], 6)
        .add("RV1", "potentiometer", [120, 480], { rot: 1, params: { ohms: 10e3, position: 0.6 } })
        .ground("RV1.end 2")
        .label("RV1.wiper", "ref", 1);
      const left = followerSide(sketch, 1, 200);
      const right = followerSide(sketch, 2, 540);
      // One rail over each side, joined down the left; RV1 hangs from the lower one.
      return sketch
        .wire("V1.1", [40, 60], [120, 60], ...left)
        .wire([120, 60], [120, 400], ...right)
        .wire([120, 400], "RV1.end 1")
        .note([720, 40], "left motor", { size: 14 })
        .note([720, 380], "right motor", { size: 14 })
        .probes("ref", "eye1", "eye2")
        .settings({ speed: 1, window: 1, maxStep: 2e-4 })
        .done();
    },
  },
  {
    id: "light-seeker-brain",
    title: "Light seeker brain",
    description:
      "Each eye (LDR) drives the motor on the other side through a TIP120 emitter follower, so the brighter side's opposite wheel turns faster and the robot steers toward the light. Drag one LDR's slider brighter than the other.",
    category: "Robotics",
    keywords: "light seeker phototropic robot braitenberg ldr darlington tip120 emitter follower motor",
    level: "intermediate",
    tags: ["robot", "ldr", "motor"],
    caption: [
      "Each LDR drives the motor on the other side through a TIP120 emitter follower.",
      "Make one LDR brighter: the opposite wheel speeds up and the robot turns toward the light.",
    ],
    build: () => {
      const sketch = supply(new Sketch("light-seeker-brain.mcusim"), [40, 260], 6);
      const left = seekerSide(sketch, "LDR1", "Q2", "M2", "D2", [200, 160], "right");
      const right = seekerSide(sketch, "LDR2", "Q1", "M1", "D1", [720, 160], "left");
      return sketch
        .wire("V1.1", [40, 80], ...left, ...right)
        .note([500, 100], "left eye, right motor", { size: 14 })
        .note([1020, 100], "right eye, left motor", { size: 14 })
        .probes("left", "right")
        .settings({ speed: 1, window: 1, maxStep: 2e-4 })
        .done();
    },
  },
  {
    id: "bumper-stop-switch",
    title: "Bumper stop latch",
    description:
      "Press START: the C106D thyristor fires and keeps the motor running after you let go. A hit on the bumper (changeover microswitch S1) grounds the motor's supply end, its current dies, the thyristor turns off and the motor stays off until START is pressed again.",
    category: "Robotics",
    keywords: "bumper microswitch collision stop latch scr thyristor c106d motor robot",
    level: "intermediate",
    tags: ["bumper", "latch", "scr"],
    caption: [
      "Press START: the thyristor fires and keeps the motor running after you let go.",
      "A hit on the bumper S1 cuts the motor's current and the thyristor turns off.",
    ],
    build: () =>
      supply(new Sketch("bumper-stop-switch.mcusim"), [40, 280], 6)
        .add("S1", "spdt", [220, 160], { rot: 2 })
        .add("M1", "dcMotor", [340, 260], { rot: 1, model: "tt" })
        .add("Q1", "scr", [340, 400], { rot: 1, model: "C106D" })
        .add("SW1", "pushButton", [140, 420])
        .add("R1", "resistor", [240, 420], { params: { ohms: 1e3 } })
        .add("R2", "resistor", [280, 500], { rot: 1, params: { ohms: 1e3 } })
        .wire("V1.1", [40, 80], [100, 80], [180, 80], "S1.NC")
        .wire([100, 80], "SW1.1")
        .ground("S1.NO")
        .wire("S1.common", [340, 160], "M1.1")
        .wire("M1.2", "Q1.anode")
        .ground("Q1.cathode")
        .wire("SW1.2", "R1.1")
        .wire("R1.2", "Q1.gate")
        .wire("R1.2", "R2.1")
        .ground("R2.2")
        .note([400, 140], "S1: bumper", { size: 14 })
        .note([100, 460], "SW1: START", { size: 14 })
        .probes("i:M1")
        .settings({ speed: 1, window: 1, maxStep: 2e-4 })
        .done(),
  },
  {
    id: "robot-battery-monitor",
    title: "Robot battery monitor",
    description:
      "A TL431 holds 2.5 V; the LM393 compares it with the pack voltage × 10k / 26k and lights the LED below 6.5 V (3.25 V per cell of a 2-cell lithium pack). Lower the battery's voltage to try it.",
    category: "Robotics",
    keywords: "battery monitor low voltage alarm tl431 reference comparator lm393 lithium cutoff led",
    level: "intermediate",
    tags: ["battery", "comparator", "reference"],
    caption: [
      "U1 compares a share of the pack voltage with the TL431's 2.5 V.",
      "Below 6.5 V the LED lights: lower the battery's voltage to try it.",
    ],
    build: () =>
      ledFrom(
        supply(new Sketch("robot-battery-monitor.mcusim"), [80, 300], 7.4, "BAT1")
          .add("R3", "resistor", [200, 140], { rot: 1, params: { ohms: 2.2e3 } })
          .add("U2", "tl431", [200, 240])
          .add("R1", "resistor", [340, 140], { rot: 1, params: { ohms: 16e3 } })
          .add("R2", "resistor", [340, 380], { rot: 1, params: { ohms: 10e3 } })
          .add("U1", "comparator", [480, 300], { model: "LM393" })
          .wire("BAT1.1", [80, 60], [200, 60], [340, 60], [480, 60], [600, 60])
          .wire([200, 60], "R3.1")
          .wire([340, 60], "R1.1")
          .wire([480, 60], "U1.4")
          .wire("R1.2", [340, 320], "R2.1")
          .ground("R2.2")
          .wire([340, 320], "U1.1")
          .label([400, 320], "sense", 1)
          .wire("R3.2", "U2.cathode")
          .wire("U2.ref", [160, 200], "U2.cathode")
          .ground("U2.anode")
          .wire("U2.cathode", [280, 200], [280, 280], "U1.2")
          .label([400, 280], "ref", 3)
          .ground("U1.5"),
        [600, 300],
        60,
        1e3,
      )
        .wire("U1.out", [600, 300])
        .probes("sense", "ref")
        .done(),
  },
  {
    id: "555-motor-speed",
    title: "555 PWM motor speed",
    description:
      "D1 and D2 split RV1 between the 555's charge and discharge paths, so turning RV1 changes the duty cycle (about (1k + upper part) / 101k) while the frequency stays near 5.7 kHz. The IRF540N passes that duty to the 12 V motor.",
    category: "Robotics",
    keywords: "555 pwm motor speed control duty cycle steering diodes potentiometer mosfet irf540n",
    level: "advanced",
    tags: ["555", "pwm", "motor"],
    caption: [
      "D1 and D2 split RV1 between the charge and discharge paths: RV1 sets the duty cycle.",
      "The frequency stays near 5.7 kHz while Q1 passes the duty to the motor.",
    ],
    build: () =>
      motorAbove(
        supply(new Sketch("555-motor-speed.mcusim"), [80, 300], 12)
          .add("U1", "timer555", [400, 300], { model: "NE555" })
          .add("R1", "resistor", [280, 160], { rot: 1, params: { ohms: 1e3 } })
          .add("RV1", "potentiometer", [220, 240], { params: { ohms: 100e3, position: 0.5 } })
          .add("D1", "diode", [180, 320], { rot: 1, model: "1N4148" })
          .add("D2", "diode", [260, 320], { rot: 3, model: "1N4148" })
          .add("C1", "capacitor", [220, 420], { rot: 1, params: { farads: 2.2e-9 } })
          .add("C2", "capacitor", [500, 380], { rot: 1, params: { farads: 10e-9 } })
          .add("R2", "resistor", [560, 280], { params: { ohms: 100 } })
          .add("Q1", "nmos", [660, 280], { model: "IRF540N" })
          .wire("V1.1", [80, 80], [280, 80], "R1.1")
          .wire([280, 80], [340, 80], "U1.reset")
          .wire([340, 80], [400, 80], "U1.vcc")
          .wire([400, 80], [680, 80], [760, 80])
          .wire("RV1.wiper", "R1.2")
          .wire("R1.2", [280, 280], "U1.dis")
          .wire("RV1.end 1", "D1.anode")
          .wire("RV1.end 2", "D2.cathode")
          .wire("D1.cathode", "D2.anode")
          .wire("D2.anode", [340, 360], "U1.trig")
          .wire("U1.trig", "U1.thr")
          .wire([220, 360], "C1.1")
          .ground("C1.2")
          .ground("U1.gnd")
          .wire("U1.ctrl", [500, 320], "C2.1")
          .ground("C2.2")
          .wire("U1.out", "R2.1")
          .wire("R2.2", "Q1.gate")
          .ground("Q1.source"),
        [680, 240],
        80,
        "rs385",
        "M1",
        "D3",
      )
        .label([300, 360], "cap", 1)
        .label([500, 280], "pwm", 3)
        .probes("cap", "pwm")
        .settings({ speed: "max", window: 1e-3 })
        .done(),
  },
];
