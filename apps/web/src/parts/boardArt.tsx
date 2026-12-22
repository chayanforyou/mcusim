/**
 * Microcontroller boards (ATmega328P, STM32, ESP8266, ESP32) as outline
 * drawings in the editor's line style, laid out like the real boards:
 * outline, headers at the pin positions, connectors, MCU, ICSP, LEDs and
 * labels where the real board has them. Coordinates are mils from the
 * board's top-left corner (y down); the group transform scales them to canvas
 * units (5 mils each). Pin names are drawn from the board's pins (`boards.ts`).
 */
import type { ReactElement, ReactNode } from "react";
import type { Pt } from "@/editor/geometry";
import type { Board } from "./boards";
import { GLYPH, OUTLINE_DY, PIN, textBox, type Box } from "./outline";
import { SymbolText } from "./upright";

/** Lit colour of the on-board "L" LED. */
const LED_COLOR = "#ffb020";
/**
 * Size (mils) of the small labels in board art (LEDs, buttons, connectors,
 * chips): the pin-name size after the 0.2 scale, where the drawing has room.
 */
const LABEL = PIN.name * 5;
/** Line width (mils) of details; the board outline is thicker. */
const THIN = 6;
/** Board outline width (mils): 2.6 canvas units after the 0.2 scale. */
const EDGE = 13;

export interface ArtProps {
  board: Board;
  /** On-board "L" LED brightness, 0–1. */
  led: number;
  /** Brightness of further on-board LEDs (ESP8266 boards: GPIO16), 0–1. */
  leds?: number[];
}

/** Board pins' pads in art coordinates (mils, top-left origin, y down). */
const pinMils = (board: Board) =>
  board.pins.map((q) => {
    const [x, y] = q.pad ?? q.at;
    return { ...q, x: (x + board.origin[0]) * 5, y: board.height - (board.origin[1] - y) * 5 };
  });

/**
 * Header pins' leads (part coordinates): from the pin in to the board edge,
 * in the shared lead style (`PIN.stroke`); the pad inside stays a pad.
 */
export function BoardLeads({ board }: { board: Board }) {
  const [ox, oy] = board.origin;
  const [x0, y0, x1, y1] = [-ox, oy - board.height / 5, board.width / 5 - ox, oy];
  return (
    <g>
      {board.pins.map(({ at: [x, y], pad }, k) => {
        if (!pad) return null;
        const from: Pt = x === pad[0] ? [x, y < pad[1] ? y0 : y1] : [x < pad[0] ? x0 : x1, y];
        return (
          <line
            key={k}
            x1={x}
            y1={y}
            x2={from[0]}
            y2={from[1]}
            strokeWidth={PIN.stroke}
            stroke={PIN.color}
            data-pin-lead=""
          />
        );
      })}
    </g>
  );
}

function Frame({ board, children }: { board: Board; children: ReactNode }) {
  const [ox, oy] = board.origin;
  return (
    <g transform={`translate(${-ox} ${oy - board.height / 5}) scale(0.2)`} strokeWidth={10}>
      {children}
    </g>
  );
}

function Text({
  x,
  y,
  size = 40,
  rotate,
  anchor = "middle",
  pin,
  children,
}: {
  x: number;
  y: number;
  size?: number;
  rotate?: boolean;
  anchor?: "start" | "middle" | "end";
  /** A pin name (shared size, `PIN_NAME`). */
  pin?: boolean;
  children: ReactNode;
}) {
  return (
    <SymbolText
      x={x}
      y={y}
      fontSize={size}
      textAnchor={anchor}
      dy={OUTLINE_DY}
      stroke="none"
      turn={rotate ? -90 : undefined}
      className="fill-[var(--part)] font-mono select-none"
      data-pin-name={pin ? "" : undefined}
    >
      {children}
    </SymbolText>
  );
}

/** Outline of a component on the board. */
function Outline({ x, y, w, h, rx = 0 }: { x: number; y: number; w: number; h: number; rx?: number }) {
  return <rect x={x} y={y} width={w} height={h} rx={rx} strokeWidth={THIN} opacity={0.6} />;
}

function Dot({ x, y }: { x: number; y: number }) {
  return <circle cx={x} cy={y} r={13} className="fill-current" stroke="none" />;
}

/** Header strip around pins at `xs` on row `y`. */
function Header({ xs, y }: { xs: number[]; y: number }) {
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  return (
    <>
      <rect x={x0 - 45} y={y - 45} width={x1 - x0 + 90} height={90} rx={8} strokeWidth={THIN} opacity={0.5} />
      {xs.map((x) => (
        <Dot key={x} x={x} y={y} />
      ))}
    </>
  );
}

/** Through-hole pad: ring around the pin dot; square for pin 1. */
function Pad({ x, y, square }: { x: number; y: number; square?: boolean }) {
  return (
    <>
      {square ? (
        <rect x={x - 30} y={y - 30} width={60} height={60} strokeWidth={THIN} opacity={0.6} />
      ) : (
        <circle cx={x} cy={y} r={30} strokeWidth={THIN} opacity={0.6} />
      )}
      <Dot x={x} y={y} />
    </>
  );
}

/** 2×3 ICSP header, first pin at (x, y), pins 100 mils apart. */
function Icsp({ x, y, vertical }: { x: number; y: number; vertical?: boolean }) {
  const [cols, rows] = vertical ? [2, 3] : [3, 2];
  return (
    <>
      <Outline x={x - 50} y={y - 50} w={cols * 100} h={rows * 100} />
      {Array.from({ length: cols * rows }, (_, k) => (
        <circle
          key={k}
          cx={x + 100 * (k % cols)}
          cy={y + 100 * Math.floor(k / cols)}
          r={10}
          className="fill-current"
          stroke="none"
          opacity={0.6}
        />
      ))}
    </>
  );
}

