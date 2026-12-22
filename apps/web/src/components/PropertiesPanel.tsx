"use client";

import { isNetName, labelEffect } from "@/editor/labelNames";
import { RotateCcw, RotateCw, SlidersHorizontal, Spline, SquareDashed, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { pointKey } from "@/editor/geometry";
import { selectedRun } from "@/editor/wireRun";
import { NOTHING, onlyPart, type Part, type Schematic, type Selection } from "@/editor/model";
import type { Connectivity } from "@/editor/netlist";
import { canRename, type Edit } from "@/editor/ops";
import type { ElementSpec, ImportedLibrary } from "@/engine/protocol";
import { keyHint } from "@/lib/shortcuts";
import { firmwareAccept, firmwareSize, isBinary, readFirmware } from "@/lib/firmware";
import { editedValue, formatSI, parseSI } from "@/lib/units";
import { scalesFor } from "@/lib/unitScale";
import { modelChoices, resolveModel } from "@/parts/models";
import {
  modelOverrides,
  PARTS,
  pinNamesOf,
  type Firmware,
  type ParamDef,
  type PartDef,
  type PartKind,
  firmwareInfo,
} from "@/parts/registry";
import { SymbolIcon } from "@/parts/icons";
import { clockInUse } from "@/parts/mcuPackage";
import { NoteProperties } from "./NoteProperties";
import { SimulationSettings } from "./SimulationSettings";
import { FieldRow, PanelTitle, SectionLabel } from "./ui";
import { UnitField } from "./UnitField";
import { useMac } from "./useKeys";
import type { LiveValues } from "./useLiveRun";

interface Props {
  doc: Schematic;
  conn: Connectivity;
  /** The document's imported SPICE library, if any. */
  lib: ImportedLibrary | null;
  selection: Selection;
  /** Values at the latest simulated point while running. */
  live: LiveValues | null;
  onEdit(edit: Edit): void;
  onSelect(selection: Selection): void;
}

/** Voltage of net `n`, or undefined if the net was not simulated. */
const netV = (s: LiveValues, n: string): number | undefined => (n === "gnd" ? 0 : s.voltages[n]);

/** Right panel: edit the selection, or show circuit results when nothing is selected. */
export function PropertiesPanel({ doc, conn, lib, selection, live, onEdit, onSelect }: Props) {
  const mac = useMac();
  // Key names come from the shortcut table, so the help agrees with it on every platform.
  const keys = (...ids: Parameters<typeof keyHint>[0][]) => ids.map((id) => keyHint(id, mac)).join(" / ");
  const count = selection.parts.length + selection.wires.length + (selection.notes?.length ?? 0);
  const note = count === 1 ? doc.notes?.find((note) => note.id === selection.notes?.[0]) : undefined;
  const part = count === 1 ? doc.parts.find((part) => part.id === selection.parts[0]) : undefined;
  // A wire is one thing however many corners it has.
  const run = selectedRun(doc, selection);
  const wire = run && doc.wires.find((wire) => wire.id === run.ids[0]);

  if (count > 1 && !run) {
    return (
      <Panel>
        <PanelTitle icon={<SquareDashed size={16} />}>Selection</PanelTitle>
        <div className="space-y-4 px-3 text-sm">
          <Rows
            rows={[
              ["Parts", String(selection.parts.length)],
              ["Wires", String(selection.wires.length)],
              ...(selection.notes?.length
                ? [["Notes", String(selection.notes.length)] as [string, string]]
                : []),
            ]}
          />
          <p className="text-muted">
            Drag to move together. {keys("copy", "paste")} copy and paste, {keys("duplicate")} duplicates.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <RotateButton onClick={() => onEdit({ type: "rotate", selection })} />
            <DeleteButton
              onClick={() => {
                onEdit({ type: "delete", selection });
                onSelect(NOTHING);
              }}
            />
          </div>
        </div>
      </Panel>
    );
  }

  if (part) {
    return (
      <Panel>
        <PartEditor
          key={part.id}
          doc={doc}
          part={part}
          lib={lib}
          nets={conn.nets[part.id] ?? []}
          elements={conn.netlist.elements}
          supply={conn.supplies[part.id]}
          live={live}
          onEdit={onEdit}
          onSelect={onSelect}
        />
      </Panel>
    );
  }
  if (note) {
    return (
      <Panel>
        <NoteProperties
          key={note.id}
          note={note}
          onEdit={onEdit}
          onDelete={() => {
            onEdit({ type: "delete", selection });
            onSelect(NOTHING);
          }}
        />
      </Panel>
    );
  }
  if (wire) {
    const net = conn.netAt.get(pointKey(wire.a)) ?? "–";
    const rows: [string, string][] = [["Net", net]];
    const v = live && netV(live, net);
    if (v !== undefined && v !== null) rows.push(["Voltage", formatSI(v, "V")]);
    return (
      <Panel>
        <PanelTitle icon={<Spline size={16} />}>Wire</PanelTitle>
        <div className="space-y-4 px-3 text-sm">
          <Rows rows={rows} mono />
          <DeleteButton
            onClick={() => {
              onEdit({ type: "delete", selection });
              onSelect(NOTHING);
            }}
          />
        </div>
      </Panel>
    );
  }
  return (
    <Panel>
      <PanelTitle icon={<SlidersHorizontal size={16} />}>Simulation</PanelTitle>
      <div className="space-y-3 px-3 text-sm">
        <SimulationSettings sim={doc.sim} netlist={conn.netlist} onEdit={onEdit} />
        <div className="border-t border-line pt-3">
          <SectionLabel>Circuit</SectionLabel>
          <Rows
            rows={[
              ["Parts", String(doc.parts.length)],
              ["Wires", String(doc.wires.length)],
            ]}
          />
          <p className="mt-2 text-xs text-muted">
            Pick a part, then click the canvas. {keys("help")} lists every shortcut.
          </p>
        </div>
        {live && (
          <div className="border-t border-line pt-3">
            <LiveHeading time={live.time} />
            <Rows rows={Object.entries(live.voltages).map(([n, v]) => [n, formatSI(v, "V")])} mono />
          </div>
        )}
      </div>
    </Panel>
  );
}

function LiveHeading({ time }: { time: number }) {
  return <SectionLabel>At t = {formatSI(time, "s", 3)}</SectionLabel>;
}

function Panel({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full flex-col overflow-y-auto pb-4">{children}</div>;
}

function PartEditor({
  doc,
  part,
  lib,
  nets,
  live,
  onEdit,
  onSelect,
  elements,
  supply,
}: Omit<Props, "conn" | "selection"> & {
  part: Part;
  nets: string[];
  elements: ElementSpec[];
  /** Volts a net label supplies. */
  supply?: number;
}) {
  const effect = labelEffect(part.text?.trim() ?? "", supply);
  const def = PARTS[part.kind];
  const type = part.model ?? def.types?.[0]?.name;
  const shownParams = def.params.filter((p) => !p.types || (type !== undefined && p.types.includes(type)));
  const clock = clockInUse(part, elements);
  const results: [string, string][] = [];
  const [va, vb] = live ? nets.map((n) => netV(live, n)) : [];
  if (live && nets.length === 2 && va !== undefined && vb !== undefined) {
    const vab = va - vb;
    results.push(["Voltage", formatSI(vab, "V")]);
    // Current through the part from pin 1 to pin 2; sources report what they deliver instead.
    const i = live.currents[part.id]?.[0];
    if (i !== undefined) {
      const source = def.prefix === "V" || def.prefix === "I";
      results.push(
        [source ? "Current out" : "Current", formatSI(source ? -i : i, "A")],
        [source ? "Power out" : "Power", formatSI(source ? -vab * i : vab * i, "W")],
      );
    }
  }

  return (
    <>
      <PanelTitle icon={<SymbolIcon kind={part.kind} />}>{def.label}</PanelTitle>
      <div className="space-y-3 px-3 text-sm">
        {def.netLabel ? (
          <>
            <TextField
              key={part.text}
              label="Net name"
              value={part.text ?? ""}
              valid={isNetName}
              hint="Letters, digits and _, not starting with a digit, or a voltage: 5V, 3.3V"
              onCommit={(text) => onEdit({ type: "setText", id: part.id, text })}
            />
            {effect && <p className="text-xs text-muted">{effect}</p>}
          </>
        ) : (
          <TextField
            label="Name"
            value={part.id}
            valid={(t) => canRename(doc, part.id, t)}
            hint="Must be unique and start with a letter"
            onCommit={(newId) => {
              onEdit({ type: "renamePart", id: part.id, newId });
              onSelect(onlyPart(newId));
            }}
          />
        )}
        {def.variants && (
          <FieldRow label="Type">
            <select
              value={part.kind}
              onChange={(e) => onEdit({ type: "setKind", id: part.id, kind: e.target.value as PartKind })}
              className={selectClass}
            >
              {def.variants.map((v) => (
                <option key={v.kind} value={v.kind}>
                  {v.title}
                </option>
              ))}
            </select>
          </FieldRow>
        )}
        {def.types && (
          <FieldRow label="Type">
            <select
              value={part.model ?? def.types[0].name}
              onChange={(e) => onEdit({ type: "setModel", id: part.id, model: e.target.value })}
              className={selectClass}
            >
              {def.types.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.title}
                </option>
              ))}
            </select>
          </FieldRow>
        )}
        {shownParams.map((param) =>
          param.choices ? (
            <FieldRow key={param.key} label={param.name}>
              <select
                value={part.params[param.key]}
                onChange={(e) =>
                  onEdit({ type: "setParam", id: part.id, key: param.key, value: Number(e.target.value) })
                }
                className={selectClass}
              >
                {param.choices.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </FieldRow>
          ) : (
            <ParamField
              key={`${param.key}:${part.params[param.key]}`}
              def={param}
              value={part.params[param.key]}
              onCommit={(value) => onEdit({ type: "setParam", id: part.id, key: param.key, value })}
            />
          ),
        )}
        {clock && (
          <Rows
            rows={[
              [
                "Clock",
                clock.crystal
                  ? `${formatSI(clock.hz, "Hz", 4)} (crystal ${clock.crystal}${clock.fcyByFosc ? "; FCY by the FOSC word" : ""})`
                  : `${formatSI(clock.hz, "Hz", 4)} (setting)`,
              ],
            ]}
          />
        )}
        {def.text && (
          <TextField
            key={part.text}
            label={def.text.name}
            value={part.text ?? ""}
            valid={(t) => def.text!.validate(t) === null}
            hint={def.text.hint}
            onCommit={(text) => onEdit({ type: "setText", id: part.id, text })}
          />
        )}
        {def.firmware && (
          <FirmwareField
            text={part.text ?? ""}
            fw={firmwareInfo(def, part)!}
            onLoad={(text) => onEdit({ type: "setText", id: part.id, text })}
          />
        )}
        {def.family && <ModelEditor def={def} part={part} lib={lib} onEdit={onEdit} />}
        {part.kind === "subckt" && <SubcktPicker part={part} lib={lib} onEdit={onEdit} />}
        {nets.length > 0 && (
          <div className="border-t border-line pt-3">
            {nets.length <= 2 ? (
              <Rows rows={[["Nets", nets.join(" → ")]]} mono />
            ) : (
              <PinTable part={part} nets={nets} live={live} />
            )}
          </div>
        )}
        {results.length > 0 && (
          <div className="border-t border-line pt-3">
            <LiveHeading time={live!.time} />
            <Rows rows={results} mono />
          </div>
        )}
        <div className="grid grid-cols-2 gap-2 border-t border-line pt-3">
          <RotateButton onClick={() => onEdit({ type: "rotate", selection: onlyPart(part.id) })} />
          <DeleteButton
            onClick={() => {
              onEdit({ type: "delete", selection: onlyPart(part.id) });
              onSelect(NOTHING);
            }}
          />
        </div>
      </div>
    </>
  );
}

