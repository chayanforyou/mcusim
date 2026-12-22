"use client";

import { Minus, Plus } from "lucide-react";
import type { Part } from "@/editor/model";
import { formatSI } from "@/lib/units";
import { formatPattern, MAX_WORDS, parsePattern } from "@/parts/pattern";
import { PARTS } from "@/parts/registry";
import { ParamField } from "../PropertiesPanel";
import { IconButton } from "../ui";

const BITS = [7, 6, 5, 4, 3, 2, 1, 0];

interface Props {
  part: Part;
  running: boolean;
  onSet(key: string, value: number): void;
  onText(text: string): void;
}

/** Pattern generator panel: the words as a bit table (click a cell to flip it), rate and end mode. */
export function PatternPanel({ part, running, onSet, onText }: Props) {
  const parsed = parsePattern(part.text ?? "");
  const words = typeof parsed === "string" ? [] : parsed;
  const set = (next: number[]) => onText(formatPattern(next));
  const flip = (row: number, bit: number) => set(words.map((w, k) => (k === row ? w ^ (1 << bit) : w)));
  const def = PARTS.patternGen;
  return (
    <div className="flex h-full min-h-0 flex-col gap-2" data-testid={`panel-${part.id}`}>
      <div className="flex flex-wrap items-end gap-3">
        {def.params.map((param) =>
          param.choices ? (
            <label key={param.key} className="flex flex-col text-xs text-muted">
              {param.name}
              <select
                aria-label={param.name}
                value={part.params[param.key]}
                onChange={(e) => onSet(param.key, Number(e.target.value))}
                className="mt-1 h-8 rounded-md border border-line bg-raised px-2 text-sm text-fg"
              >
                {param.choices.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div key={`${param.key}:${part.params[param.key]}`} className="w-40">
              <ParamField
                def={param}
                value={part.params[param.key]}
                onCommit={(v) => onSet(param.key, v)}
                scaled={false}
              />
            </div>
          ),
        )}
        <span className="pb-1.5 text-xs text-muted">
          {words.length} words · {formatSI(words.length / part.params.rate, "s")} per pass
          {running && " · changes restart the run"}
        </span>
      </div>
      {typeof parsed === "string" && <p className="text-xs text-danger">Pattern: {parsed}</p>}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="font-mono text-xs tabular-nums" aria-label="Pattern words">
          <thead>
            <tr className="text-muted">
              <th className="px-1 text-right font-normal">#</th>
              {BITS.map((b) => (
                <th key={b} className="w-6 font-normal">
                  D{b}
                </th>
              ))}
              <th className="px-2 font-normal">hex</th>
            </tr>
          </thead>
          <tbody>
            {words.map((w, row) => (
              <tr key={row}>
                <td className="px-1 text-right text-muted">{row}</td>
                {BITS.map((b) => {
                  const on = ((w >> b) & 1) === 1;
                  return (
                    <td key={b} className="p-0.5">
                      <button
                        type="button"
                        aria-label={`Word ${row} bit D${b}`}
                        aria-pressed={on}
                        onClick={() => flip(row, b)}
                        className={`size-5 rounded border border-line ${on ? "bg-accent text-accent-fg" : "bg-raised text-muted"}`}
                      >
                        {on ? 1 : 0}
                      </button>
                    </td>
                  );
                })}
                <td className="px-2">{w.toString(16).toUpperCase().padStart(2, "0")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-1 flex gap-1">
          <IconButton
            label="Add a word"
            disabled={words.length >= MAX_WORDS}
            onClick={() => set([...words, words.at(-1) ?? 0])}
          >
            <Plus size={14} />
          </IconButton>
          <IconButton
            label="Remove the last word"
            disabled={words.length <= 1}
            onClick={() => set(words.slice(0, -1))}
          >
            <Minus size={14} />
          </IconButton>
        </div>
      </div>
    </div>
  );
}
