/** Tones on the computer's speaker, one per name, through the browser's Web Audio. */

/** Loudness of one tone (0–1): square waves sound loud, and several may play at once. */
const VOLUME = 0.04;
/** Time constant (s) of a change of loudness or pitch: no clicks. */
const SMOOTH = 5e-3;

export class ToneBank {
  private ctx: AudioContext | null = null;
  private tones = new Map<string, { osc: OscillatorNode; gain: GainNode }>();

  /** Sound `name` at `hz` from now on; null silences it. */
  set(name: string, hz: number | null) {
    if (hz === null) return this.end(name);
    // Made at the first tone: browsers allow sound only after a click or a key press.
    this.ctx ??= new AudioContext();
    if (this.ctx.state === "suspended") void this.ctx.resume();
    const now = this.ctx.currentTime;
    const tone = this.tones.get(name);
    if (tone) {
      tone.osc.frequency.setTargetAtTime(hz, now, SMOOTH);
      return;
    }
    const osc = new OscillatorNode(this.ctx, { type: "square", frequency: hz });
    const gain = new GainNode(this.ctx, { gain: 0 });
    osc.connect(gain).connect(this.ctx.destination);
    gain.gain.setTargetAtTime(VOLUME, now, SMOOTH);
    osc.start();
    this.tones.set(name, { osc, gain });
  }

  /** Silence every tone and free the audio device. */
  close() {
    for (const name of [...this.tones.keys()]) this.end(name);
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) setTimeout(() => void ctx.close(), 100);
  }

  private end(name: string) {
    const tone = this.tones.get(name);
    if (!tone || !this.ctx) return;
    this.tones.delete(name);
    const now = this.ctx.currentTime;
    tone.gain.gain.cancelScheduledValues(now);
    tone.gain.gain.setTargetAtTime(0, now, SMOOTH);
    tone.osc.stop(now + 10 * SMOOTH);
  }
}
