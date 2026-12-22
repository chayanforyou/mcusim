/**
 * Schematic symbols, drawn in each part's local frame (pins as in the
 * registry) and rotated into place. Strokes use `currentColor`, so the caller
 * sets the colour (normal, selected, ghost). Add a case when adding a part kind.
 */
import { LcdArt, lcdBounds } from "./lcdArt";
import { Max7219Art, max7219Bounds } from "./max7219";
import { backlightPin, TftArt, tftLayout } from "./tft";
import { TERMINAL_BODY, VirtualTerminalArt } from "./virtualTerminal";
import { RtcArt, rtcBoard } from "./rtc";
import { DcMotorArt, ServoArt, servoBounds, SolenoidArt, StepperArt, STEPPER_BOUNDS } from "./motors";
import { GlcdArt, glcdLayout } from "./glcd";
import { OledArt, oledLayout } from "./oled";
import { Hub75Art, hub75Layout } from "./hub75";
import { ThyristorSymbol } from "./thyristors";
import { SpecialSymbol } from "./special";
import { LinearSymbol } from "./linear";
import { GateDriverSymbol } from "./gatedrivers";
import { SensorArt, sensorBounds } from "./sensors";
import { BuzzerSymbol, LedBarSymbol, RgbLedSymbol, sounding } from "./indicators";
import { FuseSymbol } from "./protection";
import { TristateSymbol } from "./tristate";
import { PartFrame, SymbolText, Upright } from "./upright";
import type { ShownScreen as Screen } from "@/engine/runner";
import { memo, type ReactNode } from "react";
import { orient, orientTransform } from "@/editor/orient";
import { addPoints, type Pt } from "@/editor/geometry";
import type { NameSide, Part } from "@/editor/model";
import { COUNTER_MODES, POWER_MODES } from "@/lib/meter";
import { formatSI } from "@/lib/units";
import { pinPositions } from "@/editor/netlist";
import { FLAG_DY, FLAG_FONT, flagExtent, netFlag } from "./netFlag";
import {
  GLYPH,
  OUTLINE_DY,
  PIN,
  PinLead,
  PinName,
  Text as OutlineText,
  TEXT,
  textBox,
  type Box,
} from "./outline";
import {
  adcPins,
  ATMEGA328P_DIP,
  ATMEGA328P_PACKAGE,
  ATMEGA328P_PINS,
  BOX_X,
  boxPins,
  CHIPS,
  dacPins,
  dipPins,
  dipX,
  boxText,
  DSPIC30F2010_PACKAGE,
  DSPIC30F2010_PINS,
  DSPIC30F4013_PACKAGE,
  ESP12F_PACKAGE,
  ESP32_PORTS,
  ESP32_WROOM_PACKAGE,
  ESP8266_PORTS,
  STC8G1K08A_PACKAGE,
  STC8G1K08A_PINS,
  STM8S003_PACKAGE,
  PY32F002A_PACKAGE,
  PY32F002A_PINS,
  PY32F002AL15S_PACKAGE,
  PY32F002AL15S_PINS,
  ch32Pins,
  STM32F103C8_PACKAGE,
  STM32F103C8_PINS,
  DSPIC30F4013_PINS,
  type ChipPin,
} from "./chips";
import { resolveModel } from "./models";
import {
  BLACK_PILL,
  CH32V003_EVT,
  NUCLEO_F446,
  BLUE_PILL,
  D1_MINI,
  ESP01,
  ESP32_DEVKIT,
  NANO,
  NODEMCU,
  PRO_MINI,
  UNO,
  type Board,
} from "./boards";
import { BOARD_ARTS, BoardLeads, boardBox, boardInk, type BoardArtDef } from "./boardArt";
import {
  DEFAULT_PIC,
  gateInputs,
  MATRIX,
  PARTS,
  picDevice,
  picPackage,
  picPins,
  pinNamesOf,
  pinOffsets,
  SEGMENTS,
  subcktPins,
  TLP250_PINS,
  lcdSize,
  sliderAt,
  type PartKind,
} from "./registry";
import { PATTERN_PINS } from "./pattern";
import { darlingtonType, OPTO_PINS, optoType, SSR_PINS, ulnPins, ulnType } from "./discrete";
import { PIC_DEVICES } from "./picDevices";

const leads = (gap: number) => `M-40 0H${-gap}M${gap} 0H40`;
/** Resistor body: leads and a zigzag between x = ±24. */
const ZIGZAG = `M-40 0H-24l4 -7${"l8 14l8 -14".repeat(2)}l8 14l4 -7H40`;

/** Filled arrow head with its tip at `tip`, pointing along the unit vector `d`. */
function arrowHead(tip: Pt, d: Pt, len = 7, half = 4) {
  const [bx, by] = [tip[0] - d[0] * len, tip[1] - d[1] * len];
  const [px, py] = [-d[1] * half, d[0] * half];
  return `M${tip[0]} ${tip[1]}L${bx + px} ${by + py}L${bx - px} ${by - py}Z`;
}

/** Unit vector of the BJT emitter lead, from the base bar outwards. */
const EMITTER: Pt = [28 / Math.hypot(28, 14), 14 / Math.hypot(28, 14)];

const DIODE = (
  <>
    <path d={leads(12)} />
    <path d="M-12 -11L10 0L-12 11Z" className="fill-panel" />
  </>
);

/** Text inside a symbol (turns with it, never mirrored or on its head). */
function Tag({
  x,
  y,
  children,
  anchor = "middle",
}: {
  x: number;
  y: number;
  children: string;
  anchor?: "start" | "middle" | "end";
}) {
  return (
    <SymbolText
      x={x}
      y={y}
      textAnchor={anchor}
      stroke="none"
      className="fill-current font-mono text-[9px] select-none"
    >
      {children}
    </SymbolText>
  );
}

/** What a symbol shows of the running circuit. */
export interface SymbolState {
  /** Current into each pin (and, past the pins, per-LED currents of a matrix). */
  currents?: number[];
  /** What a display shows. */
  screen?: Screen;
  /** A meter's reading (V or A), null before there is data. */
  reading?: number | null;
  /** The run is paused: moving drawings stand still. */
  paused?: boolean;
}

/** LED light: full brightness at this forward current. */
const LED_FULL = 20e-3;
/** Brightness 0..1 of an LED carrying `i` (forward). */
const brightness = (i: number | undefined) =>
  i !== undefined && i > 1e-6 ? Math.min(1, Math.sqrt(i / LED_FULL)) : 0;
/** Fill opacity of a lit LED's triangle at brightness `glow` (0 to 1): dim reads as dim. */
const litFill = (glow: number) => 0.45 + 0.55 * glow;
/** Colour of the part's LED model (displays, LEDs). */
const ledColor = (part?: Part) => resolveModel("led", part?.model, {}, null)?.color ?? "#ff3b30";

/** LED displays show a dark face while the circuit runs, so lit segments read as light. */
const liveFace = (state: SymbolState) => (state.currents ? { fill: "#141414" } : undefined);

/** Open/closed contact blade from `from` to near `to` (closed) or swung away (open). */
const blade = (from: Pt, to: Pt, closed: boolean) =>
  closed
    ? `M${from[0]} ${from[1]}L${to[0] - 2} ${to[1]}`
    : `M${from[0]} ${from[1]}L${to[0] - 4} ${to[1] - 16}`;

/** Contact dots. */
const Dots = ({ at }: { at: Pt[] }) => (
  <>
    {at.map(([x, y], i) => (
      <circle key={i} cx={x} cy={y} r={2.5} className="fill-current" />
    ))}
  </>
);

/** Regulator pin names: IN and OUT side by side in its 40-wide body, `PIN.gap` around and between. */
const REG_NAME = Math.min(PIN.name, (40 - 3 * PIN.gap) / (5 * GLYPH.advance));

/** Body edge of chip boxes: short leads, as on a drawn DIP package. */
const BOX_EDGE = BOX_X - PIN.lead;
/** Half height of a chip box with pins at `at`: 20 beyond the outermost pin row. */
const boxHalf = (at: Pt[]) => Math.max(20, ...at.map(([, y]) => Math.abs(y))) + 20;
/** Body of a chip box drawn with `pins` beside it (`ChipBox`). */
const chipBoxBounds = (pins: ChipPin[]): [number, number, number, number] => {
  const half = boxHalf(boxPins(pins));
  return [-BOX_EDGE, -half, BOX_EDGE, half];
};

