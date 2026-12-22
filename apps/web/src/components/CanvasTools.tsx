"use client";

import {
  Activity,
  Circle,
  CopyPlus,
  MousePointer2,
  RotateCw,
  Slash,
  Spline,
  Square,
  Trash2,
  Type,
} from "lucide-react";
import type { NoteKind } from "@/editor/model";
import type { FlipAxis, Quarters } from "@/editor/orient";
import { EDGE, panelWidth } from "@/lib/floating";
import { keyTip, type ShortcutId } from "@/lib/shortcuts";
import type { Tool } from "./EditorCanvas";
import { NetLabelIcon } from "./NetLabelIcon";
import { SquareWaveIcon } from "./SquareWaveIcon";
import { ToolPanel, type ToolButton } from "./ToolPanel";
import { useMac } from "./useKeys";
import { FlipHorizontalIcon, FlipVerticalIcon, RotateLeftIcon } from "./OrientIcons";
import { ROOMY, SPACIOUS, useMedia } from "./useMedia";

const NOTES: { kind: NoteKind; label: string; key: ShortcutId; icon: React.ReactNode }[] = [
  { kind: "text", label: "Text note", key: "textNote", icon: <Type size={16} /> },
  { kind: "box", label: "Box note", key: "boxNote", icon: <Square size={16} /> },
  { kind: "ellipse", label: "Ellipse note", key: "ellipseNote", icon: <Circle size={16} /> },
  { kind: "line", label: "Line note", key: "lineNote", icon: <Slash size={16} /> },
];

/** Tooltip of what a running circuit does not allow. */
export const LOCKED_TIP = "Stop the simulation to edit the circuit";

/** Columns the Drawing panel starts with, down the right edge; Wiring starts beside it in one row. */
const DRAWING_COLS = 1;

/** The two tool panels over the canvas: wiring the circuit, and drawing notes on the sheet. */
export function CanvasTools(p: {
  /** The tool in hand; null while a part or a net label is being placed. */
  tool: Tool | null;
  labelPlacing: boolean;
  /** The circuit runs: every tool but Select is off. */
  locked: boolean;
  hasSelection: boolean;
  /** A selection or a part being placed can be turned and flipped. */
  canRotate: boolean;
  onTool(t: Tool): void;
  onLabel(): void;
  onRotate(by?: Quarters): void;
  onFlip(axis: FlipAxis): void;
  onDuplicate(): void;
  onDelete(): void;
}) {
  const mac = useMac();
  const roomy = useMedia(ROOMY, true);
  const spacious = useMedia(SPACIOUS, true);
  const keys = (id: ShortcutId, name: string) => keyTip(id, name, mac);
  const pick = (t: Tool) => ({ active: p.tool === t, onClick: () => p.onTool(t) });
  const wiring: ToolButton[] = [
    {
      label: "Select (Esc)",
      tip: { title: "Select (V, Esc)", "aria-keyshortcuts": "V Escape" },
      icon: <MousePointer2 size={16} />,
      ...pick("select"),
    },
    { label: "Wire (W)", tip: keys("wire", "Wire"), icon: <Spline size={16} />, ...pick("wire") },
    {
      label: "Net label",
      tip: keys("label", "Net label"),
      icon: <NetLabelIcon size={16} />,
      active: p.labelPlacing,
      onClick: p.onLabel,
    },
    {
      label: "Scope probe (P)",
      tip: keys("scopeProbe", "Scope probe"),
      icon: <Activity size={16} />,
      ...pick("scopeProbe"),
    },
    {
      label: "Logic probe (Shift+P)",
      tip: keys("logicProbe", "Logic probe"),
      icon: <SquareWaveIcon size={16} />,
      ...pick("logicProbe"),
    },
    {
      label: "Rotate (R)",
      tip: keys("rotate", "Rotate"),
      icon: <RotateCw size={16} />,
      disabled: !p.canRotate,
      onClick: () => p.onRotate(),
    },
    // The toolbar has these, and the delete button below, where it has room.
    ...(spacious
      ? []
      : [
          {
            label: "Rotate left",
            tip: keys("rotateLeft", "Rotate left"),
            icon: <RotateLeftIcon size={16} />,
            disabled: !p.canRotate,
            onClick: () => p.onRotate(-1),
          },
          {
            label: "Flip horizontal",
            tip: keys("flipHorizontal", "Flip horizontal"),
            icon: <FlipHorizontalIcon size={16} />,
            disabled: !p.canRotate,
            onClick: () => p.onFlip("horizontal"),
          },
          {
            label: "Flip vertical",
            tip: keys("flipVertical", "Flip vertical"),
            icon: <FlipVerticalIcon size={16} />,
            disabled: !p.canRotate,
            onClick: () => p.onFlip("vertical"),
          },
        ]),
    {
      label: "Duplicate (Ctrl+D)",
      tip: keys("duplicate", "Duplicate"),
      icon: <CopyPlus size={16} />,
      disabled: !p.hasSelection,
      onClick: p.onDuplicate,
    },
  ];
  if (!roomy)
    wiring.push({
      label: "Delete (Del)",
      tip: keys("delete", "Delete"),
      icon: <Trash2 size={16} />,
      disabled: !p.hasSelection,
      onClick: p.onDelete,
    });
  const drawing: ToolButton[] = NOTES.map(({ kind, label, key, icon }) => ({
    label,
    tip: keys(key, label),
    icon,
    ...pick(kind),
  }));
  const usable = (tools: ToolButton[]) =>
    p.locked
      ? tools.map((t) =>
          t === wiring[0] ? t : { ...t, tip: { ...t.tip, title: LOCKED_TIP }, disabled: true },
        )
      : tools;
  return (
    <>
      <ToolPanel
        id="wiring"
        title="Wiring"
        home={{ cols: wiring.length, right: panelWidth(DRAWING_COLS) + EDGE }}
        tools={usable(wiring)}
      />
      <ToolPanel
        id="drawing"
        title="Drawing"
        home={{ cols: DRAWING_COLS, right: 0 }}
        tools={usable(drawing)}
      />
    </>
  );
}
