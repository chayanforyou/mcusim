/**
 * Motors, drivers and the simple analog brains of small robots.
 * Add an example here and its simulation check in `tests/robotics.sim.test.ts`.
 */
import type { Pt } from "@/editor/geometry";
import type { Example } from "./types";
import { Sketch } from "./build";

/** A supply at `at` (a bench source, or a battery) with + labelled `net` and − grounded. */
function supply(s: Sketch, at: Pt, volts: number, net = "vcc", id = "V1") {
  const kind = id.startsWith("BAT") ? "battery" : "dcVoltage";
  return s.add(id, kind, at, { params: { volts } }).label(`${id}.1`, net).ground(`${id}.2`);
}

/**
 * A DC motor hanging from `net` above a low-side switch's drain or collector
 * at `[x, y]`, with its flyback diode alongside (cathode to the supply), clear of the motor's name.
 */
function motorAbove(s: Sketch, [x, y]: Pt, model: string, m = "M1", d = "D1", diode = "1N5819", net = "vcc") {
  return s
    .add(m, "dcMotor", [x, y - 80], { rot: 1, model })
    .add(d, "diode", [x + 200, y - 80], { rot: 3, model: diode })
    .label(`${m}.1`, net)
    .wire(`${m}.2`, [x, y])
    .wire(`${d}.cathode`, `${m}.1`)
    .wire(`${d}.anode`, [x + 200, y - 20], [x, y - 20]);
}

/** An LED and its resistor from `net` down to point `[x, y]` (a comparator's output). */
function ledFrom(s: Sketch, [x, y]: Pt, ohms: number, net: string) {
  return s
    .add("R5", "resistor", [x, y - 180], { rot: 1, params: { ohms } })
    .add("D1", "led", [x, y - 80], { rot: 1, model: "Red" })
    .label("R5.1", net)
    .wire("R5.2", "D1.anode")
    .wire("D1.cathode", [x, y]);
}

/**
 * One side of the line follower at height `y`: LDR `k` looking at the floor over
 * 10 kΩ, compared with `ref`; while it sees white the comparator lets its
 * pull-up turn the MOSFET and the motor on.
 */
function followerSide(s: Sketch, k: number, y: number) {
  const [ldr, r, u, rp, q] = [`LDR${k}`, `R${k}`, `U${k}`, `R${k + 2}`, `Q${k}`];
  s.add(ldr, "ldr", [200, y], { rot: 1, params: { lux: 200 } })
    .add(r, "resistor", [200, y + 120], { rot: 1, params: { ohms: 10e3 } })
    .add(u, "comparator", [340, y + 60], { model: "LM393" })
    .add(rp, "resistor", [420, y - 20], { rot: 1, params: { ohms: 10e3 } })
    .add(q, "nmos", [500, y + 60], { model: "BS170" })
    .label(`${ldr}.1`, "vcc")
    .wire(`${ldr}.2`, `${r}.1`)
    .ground(`${r}.2`)
    .wire([200, y + 60], `${u}.1`)
    .label(`${u}.2`, "ref")
    .label(`${u}.4`, "vcc")
    .ground(`${u}.5`)
    .label(`${rp}.1`, "vcc")
    .wire(`${u}.out`, `${q}.gate`)
    .wire(`${rp}.2`, [420, y + 60])
    .ground(`${q}.source`);
  return motorAbove(s, [520, y + 20], "tt", `M${k}`, `D${k}`);
}

/**
 * One eye of the light seeker at height `y`: LDR `eye` over 4.7 kΩ sets the
 * base of a TIP120 emitter follower that drives motor `m` (on the other side).
 */
function seekerSide(s: Sketch, eye: string, q: string, m: string, d: string, y: number) {
  const r = `R${eye.slice(-1)}`;
  return s
    .add(eye, "ldr", [200, y], { rot: 1, params: { lux: 100 } })
    .add(r, "resistor", [200, y + 120], { rot: 1, params: { ohms: 4.7e3 } })
    .add(q, "darlington", [340, y + 60], { model: "TIP120" })
    .add(m, "dcMotor", [360, y + 160], { rot: 1, model: "tt" })
    .add(d, "diode", [560, y + 160], { rot: 3, model: "1N4007" })
    .label(`${eye}.1`, "vcc")
    .wire(`${eye}.2`, `${r}.1`)
    .ground(`${r}.2`)
    .wire([200, y + 60], `${q}.base`)
    .label(`${q}.collector`, "vcc")
    .wire(`${q}.emitter`, `${m}.1`)
    .ground(`${m}.2`)
    .wire(`${d}.cathode`, `${m}.1`)
    .ground(`${d}.anode`);
}