/** Outline width of a chip box. */
const BOX_STROKE = 2.4;
/**
 * Pin numbers of a chip box sit above their lead, between the pin's ring and
 * the box edge, 1 clear of the ring, the lead's stroke and the edge's stroke:
 * the room along the lead, its centre (from the pin) and how far a number of
 * size `s` is raised so its estimated box bottom clears the lead.
 */
const NUMBER_CLEAR = 1;
const NUMBER_FROM = PIN.ring + PIN.ringStroke / 2 + NUMBER_CLEAR;
const NUMBER_TO = PIN.lead - BOX_STROKE / 2 - NUMBER_CLEAR;
const NUMBER_ROOM = NUMBER_TO - NUMBER_FROM;
const NUMBER_X = (NUMBER_FROM + NUMBER_TO) / 2;
const numberLift = (s: number) => PIN.stroke / 2 + NUMBER_CLEAR + (OUTLINE_DY + GLYPH.descent) * s;

/**
 * DIP-style box with a pin-1 notch: short leads, each pin's label (or name)
 * just inside its side and the type centred between two pin rows. A package
 * (`dip`) runs pin 1 first, counter-clockwise, and numbers every lead; other
 * boxes number the leads `numbers` names.
 */
function ChipBox({
  pins,
  title,
  numbers,
  dip,
}: {
  pins: ChipPin[];
  title?: string;
  numbers?: Record<string, number>;
  dip?: boolean;
}) {
  const x = dip ? dipX(pins) : BOX_X;
  const edge = x - PIN.lead;
  const at = dip ? dipPins(pins.length, x) : boxPins(pins);
  const half = boxHalf(at);
  const shown = pins.flatMap((pin, i) => {
    const n = dip ? i + 1 : numbers?.[pin.name];
    return n === undefined ? [] : [String(n)];
  });
  const numberSize = Math.min(
    TEXT.number,
    NUMBER_ROOM / (Math.max(1, ...shown.map((t) => t.length)) * GLYPH.advance),
  );
  return (
    <>
      {at.map(([px, y], i) => (
        <PinLead key={i} at={[px, y]} to={[0, y]} />
      ))}
      <rect
        x={-edge}
        y={-half}
        width={2 * edge}
        height={2 * half}
        rx={1}
        strokeWidth={BOX_STROKE}
        className="fill-panel"
      />
      {/* Pin-1 notch, as on a DIP package. */}
      <path d={`M-5 ${-half}a5 5 0 0 0 10 0`} strokeWidth={BOX_STROKE} />
      {title && (
        <OutlineText x={0} y={10} size={TEXT.title} bold>
          {title}
        </OutlineText>
      )}
      {pins.map((pin, i) => {
        const [px, y] = at[i];
        const side = Math.sign(px);
        const n = dip ? i + 1 : numbers?.[pin.name];
        return (
          <g key={i}>
            <PinName x={side * (edge - PIN.gap)} y={y} anchor={side < 0 ? "start" : "end"}>
              {boxText(pin)}
            </PinName>
            {n !== undefined && (
              <OutlineText
                x={side * (x - NUMBER_X)}
                y={y - numberLift(numberSize)}
                size={numberSize}
                tone="part"
              >
                {String(n)}
              </OutlineText>
            )}
          </g>
        );
      })}
    </>
  );
}

/**
 * Shared leads from `pins` toward the body: horizontal for pins left or right
 * of `to` (or all, with `horizontal`), else vertical.
 */
function Leads({ pins, to, horizontal }: { pins: Pt[]; to: Pt; horizontal?: boolean }) {
  return (
    <>
      {pins.map(([x, y], k) => (
        <PinLead
          key={k}
          at={[x, y]}
          to={horizontal || Math.abs(x - to[0]) > Math.abs(y - to[1]) ? [to[0], y] : [x, to[1]]}
        />
      ))}
    </>
  );
}

/** Boards drawn after the real hardware. */
const BOARDS: Partial<Record<PartKind, { board: Board; art: BoardArtDef }>> = {
  arduinoUno: { board: UNO, art: BOARD_ARTS.uno },
  arduinoNano: { board: NANO, art: BOARD_ARTS.nano },
  arduinoProMini: { board: PRO_MINI, art: BOARD_ARTS.proMini },
  bluePill: { board: BLUE_PILL, art: BOARD_ARTS.bluePill },
  blackPill: { board: BLACK_PILL, art: BOARD_ARTS.blackPill },
  nucleoF446: { board: NUCLEO_F446, art: BOARD_ARTS.nucleoF446 },
  ch32v003evt: { board: CH32V003_EVT, art: BOARD_ARTS.ch32v003evt },
  nodemcu: { board: NODEMCU, art: BOARD_ARTS.nodemcu },
  d1mini: { board: D1_MINI, art: BOARD_ARTS.d1mini },
  esp01: { board: ESP01, art: BOARD_ARTS.esp01 },
  esp01s: { board: ESP01, art: BOARD_ARTS.esp01s },
  esp32devkit: { board: ESP32_DEVKIT, art: BOARD_ARTS.esp32 },
};

/** Half height of a gate body with `n` inputs. */
const gateHalf = (n: number) => (n === 4 ? 50 : 30);

/** Logic gate in distinctive-shape style. */
function Gate({ type, inputs }: { type: string; inputs: number }) {
  const h = gateHalf(inputs);
  const inY =
    inputs === 1 ? [0] : inputs === 2 ? [-20, 20] : inputs === 3 ? [-20, 0, 20] : [-40, -20, 20, 40];
  const invert = ["nand", "nor", "xnor", "not"].includes(type);
  const orLike = ["or", "nor", "xor", "xnor"].includes(type);
  const tri = type === "not" || type === "buf";
  const end = tri ? 16 : orLike ? 22 : 20;
  const body = tri
    ? "M-20 -18L16 0L-20 18Z"
    : orLike
      ? `M-24 ${-h}Q-12 0 -24 ${h}Q8 ${h} 22 0Q8 ${-h} -24 ${-h}Z`
      : `M-20 ${-h}H0A20 ${h} 0 0 1 0 ${h}H-20Z`;
  const inEnd = orLike ? -18 : -20;
  return (
    <>
      {inY.map((y) => (
        <path key={y} d={`M-40 ${y}H${inEnd}`} />
      ))}
      <path d={`M${invert ? end + 8 : end} 0H40`} />
      {(type === "xor" || type === "xnor") && <path d={`M-30 ${-h}Q-18 0 -30 ${h}`} />}
      <path d={body} className="fill-panel" />
      {invert && <circle cx={end + 4} cy={0} r={4} className="fill-panel" />}
    </>
  );
}

/** Segment strokes of a 7-segment digit centred at the origin (a..g), then the dot. */
const SEGMENT_PATHS = [
  "M-12 -46H12",
  "M16 -42V-16",
  "M16 -8V18",
  "M-12 22H12",
  "M-16 -8V18",
  "M-16 -42V-16",
  "M-12 -12H12",
];

/** Extent of a seven-segment part's digit with its decimal point. */
const DIGIT: Box = [-13, -49, 28, 28];