/** SMD LED with its label; the user LED ("L", or `user`) lights with `on` (0–1). */
function Led({
  x,
  y,
  label,
  on = 0,
  user = label === "L",
  size = LABEL,
}: {
  x: number;
  y: number;
  label: string;
  on?: number;
  user?: boolean;
  /** Label size (mils), where `LABEL` does not fit. */
  size?: number;
}) {
  return (
    <>
      <rect
        x={x - 30}
        y={y - 18}
        width={60}
        height={36}
        strokeWidth={THIN}
        fill={on > 0 ? LED_COLOR : "none"}
        opacity={on > 0 ? 0.4 + 0.6 * on : 0.6}
        style={on > 0 ? { filter: `drop-shadow(0 0 ${10 + 20 * on}px ${LED_COLOR})` } : undefined}
        data-testid={user ? "board-led" : undefined}
        data-lit={(user && on > 0) || undefined}
      />
      <Text x={x + 50} y={y} size={size} anchor="start">
        {label}
      </Text>
    </>
  );
}

/** Tactile button: square with a round cap. */
function Button({ x, y, size }: { x: number; y: number; size: number }) {
  return (
    <>
      <Outline x={x - size / 2} y={y - size / 2} w={size} h={size} rx={10} />
      <circle cx={x} cy={y} r={size * 0.3} strokeWidth={THIN} opacity={0.6} />
    </>
  );
}

/** Quad flat package, turned 45° as on the Nano and Pro Mini. */
function Qfp({
  x,
  y,
  size,
  label,
  text,
}: {
  x: number;
  y: number;
  size: number;
  label: string;
  /** Marking size (mils): inside the package with a margin (along its turned axis). */
  text: number;
}) {
  const h = size / 2;
  const ticks = Array.from({ length: 6 }, (_, k) => -h + (size / 6) * (k + 0.5));
  return (
    <g transform={`rotate(45 ${x} ${y})`}>
      <path
        d={ticks
          .map(
            (d) =>
              `M${x + d} ${y - h - 22}v22M${x + d} ${y + h}v22M${x - h - 22} ${y + d}h22M${x + h} ${y + d}h22`,
          )
          .join("")}
        strokeWidth={THIN}
        opacity={0.5}
      />
      <rect x={x - h} y={y - h} width={size} height={size} strokeWidth={8} className="fill-panel" />
      <circle cx={x - h + 28} cy={y - h + 28} r={9} className="fill-current" stroke="none" />
      <Text x={x} y={y} size={text}>
        {label}
      </Text>
    </g>
  );
}

/** A text run of a board drawing (mils), as `Text` takes it. */
interface Label {
  text: string;
  x: number;
  y: number;
  size: number;
  rotate?: boolean;
  anchor: "start" | "middle" | "end";
  pin?: boolean;
}

/**
 * Pin names on boards, in mils (the art's unit, 5 mils = 1 canvas unit):
 * the shared pin-name size, and their distance from the pin's centre, the
 * pad's radius plus the shared gap (a board's pin is its header pad).
 */
const PIN_NAME = PIN.name * 5;
/**
 * Pin-name size (mils) per board: `PIN_NAME` where it fits, else the largest
 * size whose names stay clear of each other and, by `CLEAR` in
 * `boardArt.test.ts`, of the drawn features. The ESP32 DevKit keeps
 * `PIN_NAME`: its module outline crosses the inner header names at any
 * readable size (cleared only at 22), an open question for the owner. The
 * Nano goes to 46 (clear at 48) so its designator keeps a slot inside the
 * board.
 */
const NAME = {
  nano: 46,
  proMini: 39,
  bluePill: 41,
  blackPill: 38,
  nucleo: 46,
  evt: 46,
  nodemcu: 44,
  d1mini: 44,
  esp01: 41,
  esp32: PIN_NAME,
};
const PAD_R = 30;
const NAME_AT = PAD_R + PIN.gap * 5;
/** A pin-name label beside the pin at (x, y), `dx`/`dy` toward the text. */
const pinName = (
  text: string,
  x: number,
  y: number,
  anchor: Label["anchor"],
  rotate?: boolean,
  size = PIN_NAME,
): Label => ({
  text,
  x,
  y,
  size,
  anchor,
  rotate,
  pin: true,
});

/** Pin labels beside each pin, rotated: below the pins (side 1) or above (−1). */
const pinLabels = (pins: { x: number; y: number; name: string }[], side: 1 | -1, size = PIN_NAME): Label[] =>
  pins.map((p) => pinName(p.name, p.x, p.y + side * NAME_AT, side > 0 ? "end" : "start", true, size));

function Labels({ list }: { list: Label[] }) {
  return (
    <>
      {list.map(({ text, ...l }, k) => (
        <Text key={k} {...l}>
          {text}
        </Text>
      ))}
    </>
  );
}

/** A board's drawing: the art, its pin names and its name (the title block for the designator). */
export interface BoardArtDef {
  Art: (props: ArtProps) => ReactElement;
  /** Pin-name texts (mils), in the art's drawing order. */
  names: (board: Board) => Label[];
  /** The board's name as drawn (mils). */
  title: (board: Board) => Label;
  /** How far (mils) a connector or antenna overhangs the right edge. */
  right?: number;
  /** How far (mils) a connector overhangs the left edge (default 300: USB sockets, jacks). */
  left?: number;
  /** How far (mils) pin leads reach below the bottom edge. */
  below?: number;
  /**
   * Centres (part coordinates) of free board areas for the designator: one
   * for an upright block on the unturned board, one for the board turned a
   * quarter (the block then lies across the board). Found by searching the
   * drawing's estimated ink for room for the id and "no program".
   */
  slots: [Pt, Pt];
}

// ------------------------------------------------------------------ Uno

const PWM_PINS = new Set(["D3", "D5", "D6", "D9", "D10", "D11"]);
const UNO_OUTLINE = "M0 0H2640L2700 60V510L2600 610V2040L2540 2100H0Z";

