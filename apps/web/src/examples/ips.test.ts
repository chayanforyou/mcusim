import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { connectivity } from "@/editor/netlist";
import { ipsExample } from "./ips";

describe("IPS example", () => {
  it("makes a complete netlist", () => {
    const s = ipsExample();
    const c = connectivity(s);
    expect(c.warnings).toEqual([]);
    const ids = c.netlist.elements.map((e) => e.id);
    for (const id of ["U1", "LCD1", "U2:LED", "Q_bl"]) expect(ids).toContain(id);
    if (process.env.WRITE_EXAMPLES) writeFileSync(process.env.WRITE_EXAMPLES, JSON.stringify(s, null, 1));
  });
});