/** The symbol body for `kind` in local coordinates (`part` for parts drawn per instance). */
export function SymbolBody({ kind, part, state = {} }: { kind: PartKind; part?: Part; state?: SymbolState }) {
  switch (kind) {
    case "resistor":
      return (
        <>
          <path d={ZIGZAG} />
        </>
      );
    case "capacitor":
      return (
        <>
          <path d={leads(5)} />
          <path d="M-5 -14V14M5 -14V14" strokeWidth={3} strokeLinecap="butt" />
        </>
      );
    case "inductor":
      return <path d={`${leads(24)}M-24 0a6 6 0 0 1 12 0a6 6 0 0 1 12 0a6 6 0 0 1 12 0a6 6 0 0 1 12 0`} />;
    case "ir2104":
    case "ir2110":
      return <GateDriverSymbol part={part} kind={kind} />;
    case "inAmp":
    case "sampleHold":
    case "vco":
    case "tl431":
      return <LinearSymbol kind={kind} />;
    case "fuse":
      return <FuseSymbol blown={(state.currents?.[2] ?? 0) > 0} />;
    case "buzzer":
      return <BuzzerSymbol on={!!part && sounding(part, state.currents?.[0])} />;
    case "rgbLed":
      return <RgbLedSymbol fwd={state.currents?.slice(4, 7)} />;
    case "ledBar":
      return <LedBarSymbol part={part} currents={state.currents} />;
    case "solenoid": {
      const i = state.currents?.[0];
      return <SolenoidArt on={i !== undefined && Math.abs(i) >= (part?.params.pull ?? Infinity)} />;
    }
    case "tristate":
      return <TristateSymbol low={part?.model === "low"} />;
    case "igbt":
    case "ujt":
    case "tunnel":
      return <SpecialSymbol kind={kind} />;
    case "scr":
    case "put":
    case "triac":
    case "diac":
      return <ThyristorSymbol kind={kind} />;
    case "diode":
      return (
        <>
          <path d={leads(12)} />
          <path d="M-12 -11L10 0L-12 11Z" className="fill-panel" />
          <path d="M12 -11V11" />
        </>
      );
    case "dcVoltage":
      return (
        <>
          <path d="M0 -40V-18M0 18V40" />
          <circle r={18} className="fill-panel" />
          <path d="M-5 -8h10M0 -13v10M-5 9h10" />
        </>
      );
    case "sineVoltage":
      return (
        <Source>
          <Upright box={[-18, -18, 18, 18]}>
            <path d="M-10 0C-10 -9 -5 -9 -5 0S0 9 0 0S5 -9 5 0S10 9 10 0" />
          </Upright>
        </Source>
      );
    case "pulseVoltage":
      return (
        <Source>
          <Upright box={[-18, -18, 18, 18]}>
            <path d="M-11 6H-6V-6H1V6H6V-6H11" />
          </Upright>
        </Source>
      );
    case "pwlVoltage":
      return (
        <Source>
          <Upright box={[-18, -18, 18, 18]}>
            <path d="M-11 7L-5 -6L2 -2L10 -8" />
          </Upright>
        </Source>
      );
    case "dcCurrent":
      return (
        <>
          <path d="M0 -40V-18M0 18V40" />
          <circle r={18} className="fill-panel" />
          <path d="M0 10V-10M-5 -4L0 -10L5 -4" />
        </>
      );
    case "ground":
      return <path d="M0 0V12M-11 12H11M-7 17H7M-3 22H3" />;
    case "power":
      // Supply rail: a bar on a short stem, the pin at the stem's foot.
      return <path d="M0 0V-12M-10 -12H10" />;
    case "battery":
      // Cell: long thin plate (+, with its sign) over a short thick one.
      return (
        <>
          <path d="M0 -40V-5M0 5V40M-14 -5H14M12 -15h6M15 -18v6" />
          <path d="M-7 5H7" strokeWidth={4} strokeLinecap="butt" />
        </>
      );
    case "label":
      return null;
    case "zener":
      return (
        <>
          {DIODE}
          <path d="M6 -14L10 -11V11L14 14" />
        </>
      );
    case "led": {
      // Lit: the triangle fills with the LED's own colour, stronger as the current rises.
      const glow = brightness(state.currents?.[0]);
      return (
        <>
          <path d={leads(12)} />
          <path
            d="M-12 -11L10 0L-12 11Z"
            className="fill-panel"
            style={glow > 0 ? { fill: ledColor(part), fillOpacity: litFill(glow) } : undefined}
            data-lit={glow > 0 || undefined}
          />
          <path d="M12 -11V11M0 -14L5 -22M0 -22H5V-17M8 -14L13 -22M8 -22H13V-17" />
        </>
      );
    }
    case "npn":
    case "pnp":
      return (
        <>
          <path d="M-40 0H-8M-8 -15V15M-8 -6L20 -20V-40M-8 6L20 20V40" />
          <path
            className="fill-current"
            d={
              kind === "npn"
                ? arrowHead([16, 18], EMITTER, 11, 5)
                : arrowHead([-4, 8], [-EMITTER[0], -EMITTER[1]], 11, 5)
            }
          />
        </>
      );
    case "nmos":
    case "pmos":
      return (
        <>
          <path d="M-40 0H-12M-12 -14V14M-5 -16V-8M-5 -4V4M-5 8V16M-5 -12H20V-40M-5 12H20V40M-5 0H20V12" />
          <path
            className="fill-current"
            d={kind === "nmos" ? arrowHead([-4, 0], [-1, 0]) : arrowHead([12, 0], [1, 0])}
          />
        </>
      );
    case "njf":
    case "pjf":
      return (
        <>
          <path d="M-40 0H-5M-5 -10H20V-40M-5 10H20V40" />
          <path d="M-5 -16V16" strokeWidth={3} strokeLinecap="butt" />
          <path
            className="fill-current"
            d={kind === "njf" ? arrowHead([-6, 0], [1, 0]) : arrowHead([-24, 0], [-1, 0])}
          />
        </>
      );
    case "opamp":
    case "comparator":
      return (
        <>
          <path d="M-40 -20H-28M-40 20H-28M28 0H40M0 -40V-15M0 40V15" />
          <path d="M-28 -30L28 0L-28 30Z" className="fill-panel" />
          <path d="M-23 -20h6M-23 20h6M-20 17v6" />
          {kind === "comparator" && (
            <Upright box={[-6, -5, 4, 5]}>
              <path d="M-6 5h5v-10h5" strokeWidth={1.5} />
            </Upright>
          )}
        </>
      );
    case "regulator":
      return (
        <>
          <Leads
            pins={[
              [-40, 0],
              [40, 0],
              [0, 40],
            ]}
            to={[0, 0]}
          />
          <rect x={-20} y={-18} width={40} height={38} rx={2} className="fill-panel" />
          <PinName x={-20 + PIN.gap} y={0} anchor="start" size={REG_NAME}>
            IN
          </PinName>
          <PinName x={20 - PIN.gap} y={0} anchor="end" size={REG_NAME}>
            OUT
          </PinName>
          <PinName x={0} y={20 - PIN.gap - REG_NAME / 2} size={REG_NAME}>
            GND
          </PinName>
        </>
      );
    case "timer555":
      return (
        <>
          <Leads
            pins={[
              [-60, -40],
              [-60, -20],
              [-60, 0],
              [-60, 20],
              [60, -20],
              [60, 20],
              [0, -80],
              [0, 80],
            ]}
            to={[0, 0]}
          />
          <rect x={-40} y={-60} width={80} height={120} rx={2} className="fill-panel" />
          {(
            [
              ["RST", -40],
              ["DIS", -20],
              ["THR", 0],
              ["TRIG", 20],
            ] as const
          ).map(([n, y]) => (
            <PinName key={n} x={-40 + PIN.gap} y={y} anchor="start">
              {n}
            </PinName>
          ))}
          {(
            [
              ["OUT", -20],
              ["CV", 20],
            ] as const
          ).map(([n, y]) => (
            <PinName key={n} x={40 - PIN.gap} y={y} anchor="end">
              {n}
            </PinName>
          ))}
          <PinName x={0} y={-60 + PIN.gap + PIN.name / 2}>
            VCC
          </PinName>
          <PinName x={0} y={60 - PIN.gap - PIN.name / 2}>
            GND
          </PinName>
          <Tag x={0} y={-30}>
            555
          </Tag>
        </>
      );
    case "crystal":
      return (
        <>
          <path d="M-40 0H-14M14 0H40M-14 -12V12M14 -12V12" />
          <rect x={-8} y={-14} width={16} height={28} rx={1} className="fill-panel" />
        </>
      );
    case "transformer":
      return (
        <>
          <path d="M-40 -40H-14V-24a6 6 0 0 1 0 12a6 6 0 0 1 0 12a6 6 0 0 1 0 12a6 6 0 0 1 0 12V40H-40" />
          <path d="M40 -40H14V-24a6 6 0 0 0 0 12a6 6 0 0 0 0 12a6 6 0 0 0 0 12a6 6 0 0 0 0 12V40H40" />
          <path d="M-3 -26V26M3 -26V26" />
          <circle cx={-24} cy={-30} r={2} className="fill-current" stroke="none" />
          <circle cx={24} cy={-30} r={2} className="fill-current" stroke="none" />
        </>
      );
    case "vcvs":
    case "vccs":
      return (
        <>
          <path d="M40 -40H20V-18M20 18V40H40M-40 -20H-26M-40 20H-26" />
          <path d="M20 -18L38 0L20 18L2 0Z" className="fill-panel" />
          <path d="M-22 -20h6M-19 -23v6M-22 20h6" strokeWidth={1.5} />
          <path
            d={kind === "vcvs" ? "M16 -7h8M20 -11v8M16 8h8" : "M20 10V-10M16 -5L20 -10L24 -5"}
            strokeWidth={1.5}
          />
        </>
      );
    case "bVoltage":
    case "bCurrent":
      return (
        <>
          <path d="M0 -40V-20M0 20V40" />
          <path d="M0 -20L20 0L0 20L-20 0Z" className="fill-panel" />
          <path d={kind === "bVoltage" ? "M-4 -9h8M0 -13v8M-4 9h8" : "M0 -10V10M-4 5L0 10L4 5"} />
        </>
      );
    case "pushButton": {
      const y = (part?.params.pressed ?? 0) >= 0.5 ? -3 : -12;
      return (
        <>
          <path d="M-40 0H-20M20 0H40" />
          <Dots
            at={[
              [-20, 0],
              [20, 0],
            ]}
          />
          <path d={`M-22 ${y}H22M0 ${y}V-24M-8 -24H8`} />
        </>
      );
    }
    case "switch":
      return (
        <>
          <path d="M-40 0H-20M20 0H40" />
          <Dots
            at={[
              [-20, 0],
              [20, 0],
            ]}
          />
          <path d={blade([-20, 0], [20, 0], (part?.params.closed ?? 0) >= 0.5)} />
        </>
      );
    case "spdt": {
      const on = (part?.params.on ?? 0) >= 0.5;
      return (
        <>
          <path d="M-40 0H-20M20 -20H40M20 20H40" />
          <Dots
            at={[
              [-20, 0],
              [20, -20],
              [20, 20],
            ]}
          />
          <path d={on ? "M-20 0L18 -19" : "M-20 0L18 19"} />
        </>
      );
    }
    case "potentiometer": {
      const x = -24 + 48 * Math.min(1, Math.max(0, part?.params.position ?? 0.5));
      return (
        <>
          <path d={ZIGZAG} />
          <path d={`M0 -40V-24H${x}V-12`} />
          <path d={arrowHead([x, -9], [0, 1])} className="fill-current" />
        </>
      );
    }
    case "relay": {
      const [i, ion, ioff] = [state.currents?.[0], part?.params.ion ?? 53e-3, part?.params.ioff ?? 7e-3];
      // Shown energised above the middle of the pull-in / drop-out window.
      const on = i !== undefined && Math.abs(i) > (ion + ioff) / 2;
      return (
        <>
          <path d="M-20 -40V-20H-10M20 -40V-20H10M-20 40V6H-11M20 40V6H11M0 40V25" />
          <rect x={-10} y={-28} width={20} height={16} className="fill-panel" />
          <path d="M0 -12V16" strokeDasharray="5 4" />
          <path d={on ? "M0 25L10 6" : "M0 25L-10 6"} />
          <Tag x={-24} y={34} anchor="end">
            NC
          </Tag>
          <Tag x={24} y={34} anchor="start">
            NO
          </Tag>
        </>
      );
    }
    case "sevenSeg": {
      const color = ledColor(part);
      return (
        <>
          <Leads pins={[...SEGMENTS.map((_, k): Pt => [-60, -80 + 20 * k]), [0, 100]]} to={[0, -10]} />
          <rect
            x={-40}
            y={-100}
            width={80}
            height={180}
            rx={3}
            className="fill-panel"
            style={liveFace(state)}
          />
          <Upright box={DIGIT}>
            {SEGMENTS.map((s, k) => {
              const glow = brightness(Math.abs(state.currents?.[k] ?? 0));
              const on = glow > 0;
              const style = {
                stroke: on ? color : undefined,
                opacity: on ? 0.35 + 0.65 * glow : 0.15,
                filter: on ? `drop-shadow(0 0 ${2 + 4 * glow}px ${color})` : undefined,
              };
              return s === "dp" ? (
                <circle key={s} cx={24} cy={24} r={2.5} strokeWidth={3} style={style} data-segment={s} />
              ) : (
                <path
                  key={s}
                  d={SEGMENT_PATHS[k]}
                  transform="translate(6 0)"
                  strokeWidth={5}
                  style={style}
                  data-segment={s}
                  data-lit={on || undefined}
                />
              );
            })}
          </Upright>
          {SEGMENTS.map((s, k) => (
            <PinName key={s} x={-40 + PIN.gap} y={-80 + 20 * k} anchor="start">
              {s}
            </PinName>
          ))}
        </>
      );
    }
    case "ledMatrix": {
      const color = ledColor(part);
      const leds = state.currents?.slice(2 * MATRIX);
      return (
        <>
          {Array.from({ length: MATRIX }, (_, k) => (
            <path key={k} d={`M-100 ${-80 + 20 * k}H-80M${-60 + 20 * k} 80V100`} />
          ))}
          <rect
            x={-80}
            y={-100}
            width={180}
            height={180}
            rx={3}
            className="fill-panel"
            style={liveFace(state)}
          />
          <Upright box={[-80, -100, 100, 80]}>
            {Array.from({ length: MATRIX * MATRIX }, (_, k) => {
              const [r, c] = [Math.floor(k / MATRIX), k % MATRIX];
              const glow = brightness(leds?.[k]);
              return (
                <circle
                  key={k}
                  cx={-60 + 20 * c}
                  cy={-80 + 20 * r}
                  r={6}
                  strokeWidth={1}
                  fill={glow > 0 ? color : "none"}
                  opacity={glow > 0 ? 0.35 + 0.65 * glow : 0.3}
                  data-lit={glow > 0 || undefined}
                />
              );
            })}
          </Upright>
        </>
      );
    }
    case "gate":
      return <Gate type={part?.model ?? "nand"} inputs={part ? gateInputs(part) : 2} />;
    case "chip": {
      const chip = CHIPS.find((c) => c.name === (part?.model ?? "74HC00")) ?? CHIPS[2];
      return <ChipBox pins={chip.pins} />;
    }
    case "atmega328p":
      return part?.pinout === "ports" ? (
        <ChipBox pins={ATMEGA328P_PINS} title="ATmega328P" numbers={ATMEGA328P_DIP} />
      ) : (
        <ChipBox pins={ATMEGA328P_PACKAGE} title="ATmega328P" dip />
      );
    case "dspic30f2010":
      return part?.pinout === "ports" ? (
        <ChipBox pins={DSPIC30F2010_PINS} title="dsPIC30F2010" />
      ) : (
        <ChipBox pins={DSPIC30F2010_PACKAGE} title="dsPIC30F2010" dip />
      );
    case "dspic30f4013":
      return part?.pinout === "ports" ? (
        <ChipBox pins={DSPIC30F4013_PINS} title="dsPIC30F4013" />
      ) : (
        <ChipBox pins={DSPIC30F4013_PACKAGE} title="dsPIC30F4013" dip />
      );
    case "stc8g1k08a":
      return part?.pinout === "ports" ? (
        <ChipBox pins={STC8G1K08A_PINS} title="STC8G1K08A" />
      ) : (
        // Its name stands above the box: inside, it would touch the pin names of a box this small.
        <ChipBox pins={STC8G1K08A_PACKAGE} dip />
      );
    case "stm8s003f3p6":
      // Its name stands above the box, as on the other small packages.
      return <ChipBox pins={STM8S003_PACKAGE} dip />;
    case "stm32f103c8":
      return part?.pinout === "ports" ? (
        <ChipBox pins={STM32F103C8_PINS} title="STM32F103C8" />
      ) : (
        <ChipBox pins={STM32F103C8_PACKAGE} title="STM32F103C8" dip />
      );
    case "py32f002a":
      return part?.pinout === "ports" ? (
        <ChipBox pins={PY32F002A_PINS} title="PY32F002A" />
      ) : (
        // Its name stands above the box: inside, it would run into the long pin names.
        <ChipBox pins={PY32F002A_PACKAGE} dip />
      );
    case "py32f002al15s":
      return part?.pinout === "ports" ? (
        <ChipBox pins={PY32F002AL15S_PINS} title="PY32F002AL15S" />
      ) : (
        // Its name stands above the box, as on the other small packages.
        <ChipBox pins={PY32F002AL15S_PACKAGE} dip />
      );
    case "ch32v003f4p6":
    case "ch32v003a4m6":
    case "ch32v003j4m6":
      return part?.pinout === "ports" ? (
        <ChipBox pins={ch32Pins(kind).ports} title={kind.toUpperCase()} />
      ) : (
        // Its name stands above the box, as on the other small packages.
        <ChipBox pins={ch32Pins(kind).pkg} dip />
      );
    case "esp12f":
      return part?.pinout === "ports" ? (
        <ChipBox pins={ESP8266_PORTS} title="ESP-12F" />
      ) : (
        <ChipBox pins={ESP12F_PACKAGE} title="ESP-12F" dip />
      );
    case "esp32wroom":
      return part?.pinout === "ports" ? (
        <ChipBox pins={ESP32_PORTS} title="ESP32-WROOM-32" />
      ) : (
        <ChipBox pins={ESP32_WROOM_PACKAGE} title="ESP32-WROOM-32" dip />
      );
    case "freqCounter": {
      const r = state.reading;
      const unit = COUNTER_MODES[part?.params.mode ?? 0]?.unit ?? "";
      const text =
        r === undefined
          ? "COUNTER"
          : r === null
            ? "----"
            : unit
              ? formatSI(r, unit, 5)
              : String(Math.round(r));
      return (
        <>
          <path d="M-60 0H-40" />
          <rect x={-40} y={-24} width={80} height={48} rx={4} className="fill-panel" />
          <rect x={-34} y={-18} width={68} height={22} rx={2} strokeWidth={1.2} />
          <SymbolText
            x={0}
            y={-6}
            fontSize={10}
            textAnchor="middle"
            dominantBaseline="middle"
            stroke="none"
            className="fill-current font-mono select-none"
            data-testid={part ? `reading-${part.id}` : undefined}
          >
            {text}
          </SymbolText>
          <SymbolText
            x={0}
            y={14}
            fontSize={9}
            textAnchor="middle"
            dominantBaseline="middle"
            stroke="none"
            className="fill-current font-mono select-none"
          >
            {COUNTER_MODES[part?.params.mode ?? 0]?.label.toUpperCase()}
          </SymbolText>
        </>
      );
    }
    case "funcGen": {
      const glyph = [
        "M-14 0C-14 -10 -7 -10 -7 0S0 10 0 0",
        "M-14 6V-6H-7V6H0V-6",
        "M-14 6L-7 -6L0 6",
        "M-14 6L-1 -6V6",
      ][part?.params.wave ?? 0];
      return (
        <>
          <path d="M0 -40V-24M0 24V40" />
          <rect x={-30} y={-24} width={60} height={48} rx={4} className="fill-panel" />
          <Upright box={[-8, -14, 6, 6]}>
            <path d={glyph} transform="translate(6 -4)" />
          </Upright>
          <SymbolText
            x={-22}
            y={14}
            fontSize={9}
            stroke="none"
            className="fill-current font-mono select-none"
          >
            FG
          </SymbolText>
          <SymbolText x={6} y={-30} fontSize={10} stroke="none" className="fill-current select-none">
            +
          </SymbolText>
        </>
      );
    }
    case "voltmeter":
    case "ammeter": {
      // A bench-meter face: display window with the reading, unit and mode.
      const unit = kind === "voltmeter" ? "V" : "A";
      const r = state.reading;
      return (
        <>
          <path d={leads(36)} />
          <rect x={-36} y={-24} width={72} height={48} rx={6} className="fill-panel" />
          <rect x={-30} y={-18} width={60} height={22} rx={2} strokeWidth={1.2} />
          <SymbolText
            x={0}
            y={-6}
            fontSize={r === undefined ? 13 : 11}
            textAnchor="middle"
            dominantBaseline="middle"
            stroke="none"
            className="fill-current font-mono select-none"
            data-testid={part ? `reading-${part.id}` : undefined}
          >
            {r === undefined ? unit : r === null ? "----" : formatSI(r, unit, 3)}
          </SymbolText>
          <SymbolText
            x={0}
            y={14}
            fontSize={9}
            textAnchor="middle"
            dominantBaseline="middle"
            stroke="none"
            className="fill-current font-mono select-none"
          >
            {`${unit} ${part?.params.ac ? "AC" : "DC"}`}
          </SymbolText>
          <SymbolText
            x={-44}
            y={-6}
            fontSize={10}
            stroke="none"
            textAnchor="middle"
            className="fill-current select-none"
          >
            +
          </SymbolText>
        </>
      );
    }
    case "wattmeter": {
      const mode = POWER_MODES[part?.params.mode ?? 0] ?? POWER_MODES[0];
      const r = state.reading;
      const text =
        r === undefined ? "W" : r === null ? "----" : mode.unit ? formatSI(r, mode.unit, 3) : r.toFixed(3);
      return (
        <>
          <path d="M-60 0H-44M44 0H60M0 -60V-30M0 30V60" />
          <rect x={-44} y={-30} width={88} height={60} rx={6} className="fill-panel" />
          <rect x={-38} y={-22} width={76} height={24} rx={2} strokeWidth={1.2} />
          <SymbolText
            x={0}
            y={-10}
            fontSize={r === undefined ? 13 : 11}
            textAnchor="middle"
            dominantBaseline="middle"
            stroke="none"
            className="fill-current font-mono select-none"
            data-testid={part ? `reading-${part.id}` : undefined}
          >
            {text}
          </SymbolText>
          <SymbolText
            x={0}
            y={16}
            fontSize={9}
            textAnchor="middle"
            dominantBaseline="middle"
            stroke="none"
            className="fill-current font-mono select-none"
          >
            {mode.label.toUpperCase()}
          </SymbolText>
          {(
            [
              ["I+", -58, 14],
              ["V+", 6, -42],
            ] as const
          ).map(([t, x, y]) => (
            <SymbolText key={t} x={x} y={y} fontSize={9} stroke="none" className="fill-current select-none">
              {t}
            </SymbolText>
          ))}
        </>
      );
    }
    case "lcd": {
      const { cols, rows } = lcdSize(part);
      // Backlight: full at 15 mA.
      const lit = Math.min(1, Math.max(0, (state.currents?.[14] ?? 0) / 15e-3));
      return <LcdArt cols={cols} rows={rows} screen={state.screen} backlight={lit} />;
    }
    case "tlp250":
      return <ChipBox pins={TLP250_PINS} title="TLP250" />;
    case "virtualTerminal":
      return <VirtualTerminalArt />;
    case "patternGen":
      return <ChipBox pins={PATTERN_PINS} title="PATTERN" />;
    case "max7219":
      return <Max7219Art part={part} screen={state.screen} />;
    case "rtc":
      return <RtcArt part={part} />;
    case "lm35":
    case "ntc":
    case "ldr":
    case "hcsr04":
    case "dht":
    case "solar":
    case "photodiode":
    case "pir":
    case "gasSensor":
    case "soilProbe":
      return <SensorArt kind={kind} part={part} />;
    case "hub75":
      return <Hub75Art part={part} screen={state.screen} />;
    case "glcd":
      return <GlcdArt part={part} screen={state.screen} backlight={state.currents?.[18] ?? 0} />;
    case "oled":
      return <OledArt part={part} screen={state.screen} />;
    case "dcMotor":
      return <DcMotorArt speed={state.currents?.[2]} paused={state.paused} part={part} />;
    case "servo":
      return <ServoArt part={part} angle={state.currents?.[3]} />;
    case "stepper":
      return <StepperArt part={part} angle={state.currents?.[5]} on={(state.currents?.[0] ?? 0) > 1e-3} />;
    case "tft": {
      const lamp = state.currents?.[backlightPin(part)] ?? 0;
      return <TftArt part={part} screen={state.screen} ledCurrent={lamp} />;
    }
    case "uln":
      return <ChipBox pins={ulnPins(part)} title={ulnType(part).name} />;
    case "opto":
      return <ChipBox pins={OPTO_PINS} title={optoType(part).name} />;
    case "ssr":
      return <ChipBox pins={SSR_PINS} title="SSR" />;
    case "darlington": {
      // Driver Q1 (bar at x −24) feeding the base of output Q2 (bar at x 4), collectors joined.
      const d1: Pt = [0.841, 0.541];
      const d2: Pt = [0.871, 0.49];
      const pnp = darlingtonType(part).pnp;
      return (
        <>
          <path d="M-40 0H-24M-24 -5L-10 -14V-24H20M20 -40V10L4 19M-24 5L-10 14V24H4M4 29L20 38V40" />
          <path d="M-24 -10V10M4 14V34" strokeWidth={3} strokeLinecap="butt" />
          <path
            className="fill-current"
            d={
              pnp
                ? arrowHead([-20.6, 7.2], [-d1[0], -d1[1]]) + arrowHead([7.5, 31], [-d2[0], -d2[1]])
                : arrowHead([-11.7, 13], d1) + arrowHead([18, 36.9], d2)
            }
          />
        </>
      );
    }
    case "picmid": {
      const d = part ? picDevice(part) : PIC_DEVICES.find((x) => x.name === DEFAULT_PIC)!;
      // Old files: port names on the box; the functions are in the pin names (properties panel).
      return part?.pinout === "ports" ? (
        <ChipBox pins={picPins(d).map((q) => ({ ...q, name: q.name.split("/")[0] }))} title={d.name} />
      ) : (
        <ChipBox pins={picPackage(d)} title={d.name} dip />
      );
    }
    case "arduinoUno":
    case "arduinoNano":
    case "arduinoProMini":
    case "bluePill":
    case "blackPill":
    case "nucleoF446":
    case "ch32v003evt":
    case "nodemcu":
    case "d1mini":
    case "esp01":
    case "esp01s":
    case "esp32devkit": {
      const { board, art } = BOARDS[kind]!;
      const n = board.pins.length;
      const extra = (state.currents ?? []).slice(n + 1).map((c) => brightness(c));
      return (
        <>
          <BoardLeads board={board} />
          <art.Art board={board} led={brightness(state.currents?.[n])} leds={extra} />
        </>
      );
    }
    case "adc":
    case "dac": {
      const bits = part?.params.bits ?? 4;
      const pins = kind === "adc" ? adcPins(bits) : dacPins(bits);
      return <ChipBox pins={pins} title={kind.toUpperCase()} />;
    }
    case "clock":
      return (
        <>
          <path d="M20 0H40" />
          <rect x={-20} y={-14} width={40} height={28} rx={3} className="fill-panel" />
          <Upright box={[-12, -6, 12, 6]}>
            <path d="M-12 6H-6V-6H2V6H8V-6H12" />
          </Upright>
        </>
      );
    case "aswitch":
      return (
        <>
          <path d="M-40 0H-20M20 0H40" />
          <Dots
            at={[
              [-20, 0],
              [20, 0],
            ]}
          />
          <path d={blade([-20, 0], [20, 0], false)} />
          <path d="M0 40V-6" strokeDasharray="3 3" strokeWidth={1.5} />
        </>
      );
    case "subckt": {
      const ports = part?.ports ?? ["", "", "", ""];
      const pins = subcktPins(ports.length);
      const half = Math.max(1, ...pins.map(([, y]) => Math.abs(y))) + 20;
      return (
        <>
          {pins.map(([x, y], i) => (
            <path key={i} d={`M${x} ${y}H${Math.sign(x) * 40}`} />
          ))}
          <rect x={-40} y={-half} width={80} height={2 * half} rx={2} className="fill-panel" />
          {part?.ports?.map((name, i) => (
            <Tag
              key={i}
              x={pins[i][0] < 0 ? -36 : 36}
              y={pins[i][1] + 3}
              anchor={pins[i][0] < 0 ? "start" : "end"}
            >
              {name.slice(0, 6)}
            </Tag>
          ))}
        </>
      );
    }
  }
}