const unoNames = (board: Board) => {
  const pins = pinMils(board);
  return [
    ...pinLabels(
      pins
        .filter((p) => p.y < 1000)
        .map((p) => ({ ...p, name: (PWM_PINS.has(p.name) ? "~" : "") + p.name.replace(/^D/, "") })),
      1,
    ),
    ...pinLabels(
      pins.filter((p) => p.y >= 1000),
      -1,
    ),
  ];
};
const unoTitle = (): Label => ({ text: "UNO", x: 1950, y: 1050, size: 160, anchor: "middle" });

function UnoArt({ board, led }: ArtProps) {
  const pins = pinMils(board);
  const top = pins.filter((p) => p.y < 1000);
  const bottom = pins.filter((p) => p.y >= 1000);
  const row = (xs: number[]) => [...new Set(xs)].sort((a, b) => a - b);
  // The power header also has an unconnected (NC) pin at 1.0".
  const groups = (xs: number[]) => [xs.filter((x) => x < 1800), xs.filter((x) => x > 1800)];
  return (
    <Frame board={board}>
      {/* USB-B and the barrel jack overhang the left edge. */}
      <path d={UNO_OUTLINE} strokeWidth={EDGE} className="fill-panel" />
      <Outline x={-250} y={380} w={720} h={470} rx={10} />
      <Outline x={-70} y={1670} w={590} h={360} rx={10} />
      <Text x={110} y={615} size={60}>
        USB
      </Text>
      <Text x={225} y={1850} size={60}>
        DC
      </Text>
      {[
        [550, 2000],
        [600, 100],
        [2500, 700],
        [2500, 1800],
      ].map(([x, y]) => (
        <circle key={`${x},${y}`} cx={x} cy={y} r={60} strokeWidth={THIN} opacity={0.5} />
      ))}
      <Button x={230} y={170} size={220} />
      <Text x={230} y={320} size={LABEL}>
        RESET
      </Text>
      {/* Regulator, capacitors, crystal and the USB interface chip. */}
      <Outline x={640} y={1700} w={220} h={170} />
      {[620, 860].map((x) => (
        <circle key={x} cx={x} cy={1450} r={100} strokeWidth={THIN} opacity={0.5} />
      ))}
      <Outline x={620} y={930} w={290} h={120} rx={55} />
      <Outline x={950} y={580} w={210} h={210} />
      <Icsp x={1550} y={400} />
      {/* ATmega328P, DIP-28. */}
      <path
        d={Array.from({ length: 14 }, (_, k) => 1200 + 100 * k)
          .map((x) => `M${x} 1310v50M${x} 1640v50`)
          .join("")}
        strokeWidth={THIN * 2}
        opacity={0.5}
      />
      <rect x={1150} y={1360} width={1400} height={280} rx={10} className="fill-panel" />
      <path d="M1150 1460A40 40 0 0 1 1150 1540" strokeWidth={THIN} />
      <Text x={1850} y={1500} size={60}>
        ATmega328P
      </Text>
      <Icsp x={2450} y={950} vertical />
      <Text x={2360} y={1050} size={LABEL} rotate>
        ICSP
      </Text>
      <Led x={1250} y={480} label="L" on={led} />
      <Led x={1250} y={590} label="TX" />
      <Led x={1250} y={700} label="RX" />
      <Led x={2250} y={560} label="ON" />
      <Labels list={[unoTitle()]} />
      {/* Headers and their labels. */}
      {groups(row(top.map((p) => p.x))).map((xs) => (
        <Header key={xs[0]} xs={xs} y={100} />
      ))}
      {groups(row([...bottom.map((p) => p.x), 1000])).map((xs) => (
        <Header key={xs[0]} xs={xs} y={2000} />
      ))}
      <Labels list={unoNames(board)} />
      <Text x={1000} y={1920} size={LABEL} rotate anchor="start">
        NC
      </Text>
      <Text x={2200} y={330} size={LABEL}>
        DIGITAL (PWM~)
      </Text>
      <Text x={1350} y={1740} size={LABEL}>
        POWER
      </Text>
      <Text x={2150} y={1770} size={LABEL}>
        ANALOG IN
      </Text>
    </Frame>
  );
}

// ------------------------------------------------------------------ Nano

/** Pin names of a board with two rows: below the top row, above the bottom one. */
const twoRows = (board: Board, size = PIN_NAME) => {
  const pins = pinMils(board);
  return [
    ...pinLabels(
      pins.filter((p) => p.y < board.height / 2),
      1,
      size,
    ),
    ...pinLabels(
      pins.filter((p) => p.y >= board.height / 2),
      -1,
      size,
    ),
  ];
};
const nanoNames = (board: Board) => twoRows(board, NAME.nano);
const nanoTitle = (): Label => ({ text: "NANO", x: 1135, y: 480, size: LABEL, anchor: "middle" });

function NanoArt({ board, led }: ArtProps) {
  const pins = pinMils(board);
  const firstX = Math.min(...pins.map((p) => p.x));
  return (
    <Frame board={board}>
      <rect width={board.width} height={board.height} rx={20} strokeWidth={EDGE} className="fill-panel" />
      <Outline x={-70} y={235} w={330} h={260} rx={14} />
      <Text x={95} y={365} size={LABEL}>
        USB
      </Text>
      <Button x={460} y={365} size={150} />
      <Qfp x={820} y={365} size={240} label="ATmega328P" text={36} />
      <Outline x={1080} y={320} w={110} h={90} rx={20} />
      <Led x={1250} y={225} label="L" on={led} size={53} />
      <Led x={1250} y={300} label="PWR" />
      <Led x={1250} y={430} label="TX" />
      <Led x={1250} y={505} label="RX" size={34} />
      <Icsp x={1500} y={265} vertical />
      {pins.map((p, k) => (
        <Pad key={k} x={p.x} y={p.y} square={p.x === firstX && p.y > board.height / 2} />
      ))}
      <Labels list={[...nanoNames(board), nanoTitle()]} />
    </Frame>
  );
}

