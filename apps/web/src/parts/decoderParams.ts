/** Logic analyser part: protocol decoder settings (stored as part parameters). */
import type { ParamDef } from "./registry";
import { BAUDS } from "./terminal";

export const DECODERS = [
  { name: "None", roles: [] },
  { name: "UART", roles: ["RX"] },
  { name: "SPI", roles: ["SCK", "MOSI", "MISO", "CS"] },
  { name: "I2C", roles: ["SCL", "SDA"] },
] as const;

/** Inputs of the logic analyser, for the role pickers (−1: not used). */
const INPUTS = [
  { value: -1, label: "–" },
  ...Array.from({ length: 8 }, (_, k) => ({ value: k, label: `D${k}` })),
];

export const DECODER_PARAMS: ParamDef[] = [
  {
    key: "decoder",
    name: "Decoder",
    unit: "",
    default: 0,
    choices: DECODERS.map((d, k) => ({ value: k, label: d.name })),
  },
  ...[0, 1, 2, 3].map((k): ParamDef => ({
    key: `role${k}`,
    name: `Decoder input ${k + 1}`,
    unit: "",
    default: k,
    choices: INPUTS,
  })),
  {
    key: "baud",
    name: "UART baud",
    unit: "",
    default: 9600,
    choices: BAUDS.map((b) => ({ value: b, label: `${b}` })),
  },
  {
    key: "spiMode",
    name: "SPI mode",
    unit: "",
    default: 0,
    choices: [0, 1, 2, 3].map((m) => ({ value: m, label: `Mode ${m} (CPOL ${m >> 1}, CPHA ${m & 1})` })),
  },
];