/**
 * Net label: a small empty pentagon flag, its point at the pin, and the name outside it
 * beyond the far end (geometry in `netFlag.ts`). Vertical labels turn their name to read
 * bottom-to-top, so a row of them fits one per grid step.
 */
function NetFlag({ part }: { part: Part }) {
  const { outline, text } = netFlag(part);
  const [tx, ty] = text.at;
  return (
    <>
      <path d={`M${outline.map((q) => q.join(" ")).join("L")}Z`} className="fill-surface" />
      <text
        x={tx}
        y={ty}
        dy={`${FLAG_DY}em`}
        fontSize={FLAG_FONT}
        textAnchor={text.anchor}
        stroke="none"
        transform={text.vertical ? `rotate(-90 ${tx} ${ty})` : undefined}
        className="fill-current font-mono font-bold select-none"
      >
        {part.text || "?"}
      </text>
    </>
  );
}

interface Props {
  part: Part;
  className?: string;
  /** Hide the id and value text (ghost while placing). */
  bare?: boolean;
  /** Which pins touch nothing (`Connectivity.loose`); only those get an end ring. Default: all. */
  loose?: boolean[];
  /** Selected or hovered: the whole part in `--selected` (the `marked` class in globals.css). */
  selected?: boolean;
}

/** Round source body with leads; `children` draws the waveform glyph (+ pin at the top). */
function Source({ children }: { children: ReactNode }) {
  return (
    <>
      <path d="M0 -40V-18M0 18V40M-4 -26h6M-1 -29v6" />
      <circle r={18} className="fill-panel" />
      {children}
    </>
  );
}