// ------------------------------------------------------------------ Pro Mini

const proMiniNames = (board: Board): Label[] => {
  const pins = pinMils(board);
  const ftdi = pins.filter((p) => p.x < 100);
  const rows = pins.filter((p) => p.x >= 100);
  const inner = rows.filter((p) => p.y >= 100 && p.y <= board.height - 100);
  return [
    ...pinLabels(
      rows.filter((p) => p.y < 100),
      1,
      NAME.proMini,
    ),
    ...pinLabels(
      rows.filter((p) => p.y > board.height - 100),
      -1,
      NAME.proMini,
    ),
    ...inner.map((p) =>
      pinName(p.name, p.x, p.y + NAME_AT + (NAME.proMini * GLYPH.ascent) / 2, "middle", false, NAME.proMini),
    ),
    ...ftdi.map((p) => pinName(p.name, p.x + NAME_AT, p.y, "start", false, NAME.proMini)),
  ];
};
const proMiniTitle = (): Label => ({ text: "PRO MINI", x: 430, y: 490, size: 30, anchor: "middle" });

function ProMiniArt({ board, led }: ArtProps) {
  const pins = pinMils(board);
  const ftdi = pins.filter((p) => p.x < 100);
  return (
    <Frame board={board}>
      <rect width={board.width} height={board.height} rx={16} strokeWidth={EDGE} className="fill-panel" />
      <Button x={430} y={380} size={150} />
      <Outline x={370} y={215} w={120} h={60} rx={14} />
      <Qfp x={1050} y={470} size={190} label="ATmega328P" text={190 / 8} />
      <Outline x={1250} y={250} w={110} h={70} />
      <Led x={1270} y={420} label="PWR" size={38} />
      <Led x={1270} y={480} label="L" on={led} />
      {pins.map((p, k) => (
        <Pad key={k} x={p.x} y={p.y} square={p === ftdi[0]} />
      ))}
      <Labels list={[...proMiniNames(board), proMiniTitle()]} />
    </Frame>
  );
}

// ------------------------------------------------------------------ STM32 pills

const pillNames =
  (size: number) =>
  (board: Board): Label[] => {
    const pins = pinMils(board);
    const rows = pins.filter((p) => p.x >= 100);
    return [
      ...pinLabels(
        rows.filter((p) => p.y < board.height / 2),
        1,
        size,
      ),
      ...pinLabels(
        rows.filter((p) => p.y >= board.height / 2),
        -1,
        size,
      ),
      ...pins.filter((p) => p.x < 100).map((p) => pinName(p.name, p.x + NAME_AT, p.y, "start", false, size)),
    ];
  };
const pillTitle = (black: boolean) => (): Label => ({
  text: black ? "BLACK PILL" : "BLUE PILL",
  x: 1720,
  y: 450,
  size: LABEL,
  anchor: "middle",
});

function PillArt({ board, led, black = false }: ArtProps & { black?: boolean }) {
  const pins = pinMils(board);
  const swd = pins.filter((p) => p.x < 100);
  return (
    <Frame board={board}>
      <rect width={board.width} height={board.height} rx={24} strokeWidth={EDGE} className="fill-panel" />
      {/* USB connector overhanging the right edge. */}
      <Outline x={2040} y={330} w={210} h={240} rx={black ? 60 : 14} />
      <Text x={2140} y={450} size={53}>
        USB
      </Text>
      <Qfp x={1150} y={450} size={260} label={black ? "STM32F401" : "STM32F103"} text={40} />
      <Outline x={720} y={400} w={170} h={90} rx={40} />
      <Text x={805} y={540} size={LABEL}>
        {black ? "25MHz" : "8MHz"}
      </Text>
      {black ? (
        <>
          <Button x={500} y={330} size={110} />
          <Text x={570} y={330} size={LABEL} anchor="start">
            BOOT0
          </Text>
          <Button x={500} y={570} size={110} />
          <Text x={570} y={570} size={LABEL} anchor="start">
            NRST
          </Text>
          <Button x={1620} y={570} size={110} />
          <Text x={1690} y={570} size={LABEL} anchor="start">
            KEY
          </Text>
        </>
      ) : (
        <>
          <Icsp x={460} y={360} vertical />
          <Text x={630} y={460} size={35} anchor="start">
            BOOT
          </Text>
          <Button x={1620} y={560} size={120} />
        </>
      )}
      <Led x={1560} y={330} label="PWR" />
      <Led x={1800} y={330} label="PC13" on={led} user />
      {pins.map((p, k) => (
        <Pad key={k} x={p.x} y={p.y} square={p === swd[0]} />
      ))}
      <Labels list={[...pillNames(black ? NAME.blackPill : NAME.bluePill)(board), pillTitle(black)()]} />
    </Frame>
  );
}

// ------------------------------------------------------------------ Nucleo-64

/** What the board prints beside a connector pin besides its name (UM1724 figure 3). */
const NUCLEO_ALSO: Record<string, string> = {
  D15: "SCL/",
  D14: "SDA/",
  D13: "SCK/",
  D12: "MISO/",
  D11: "PWM/MOSI/",
  D10: "PWM/CS/",
  D9: "PWM/",
  D6: "PWM/",
  D5: "PWM/",
  D3: "PWM/",
  D1: "TX/",
  D0: "RX/",
};
const nucleoNames = (board: Board): Label[] =>
  pinMils(board).map((p) => {
    const left = p.x < board.width / 2;
    const text = (NUCLEO_ALSO[p.name] ?? "") + p.name;
    return pinName(text, p.x + (left ? 60 : -60), p.y, left ? "start" : "end", false, NAME.nucleo);
  });
