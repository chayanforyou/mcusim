/**
 * Motors.
 *
 * - DC motor (`dcMotor`): armature resistance Ra and inductance La in series
 *   with a back-EMF Ke·ω; the shaft is an analog of its own: ω (rad/s) is
 *   the voltage of an internal node with inertia J as a capacitor, viscous
 *   friction b as a resistor, dry friction Tc as a current against the motion
 *   and the torque Kt·I fed in as a current (Kt = Ke). From
 *   the rated voltage V, no-load speed ω0, stall current Is and mechanical
 *   time constant τm: Ra = V/Is, no-load current I0 (the preset's, else 5 % of Is),
 *   Ke = (V − Ra·I0)/ω0, J = τm·Ke²/Ra, La = Ra · 1 ms. The no-load torque
 *   Ke·I0 is friction: 95 % dry (Tc) and 5 % viscous (b·ω0), so a motor that
 *   is switched off runs down almost steadily and stops, and one fed less
 *   than Tc / Ke stands still. Tc eases in over `REST` around zero speed.
 *   Rp across La stands for the armature's iron (eddy-current) and brush
 *   losses, which make a real winding lossy at high frequency: without it,
 *   once a flyback diode stops conducting, La rang with the switch's and
 *   diode's capacitance for milliseconds (Q ≈ 450). Rp = ½·√(La / 1 nF)
 *   damps that ring critically for 1 nF across the motor; it carries no
 *   current at DC, so steady speed and current are unchanged.
 *   Derived from the datasheet figures: Ra, Ke, Tc + b·ω0, J. Assumed: the
 *   95 % share; typical I0, La's 1 ms time constant, the 1 nF behind Rp.
 * - Servo (`servo`, engine chip `servo`): SG90 / MG996R; leads GND, VCC, SIG.
 * - Stepper (`stepper`, engine chip `stepper`): 28BYJ-48, 5 V, 50 Ω coils
 *   from the red common wire to A–D (energised when a driver pulls the
 *   wire low, as the ULN2003 board does).
 *
 * - Solenoid (`solenoid`): its coil, resistance and inductance in series;
 *   the plunger is drawn pulled in while the coil current is at least the
 *   pull-in current. The plunger's travel does not change the inductance and
 *   makes no back-EMF.
 *
 * Assumed: the presets' figures are typical datasheet values; the servo
 * draws a fixed 10 mA; no load torque on any shaft.
 */
