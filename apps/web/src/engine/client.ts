import { stampClock } from "@/parts/rtc";
import type {
  DcSolution,
  EngineCall,
  EngineResponse,
  ImportedLibrary,
  LiveAction,
  LiveEvent,
  LiveParams,
  Netlist,
  TranParams,
  TranResult,
} from "./protocol";

/** The part of the Worker API the client needs (lets tests use a fake). */
export interface WorkerLike {
  postMessage(msg: unknown): void;
  onmessage: ((e: MessageEvent) => void) | null;
  onerror?: ((e: ErrorEvent) => void) | null;
  onmessageerror?: ((e: MessageEvent) => void) | null;
  terminate(): void;
}

/** Promise-based wrapper around the engine worker's message protocol. */
export class EngineClient {
  private nextId = 1;
  private pending = new Map<number, (r: EngineResponse) => void>();
  private nextRun = 1;
  /** Receives chunks and errors of the current live run. */
  onLive: ((e: LiveEvent) => void) | null = null;
  /** Receives worker-level failures (an uncaught error, an unreadable message). */
  onError: ((message: string) => void) | null = null;
  /** Id of the live run whose events are delivered; older runs' events are dropped. */
  private liveRun = 0;

  constructor(private worker: WorkerLike) {
    worker.onmessage = (e: MessageEvent<EngineResponse | LiveEvent>) => {
      if (!("id" in e.data)) {
        if (e.data.run === this.liveRun) this.onLive?.(e.data);
        return;
      }
      const resolve = this.pending.get(e.data.id);
      this.pending.delete(e.data.id);
      resolve?.(e.data);
    };
    worker.onerror = (e) => this.fail(`Engine worker error: ${e.message || "unknown error"}`);
    worker.onmessageerror = () => this.fail("Engine worker sent a message that could not be read");
  }

  /** A worker-level failure: fail every waiting call, end the live run, and report it. */
  private fail(message: string) {
    for (const [id, resolve] of this.pending) resolve({ id, type: "error", message });
    this.pending.clear();
    if (this.liveRun) this.onLive?.({ type: "liveError", run: this.liveRun, message });
    this.liveRun = 0;
    this.onError?.(message);
  }

  private call(body: EngineCall): Promise<EngineResponse> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.worker.postMessage({ ...body, id });
    });
  }

  /** Load the engine; resolves with its version. */
  async init(): Promise<string> {
    const r = await this.call({ type: "init" });
    if (r.type === "ready") return r.version;
    throw new Error(r.type === "error" ? r.message : `unexpected reply ${r.type}`);
  }

  /** Solve the DC operating point. */
  async solveDc(netlist: Netlist): Promise<DcSolution> {
    const r = await this.call({ type: "solveDc", netlist });
    if (r.type === "dcResult") return r.solution;
    throw new Error(r.type === "error" ? r.message : `unexpected reply ${r.type}`);
  }

  /** Run a transient analysis. */
  async runTransient(netlist: Netlist, params: TranParams): Promise<TranResult> {
    const r = await this.call({ type: "runTransient", netlist, params });
    if (r.type === "tranResult") return r.result;
    throw new Error(r.type === "error" ? r.message : `unexpected reply ${r.type}`);
  }

  /** Parse SPICE text (`.model`, `.subckt`, ...); problems come back as warnings. */
  async importSpice(text: string): Promise<ImportedLibrary> {
    const r = await this.call({ type: "importSpice", text });
    if (r.type === "imported") return r.library;
    throw new Error(r.type === "error" ? r.message : `unexpected reply ${r.type}`);
  }

  /** Start a live run, replacing the current one. Events arrive on `onLive`. */
  async startLive(netlist: Netlist, params: LiveParams, speed: number, probes: string[]): Promise<void> {
    const run = this.nextRun++;
    this.liveRun = run;
    // RTCs on the computer's clock start at the local time now.
    const clocked = stampClock(netlist, Date.now());
    expect(
      await this.call({ type: "liveStart", run, netlist: clocked, params, speed, probes }),
      "liveStarted",
    );
  }

  async controlLive(action: LiveAction): Promise<void> {
    if (action === "stop") this.liveRun = 0;
    expect(await this.call({ type: "liveControl", action }), "ok");
  }

  async setLiveSpeed(speed: number): Promise<void> {
    expect(await this.call({ type: "liveSpeed", speed }), "ok");
  }

  async setLiveProbes(probes: string[]): Promise<void> {
    expect(await this.call({ type: "liveProbes", probes }), "ok");
  }

  /** Set input `index` of `element` in the running circuit (no-op when nothing runs). */
  async setLiveInput(element: string, index: number, value: number): Promise<void> {
    expect(await this.call({ type: "liveInput", element, index, value }), "ok");
  }

  /** Send bytes to the serial port of microcontroller `element` in the running circuit. */
  async sendLiveSerial(element: string, bytes: number[]): Promise<void> {
    expect(await this.call({ type: "liveSerial", element, bytes }), "ok");
  }

  dispose() {
    this.worker.terminate();
    this.pending.clear();
  }
}

function expect(r: EngineResponse, type: EngineResponse["type"]) {
  if (r.type !== type) throw new Error(r.type === "error" ? r.message : `unexpected reply ${r.type}`);
}

/** Start the engine in a module worker (browser only). */
export function createEngine(): EngineClient {
  const worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
  return new EngineClient(worker);
}
