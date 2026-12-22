/**
 * Real-time clock modules on I2C (engine chips `ds1307`, `ds3231`): the
 * "Tiny RTC" DS1307 board (27 × 28 mm, drawn 20.32 mm high to stay compact)
 * and the ZS-042 DS3231 board (38 × 22 mm), as outlines at scale
 * (0.1" = 20) with their header on the left: the Tiny RTC's 7-pin header SQ DS
 * SCL SDA VCC GND BAT (DS: the unfitted DS18B20's data, BAT: the coin cell;
 * neither is modelled) and the ZS-042's 6-pin header 32K SQW SCL SDA VCC GND.
 * Both orders are de-facto: Last Minute Engineers' DS1307 and DS3231 pinouts,
 * mcauser/micropython-tinyrtc-i2c (Tiny RTC) and esp32.co.uk (ZS-042) agree.
 * The clock starts at the computer's local time when the run
 * starts (`stampClock`), or at a time set on the part.
 *
 * Assumed: the module's supply draw is a fixed 1.5 mA (VCC to GND); SDA,
 * SQW and 32K are open drain, so they need pull-ups (the boards' own 4.7 kΩ
 * pull-ups on SCL/SDA are included when VCC is wired).
 */
import type { Netlist, ElementSpec } from "@/engine/protocol";
import type { Part } from "@/editor/model";
import type { Pt } from "@/editor/geometry";
import { PIN, PinRow } from "./outline";
import type { PartDef } from "./registry";
import { SymbolText } from "./upright";

const UNITS_PER_MM = 20 / 2.54;

export const RTC_TYPES = [
  {
    name: "ds1307",
    title: "DS1307 (Tiny RTC)",
    pins: ["SQ", "DS", "SCL", "SDA", "VCC", "GND", "BAT"],
    board: [27, 20.32],
  },
  {
    name: "ds3231",
    title: "DS3231 (ZS-042)",
    pins: ["32K", "SQW", "SCL", "SDA", "VCC", "GND"],
    board: [38, 22],
  },
];

export const rtcType = (p?: Part) => RTC_TYPES.find((t) => t.name === p?.model) ?? RTC_TYPES[0];

/** Header pins down the left edge, pin 1 at the origin. */
export const rtcPins = (p?: Part): Pt[] => rtcType(p).pins.map((_, k): Pt => [0, 20 * k]);

/** Board outline [x0, y0, x1, y1]. */
export function rtcBoard(p?: Part): [number, number, number, number] {
  const t = rtcType(p);
  const [w, h] = t.board.map((v) => v * UNITS_PER_MM);
  const mid = (20 * (t.pins.length - 1)) / 2;
  return [PIN.lead, mid - h / 2, PIN.lead + w, mid + h / 2];
}

/** Seconds since 1970 of local time `ms` (Date.now()). */
export const localSeconds = (ms: number) => ms / 1000 - new Date(ms).getTimezoneOffset() * 60;

/** `netlist` with every RTC set to the computer's clock (START 0) started at local time `ms`. */
export function stampClock(netlist: Netlist, ms: number): Netlist {
  const clock = (element: ElementSpec): ElementSpec =>
    element.kind === "logic" && /^ds(1307|3231)$/i.test(element.chip) && !element.model?.START
      ? { ...element, model: { ...element.model, START: localSeconds(ms) } }
      : element;
  return { ...netlist, elements: netlist.elements.map(clock) };
}

/** "YYYY-MM-DD hh:mm:ss" → seconds since 1970 (as local time); null if it is not one. */
export function parseClock(text: string): number | null {
  const m = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/.exec(text);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((v) => Number(v ?? 0));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59 || y < 2000 || y > 2199)
    return null;
  return Date.UTC(y, mo - 1, d, h, mi, s) / 1000;
}