/**
 * Where the id label of a multi-pin part goes at rotation 0 (local frame, first
 * baseline; left-aligned unless given). Other rotations: see `placed`.
 */
const LABEL_AT: Partial<Record<PartKind, [number, number, Designator["anchor"]?]>> = {
  power: [14, -16],
  npn: [28, -4],
  igbt: [28, -4],
  ujt: [28, -4],
  darlington: [28, -4],
  pnp: [28, -4],
  nmos: [28, -4],
  pmos: [28, -4],
  njf: [28, -4],
  pjf: [28, -4],
  opamp: [10, -34],
  comparator: [10, -34],
  regulator: [-24, -36],
  timer555: [44, -64],
  transformer: [-20, 58],
  vcvs: [44, -4],
  vccs: [44, -4],
  spdt: [-24, -30],
  potentiometer: [-26, -28, "end"],
  relay: [28, -14],
  sevenSeg: [-40, -124],
  ledMatrix: [-80, -124],
  wattmeter: [48, -40],
  max7219: [60, -146],
  lm35: [24, -12],
  hcsr04: [112, -80],
  dht: [42, -56],
  pir: [38, -50],
  gasSensor: [38, -54],
  rgbLed: [24, -26],
  ledBar: [-20, -136],
  tl431: [18, -22],
  tristate: [12, -26],
  servo: [20, -36],
  stepper: [34, -50],
  clock: [-20, -36],
  aswitch: [12, 28],
  freqCounter: [-40, -32],
  scr: [-20, -32],
  triac: [-20, -32],
  put: [-20, -36],
  vco: [-40, -46],
  inAmp: [8, -44],
  sampleHold: [16, -46],
  ir2104: [0, -78, "middle"],
  ir2110: [0, -98, "middle"],
};

