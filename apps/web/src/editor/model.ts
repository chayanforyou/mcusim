/** Schematic document model. Plain data: serialisable as JSON and undoable by snapshot. */
import type { Pt, Rot } from "./geometry";
import type { PartKind } from "@/parts/registry";

export interface Part {
  id: string;
  kind: PartKind;
  /** Origin on the grid. */
  at: Pt;
  rot: Rot;
  /** Mirrored top to bottom before it is turned (`orient.ts`). */
  flip?: boolean;
  /** Numeric parameters by key (see the part's `params` in the registry). */
  params: Record<string, number>;
  /** Text payload: a net label's name, a PWL table, an expression. */
  text?: string;
  /** Model or subcircuit name, for parts that take one (default: the family's first preset). */
  model?: string;
  /** Subcircuit port names (they set the pin count). */
  ports?: string[];
  /**
   * "ports": a microcontroller drawn as the port-only box of files saved before
   * chips took their package pinout (`Schematic.geometry` absent); its pins keep
   * their old places so wires stay attached. New parts leave it out.
   */
  pinout?: "ports";
  /** Side of the drawing that the id and value stand on, as seen on the canvas (default: by kind). */
  nameSide?: NameSide;
}

export const NAME_SIDES = ["left", "right", "above", "below"] as const;
export type NameSide = (typeof NAME_SIDES)[number];

/** A straight wire segment between two grid points. */
export interface Wire {
  id: string;
  a: Pt;
  b: Pt;
}

/** The scope's channels, in order. */
export const SCOPE_CHANNELS = ["A", "B", "C", "D"] as const;
export type ScopeChannel = (typeof SCOPE_CHANNELS)[number];

/** One scope channel's display: volts (or amps) per division, offset, AC coupling. */
export interface ChannelSettings {
  /** Fixed scale per division; absent: automatic. */
  div?: number;
  /** Shift of the trace (V or A); absent: 0. */
  offset?: number;
  /** AC coupling (the average taken off); absent: DC. */
  ac?: boolean;
}

export interface ScopeSettings {
  /** Per channel; a channel without an entry is automatic, unshifted and DC. */
  channels?: Partial<Record<ScopeChannel, ChannelSettings>>;
  /** Centre the view on a crossing of `level` on `channel`; absent: free running. */
  trigger?: { channel: ScopeChannel; rising: boolean; level: number };
}

/** Protocol decoders the logic analyzer offers, with the inputs each reads. */
export const DECODERS = {
  UART: ["RX"],
  SPI: ["SCK", "MOSI", "MISO", "CS"],
  I2C: ["SCL", "SDA"],
} as const;
export type DecoderName = keyof typeof DECODERS;

export interface LogicSettings {
  /** Input thresholds (V); absent: from the circuit's logic supply. */
  thresholds?: { low: number; high: number };
  decoder?: {
    name: DecoderName;
    /** Logic channel read for each of the decoder's inputs (`DECODERS`), −1 for none. */
    inputs: number[];
    /** UART bit rate (default 9600). */
    baud?: number;
    /** SPI mode 0 to 3 (default 0). */
    spiMode?: number;
  };
}

export interface Schematic {
  /** File-format version. */
  version: 1;
  /** Pin-layout revision (`GEOMETRY` in storage.ts), written on save; absent in older files. */
  geometry?: number;
  name: string;
  parts: Part[];
  wires: Wire[];
  /** SPICE library text (`.model`, `.subckt`) the parts can use. */
  spice?: string;
  /** Instrument panel layouts by part id (a view setting, outside undo). */
  panels?: Record<string, PanelLayout>;
  /** Drawings for the reader (see notes.ts); never part of the circuit. */
  notes?: Note[];
  /** Simulation settings chosen by the user; a missing one follows the circuit. */
  sim?: SimSettings;
  /**
   * Signals on the scope's channels A to D (null: a free channel): a pin ("Q1.C", "U1.out",
   * "R1.2"), a net label's name ("out"), or "i:<part id>" for a current (see `probeRefs.ts`).
   */
  probes?: (string | null)[];
  /** Nets on the logic analyzer's channels: pins or net-label names, as `probes`. */
  logic?: string[];
  /** Where the Serial tab's two pins are connected, as `probes`. */
  serial?: SerialProbes;
  /** The dock scope's channel scales and trigger (absent: automatic, free running). */
  scopeSettings?: ScopeSettings;
  /** The dock logic analyzer's thresholds and protocol decoder (absent: from the supply, none). */
  logicSettings?: LogicSettings;
}

/** The Serial tab's pins (8 data bits, no parity, 1 stop bit): it reads the net on `rx` and sends on `tx`. */
export interface SerialProbes {
  baud: number;
  rx?: string;
  tx?: string;
}

/** Probe lists to replace. */
export type ProbeSet = Partial<Pick<Schematic, "probes" | "logic" | "serial">>;

/** User overrides of the live run's automatic settings (seconds). */
export interface SimSettings {
  /** Default time window of the scope and the logic analyzer. */
  window?: number;
  /** Largest time step of the transient solver. */
  maxStep?: number;
  /** Start at the DC operating point (default) or power on with everything at zero. */
  start?: StartMode;
  /**
   * Live run speed when the document opens: simulated seconds per real second, or "max" (as fast
   * as the engine can). Unset follows the circuit (see `engine/live.ts`).
   */
  speed?: number | "max";
}

/** How a run starts: the settled DC operating point, or all capacitors and inductors empty. */
export type StartMode = "op" | "zero";

export type NoteKind = "text" | "box" | "ellipse" | "line";
/** A fixed palette (see `NOTE_COLORS`), so notes read in both themes. */
export type NoteColor = "ink" | "grey" | "copper" | "teal" | "red" | "blue";

/** A note: free text, a box, an ellipse or a line, on the same coordinates as parts. */
export type Note = { id: string; color?: NoteColor } & (
  | { kind: "text"; at: Pt; text: string; /** Font size in world units. */ size: number }
  /** Box or ellipse inside the rectangle with corners `a` and `b`; `fill` adds a faint fill. */
  | { kind: "box" | "ellipse"; a: Pt; b: Pt; fill?: boolean }
  | { kind: "line"; a: Pt; b: Pt }
);

/** Where an instrument's panel is shown. */
export interface PanelLayout {
  /** In a floating window over the canvas (desktop) rather than the dock. */
  float: boolean;
  /** Floating window box, in CSS pixels from the canvas area's top left. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Float the window by itself when the simulation starts. */
  openOnRun?: boolean;
}

/** What the user has selected: parts, wires and notes by id. */
export interface Selection {
  parts: string[];
  wires: string[];
  notes?: string[];
}

export const NOTHING: Selection = { parts: [], wires: [] };
export const isEmpty = (s: Selection) => s.parts.length === 0 && s.wires.length === 0 && !s.notes?.length;
export const onlyNote = (id: string): Selection => ({ parts: [], wires: [], notes: [id] });
export const onlyPart = (id: string): Selection => ({ parts: [id], wires: [] });

export const emptySchematic = (name = "untitled.mcusim"): Schematic => ({
  version: 1,
  name,
  parts: [],
  wires: [],
});