import { useEffect, useRef } from "react";
import type { Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import type { ElementSpec } from "@/engine/protocol";
import type { PartDef } from "./registry";
import { supplyPins } from "./supplyPins";
import { useFlipped } from "./upright";

const MM = 20 / 2.54;

/** Angle outputs: 0.01 V per degree into 1 MΩ, so 1 A of probe current = 1e8 degrees. */
const DEG_PER_AMP = 1e8;

/**
 * Presets. RS-385: Mabuchi RS-385PH-2465 at 12 V, no-load 9800 rpm and
 * 0.20 A, stall 5.0 A (Mabuchi catalogue sheet; read). The 130 and TT
 * figures, every τm and the 5 % no-load current of the others are assumed
 * typical (no manufacturer sheet found).
 */
export const DC_MOTORS: {
  name: string;
  title: string;
  volts: number;
  rpm: number;
  stall: number;
  tau: number;
  /** No-load current (A); default 5 % of the stall current. */
  i0?: number;
}[] = [
  { name: "130", title: "130 toy motor (3 V)", volts: 3, rpm: 11500, stall: 2.2, tau: 0.03 },
  { name: "tt", title: "TT gear motor 1:48 (6 V)", volts: 6, rpm: 200, stall: 1.5, tau: 0.08 },
  { name: "rs385", title: "RS-385 (12 V)", volts: 12, rpm: 9800, stall: 5, tau: 0.05, i0: 0.2 },
];
const CUSTOM = "custom";
/** Capacitance across a motor's terminals (switch plus diode) its loss resistance damps critically. Assumed typical. */
const TERMINAL_FARADS = 1e-9;

/** Share of the no-load friction torque that is dry (brushes, bearings), the same at any speed. */
const DRY = 0.95;
/** Speed (rad/s) around zero over which dry friction eases in; half a turn per minute. */
const REST = 0.05;

/** Electrical and mechanical constants of DC motor `p`. */
export function motorConstants(p: Part) {
  const custom = p.model === CUSTOM;
  const { volts, rpm, stall, tau } = custom ? p.params : presetOf(p);
  const given = custom ? undefined : presetOf(p).i0;
  const ra = volts / stall;
  const w0 = (rpm * 2 * Math.PI) / 60;
  const i0 = given ?? 0.05 * stall;
  const ke = (volts - ra * i0) / w0;
  const la = ra * 1e-3;
  return {
    ra,
    la,
    rp: 0.5 * Math.sqrt(la / TERMINAL_FARADS),
    ke,
    dry: DRY * ke * i0,
    b: ((1 - DRY) * ke * i0) / w0,
    j: (tau * ke * ke) / ra,
  };
}

const presetOf = (p?: Part) => DC_MOTORS.find((m) => m.name === p?.model) ?? DC_MOTORS[0];

export const dcMotor: PartDef = {
  kind: "dcMotor",
  label: "DC motor",
  prefix: "M",
  pins: [
    [-40, 0],
    [40, 0],
  ],
  pinNames: ["+", "−"],
  types: [
    ...DC_MOTORS.map(({ name, title }) => ({ name, title })),
    { name: CUSTOM, title: "Custom (parameters below)" },
  ],
  params: [
    { key: "volts", name: "Rated voltage (custom)", unit: "V", default: 12, positive: true },
    { key: "rpm", name: "No-load speed (custom)", unit: "rpm", default: 3000, positive: true },
    { key: "stall", name: "Stall current (custom)", unit: "A", default: 2, positive: true },
    { key: "tau", name: "Mechanical time constant (custom)", unit: "s", default: 0.05, positive: true },
  ],
  summary: (p) => (p.model === CUSTOM ? `${p.params.volts} V · ${p.params.rpm} rpm` : presetOf(p).title),
  toElements: (p, [a, b]) => {
    const { ra, la, rp, ke, dry, b: friction, j } = motorConstants(p);
    const n = (s: string) => `${p.id}:${s}`;
    return [
      { kind: "resistor", id: n("Ra"), a, b: n("a1"), ohms: ra },
      { kind: "inductor", id: n("L"), a: n("a1"), b: n("a2"), henries: la },
      { kind: "resistor", id: n("Rp"), a: n("a1"), b: n("a2"), ohms: rp },
      { kind: "behavioralVoltage", id: n("E"), pos: n("a2"), neg: b, expr: `${ke} * V(${n("w")})` },
      { kind: "capacitor", id: n("J"), a: n("w"), b: "0", farads: j },
      { kind: "resistor", id: n("Rf"), a: n("w"), b: "0", ohms: 1 / friction },
      {
        kind: "behavioralCurrent",
        id: n("Tc"),
        pos: n("w"),
        neg: "0",
        expr: `${dry} * tanh(V(${n("w")}) / ${REST})`,
      },
      // The torque starts just after t = 0, so a run starts with the shaft at rest.
      {
        kind: "behavioralCurrent",
        id: n("T"),
        pos: "0",
        neg: n("w"),
        expr: `${ke} * I(${n("L")}) * limit(time * 1e9, 0, 1)`,
      },
    ];
  },
  currentElement: "Ra",
  // Past the pins: the shaft speed (rad/s), from the friction resistor's current.
  pinCurrents: (p, dev) => {
    const i = dev[`${p.id}:Ra`]?.[0] ?? 0;
    const w = (dev[`${p.id}:Rf`]?.[0] ?? 0) / motorConstants(p).b;
    return [i, -i, w];
  },
};

// SG90 cable: brown GND, red V+, orange signal (TowerPro, as quoted by
// search excerpts; the original sheet was not reached). V+ in the middle of
// the 3-pin plug is the usual Futaba/JR/Hitec convention (assumed: forum
// and vendor pages only, no maker document read).
const SERVO_PINS = ["GND", "VCC", "SIG"];

export const SERVOS = [
  { name: "sg90", title: "SG90 (9 g)", rate: 600, body: [23, 12.2] },
  { name: "mg996r", title: "MG996R (metal gear)", rate: 400, body: [40.7, 19.7] },
];
const servoType = (p?: Part) => SERVOS.find((s) => s.name === p?.model) ?? SERVOS[0];

export const servo: PartDef = {
  kind: "servo",
  label: "Servo motor",
  prefix: "SV",
  openPins: true,
  pins: [
    [0, 0],
    [0, 20],
    [0, 40],
  ],
  pinNames: SERVO_PINS,
  types: SERVOS.map(({ name, title }) => ({ name, title })),
  params: [
    { key: "pmin", name: "Pulse for 0°", unit: "s", default: 544e-6, positive: true },
    { key: "pmax", name: "Pulse for 180°", unit: "s", default: 2400e-6, positive: true },
    { key: "start", name: "Start angle", unit: "°", default: 90, nonNegative: true },
  ],
  summary: (p) => servoType(p).title,
  toElements: (p, [gnd, vcc, sig], { open }) => {
    const n = (s: string) => `${p.id}:${s}`;
    const out: ElementSpec[] = [
      {
        kind: "logic",
        id: p.id,
        chip: "servo",
        pins: [open.includes(2) ? "" : sig, n("angle")],
        model: {
          PMIN: p.params.pmin,
          PMAX: p.params.pmax,
          RATE: servoType(p).rate,
          START: Math.min(180, p.params.start),
        },
        // Without both supply wires it does not move.
        power: open.includes(0) || open.includes(1) ? supplyPins("", "") : supplyPins(vcc, gnd),
      },
      { kind: "resistor", id: n("Rangle"), a: n("angle"), b: "0", ohms: 1e6 },
    ];
    if (!open.includes(0) && !open.includes(1))
      out.push({ kind: "resistor", id: n("Rsupply"), a: vcc, b: gnd, ohms: 500 });
    return out;
  },
  pinCurrents: (p, dev) => {
    const i = dev[`${p.id}:Rsupply`]?.[0] ?? 0;
    return [-i, i, 0, (dev[`${p.id}:Rangle`]?.[0] ?? 0) * DEG_PER_AMP];
  },
};

// Kiatronics 28BYJ-48: connector pin 1 blue, 2 pink, 3 yellow, 4 orange,
// 5 red (JST XHP-5); listed from pin 5. Coil letters A–D vary between makers.
const STEPPER_PINS = ["COM (red)", "A (orange)", "B (yellow)", "C (pink)", "D (blue)"];

export const stepper: PartDef = {
  kind: "stepper",
  label: "Stepper motor 28BYJ-48",
  prefix: "ST",
  openPins: true,
  pins: STEPPER_PINS.map((_, k): Pt => [0, 20 * k]),
  pinNames: STEPPER_PINS,
  params: [],
  summary: () => "28BYJ-48 5 V",
  toElements: (p, nets, { open }) => {
    const n = (s: string) => `${p.id}:${s}`;
    const wire = (k: number) => (open.includes(k) ? "" : nets[k]);
    const out: ElementSpec[] = [
      {
        kind: "logic",
        id: p.id,
        chip: "stepper",
        pins: [wire(1), wire(2), wire(3), wire(4), n("angle")],
        model: {},
      },
      { kind: "resistor", id: n("Rangle"), a: n("angle"), b: "0", ohms: 1e6 },
    ];
    for (let k = 1; k <= 4; k++)
      if (wire(0) && wire(k))
        out.push({ kind: "resistor", id: n(`coil${k}`), a: wire(0), b: wire(k), ohms: 50 });
    return out;
  },
  pinCurrents: (p, dev) => {
    const coil = [1, 2, 3, 4].map((k) => dev[`${p.id}:coil${k}`]?.[0] ?? 0);
    return [
      coil.reduce((a, b) => a + b, 0),
      ...coil.map((i) => -i),
      (dev[`${p.id}:Rangle`]?.[0] ?? 0) * DEG_PER_AMP,
    ];
  },
};

/** Drawn turns per second of a motor at `FULL_RPM`: slow enough for a screen to show as turning. */
const TOP_TURNS = 4;
const FULL_RPM = 12_000;

/**
 * Drawn turns per second (signed) at `rpm`: grows with the square root, so that a 200 rpm gear
 * motor and a 10 000 rpm one both turn visibly, each faster as it speeds up. Below 1 rpm: 0.
 */
export function drawnTurns(rpm: number): number {
  if (Math.abs(rpm) < 1) return 0;
  return Math.sign(rpm) * TOP_TURNS * Math.sqrt(Math.min(1, Math.abs(rpm) / FULL_RPM));
}

/** The rotor's bands: arcs on opposite sides of the hub, with round ends. */
const BANDS = "M12.2 -14.6A19 19 0 0 1 16.5 9.5M-12.2 14.6A19 19 0 0 1 -16.5 -9.5";

/**
 * Turns the group behind the returned ref at `turns` per second, outside React so that the canvas
 * does not re-render every frame; a new speed goes on from the present angle.
 */
function useSpin(turns: number) {
  const rotor = useRef<SVGGElement>(null);
  const angle = useRef(0);
  useEffect(() => {
    if (!turns) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const dt = Math.min(0.1, Math.max(0, now - last) / 1000);
      last = now;
      angle.current = (angle.current + 360 * turns * dt) % 360;
      rotor.current?.setAttribute("transform", `rotate(${angle.current.toFixed(1)})`);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [turns]);
  return rotor;
}

/**
 * DC motor: its case, a rotor with two bands around the hub with M, and the speed below. The rotor
 * turns with `speed` (rad/s, + is clockwise) and stands still while the run is `paused`.
 */
export function DcMotorArt({ speed, paused, part }: { speed?: number; paused?: boolean; part?: Part }) {
  const rot = part?.rot ?? 0;
  // The speed stands below, or beside an upright motor: on the left, under the name if that is there.
  const [x, y, anchor] =
    rot % 2 === 0
      ? ([0, 44, "middle"] as const)
      : ([-36, part?.nameSide === "left" ? 22 : 4, "end"] as const);
  const rpm = ((speed ?? 0) * 60) / (2 * Math.PI);
  const turns = drawnTurns(rpm);
  const rotor = useSpin(paused ? 0 : part?.flip ? -turns : turns);
  const colour = turns ? "var(--accent)" : "currentColor";
  return (
    <g>
      <line x1={-40} y1={0} x2={-28} y2={0} />
      <line x1={28} y1={0} x2={40} y2={0} />
      <circle r={28} fill="var(--surface)" />
      <g ref={rotor} fill="none" stroke={colour} opacity={turns ? 1 : 0.5} data-testid="motor-rotor">
        <path d={BANDS} strokeWidth={7} />
      </g>
      {/* Texts stay upright. */}
      <g transform={`${part?.flip ? "scale(1 -1) " : ""}rotate(${-90 * rot})`}>
        <text y={5} fontSize={14} textAnchor="middle" stroke="none" className="fill-current select-none">
          M
        </text>
        {speed !== undefined && (
          <text
            x={x}
            y={y}
            fontSize={10}
            textAnchor={anchor}
            stroke="none"
            className="fill-current select-none"
            data-testid="motor-rpm"
          >
            {Math.round(rpm)} rpm
          </text>
        )}
      </g>
    </g>
  );
}

/** Servos are drawn at 60 % of true scale, so that they do not dwarf the circuit around them. */
const SERVO_MM = 0.6 * MM;

/** Drawn extent of servo `p` (body, tabs and the horn's sweep). */
export function servoBounds(p?: Part): [number, number, number, number] {
  const [w, h] = servoType(p).body.map((v) => v * SERVO_MM);
  const reach = 16 * SERVO_MM;
  return [-10, 20 - h / 2 - reach + h / 2, 30 + w + 4.7 * SERVO_MM + reach / 2, 20 + reach];
}

/** Servo top view, its parts to scale with each other: body, mounting tabs and the horn at `angle` (0° right, 180° left). */
export function ServoArt({ part, angle }: { part?: Part; angle?: number }) {
  const [w, h] = servoType(part).body.map((v) => v * SERVO_MM);
  const x0 = 30;
  const y0 = 20 - h / 2;
  const shaft: Pt = [x0 + w - h / 2, 20];
  const a = angle ?? part?.params.start ?? 90;
  // A flip mirrors the drawing, not the way the horn turns.
  const drawn = useFlipped() ? -a : a;
  return (
    <g>
      {[0, 20, 40].map((y) => (
        <line key={y} x1={0} y1={y} x2={x0} y2={20} strokeWidth={1.2} opacity={0.7} />
      ))}
      <rect
        x={x0 - 4.7 * SERVO_MM}
        y={20 - 2.5 * SERVO_MM}
        width={w + 9.4 * SERVO_MM}
        height={5 * SERVO_MM}
        rx={3}
        fill="var(--surface)"
      />
      <rect x={x0} y={y0} width={w} height={h} rx={3} fill="var(--surface)" />
      <g
        transform={`translate(${shaft[0]} ${shaft[1]}) rotate(${-drawn})`}
        data-angle={a.toFixed(1)}
        data-testid={part ? `servo-${part.id}` : undefined}
      >
        <path
          d={`M0 -${3 * SERVO_MM}L${16 * SERVO_MM} -${1.5 * SERVO_MM}V${1.5 * SERVO_MM}L0 ${3 * SERVO_MM}Z`}
          fill="var(--surface)"
        />
        <circle r={3 * SERVO_MM} fill="var(--surface)" />
      </g>
      <circle cx={shaft[0]} cy={shaft[1]} r={4} />
    </g>
  );
}

/** Drawn at half scale, like the other motors, so that it does not dwarf the circuit around it. */
const STEPPER_MM = MM / 2;

/**
 * Centre of the stepper's can: the left mounting ear starts where the leads
 * end (x 30). The earlier drawing centred the can 14 mm past x 30, so its
 * ear covered the pins; moved right so the pins stay visible.
 */
const STEPPER_C: Pt = [30 + 21 * STEPPER_MM, 40];
/** Drawn extent of the stepper: the can and its mounting ears. */
export const STEPPER_BOUNDS: [number, number, number, number] = [
  30,
  40 - 14 * STEPPER_MM,
  30 + 42 * STEPPER_MM,
  40 + 14 * STEPPER_MM,
];

/** 28BYJ-48 front view: the 28 mm can, mounting ears and the shaft flat at `angle`. */
export function StepperArt({ angle }: { angle?: number }) {
  const r = 14 * STEPPER_MM;
  const c = STEPPER_C;
  // A flip mirrors the drawing, not the way the shaft turns.
  const drawn = (useFlipped() ? -1 : 1) * (angle ?? 0);
  return (
    <g>
      {[0, 20, 40, 60, 80].map((y) => (
        <line key={y} x1={0} y1={y} x2={30} y2={c[1]} strokeWidth={1.2} opacity={0.7} />
      ))}
      <rect
        x={c[0] - 21 * STEPPER_MM}
        y={c[1] - 3.5 * STEPPER_MM}
        width={42 * STEPPER_MM}
        height={7 * STEPPER_MM}
        rx={3.5 * STEPPER_MM}
        fill="var(--surface)"
      />
      <circle cx={c[0]} cy={c[1]} r={r} fill="var(--surface)" />
      <g
        transform={`translate(${c[0]} ${c[1] - 8 * STEPPER_MM}) rotate(${-drawn})`}
        data-angle={(angle ?? 0).toFixed(2)}
      >
        <circle r={4.5 * STEPPER_MM} fill="var(--surface)" />
        <path d={`M${-2.5 * STEPPER_MM} 0H${2.5 * STEPPER_MM}`} strokeWidth={3} />
        <circle cx={2.5 * STEPPER_MM} r={3} stroke="none" className="fill-current" />
      </g>
    </g>
  );
}

export const solenoid: PartDef = {
  kind: "solenoid",
  label: "Solenoid",
  prefix: "L",
  pins: [
    [-40, 0],
    [40, 0],
  ],
  params: [
    { key: "ohms", name: "Coil resistance", unit: "Ω", default: 24, positive: true },
    { key: "henries", name: "Coil inductance", unit: "H", default: 20e-3, positive: true },
    { key: "pull", name: "Pull-in current", unit: "A", default: 0.3, positive: true },
  ],
  summary: (p) => `${p.params.ohms} Ω`,
  toElements: (p, [a, b]) => [
    { kind: "resistor", id: `${p.id}:R`, a, b: `${p.id}:n`, ohms: p.params.ohms },
    { kind: "inductor", id: `${p.id}:L`, a: `${p.id}:n`, b, henries: p.params.henries },
  ],
  currentElement: "R",
  pinCurrents: (p, dev) => {
    const i = dev[`${p.id}:L`]?.[0];
    return i === undefined ? undefined : [i, -i];
  },
};

/** Solenoid: a coil in a frame with its plunger out, or pulled in while `on`. */
export function SolenoidArt({ on }: { on: boolean }) {
  const x = on ? 4 : 18;
  return (
    <g>
      <path d="M-40 0H-24M24 0H40" />
      <rect x={-24} y={-14} width={40} height={28} rx={2} className="fill-panel" />
      <path d="M-20 6a5 5 0 0 1 10 0a5 5 0 0 1 10 0a5 5 0 0 1 10 0" strokeWidth={1} />
      <rect x={x - 22} y={-10} width={30} height={7} rx={1} strokeWidth={1} className="fill-current" />
      <path d={`M${x + 8} -6.5H${x + 14}`} strokeWidth={2} />
    </g>
  );
}
