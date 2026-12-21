/**
 * ESP-01 / ESP-01S: six terminals in one row, GPIO1 = TX and GPIO3 = RX as
 * two terminals of one chip pin each. Runs the NodeMCU echo firmware
 * (`esp8266-blink-echo`) on the module, read and sent to on either alias.
 */
import { describe, expect, it } from "vitest";
import { Sketch } from "@/examples/build";
import { ESP8266_ECHO_ELF } from "@/examples/firmware";
import { Bench, falls, run, trace } from "@/examples/tests/sim";
import { ESP01 } from "./boards";
import { PARTS } from "./registry";

describe.each(["esp01", "esp01s"] as const)("%s", (kind) => {
  it("has the six terminals in one row, one step apart", () => {
    expect(PARTS[kind].pinNames).toEqual(["GPIO0", "GPIO1", "TX", "RX", "GPIO2", "GPIO3"]);
    expect(ESP01.pins.map((q) => q.at)).toEqual([0, 1, 2, 3, 4, 5].map((k) => [20 * k, 0]));
    expect(ESP01.pins.map((q) => q.signal)).toEqual(["GPIO0", "GPIO1", "GPIO1", "GPIO3", "GPIO2", "GPIO3"]);
  });

  it.each([
    ["TX", "GPIO1", "RX"],
    ["GPIO1", "TX", "GPIO3"],
  ])(
    "transmits on %s and %s's twin, receives on %s",
    (tx, other, rx) => {
      const s = new Sketch(`${kind}-echo.mcusim`)
        .add("U1", kind, [400, 300], { text: ESP8266_ECHO_ELF })
        .label(`U1.${tx}`, "tx", 1)
        .label(`U1.${rx}`, "rx", 1)
        .label(`U1.${other}`, "tx2", 1)
        .done();
      // The banner's UART frames show on both TX terminals alike.
      const r = run(s, 3e-3, 2e-6);
      expect(falls(r, "tx", 1.65).length).toBeGreaterThan(10);
      expect(trace(r, "tx2")).toEqual(trace(r, "tx"));
      // Bytes sent to the RX terminal reach the chip: it echoes them.
      const b = new Bench(s, 1e-5, { keyboard: { net: "rx", baud: 115200, high: 3.3 } }).until(5e-3);
      expect(b.serial("U1")).toBe("ESP8266 echo\r\n");
      b.type("ok\r").for(5e-3);
      expect(b.serial("U1")).toBe("ESP8266 echo\r\nok\r\n");
    },
    60_000,
  );
});