const nucleoTitle = (): Label => ({
  text: "NUCLEO-F446RE",
  x: 990,
  y: 2150,
  size: 70,
  anchor: "middle",
});

/** Pin rows at `x`, from `y` down, `cols` wide: round pads, the first one square. */
function PadBlock({ x, y, rows, cols = 1 }: { x: number; y: number; rows: number; cols?: number }) {
  return (
    <>
      <Outline x={x - 50} y={y - 50} w={100 * cols} h={100 * rows} />
      <g strokeWidth={THIN} opacity={0.5}>
        {Array.from({ length: rows * cols }, (_, k) => {
          const [cx, cy] = [x + 100 * (k % cols), y + 100 * Math.floor(k / cols)];
          return k ? (
            <circle key={k} cx={cx} cy={cy} r={32} />
          ) : (
            <rect key={k} x={cx - 32} y={cy - 32} width={64} height={64} />
          );
        })}
      </g>
    </>
  );
}

/** Square chip with `n` leads a side. */
function Quad({ x, y, size, n }: { x: number; y: number; size: number; n: number }) {
  const h = size / 2;
  const legs = Array.from({ length: n }, (_, k) => -h + (size / n) * (k + 0.5));
  return (
    <>
      <path
        d={legs
          .map(
            (d) =>
              `M${x + d} ${y - h - 60}v60M${x + d} ${y + h}v60M${x - h - 60} ${y + d}h60M${x + h} ${y + d}h60`,
          )
          .join("")}
        strokeWidth={THIN}
        opacity={0.5}
      />
      <rect x={x - h} y={y - h} width={size} height={size} strokeWidth={8} className="fill-panel" />
    </>
  );
}

/** A two-pad crystal can, upright or lying. */
function Crystal({ x, y, w, h }: { x: number; y: number; w: number; h: number }) {
  const [dx, dy] = w > h ? [w / 4, 0] : [0, h / 4];
  return (
    <>
      <Outline x={x - w / 2} y={y - h / 2} w={w} h={h} rx={Math.min(w, h) / 2} />
      {[-1, 1].map((s) => (
        <circle key={s} cx={x + s * dx} cy={y + s * dy} r={32} strokeWidth={THIN} opacity={0.5} />
      ))}
    </>
  );
}

/** Small two-ended parts: [x, y] of the left end cap. */
const chipParts = (at: Pt[]) =>
  at.map(([x, y]) => `M${x} ${y}h32v44h-32zM${x + 60} ${y}h32v44h-32z`).join("");
/** Placed by eye after the figure; not every resistor and capacitor is drawn. */
const NUCLEO_CHIPS = chipParts([
  [1040, 50],
  [1040, 130],
  [1040, 210],
  [1040, 280],
  [1320, 530],
  [1590, 530],
  [1360, 1040],
  [1390, 1440],
  [1390, 1490],
  [1060, 1660],
  [620, 1720],
  [530, 1410],
  [530, 1470],
]);

/** Board edge below the break-off slots, with the lower tab. */
const NUCLEO_EDGE = "M0 0H2160V2110A78 78 0 0 1 2082 2188H1610L1536 2260H233L160 2188H78A78 78 0 0 1 0 2110Z";

/**
 * NUCLEO-F446RE, laid out as the lower part of UM1724 Rev 17 figure 3
 * (positions within about 20 mils) without its ST morpho headers: the
 * ARDUINO connectors at the sides, buttons and supply at the top, the MCU
 * in the middle and the crystals below it.
 */
function NucleoArt({ board, led }: ArtProps) {
  const pins = pinMils(board);
  const label = (x: number, y: number, text: string, size = LABEL, rotate = false) => (
    <Text key={text} x={x} y={y} size={size} rotate={rotate}>
      {text}
    </Text>
  );
  return (
    <Frame board={board}>
      <path d={NUCLEO_EDGE} strokeWidth={EDGE} className="fill-panel" />
      <path d={NUCLEO_CHIPS} strokeWidth={THIN} opacity={0.45} />
      {[
        [127, 110],
        [2036, 110],
        [1660, 2080],
      ].map(([x, y]) => (
        <circle key={x} cx={x} cy={y} r={62} strokeWidth={THIN} opacity={0.5} />
      ))}
      <Button x={755} y={170} size={250} />
      {label(490, 80, "USER")}
      {label(490, 160, "B1")}
      <Button x={1410} y={170} size={250} />
      {label(1670, 80, "RESET")}
      {label(1670, 160, "B2")}
      {/* Supply: diode, capacitor, regulator, jumpers and LEDs. */}
      <Outline x={430} y={360} w={210} h={60} />
      <Outline x={430} y={460} w={210} h={160} />
      {[340, 435, 530].map((y) => (
        <Outline key={y} x={690} y={y} w={85} h={50} />
      ))}
      <Outline x={795} y={320} w={110} h={290} />
      <Outline x={940} y={390} w={100} h={120} />
      <PadBlock x={1006} y={640} rows={1} cols={2} />
      {label(1055, 735, "IDD")}
      <PadBlock x={1410} y={395} rows={1} cols={3} />
      {label(1290, 395, "E5V", 40, true)}
      {label(1730, 395, "U5V", 40, true)}
      <Led x={550} y={770} label="LD3" />
      <Led x={1420} y={720} label="LD2" on={led} user />
      {/* STM32F446RE, LQFP-64, with its corner bars. */}
      <Quad x={980} y={1310} size={400} n={16} />
      <Text x={980} y={1275} size={64}>
        STM32
      </Text>
      <Text x={980} y={1355} size={64}>
        F446RE
      </Text>
      {[
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ].map(([sx, sy]) => (
        <rect
          key={`${sx}${sy}`}
          x={-55}
          y={-25}
          width={110}
          height={50}
          strokeWidth={THIN}
          opacity={0.5}
          transform={`translate(${980 + 235 * sx} ${1310 + 235 * sy}) rotate(${sx * sy > 0 ? 45 : -45})`}
        />
      ))}
      <Outline x={1360} y={1110} w={160} h={90} />
      <Outline x={1360} y={1210} w={160} h={90} />
      <Outline x={340} y={1850} w={330} h={160} />
      {label(505, 1930, "X2")}
      <Crystal x={915} y={1890} w={420} h={160} />
      {label(1200, 1890, "X3")}
      {/* ARDUINO connectors. */}
      {[
        [130, 670, 8],
        [130, 1570, 6],
        [2030, 270, 10],
        [2030, 1370, 8],
      ].map(([x, y, n]) => (
        <Outline key={`${x},${y}`} x={x - 50} y={y - 50} w={100} h={100 * n} />
      ))}
      {pins.map((p, k) => (
        <Dot key={k} x={p.x} y={p.y} />
      ))}
      {label(130, 2148, "CN8", 40)}
      {label(2030, 2148, "CN9", 40)}
      <Labels list={[...nucleoNames(board), nucleoTitle()]} />
    </Frame>
  );
}