export const rtc: PartDef = {
  kind: "rtc",
  label: "RTC module (I2C)",
  prefix: "RTC",
  openPins: true,
  pins: rtcPins,
  pinNames: (part) => rtcType(part).pins,
  types: RTC_TYPES.map(({ name, title }) => ({ name, title })),
  params: [{ key: "temp", name: "Temperature (DS3231)", unit: "°C", default: 25 }],
  text: {
    name: "Start time",
    default: "",
    hint: "Empty: the computer's clock when the run starts. Or YYYY-MM-DD hh:mm:ss",
    validate: (t) =>
      t.trim() === "" || parseClock(t) !== null ? null : "use YYYY-MM-DD hh:mm:ss (years 2000–2199)",
  },
  summary: (part) => rtcType(part).title,
  toElements: (part, nets, { open }) => {
    const t = rtcType(part);
    const pin = (name: string) => {
      const k = t.pins.indexOf(name);
      return open.includes(k) ? "" : nets[k];
    };
    const start = parseClock(part.text ?? "") ?? 0;
    const ds3231 = t.name === "ds3231";
    const [vcc, gnd] = [pin("VCC"), pin("GND")];
    const out: ElementSpec[] = [
      {
        kind: "logic",
        id: part.id,
        chip: t.name,
        pins: [pin("SCL"), pin("SDA"), pin(ds3231 ? "SQW" : "SQ"), ...(ds3231 ? [pin("32K")] : [])],
        model: { START: start, TEMP: part.params.temp },
        // VCC and GND both wired: the chip runs from them; else at 5 V.
        ...(vcc && gnd ? { power: { vdd: vcc, vss: gnd } } : {}),
        // The DS3231's pins take 5.5 V whatever its supply (datasheet).
        tolerant: ds3231,
      },
    ];
    if (vcc && gnd)
      out.push({ kind: "resistor", id: `${part.id}:Rsupply`, a: vcc, b: gnd, ohms: 5 / 1.5e-3 });
    if (vcc) {
      for (const line of ["SCL", "SDA"]) {
        const n = pin(line);
        if (n) out.push({ kind: "resistor", id: `${part.id}:R${line}`, a: vcc, b: n, ohms: 4.7e3 });
      }
    }
    return out;
  },
  pinCurrents: (part, dev) => {
    const t = rtcType(part);
    const i = (id: string) => dev[`${part.id}:${id}`]?.[0] ?? 0;
    const [scl, sda] = [i("RSCL"), i("RSDA")];
    return t.pins.map((n) =>
      n === "VCC"
        ? i("Rsupply") + scl + sda
        : n === "GND"
          ? -i("Rsupply")
          : n === "SCL"
            ? -scl
            : n === "SDA"
              ? -sda
              : 0,
    );
  },
};

/** The module drawing: board, header, chip and coin cell. */
export function RtcArt({ part }: { part?: Part }) {
  const [x0, y0, x1, y1] = rtcBoard(part);
  const t = rtcType(part);
  const ds3231 = t.name === "ds3231";
  const cell = ds3231 ? { cx: x1 - 70, r: 63 } : { cx: (x0 + x1) / 2 + 20, r: 66 };
  return (
    <g>
      <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={6} fill="var(--surface)" />
      <PinRow pins={rtcPins(part)} names={t.pins} side="left" />
      {/* Coin cell holder (CR2032 / LIR2032), drawn underneath on the real boards' far side. */}
      <circle cx={cell.cx} cy={(y0 + y1) / 2} r={cell.r} strokeWidth={1} opacity={0.35} />
      <rect x={x0 + 46} y={(y0 + y1) / 2 - 22} width={44} height={44} rx={2} strokeWidth={1.2} />
      <SymbolText
        x={x0 + 68}
        y={(y0 + y1) / 2 + 3}
        fontSize={8}
        textAnchor="middle"
        stroke="none"
        className="fill-current select-none"
      >
        {ds3231 ? "3231" : "1307"}
      </SymbolText>
    </g>
  );
}
