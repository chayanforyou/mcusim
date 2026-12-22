"use client";

import { memo, useEffect, useRef, useState, type RefObject } from "react";
import type { Example } from "@/examples";
import { schematicOf } from "@/examples/search";
import { schematicBox } from "@/examples/view";
import { connectivity } from "@/editor/netlist";
import { PartView } from "@/parts/symbols";

/**
 * True once the element comes near the visible part of its scrolling list
 * (`[data-scroll-root]`), and from then on. Cards build their example's
 * schematic only then, so opening the dialog does not build every example.
 */
export function useNear<T extends Element>(): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), {
      root: el.closest("[data-scroll-root]"),
      rootMargin: "200px 0px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);

  return [ref, near];
}

/** A small static drawing of an example's schematic, fitted to its box; drawn once `near`. */
export const ExampleThumbnail = memo(function ExampleThumbnail({
  example,
  near,
}: {
  example: Example;
  near: boolean;
}) {
  return (
    <div aria-hidden className="h-32 border-b border-line bg-surface p-3">
      {near && <Drawing example={example} />}
    </div>
  );
});

function Drawing({ example }: { example: Example }) {
  const schematic = schematicOf(example);
  const v = schematicBox(schematic);
  if (!v) return null;
  const { loose } = connectivity(schematic);
  return (
    <svg
      viewBox={`${v.x} ${v.y} ${v.w} ${v.h}`}
      preserveAspectRatio="xMidYMid meet"
      // Thin, even lines at any scale; a static picture, so no pointer events.
      className="pointer-events-none size-full text-[var(--part)] [&_*]:[vector-effect:non-scaling-stroke] [&_*]:[stroke-width:1.1px]"
    >
      {schematic.wires.map((wire) => (
        <line
          key={wire.id}
          x1={wire.a[0]}
          y1={wire.a[1]}
          x2={wire.b[0]}
          y2={wire.b[1]}
          stroke="var(--wire)"
        />
      ))}
      {schematic.parts.map((part) => (
        <PartView key={part.id} part={part} bare loose={loose[part.id]} />
      ))}
    </svg>
  );
}