// ------------------------------------------------------------------ CH32V003 EVT

/** Names outside the outer columns and inside the inner ones, as printed on the board. */
const evtNames = (board: Board): Label[] =>
  pinMils(board).map((p) => {
    const toLeft = p.x === 250 || p.x === 1650;
    return pinName(p.name, p.x + (toLeft ? -60 : 60), p.y, toLeft ? "end" : "start", false, NAME.evt);
  });
const evtTitle = (): Label => ({ text: "CH32V003F4P6 EVT", x: 1000, y: 2250, size: 70, anchor: "middle" });

/** Resistors and capacitors, placed by eye; not every one is drawn. */
const EVT_CHIPS = chipParts([
  [830, 440],
  [830, 510],
  [960, 440],
  [960, 510],
  [1160, 420],
  [1160, 500],
  [640, 1080],
  [640, 1160],
  [640, 1660],
  [640, 1740],
  [1300, 1580],
  [790, 1960],
  [920, 1960],
  [1050, 1960],
  [1180, 1960],
]);

/** CH32V003F4P6-R0-1v1, laid out after WCH's photo of the board. */
function EvtArt({ board, led, leds = [] }: ArtProps) {
  const label = (x: number, y: number, text: string, size = LABEL) => (
    <Text key={text} x={x} y={y} size={size}>
      {text}
    </Text>
  );
  const legs = Array.from({ length: 10 }, (_, k) => 797 + 45 * k);
  return (
    <Frame board={board}>
      <rect width={board.width} height={board.height} rx={24} strokeWidth={EDGE} className="fill-panel" />
      <path d={EVT_CHIPS} strokeWidth={THIN} opacity={0.45} />
      {/* USB-C (power only), the power switch and the reset button. */}
      <Outline x={800} y={0} w={400} h={350} rx={30} />
      {label(1000, 175, "USB", 60)}
      <Outline x={150} y={100} w={440} h={190} rx={10} />
      <Outline x={200} y={150} w={240} h={90} />
      <Outline x={320} y={150} w={120} h={90} />
      {label(370, 50, "S2")}
      {label(230, 345, "OFF", 44)}
      {label(430, 345, "ON", 44)}
      <Outline x={1400} y={100} w={300} h={190} rx={10} />
      <circle cx={1550} cy={195} r={60} strokeWidth={THIN} opacity={0.6} />
      {label(1550, 50, "S1")}
      {label(1550, 340, "RST", 44)}
      {/* Fuse, input capacitor and the 3.3 V regulator. */}
      <Outline x={440} y={410} w={110} h={55} />
      <Outline x={360} y={510} w={190} h={90} />
      <Outline x={600} y={600} w={110} h={90} />
      <Led x={850} y={640} label="PWR" />
      <Led x={1310} y={440} label="LED2" on={leds[0] ?? 0} />
      <Led x={1310} y={520} label="LED1" on={led} user />
      {/* CH32V003F4P6, TSSOP-20. */}
      <path d={legs.map((x) => `M${x} 1130v50M${x} 1460v50`).join("")} strokeWidth={THIN * 2} opacity={0.5} />
      <rect x={765} y={1180} width={470} height={280} strokeWidth={8} className="fill-panel" />
      <circle cx={805} cy={1420} r={12} className="fill-current" stroke="none" />
      {label(1000, 1285, "CH32V003", 64)}
      {label(1000, 1365, "F4P6", 64)}
      <Outline x={870} y={1660} w={260} h={190} rx={12} />
      {label(1000, 1755, "24 MHz", 50)}
      {/* Headers: P1 and P2 at the sides, P4 for the LEDs. */}
      <Outline x={200} y={650} w={200} h={1400} />
      <Outline x={1600} y={650} w={200} h={1400} />
      <Outline x={1600} y={450} w={200} h={200} />
      {pinMils(board).map((p, k) => (
        <Pad key={k} x={p.x} y={p.y} square={k === 0 || k === 15} />
      ))}
      {label(300, 2100, "P1", 44)}
      {label(1700, 2100, "P2", 44)}
      <Labels list={[...evtNames(board), evtTitle()]} />
    </Frame>
  );
}

// ------------------------------------------------------------------ ESP8266 boards

/** ESP-12 module (16 × 24 mm): metal shield and PCB antenna toward `x + 945`. */
function Esp12({ x, y, label }: { x: number; y: number; label: string }) {
  // Meander antenna: four legs ending inside the module.
  const zig = Array.from({ length: 4 }, (_, k) => `h55v${k % 2 ? -440 : 440}`).join("");
  return (
    <>
      <Outline x={x} y={y} w={945} h={630} rx={16} />
      <rect x={x + 40} y={y + 40} width={560} height={550} rx={12} strokeWidth={8} className="fill-panel" />
      <Text x={x + 320} y={y + 280} size={56}>
        {label}
      </Text>
      <Text x={x + 320} y={y + 360} size={LABEL}>
        ESP8266
      </Text>
      <path d={`M${x + 650} ${y + 535}V${y + 95}${zig}`} strokeWidth={THIN} opacity={0.5} fill="none" />
    </>
  );
}