/** Displays and modules whose drawing's height depends on the type: id and value sit centred above it. */
const TOP_LABEL = new Set<PartKind>(["virtualTerminal", "lcd", "tft", "glcd", "oled", "rtc", "hub75"]);
const topLabel = (part: Part): Pt => {
  const [x0, y0, x1] = bodyBounds(part.kind, part)!;
  return [(x0 + x1) / 2, y0 - 18];
};

/** Baseline spacing of the id and value lines. */
const LINE = 12;

const boxCorners = ([x0, y0, x1, y1]: Box): Pt[] => [
  [x0, y0],
  [x1, y1],
];
const boundsOf = (pts: Pt[]): Box => [
  Math.min(...pts.map((q) => q[0])),
  Math.min(...pts.map((q) => q[1])),
  Math.max(...pts.map((q) => q[0])),
  Math.max(...pts.map((q) => q[1])),
];

/** A part's id and value as `PartView` draws them: first baseline and its alignment; the value line is `LINE` below. */
export interface Designator {
  at: Pt;
  anchor: "start" | "middle" | "end";
  value: string | null;
  /** Sensors: where the slider's knob is (0 to 1); the slider is drawn under the value. */
  slider?: number;
}

/** Slider under a sensor's value: its width (knob travel plus the knob), distance below the last baseline, knob radius. */
const SLIDER = { w: 48, dy: 8, knob: 4 } as const;

/** Track [x0, x1, y] of a designator's slider. */
function sliderTrack(d: Designator): [number, number, number] {
  const y = d.at[1] + (d.value ? LINE : 0) + SLIDER.dy;
  const x0 = d.at[0] - { start: 0, middle: SLIDER.w / 2, end: SLIDER.w }[d.anchor];
  return [x0 + SLIDER.knob, x0 + SLIDER.w - SLIDER.knob, y];
}

/** Estimated canvas boxes of a designator's id and value lines and slider (see `GLYPH` for the estimate). */
export function designatorBoxes(part: Part, d: Designator): Box[] {
  const { anchor } = d;
  const boxes = [textBox(d.at[0], d.at[1], part.id, TEXT.id, { anchor })];
  if (d.value) boxes.push(textBox(d.at[0], d.at[1] + LINE, d.value, TEXT.value, { anchor }));
  if (d.slider !== undefined) {
    const [x0, x1, y] = sliderTrack(d);
    boxes.push([x0 - SLIDER.knob, y - SLIDER.knob, x1 + SLIDER.knob, y + SLIDER.knob]);
  }
  return boxes;
}

/**
 * Boards: header pins sit inside the frame, so the lane above the frame is
 * where wires and net-label flags of the top row run. The id goes inside the
 * board instead, centred on a free area of its drawing (`BoardArtDef.slots`:
 * one for the board unturned or half-turned, one for a quarter turn, as the
 * text stays upright). The value line only says "no program": the chip the
 * summary names is already printed on the board.
 */