export const ROBOTICS: Example[] = [
  {
    id: "motor-and-servo",
    title: "DC motor and servo",
    description:
      "Close S1 and the 3 V toy motor spins up to about 11 500 rpm. The servo gets 2 ms pulses every 20 ms and turns to about 140° (0.54 ms is 0°, 2.4 ms is 180°); change the pulse width to move it.",
    category: "Robotics",
    keywords: "dc motor servo sg90 pwm pulse width angle battery switch rpm",
    level: "basic",
    tags: ["motor", "servo", "pulse"],
    build: () =>
      new Sketch("motor-and-servo.mcusim")
        .add("BAT1", "battery", [80, 240], { params: { volts: 3 } })
        .add("S1", "switch", [200, 160])
        .add("M1", "dcMotor", [320, 240], { rot: 1, model: "130" })
        .wire("BAT1.1", [80, 160], "S1.1")
        .wire("S1.2", [320, 160], "M1.1")
        .wire("M1.2", [320, 320], [80, 320], "BAT1.2")
        .ground([200, 320])
        .add("V2", "dcVoltage", [520, 240])
        .add("V3", "pulseVoltage", [640, 300], { params: { v2: 5, period: 20e-3, width: 2e-3 } })
        .add("SV1", "servo", [840, 240], { rot: 1, model: "sg90" })
        .ground("V2.2")
        .ground("V3.2")
        .wire("SV1.GND", [840, 220], [980, 220])
        .ground([980, 220])
        .wire("SV1.VCC", [820, 200], "V2.1")
        .wire("SV1.SIG", [800, 220], [640, 220], "V3.1")
        .settings({ speed: 0.1 })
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
    build: () =>
      motorAbove(
        supply(new Sketch("motor-driver-transistor.mcusim"), [80, 300], 6)
          .add("S1", "switch", [220, 300])
          .add("R1", "resistor", [340, 300], { params: { ohms: 1e3 } })
          .add("Q1", "darlington", [460, 300], { model: "TIP120" })
          .label("S1.1", "vcc")
          .wire("S1.2", "R1.1")
          .wire("R1.2", "Q1.base")
          .ground("Q1.emitter"),
        [480, 260],
        "tt",
        "M1",
        "D1",
        "1N4007",
      )
        .settings({ speed: 0.1 })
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
    build: () =>
      motorAbove(
        supply(new Sketch("pwm-motor-speed.mcusim"), [80, 240], 12)
          .add("FG1", "funcGen", [200, 380], {
            params: { wave: 1, freq: 5e3, amplitude: 5, offset: 5, duty: 50 },
          })
          .add("R1", "resistor", [300, 340], { params: { ohms: 100 } })
          .add("R2", "resistor", [380, 420], { rot: 1, params: { ohms: 10e3 } })
          .add("Q1", "nmos", [440, 340], { model: "IRF540N" })
          .wire("FG1.out", "R1.1")
          .ground("FG1.com")
          .wire("R1.2", "Q1.gate")
          .wire([380, 340], "R2.1")
          .ground("R2.2")
          .ground("Q1.source"),
        [460, 300],
        "rs385",
      )
        .label([380, 340], "gate", 3)
        .settings({ speed: "max" })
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
    build: () =>
      supply(new Sketch("h-bridge-switches.mcusim"), [80, 260], 6, "vcc", "BAT1")
        .add("S1", "spdt", [240, 260], { rot: 2 })
        .add("M1", "dcMotor", [360, 260], { model: "tt" })
        .add("S2", "spdt", [480, 260])
        .label("S1.NC", "vcc")
        .ground("S1.NO")
        .wire("S1.common", "M1.1")
        .wire("M1.2", "S2.common")
        .label("S2.NC", "vcc")
        .wire("S2.NO", [560, 240])
        .ground([560, 240])
        .settings({ speed: 0.1 })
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
    build: () =>
      supply(new Sketch("mosfet-h-bridge.mcusim"), [80, 300], 12)
        .add("Q1", "pmos", [300, 200], { rot: 2, model: "IRF9540N" })
        .add("Q2", "nmos", [260, 320], { model: "IRF540N" })
        .add("M1", "dcMotor", [410, 260], { model: "rs385" })
        .add("Q3", "pmos", [560, 200], { rot: 2, model: "IRF9540N" })
        .add("Q4", "nmos", [520, 320], { model: "IRF540N" })
        .label("Q1.source", "vcc")
        .label("Q3.source", "vcc")
        .wire("Q1.drain", "Q2.drain")
        .wire("Q3.drain", "Q4.drain")
        .ground("Q2.source")
        .ground("Q4.source")
        .wire([280, 260], "M1.1")
        .wire("M1.2", [540, 260])
        .label("Q1.gate", "A")
        .label("Q2.gate", "A")
        .label("Q3.gate", "B")
        .label("Q4.gate", "B")
        .add("S1", "spdt", [200, 480])
        .add("S2", "spdt", [440, 480])
        .label("S1.common", "A")
        .label("S1.NO", "vcc")
        .ground("S1.NC")
        .label("S2.common", "B")
        .label("S2.NO", "vcc")
        .ground("S2.NC")
        .settings({ speed: 0.1 })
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
    build: () =>
      supply(supply(new Sketch("relay-motor-switch.mcusim"), [80, 300], 5), [80, 500], 6, "vmot", "BAT1")
        .add("S1", "switch", [200, 380])
        .add("R1", "resistor", [320, 380], { params: { ohms: 1e3 } })
        .add("Q1", "npn", [440, 380], { model: "2N2222A" })
        .add("K1", "relay", [500, 240])
        .add("D1", "diode", [380, 240], { rot: 3, model: "1N4148" })
        .add("M1", "dcMotor", [680, 240], { rot: 1, model: "tt" })
        .label("S1.1", "vcc")
        .wire("S1.2", "R1.1")
        .wire("R1.2", "Q1.base")
        .ground("Q1.emitter")
        .wire("K1.coil 2", "Q1.collector")
        .wire("D1.cathode", "K1.coil 1")
        .wire("D1.anode", "K1.coil 2")
        .label("D1.cathode", "vcc", 3)
        .label("K1.common", "vmot", 1)
        .wire("K1.NO", [580, 160], [680, 160], "M1.1")
        .ground("M1.2")
        .settings({ speed: 0.1 })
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
    build: () =>
      supply(new Sketch("stepper-motor-steps.mcusim"), [80, 520], 5)
        .add("PG1", "patternGen", [200, 320], { params: { rate: 500 }, text: "01 03 02 06 04 0C 08 09" })
        .add("U1", "uln", [460, 300], { model: "ULN2003A" })
        .add("ST1", "stepper", [640, 220])
        .wire("PG1.D0", "U1.IN1")
        .wire("PG1.D1", "U1.IN2")
        .wire("PG1.D2", "U1.IN3")
        .wire("PG1.D3", "U1.IN4")
        .ground("U1.GND")
        .label("U1.COM", "vcc")
        .wire("U1.OUT1", "ST1.2")
        .wire("U1.OUT2", "ST1.3")
        .wire("U1.OUT3", "ST1.4")
        .wire("U1.OUT4", "ST1.5")
        .label("ST1.1", "vcc")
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
    build: () =>
      supply(new Sketch("solenoid-kicker.mcusim"), [80, 300], 12)
        .add("U1", "timer555", [360, 300], { model: "NE555" })
        .add("R1", "resistor", [280, 200], { rot: 1, params: { ohms: 10e3 } })
        .add("C1", "capacitor", [200, 360], { rot: 1, params: { farads: 10e-6 } })
        .add("R2", "resistor", [340, 460], { params: { ohms: 10e3 } })
        .add("SW1", "pushButton", [260, 520], { rot: 1 })
        .add("C2", "capacitor", [460, 380], { rot: 1, params: { farads: 10e-9 } })
        .add("R3", "resistor", [500, 280], { params: { ohms: 100 } })
        .add("Q1", "nmos", [620, 280], { model: "IRF540N" })
        .add("L1", "solenoid", [640, 160], { rot: 1 })
        .add("D1", "diode", [740, 160], { rot: 3, model: "1N4007" })
        .label("R1.1", "vcc")
        .wire("R1.2", [280, 280], "U1.dis")
        .wire([280, 280], [280, 300], "U1.thr")
        .wire([280, 300], [200, 300], "C1.1")
        .ground("C1.2")
        .wire("U1.trig", [260, 320], "SW1.1")
        .wire([260, 460], "R2.1")
        .label("R2.2", "vcc")
        .ground("SW1.2")
        .label("U1.reset", "vcc")
        .label("U1.vcc", "vcc")
        .ground("U1.gnd")
        .wire("U1.ctrl", [460, 320], "C2.1")
        .ground("C2.2")
        .wire("U1.out", "R3.1")
        .wire("R3.2", "Q1.gate")
        .ground("Q1.source")
        .label("L1.1", "vcc")
        .wire("L1.2", "Q1.drain")
        .wire("D1.cathode", "L1.1")
        .wire("D1.anode", [740, 220], [640, 220])
        .settings({ speed: 0.1 })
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
    build: () => {
      const s = supply(new Sketch("line-follower-brain.mcusim"), [80, 200], 6)
        .add("RV1", "potentiometer", [100, 420], { params: { ohms: 10e3, position: 0.6 } })
        .ground("RV1.1")
        .label("RV1.2", "ref")
        .label("RV1.3", "vcc");
      followerSide(s, 1, 200);
      return followerSide(s, 2, 560)
        .note([640, 220], "left motor", { size: 14 })
        .note([640, 580], "right motor", { size: 14 })
        .settings({ speed: 0.1 })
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
    build: () => {
      const s = supply(new Sketch("light-seeker-brain.mcusim"), [80, 200], 6);
      seekerSide(s, "LDR1", "Q2", "M2", "D2", 160);
      return seekerSide(s, "LDR2", "Q1", "M1", "D1", 460)
        .note([500, 200], "left eye, right motor", { size: 14 })
        .note([500, 500], "right eye, left motor", { size: 14 })
        .settings({ speed: 0.1 })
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
    build: () =>
      supply(new Sketch("bumper-stop-switch.mcusim"), [80, 280], 6)
        .add("S1", "spdt", [220, 160], { rot: 2 })
        .add("M1", "dcMotor", [340, 260], { rot: 1, model: "tt" })
        .add("Q1", "scr", [340, 400], { rot: 1, model: "C106D" })
        .add("SW1", "pushButton", [140, 420])
        .add("R1", "resistor", [240, 420], { params: { ohms: 1e3 } })
        .add("R2", "resistor", [280, 500], { rot: 1, params: { ohms: 1e3 } })
        .label("S1.NC", "vcc")
        .ground("S1.NO")
        .wire("S1.common", [340, 160], "M1.1")
        .wire("M1.2", "Q1.anode")
        .ground("Q1.cathode")
        .label("SW1.1", "vcc")
        .wire("SW1.2", "R1.1")
        .wire("R1.2", "Q1.gate")
        .wire("R1.2", "R2.1")
        .ground("R2.2")
        .note([180, 100], "S1: bumper", { size: 14 })
        .note([60, 460], "SW1: START", { size: 14 })
        .settings({ speed: 0.1 })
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
    build: () =>
      ledFrom(
        supply(new Sketch("robot-battery-monitor.mcusim"), [80, 300], 7.4, "vbat", "BAT1")
          .add("R1", "resistor", [200, 220], { rot: 1, params: { ohms: 16e3 } })
          .add("R2", "resistor", [200, 340], { rot: 1, params: { ohms: 10e3 } })
          .add("R3", "resistor", [320, 140], { rot: 1, params: { ohms: 2.2e3 } })
          .add("U2", "tl431", [320, 240])
          .add("U1", "comparator", [480, 300], { model: "LM393" })
          .label("R1.1", "vbat")
          .wire("R1.2", "R2.1")
          .ground("R2.2")
          .label([200, 280], "sense")
          .label("R3.1", "vbat")
          .wire("R3.2", "U2.cathode")
          .wire("U2.ref", [280, 200], "U2.cathode")
          .ground("U2.anode")
          .label([280, 200], "ref", 2)
          .label("U1.2", "ref")
          .label("U1.1", "sense")
          .label("U1.4", "vbat")
          .ground("U1.5"),
        [600, 300],
        1e3,
        "vbat",
      )
        .wire("U1.out", [600, 300])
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
    build: () =>
      motorAbove(
        supply(new Sketch("555-motor-speed.mcusim"), [80, 300], 12)
          .add("U1", "timer555", [400, 300], { model: "NE555" })
          .add("R1", "resistor", [300, 160], { rot: 1, params: { ohms: 1e3 } })
          .add("RV1", "potentiometer", [220, 240], { params: { ohms: 100e3, position: 0.5 } })
          .add("D1", "diode", [180, 320], { rot: 1, model: "1N4148" })
          .add("D2", "diode", [260, 320], { rot: 3, model: "1N4148" })
          .add("C1", "capacitor", [220, 420], { rot: 1, params: { farads: 2.2e-9 } })
          .add("C2", "capacitor", [500, 380], { rot: 1, params: { farads: 10e-9 } })
          .add("R2", "resistor", [540, 280], { params: { ohms: 100 } })
          .add("Q1", "nmos", [660, 280], { model: "IRF540N" })
          .label("R1.1", "vcc")
          .wire("RV1.wiper", "R1.2")
          .wire("R1.2", [300, 280], "U1.dis")
          .wire("RV1.end 1", "D1.anode")
          .wire("RV1.end 2", "D2.cathode")
          .wire("D1.cathode", "D2.anode")
          .wire("D2.anode", [340, 360], "U1.trig")
          .wire("U1.trig", "U1.thr")
          .wire([220, 360], "C1.1")
          .ground("C1.2")
          .label("U1.reset", "vcc")
          .label("U1.vcc", "vcc")
          .ground("U1.gnd")
          .wire("U1.ctrl", [500, 320], "C2.1")
          .ground("C2.2")
          .wire("U1.out", "R2.1")
          .wire("R2.2", "Q1.gate")
          .ground("Q1.source"),
        [680, 240],
        "rs385",
        "M1",
        "D3",
      )
        .settings({ speed: "max" })
        .done(),
  },
];