const espNames = (size: number) => (board: Board) => twoRows(board, size);
const espTitle = (mini: boolean) => (): Label =>
  mini
    ? { text: "D1 mini", x: 250, y: 690, size: 32, anchor: "start" }
    : { text: "NodeMCU", x: 700, y: 720, size: LABEL, anchor: "middle" };

function EspArt({ board, led, leds = [], mini = false }: ArtProps & { mini?: boolean }) {
  const pins = pinMils(board);
  const w = board.width;
  return (
    <Frame board={board}>
      <rect width={w} height={board.height} rx={40} strokeWidth={EDGE} className="fill-panel" />
      {/* Micro-USB connector overhanging the left edge. */}
      <Outline x={-40} y={380} w={210} h={240} rx={20} />
      <Text x={65} y={500} size={LABEL}>
        USB
      </Text>
      <Esp12 x={w - 960} y={185} label={mini ? "ESP-12F" : "ESP-12E"} />
      <Led x={w - 850} y={665} label="D4" on={led} user />
      {mini ? (
        <>
          <Button x={280} y={300} size={110} />
          <Text x={280} y={410} size={LABEL}>
            RESET
          </Text>
        </>
      ) : (
        <>
          <Button x={290} y={290} size={110} />
          <Text x={290} y={400} size={LABEL}>
            RST
          </Text>
          <Button x={290} y={710} size={110} />
          <Text x={290} y={600} size={LABEL}>
            FLASH
          </Text>
          <Outline x={520} y={400} w={200} h={200} rx={10} />
          <Text x={620} y={500} size={50}>
            CP2102
          </Text>
          <Led x={480} y={250} label="D0" on={leds[0] ?? 0} />
        </>
      )}
      {pins.map((p, k) => (
        <Pad key={k} x={p.x} y={p.y} />
      ))}
      <Labels list={[...espNames(mini ? NAME.d1mini : NAME.nodemcu)(board), espTitle(mini)()]} />
    </Frame>
  );
}

/**
 * ESP32 DevKit V1: micro-USB at the left, EN and BOOT buttons, the USB-UART
 * bridge, and the ESP-WROOM-32 module (18 × 25.5 mm, its antenna slightly
 * past the right edge); the blue LED is on GPIO2, the red one shows power.
 */
const esp32Title = (board: Board): Label => ({
  text: "ESP-WROOM-32",
  x: board.width - 580,
  y: 460,
  size: LABEL,
  anchor: "middle",
});

function Esp32Art({ board, led }: ArtProps) {
  const pins = pinMils(board);
  const w = board.width;
  const zig = Array.from({ length: 5 }, (_, k) => `h45v${k % 2 ? -560 : 560}`).join("");
  return (
    <Frame board={board}>
      <rect width={w} height={board.height} rx={40} strokeWidth={EDGE} className="fill-panel" />
      <Outline x={-40} y={380} w={210} h={240} rx={20} />
      <Text x={65} y={500} size={LABEL}>
        USB
      </Text>
      <Button x={300} y={260} size={110} />
      <Text x={300} y={370} size={LABEL}>
        EN
      </Text>
      <Button x={300} y={740} size={110} />
      <Text x={300} y={630} size={LABEL}>
        BOOT
      </Text>
      <Outline x={480} y={410} w={180} h={180} rx={10} />
      <Text x={570} y={500} size={44}>
        CP2102
      </Text>
      <Led x={760} y={300} label="PWR" />
      <Led x={760} y={700} label="D2" on={led} user />
      {/* ESP-WROOM-32: shield can, then the antenna. */}
      <Outline x={w - 940} y={145} w={1000} h={710} rx={12} />
      <rect x={w - 910} y={175} width={660} height={650} rx={10} strokeWidth={8} className="fill-panel" />
      <Labels list={[esp32Title(board)]} />
      <Text x={w - 580} y={540} size={LABEL}>
        ESP32-D0WDQ6
      </Text>
      <path d={`M${w - 210} 780V220${zig}`} strokeWidth={THIN} opacity={0.5} fill="none" />
      {pins.map((p, k) => (
        <Pad key={k} x={p.x} y={p.y} />
      ))}
      <Labels list={espNames(NAME.esp32)(board)} />
    </Frame>
  );
}

/**
 * ESP-01 / ESP-01S, portrait: the meander antenna at the top, the crystal and
 * small passives, the ESP8266EX and the SOIC flash, the LEDs (ESP-01: power
 * and TX; ESP-01S: the blue LED on GPIO2), and a boxed name strip over the
 * six terminals, whose leads leave the bottom edge. Placed by eye, not
 * measured; the free area right of the chip takes the designator.
 */
const esp01Names = (board: Board): Label[] =>
  pinMils(board).map((p) => pinName(p.name, p.x, board.height - PIN.gap * 5, "start", true, NAME.esp01));
const esp01Title = (s: boolean) => (): Label => ({
  text: s ? "ESP-01S" : "ESP-01",
  x: 300,
  y: 750,
  size: LABEL,
  anchor: "middle",
});