function boardDesignator(part: Part): Designator {
  const value = part.text?.trim() ? null : "no program";
  const { art } = BOARDS[part.kind]!;
  const [cx, cy] = addPoints(part.at, orient(part, art.slots[part.rot % 2]));
  const top = GLYPH.ascent * TEXT.id;
  const bottom = value ? LINE + GLYPH.descent * TEXT.value : GLYPH.descent * TEXT.id;
  return { at: [cx, cy - (bottom - top) / 2], anchor: "middle", value };
}

/** Board kinds (drawn with `BOARD_ARTS`). */
export const BOARD_KINDS = Object.keys(BOARDS) as PartKind[];

/**
 * Parts drawn with shared pin leads (`PinLead`: chips, modules, displays,
 * boards): their loose-pin rings take the lead colour (`PIN.color`); schematic
 * symbols keep the red `--pin` ring. `pins.test.ts` checks the list against
 * what each part draws.
 */
export const LEADED = new Set<PartKind>([
  ...BOARD_KINDS,
  ...([
    "regulator",
    "timer555",
    "sevenSeg",
    "chip",
    "adc",
    "dac",
    "atmega328p",
    "stm32f103c8",
    "py32f002a",
    "py32f002al15s",
    "ch32v003f4p6",
    "ch32v003a4m6",
    "ch32v003j4m6",
    "esp12f",
    "esp32wroom",
  ] as const),
  ...([
    "dspic30f2010",
    "dspic30f4013",
    "picmid",
    "stc8g1k08a",
    "stm8s003f3p6",
    "tlp250",
    "uln",
    "opto",
    "patternGen",
  ] as const),
  ...([
    "virtualTerminal",
    "max7219",
    "tft",
    "rtc",
    "glcd",
    "oled",
    "hub75",
    "ir2104",
    "ir2110",
    "hcsr04",
    "dht",
    "pir",
    "gasSensor",
    "ssr",
    "lcd",
  ] as const),
]);

/** The board drawn for `kind` (undefined for other parts). */
export const boardOf = (kind: PartKind): Board | undefined => BOARDS[kind]?.board;

/**
 * Canvas boxes of a board's own ink: the title block, and everything the id
 * must not touch (pin rings, pin names, the title block). Null for other parts.
 */
export function boardInkAt(part: Part): { title: Box; taken: Box[] } | null {
  const entry = BOARDS[part.kind];
  if (!entry) return null;
  const corners = (b: Box) =>
    [b[0], b[2]].flatMap((x) => [b[1], b[3]].map((y) => addPoints(part.at, orient(part, [x, y]))));
  const ink = boardInk(entry.board, entry.art);
  const title = boundsOf(ink.title.flatMap(corners));
  const rings = entry.board.pins.map(({ at: [x, y] }): Box => [x - 4, y - 4, x + 4, y + 4]);
  return { title, taken: [...ink.names, ...rings].map((b) => boundsOf(corners(b))).concat([title]) };
}

/** Whether a part is drawn as a two-pin symbol (id and value beside or above its body). */
const isTwoPin = (part: Part, pins: Pt[]) =>
  pins.length === 2 && !pinNamesOf(part)?.[2] && !TOP_LABEL.has(part.kind);

/**
 * Two-pin parts: how far the body (and any light arrows or plunger) reaches
 * from the pin line, where it is not about 14 (a capacitor's plates).
 */
const TWO_PIN_HALF: Partial<Record<PartKind, number>> = {
  resistor: 8,
  inductor: 8,
  led: 24,
  voltmeter: 28,
  ammeter: 28,
  ldr: 20,
  ntc: 20,
  photodiode: 30,
  dcMotor: 28,
  funcGen: 30,
  pushButton: 22,
  dcVoltage: 18,
  dcCurrent: 18,
  sineVoltage: 18,
  pulseVoltage: 18,
  pwlVoltage: 18,
  bVoltage: 20,
  bCurrent: 20,
  solar: 40,
  soilProbe: 40,
  buzzer: 40,
};
const twoPinHalf = (kind: PartKind) => TWO_PIN_HALF[kind] ?? 14;

/**
 * A designator laid out for rotation 0 at `local` (part frame, `anchor`
 * alignment), placed for the way the part faces. Text stays upright, so turning
 * the anchor point alone would swing the block across the body. Instead the
 * block's rotation-0 box is turned as a region, and the upright block is set
 * in that region against its edge nearest the part: left- or right-aligned
 * beside the body, centred above or below it.
 */
function placed(part: Part, local: Pt, anchor: Designator["anchor"], text: Text): Designator {
  const { value, slider } = text;
  const at = addPoints(part.at, orient(part, local));
  if (part.rot === 0 && !part.flip) return { at, anchor, ...text };
  const block = (d: Designator) => boundsOf(designatorBoxes(part, d).flatMap(boxCorners));
  const [x0, y0, x1, y1] = block({ at: local, anchor, value, slider });
  const region = boundsOf(boxCorners([x0, y0, x1, y1]).map((c) => addPoints(part.at, orient(part, c))));
  const [cx, cy] = [(region[0] + region[2]) / 2 - part.at[0], (region[1] + region[3]) / 2 - part.at[1]];
  // Baseline offsets of an upright block whose first baseline is at 0.
  const [, top, , bottom] = block({ at: [0, 0], anchor: "middle", ...text });
  if (Math.abs(cx) > Math.abs(cy)) {
    const y = part.at[1] + cy - (top + bottom) / 2;
    return cx > 0
      ? { at: [region[0], y], anchor: "start", ...text }
      : { at: [region[2], y], anchor: "end", ...text };
  }
  // Above or below: keep the edge nearest the body's centre line, so a long value runs away from it.
  const y = cy > 0 ? region[1] - top : region[3] - bottom;
  if (Math.abs(cx) < 4) return { at: [part.at[0] + cx, y], anchor: "middle", ...text };
  return cx > 0
    ? { at: [region[0], y], anchor: "start", ...text }
    : { at: [region[2], y], anchor: "end", ...text };
}

/** A designator's text lines: the value and, for sensors, the slider's knob position. */
type Text = Pick<Designator, "value" | "slider">;
/** How far a designator reaches below its first baseline, to its last baseline (or slider knob). */
const linesBelow = ({ value, slider }: Text) =>
  (value ? LINE : 0) + (slider !== undefined ? SLIDER.dy + SLIDER.knob : 0);

/** The id and value on side `side` of the part's body (a two-pin symbol's, else its pins' and drawing's extent). */
function besideBody(part: Part, side: NameSide, text: Text): Designator {
  const [x, y] = part.at;
  const h = twoPinHalf(part.kind);
  const pins = pinPositions(part);
  const symbol: Pt[] = [
    [x - h, y - h],
    [x + h, y + h],
  ];
  const [x0, y0, x1, y1] = boundsOf(
    isTwoPin(part, pins) ? symbol : [...symbol, ...pins, ...bodyCorners(part)],
  );
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  if (side === "left") return { at: [x0 - 12, cy - 3], anchor: "end", ...text };
  if (side === "right") return { at: [x1 + 12, cy - 3], anchor: "start", ...text };
  return side === "above"
    ? { at: [cx, y0 - 4 - linesBelow(text)], anchor: "middle", ...text }
    : { at: [cx, y1 + 14], anchor: "middle", ...text };
}

/**
 * Where `PartView` writes a part's id and value; null for net labels (the
 * flag is the name) and ground symbols (the symbol says it all, as in most
 * schematic editors, and ground rows under chips stay clear). Two-pin parts: centred above the body when horizontal,
 * left-aligned to its right when vertical. `Part.nameSide` overrides the place.
 */
export function designatorAt(part: Part): Designator | null {
  const def = PARTS[part.kind];
  const pins = pinPositions(part);
  if (def.netLabel || def.ground) return null;
  const main = def.params[0];
  const value = def.summary ? def.summary(part) : main ? formatSI(part.params[main.key], main.unit) : null;
  const s = def.slider;
  const text: Text = s
    ? { value, slider: Math.min(1, Math.max(0, sliderAt(s, part.params[s.key]))) }
    : { value };
  const [x, y] = part.at;
  if (part.nameSide) return besideBody(part, part.nameSide, text);
  if (isTwoPin(part, pins)) {
    return pins[0][1] === pins[1][1]
      ? { at: [x, y - twoPinHalf(part.kind) - 4 - linesBelow(text)], anchor: "middle", ...text }
      : { at: [x + twoPinHalf(part.kind) + 12, y - 3], anchor: "start", ...text };
  }
  if (BOARDS[part.kind]) return boardDesignator(part);
  if (BOXED.has(part.kind)) {
    const half = Math.max(20, ...pinOffsets(part).map((q) => Math.abs(q[1]))) + 20;
    return placed(part, [0, -half - 6 - linesBelow(text)], "middle", text);
  }
  if (TOP_LABEL.has(part.kind)) return placed(part, topLabel(part), "middle", text);
  const [lx, ly, anchor = "start"] =
    part.kind === "gate"
      ? [-20, -gateHalf(gateInputs(part)) - 10 - linesBelow(text)]
      : (LABEL_AT[part.kind] ?? [0, 0]);
  return placed(part, [lx, ly], anchor, text);
}