const selectClass =
  "h-8 w-full min-w-0 rounded-md border border-line bg-raised px-2 outline-none focus:border-accent";

/** Model choice plus the chosen model's parameters, each overridable per part. */
function ModelEditor({
  def,
  part,
  lib,
  onEdit,
}: {
  def: PartDef;
  part: Part;
  lib: ImportedLibrary | null;
  onEdit(edit: Edit): void;
}) {
  const family = def.family!;
  const choices = modelChoices(family, lib);
  const model = resolveModel(family, part.model, modelOverrides(part), lib);
  const name = part.model ?? choices[0].name;
  return (
    <>
      <div>
        <FieldRow label="Model">
          <select
            value={model ? model.name : name}
            onChange={(e) => onEdit({ type: "setModel", id: part.id, model: e.target.value })}
            className={selectClass}
          >
            {!model && <option value={name}>{name} (missing)</option>}
            {choices.map((c) => (
              <option key={`${c.imported}:${c.name}`} value={c.name}>
                {c.name}
                {c.imported ? " (imported)" : ""}
              </option>
            ))}
          </select>
        </FieldRow>
        {model?.note && <span className="mt-1 block text-xs text-muted">{model.note}</span>}
      </div>
      {model && (
        <details className="rounded-md border border-line">
          <summary className="cursor-pointer px-2 py-1.5 text-xs text-muted select-none">
            Model parameters ({Object.keys(model.params).length})
          </summary>
          <div className="space-y-2 p-2">
            {Object.entries(model.params).map(([k, v]) => {
              const overridden = Object.keys(part.params).some((p) => p.toUpperCase() === k);
              return (
                <div key={`${k}:${v}`} className="flex items-center gap-1">
                  <div className="flex-1">
                    <ParamField
                      def={{ key: k, name: overridden ? `${k} (changed)` : k, unit: "", default: v }}
                      value={v}
                      onCommit={(value) => onEdit({ type: "setParam", id: part.id, key: k, value })}
                    />
                  </div>
                  {overridden && (
                    <button
                      type="button"
                      aria-label={`Reset ${k} to the model value`}
                      title="Reset to the model value"
                      onClick={() =>
                        Object.keys(part.params)
                          .filter((p) => p.toUpperCase() === k)
                          .forEach((key) => onEdit({ type: "clearParam", id: part.id, key }))
                      }
                      className="grid size-8 shrink-0 place-items-center rounded-md border border-line bg-raised hover:bg-panel"
                    >
                      <RotateCcw size={14} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </details>
      )}
    </>
  );
}

/** Pick which imported subcircuit a Subcircuit part instantiates. */
function SubcktPicker({
  part,
  lib,
  onEdit,
}: {
  part: Part;
  lib: ImportedLibrary | null;
  onEdit(edit: Edit): void;
}) {
  const subs = lib?.subcircuits ?? [];
  if (subs.length === 0 && !part.model) {
    return <p className="text-muted">Add .subckt definitions with the SPICE button in the toolbar first.</p>;
  }
  const known = subs.some((s) => s.name === part.model);
  return (
    <FieldRow label="Subcircuit">
      <select
        value={part.model ?? ""}
        onChange={(e) => {
          const def = subs.find((s) => s.name === e.target.value);
          if (def) onEdit({ type: "setModel", id: part.id, model: def.name, ports: def.ports });
        }}
        className={selectClass}
      >
        {!part.model && <option value="">Choose…</option>}
        {part.model && !known && <option value={part.model}>{part.model} (missing)</option>}
        {subs.map((s) => (
          <option key={s.name} value={s.name}>
            {s.name} ({s.ports.length} pins)
          </option>
        ))}
      </select>
    </FieldRow>
  );
}

/** Pin names, nets and (while running) pin voltages and currents. */
function PinTable({ part, nets, live }: { part: Part; nets: string[]; live: LiveValues | null }) {
  const names = pinNamesOf(part) ?? part.ports ?? nets.map((_, i) => `pin ${i + 1}`);
  const currents = live?.currents[part.id];
  return (
    <table className="w-full font-mono text-xs tabular-nums">
      <thead className="text-muted">
        <tr>
          <th className="text-left font-normal">Pin</th>
          <th className="text-left font-normal">Net</th>
          {live && <th className="text-right font-normal">V</th>}
          {currents && <th className="text-right font-normal">I in</th>}
        </tr>
      </thead>
      <tbody>
        {nets.map((n, i) => {
          const v = live && netV(live, n);
          return (
            <tr key={i}>
              <td>{names[i]}</td>
              <td className="break-all">{n}</td>
              {live && (
                <td className="text-right">{v === undefined || v === null ? "–" : formatSI(v, "V", 3)}</td>
              )}
              {currents && <td className="text-right">{formatSI(currents[i] ?? 0, "A", 3)}</td>}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const inputClass = (invalid: boolean) =>
  `h-8 w-full min-w-0 rounded-md border bg-raised px-2 font-mono outline-none focus:border-accent ${
    invalid ? "border-danger" : "border-line"
  }`;

function Field(p: {
  label: string;
  text: string;
  setText(t: string): void;
  invalid: boolean;
  hint: string;
  commit(): void;
}) {
  return (
    <FieldRow label={p.label}>
      <input
        value={p.text}
        onChange={(e) => p.setText(e.target.value)}
        onBlur={p.commit}
        onKeyDown={(e) => e.key === "Enter" && p.commit()}
        aria-invalid={p.invalid}
        className={inputClass(p.invalid)}
      />
      {p.invalid && <span className="mt-1 block text-xs text-danger">{p.hint}</span>}
    </FieldRow>
  );
}

function TextField(p: {
  label: string;
  value: string;
  valid(t: string): boolean;
  hint: string;
  onCommit(v: string): void;
}) {
  const [text, setText] = useState(p.value);
  const invalid = text !== p.value && !p.valid(text);
  const commit = () => {
    if (text !== p.value && p.valid(text)) p.onCommit(text);
  };
  return (
    <Field label={p.label} text={text} setText={setText} invalid={invalid} hint={p.hint} commit={commit} />
  );
}

/**
 * A numeric parameter, committed on Enter or blur: a number with a unit list when the unit has
 * scales (Ω, F, s ...), else an SI text field. Both accept prefixed text like `4.7k`.
 */
export function ParamField({
  def,
  value,
  onCommit,
  scaled = true,
}: {
  def: ParamDef;
  value: number;
  onCommit(v: number): void;
  /** False keeps the plain text field (no unit list), for tight spots. */
  scaled?: boolean;
}) {
  const [text, setText] = useState(formatSI(value, def.unit));
  // The (rounded) text as shown or last committed: leaving it as is must not change the value.
  const shown = useRef(text);
  const hint = `Enter a ${def.positive ? "positive " : def.nonNegative ? "non-negative " : ""}value like 4.7k or 10m${def.max !== undefined ? ` (at most ${def.max})` : ""}`;
  const refused = (v: number) =>
    (def.positive === true && v <= 0) ||
    (def.nonNegative === true && v < 0) ||
    (def.max !== undefined && v > def.max);
  const scales = scaled ? scalesFor(def.unit) : null;
  if (scales) {
    return (
      <FieldRow label={def.name}>
        <UnitField
          value={value}
          scales={scales}
          hint={hint}
          check={(v) => (refused(v) ? hint : null)}
          onCommit={(v) => v !== null && onCommit(v)}
        />
      </FieldRow>
    );
  }
  const parsed = parseSI(text);
  const invalid = parsed === null || refused(parsed);
  const commit = () => {
    const v = editedValue(shown.current, text, value);
    if (v === null || invalid) return;
    shown.current = text;
    onCommit(v);
  };
  return (
    <Field label={def.name} text={text} setText={setText} invalid={invalid} hint={hint} commit={commit} />
  );
}

/** Firmware of a microcontroller part: what is loaded, and a button to load a HEX (or ELF / BIN) file. */
function FirmwareField({ text, fw, onLoad }: { text: string; fw: Firmware; onLoad(text: string): void }) {
  const flash = fw.flash * (fw.scale ?? 1);
  const input = useRef<HTMLInputElement>(null);
  const [readError, setReadError] = useState<string | null>(null);
  let status: string;
  let error = readError;
  if (!text.trim()) status = "No program loaded";
  else {
    try {
      const size = Math.ceil(firmwareSize(text, fw) * (fw.scale ?? 1));
      status = `${size.toLocaleString("en")} bytes (${((100 * size) / flash).toFixed(1)} % of flash)`;
      if (size > flash) error = `Too big: the flash holds ${flash.toLocaleString("en")} bytes`;
    } catch (e) {
      status = isBinary(text) ? "Invalid program file" : "Invalid HEX";
      error = e instanceof Error ? e.message : String(e);
    }
  }
  return (
    <div>
      <SectionLabel>Firmware ({fw.binary ? "HEX, ELF or BIN" : "Intel HEX"})</SectionLabel>
      <p className="mb-2 font-mono text-xs" data-testid="firmware-status">
        {status}
      </p>
      {error && <p className="mb-2 text-xs text-danger">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={() => input.current?.click()} className={buttonClass}>
          <Upload size={14} /> {fw.binary ? "Load program…" : "Load HEX…"}
        </button>
        {text.trim() && (
          <button type="button" onClick={() => onLoad("")} className={buttonClass}>
            Remove
          </button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept={firmwareAccept(fw)}
        aria-label="Firmware file"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          try {
            const content = await readFirmware(file, fw);
            setReadError(null);
            onLoad(content);
          } catch (err) {
            setReadError(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }}
      />
    </div>
  );
}

const buttonClass =
  "flex h-8 items-center justify-center gap-1.5 rounded-md border border-line bg-raised px-3 hover:bg-panel focus-visible:outline-2 focus-visible:outline-accent";

function RotateButton({ onClick }: { onClick(): void }) {
  return (
    <button type="button" onClick={onClick} className={buttonClass}>
      <RotateCw size={14} /> Rotate
    </button>
  );
}

function DeleteButton({ onClick }: { onClick(): void }) {
  return (
    <button type="button" onClick={onClick} className={`${buttonClass} text-danger`}>
      <Trash2 size={14} /> Delete
    </button>
  );
}

function Rows({ rows, mono }: { rows: [string, string][]; mono?: boolean }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className={`text-right break-all ${mono ? "font-mono tabular-nums" : ""}`}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