function Esp01Art({ board, led, s = false }: ArtProps & { s?: boolean }) {
  const pins = pinMils(board);
  const zig = Array.from({ length: 9 }, (_, k) => `h55v${k % 2 ? -170 : 170}`).join("");
  return (
    <Frame board={board}>
      {pins.map((p) => (
        <line
          key={p.x}
          x1={p.x}
          y1={p.y}
          x2={p.x}
          y2={board.height}
          strokeWidth={PIN.stroke * 5}
          stroke={PIN.color}
          data-pin-lead=""
        />
      ))}
      <rect width={board.width} height={board.height} rx={20} strokeWidth={EDGE} className="fill-panel" />
      <path d={`M55 230V60${zig}`} strokeWidth={THIN} opacity={0.5} fill="none" />
      <Outline x={60} y={255} w={130} h={50} rx={24} />
      {[260, 330, 400].map((x) => (
        <Outline key={x} x={x} y={260} w={40} h={30} />
      ))}
      <rect x={50} y={350} width={220} height={220} rx={8} strokeWidth={8} className="fill-panel" />
      <Text x={160} y={460} size={46}>
        ESP8266
      </Text>
      <Outline x={330} y={380} w={120} h={90} rx={8} />
      <Text x={390} y={425} size={34}>
        FLASH
      </Text>
      {s ? (
        <Led x={90} y={680} label="IO2" on={led} user />
      ) : (
        <>
          <Led x={90} y={680} label="PWR" />
          <Led x={330} y={680} label="TX" on={led} user />
        </>
      )}
      <Labels list={[esp01Title(s)()]} />
      <Outline x={20} y={830} w={560} h={160} rx={10} />
      <Labels list={esp01Names(board)} />
      {pins.map((p) => (
        <Dot key={p.x} x={p.x} y={p.y} />
      ))}
    </Frame>
  );
}

/** Each board kind's drawing (see `BoardArtDef`). */
export const BOARD_ARTS = {
  uno: {
    Art: UnoArt,
    names: unoNames,
    title: unoTitle,
    slots: [
      [-229, -15],
      [-245, 1],
    ],
  },
  nano: {
    Art: NanoArt,
    names: nanoNames,
    title: nanoTitle,
    slots: [
      [-64, -27],
      [-106, -3],
    ],
  },
  proMini: {
    Art: ProMiniArt,
    names: proMiniNames,
    title: proMiniTitle,
    slots: [
      [-32, 16],
      [-119, -1],
    ],
  },
  bluePill: {
    Art: (props: ArtProps) => <PillArt {...props} />,
    names: pillNames(NAME.bluePill),
    title: pillTitle(false),
    right: 50,
    slots: [
      [-76, -25],
      [-176, 0],
    ],
  },
  blackPill: {
    Art: (props: ArtProps) => <PillArt {...props} black />,
    names: pillNames(NAME.blackPill),
    title: pillTitle(true),
    right: 50,
    slots: [
      [-117, 0],
      [-176, 0],
    ],
  },
  nucleoF446: {
    Art: NucleoArt,
    names: nucleoNames,
    title: nucleoTitle,
    left: 0,
    slots: [
      [65, 60],
      [70, 200],
    ],
  },
  ch32v003evt: {
    Art: EvtArt,
    names: evtNames,
    title: evtTitle,
    left: 0,
    slots: [
      [0, -35],
      [74, -10],
    ],
  },
  nodemcu: {
    Art: (props: ArtProps) => <EspArt {...props} />,
    names: espNames(NAME.nodemcu),
    title: espTitle(false),
    slots: [
      [44, -23],
      [-173, -57],
    ],
  },
  d1mini: {
    Art: (props: ArtProps) => <EspArt {...props} mini />,
    names: espNames(NAME.d1mini),
    title: espTitle(true),
    slots: [
      [89, -75],
      [-125, -57],
    ],
  },
  esp01: {
    Art: (props: ArtProps) => <Esp01Art {...props} />,
    names: esp01Names,
    title: esp01Title(false),
    left: 0,
    below: 115,
    slots: [
      [77, -108],
      [95, -125],
    ],
  },
  esp01s: {
    Art: (props: ArtProps) => <Esp01Art {...props} s />,
    names: esp01Names,
    title: esp01Title(true),
    left: 0,
    below: 115,
    slots: [
      [77, -108],
      [95, -125],
    ],
  },
  esp32: {
    Art: Esp32Art,
    names: espNames(NAME.esp32),
    title: esp32Title,
    right: 60,
    slots: [
      [-33, 4],
      [-193, -57],
    ],
  },
} satisfies Record<string, BoardArtDef>;

/** A board's outline in part coordinates [x0, y0, x1, y1], with what overhangs its edges and the pins' leads and rings. */
export function boardBox(board: Board, art?: BoardArtDef): Box {
  const [ox, oy] = board.origin;
  const xs = board.pins.map((q) => q.at[0]);
  const ys = board.pins.map((q) => q.at[1]);
  return [
    Math.min(-ox - (art?.left ?? 300) / 5, ...xs.map((x) => x - PIN.ring)),
    Math.min(oy - board.height / 5, ...ys.map((y) => y - PIN.ring)),
    Math.max((board.width + (art?.right ?? 0)) / 5 - ox, ...xs.map((x) => x + PIN.ring)),
    Math.max(oy + (art?.below ?? 0) / 5, ...ys.map((y) => y + PIN.ring)),
  ];
}

/** Box of a label (mils) in part coordinates. */
function labelBox(board: Board, l: Label): Box {
  const [x0, y0, x1, y1] = textBox(l.x, l.y, l.text, l.size, {
    anchor: l.anchor,
    turn: l.rotate ? -90 : 0,
    dy: OUTLINE_DY * l.size,
  });
  const [ox, oy] = board.origin;
  const dy = oy - board.height / 5;
  return [x0 / 5 - ox, y0 / 5 + dy, x1 / 5 - ox, y1 / 5 + dy];
}

/**
 * Estimated boxes (part coordinates) of a board's pin names and of its name,
 * the title block the designator sits beside (see `boardDesignator`).
 */
export function boardInk(board: Board, art: BoardArtDef): { names: Box[]; title: Box[] } {
  return {
    names: art.names(board).map((l) => labelBox(board, l)),
    title: [labelBox(board, art.title(board))],
  };
}
