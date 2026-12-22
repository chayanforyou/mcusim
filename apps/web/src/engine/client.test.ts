import { describe, expect, it } from "vitest";
import { EngineClient, type WorkerLike } from "./client";
import type { EngineRequest, EngineResponse, LiveEvent } from "./protocol";

/** In-memory worker that answers with `handler`. */
function fakeWorker(handler: (req: EngineRequest) => EngineResponse): WorkerLike {
  const w: WorkerLike = {
    onmessage: null,
    postMessage: (msg) =>
      queueMicrotask(() => w.onmessage?.({ data: handler(msg as EngineRequest) } as MessageEvent)),
    terminate: () => {},
  };
  return w;
}

describe("EngineClient", () => {
  it("matches responses to requests by id", async () => {
    const client = new EngineClient(
      fakeWorker((req) =>
        req.type === "init"
          ? { id: req.id, type: "ready", version: "9.9.9" }
          : { id: req.id, type: "dcResult", solution: { nodeVoltages: { out: 1 }, branchCurrents: {} } },
      ),
    );
    const [version, sol] = await Promise.all([client.init(), client.solveDc({ elements: [] })]);
    expect(version).toBe("9.9.9");
    expect(sol.nodeVoltages.out).toBe(1);
  });

  it("rejects on engine errors", async () => {
    const client = new EngineClient(fakeWorker((req) => ({ id: req.id, type: "error", message: "boom" })));
    await expect(client.solveDc({ elements: [] })).rejects.toThrow("boom");
  });

  it("turns worker-level errors into failed calls, a live error and onError", async () => {
    const w: WorkerLike = { onmessage: null, postMessage: () => {}, terminate: () => {} };
    const client = new EngineClient(w);
    const live: LiveEvent[] = [];
    const errors: string[] = [];
    client.onLive = (e) => live.push(e);
    client.onError = (m) => errors.push(m);
    const started = client.startLive({ elements: [] }, { tstep: 1e-6 }, 1, { probes: [], nets: [] });
    w.onerror!({ message: "boom" } as ErrorEvent);
    await expect(started).rejects.toThrow("boom");
    expect(live).toEqual([{ type: "liveError", run: 1, message: expect.stringContaining("boom") }]);
    expect(errors).toEqual([expect.stringContaining("boom")]);
    w.onmessageerror!({} as MessageEvent);
    expect(errors).toHaveLength(2);
  });
});