/** Reference designator and value: bold id, smaller value, both monospace in part ink (sizes: `TEXT`). */
const ID_TEXT = "fill-[var(--part)] font-mono font-bold";
const VALUE_TEXT = "fill-[var(--part)] font-mono";

/** Parts drawn as a box whose id goes above its top-left corner. */
const BOXED = new Set<PartKind>([
  "subckt",
  "chip",
  "adc",
  "dac",
  "atmega328p",
  "stm32f103c8",
  "py32f002a",
  "py32f002al15s",
  "ch32v003f4p6",
  "ch32v003a4m6",
  "ch32v003j4m6",
  "esp12f",
  "esp32wroom",
  "dspic30f2010",
  "dspic30f4013",
  "picmid",
  "stc8g1k08a",
  "stm8s003f3p6",
  "tlp250",
  "uln",
  "opto",
  "ssr",
  "patternGen",
]);

type PartViewProps = Props & { state?: SymbolState };

/** Class of a selected or hovered canvas item: points its colours at `--selected` (globals.css). */
export const MARKED = "marked";
/** Marks a part's invisible padded hit area, so the canvas can tell it from the drawn body. */
export const HIT_PAD = "data-hit-pad";

/** Equal props, with `state` (a new object on every canvas render) compared field by field. */
function samePartProps(a: PartViewProps, b: PartViewProps) {
  const [sa, sb] = [a.state ?? {}, b.state ?? {}];
  const fields = (o: object) => Object.keys(o) as (keyof SymbolState)[];
  return (
    a.part === b.part &&
    a.className === b.className &&
    a.bare === b.bare &&
    a.selected === b.selected &&
    String(a.loose) === String(b.loose) &&
    fields(sa).length === fields(sb).length &&
    fields(sa).every((k) => Object.is(sa[k], sb[k]))
  );
}

/**
 * A placed part: its symbol turned and flipped plus its id and main value. Memoised: the canvas
 * re-renders on every pointer move and live tick, most parts do not change.
 */
export const PartView = memo(function PartView({
  part,
  className = "",
  bare,
  loose,
  selected,
  state = {},
}: PartViewProps) {
  const pins = pinPositions(part);
  const [x, y] = part.at;
  // Hit area: the pins' bounding box, padded.
  const corners = bodyCorners(part);
  const extent = corners;
  const xs = [x - 30, x + 30, ...pins.map((q) => q[0]), ...extent.map((q) => q[0])];
  const ys = [y - 30, y + 30, ...pins.map((q) => q[1]), ...extent.map((q) => q[1])];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const designator = designatorAt(part);
  const glow = part.kind === "led" ? brightness(state.currents?.[0]) : 0;
  const color = glow > 0 ? ledColor(part) : undefined;
  return (
    <g data-part={part.id} className={`${className} ${selected ? MARKED : ""}`}>
      {color && (
        <circle
          cx={x}
          cy={y}
          r={14 + 12 * glow}
          fill={color}
          opacity={0.25 + 0.55 * glow}
          className="pointer-events-none"
          data-testid="led-glow"
          style={{ filter: `blur(${3 + 5 * glow}px)` }}
        />
      )}
      <g fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        {part.kind === "label" ? (
          <NetFlag part={part} />
        ) : (
          <g transform={`translate(${x} ${y}) ${orientTransform(part)}`}>
            <PartFrame facing={part}>
              <SymbolBody kind={part.kind} part={part} state={state} />
            </PartFrame>
          </g>
        )}
        {/* Generous invisible hit area. */}
        <rect
          data-hit-pad=""
          x={x0}
          y={y0}
          width={x1 - x0}
          height={y1 - y0}
          fill="transparent"
          stroke="none"
        />
      </g>
      {/* A ring marks each pin end that touches nothing (modules and boards draw only leads and names). */}
      <g
        className={`pointer-events-none fill-surface ${LEADED.has(part.kind) ? "" : "stroke-[var(--pin)]"}`}
        stroke={LEADED.has(part.kind) ? PIN.color : undefined}
        strokeWidth={PIN.ringStroke}
      >
        {pins.map(([px, py], i) => (loose?.[i] ?? true) && <circle key={i} cx={px} cy={py} r={PIN.ring} />)}
      </g>
      {!bare && designator && (
        <g className="select-none" textAnchor={designator.anchor}>
          <text x={designator.at[0]} y={designator.at[1]} className={ID_TEXT} fontSize={TEXT.id}>
            {part.id}
          </text>
          {designator.value && (
            <text
              x={designator.at[0]}
              y={designator.at[1] + LINE}
              className={VALUE_TEXT}
              fontSize={TEXT.value}
            >
              {designator.value}
            </text>
          )}
          {designator.slider !== undefined && <SliderMark d={designator} />}
        </g>
      )}
    </g>
  );
}, samePartProps);

/** A sensor's slider under its value: dashed track and knob (drag the part to move it). */
function SliderMark({ d }: { d: Designator }) {
  const [x0, x1, y] = sliderTrack(d);
  const x = x0 + (x1 - x0) * (d.slider ?? 0);
  return (
    <g stroke="currentColor" strokeWidth={1} data-testid="slider">
      <line x1={x0} y1={y} x2={x1} y2={y} strokeDasharray="2 2" className="stroke-muted" />
      <circle cx={x} cy={y} r={SLIDER.knob} className="fill-current" />
    </g>
  );
}

/** Drawn body beyond the pins (boards, modules), in part coordinates. */
function bodyBounds(kind: PartKind, part?: Part): [number, number, number, number] | null {
  if (BOARDS[kind]) return boardBox(BOARDS[kind]!.board, BOARDS[kind]!.art);
  if (kind === "lcd") {
    const { cols, rows } = lcdSize(part);
    return lcdBounds(cols, rows);
  }
  if (kind === "virtualTerminal") return TERMINAL_BODY;
  if (kind === "freqCounter") return [-60, -24, 40, 24];
  if (kind === "wattmeter") return [-44, -30, 44, 30];
  if (kind === "max7219") return max7219Bounds(part);
  if (kind === "tft") return tftLayout(part).board;
  if (kind === "rtc") return rtcBoard(part);
  if (kind === "glcd") return glcdLayout(part).board;
  if (kind === "oled") return oledLayout().board;
  if (kind === "hub75") return hub75Layout(part).board;
  if (
    ["lm35", "ntc", "ldr", "hcsr04", "dht", "solar", "photodiode", "pir", "gasSensor", "soilProbe"].includes(
      kind,
    )
  )
    return sensorBounds(kind, part);
  if (kind === "servo") return servoBounds(part);
  if (kind === "stepper") return STEPPER_BOUNDS;
  if (kind === "patternGen") return chipBoxBounds(PATTERN_PINS);
  if (kind === "tlp250") return chipBoxBounds(TLP250_PINS);
  return null;
}

/**
 * World units a plain symbol's strokes can reach past its pins and origin (a ground's bars reach
 * 22 below its pin, a resistor's zigzag 8 beside its leads): pad `drawnCorners` by it for ink.
 */
export const SYMBOL_REACH = 24;

/**
 * Canvas points that bound what is drawn for `part`: its origin, pins, drawn body (or net-label
 * flag and name) and its id and value text. A plain symbol's strokes reach up to `SYMBOL_REACH`
 * further; callers that need those pad the result.
 */
export function drawnCorners(part: Part): Pt[] {
  const d = designatorAt(part);
  const text = d
    ? designatorBoxes(part, d).flatMap(([x0, y0, x1, y1]): Pt[] => [
        [x0, y0],
        [x1, y1],
      ])
    : [];
  return [part.at, ...pinPositions(part), ...bodyCorners(part), ...text];
}

/**
 * Canvas corners of a part's drawn body (boards, modules) or of a net label's flag and name;
 * empty for other symbols.
 */
export function bodyCorners(part: Part): Pt[] {
  if (part.kind === "label") return flagExtent(part);
  const body = bodyBounds(part.kind, part);
  return body
    ? [body[0], body[2]].flatMap((bx) =>
        [body[1], body[3]].map((by) => addPoints(part.at, orient(part, [bx, by]))),
      )
    : [];
}
