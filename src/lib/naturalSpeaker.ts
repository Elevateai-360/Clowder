/**
 * Speaking with the natural voice: text → pieces, each made by the speech worker and played in order,
 * with the next piece made while the current one plays. A piece that fails, or isn't ready 5 s after it
 * was asked for, ends with "fallback" and the unspoken rest in `lastRest` (the caller speaks it with the
 * Windows voice). Never rejects. No DOM or Electron here; make/play/cancel are passed in.
 */
import { speechPieces } from "./naturalVoice";

export interface Audio {
  samples: Float32Array;
  sampleRate: number;
}

export interface Playing {
  done: Promise<void>;
  stop(): void;
}

export interface NaturalSpeakerDeps {
  /** make one piece; `id` names it for `drop` */
  make(text: string, sid: number, id: number): Promise<Audio>;
  play(a: Audio, onStart: () => void): Playing;
  /** drop every piece still being made */
  cancel(): void;
  /** drop one piece that's no longer wanted (made for a reply that was cut short) */
  drop?(id: number): void;
  timeoutMs?: number;
}

export type SpeakResult = "done" | "stopped" | "fallback";

interface Job {
  key: string;
  id: number;
  settled: boolean;
  p: Promise<Audio>;
}

interface Active {
  playing?: Playing;
  finish: (r: SpeakResult) => void;
  /** pieces this reply asked for itself (not prepared ones), dropped if it's cut short */
  asked: Job[];
}

/** the first piece of each line is short, so its first sound comes soon */
const FIRST_MAX = 80;
const keyOf = (text: string, sid: number) => `${sid}|${text}`;

export class NaturalSpeaker {
  /** the unspoken rest after a "fallback" */
  lastRest = "";
  /** first pieces made ahead (the next sentences of a reply), kept until spoken or stopped */
  private prepared = new Map<string, Job>();
  private nextId = 1;
  private active: Active | null = null;

  constructor(private deps: NaturalSpeakerDeps) {}

  get speaking(): boolean {
    return !!this.active;
  }

  /** Start making the first piece of `text` now, so speaking it later starts at once. */
  prepare(text: string, sid: number): void {
    const first = speechPieces(text, 200, FIRST_MAX)[0];
    if (!first || this.prepared.has(keyOf(first, sid))) return;
    const job = this.ask(first, sid);
    this.prepared.set(job.key, job);
  }

  speak(text: string, sid: number, onStart?: () => void): Promise<SpeakResult> {
    this.halt();
    const pieces = speechPieces(text, 200, FIRST_MAX);
    if (!pieces.length) return Promise.resolve("done");
    return new Promise<SpeakResult>((finish) => {
      const act: Active = { finish, asked: [] };
      this.active = act;
      void this.run(pieces, sid, onStart, act);
    });
  }

  /** Stop speaking and drop everything being made or prepared. */
  stop(): void {
    this.halt();
    this.prepared.clear();
    this.deps.cancel();
  }

  /** End the current reply (a new one is starting): its own pieces still being made are dropped; prepared ones stay. */
  halt(): void {
    const a = this.active;
    if (!a) return;
    this.active = null;
    a.playing?.stop();
    for (const j of a.asked) if (!j.settled) this.deps.drop?.(j.id);
    a.finish("stopped");
  }

  private ask(text: string, sid: number): Job {
    const id = this.nextId++;
    const job: Job = { key: keyOf(text, sid), id, settled: false, p: this.deps.make(text, sid, id) };
    // a piece nobody waits for any more must not be an unhandled rejection
    job.p.then(
      () => (job.settled = true),
      () => (job.settled = true),
    );
    return job;
  }

  private take(text: string, sid: number, act: Active): Job {
    const j = this.prepared.get(keyOf(text, sid));
    if (j) {
      this.prepared.delete(j.key);
      return j;
    }
    const job = this.ask(text, sid);
    act.asked.push(job);
    return job;
  }

  /** The piece, if it comes within the limit from now (when it's needed, not when it was made ahead). */
  private within(job: Job): Promise<Audio> {
    const left = this.deps.timeoutMs ?? 5000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_res, rej) => {
      timer = setTimeout(() => rej(new Error("The natural voice took too long.")), left);
    });
    return Promise.race([job.p, late]).finally(() => clearTimeout(timer));
  }

  private async run(pieces: string[], sid: number, onStart: (() => void) | undefined, act: Active): Promise<void> {
    const end = (r: SpeakResult, rest = "") => {
      if (this.active !== act) return;
      this.active = null;
      if (r === "fallback") this.lastRest = rest;
      act.finish(r);
    };
    let started = false;
    let job = this.take(pieces[0], sid, act);
    for (let i = 0; i < pieces.length; i++) {
      let audio: Audio;
      try {
        audio = await this.within(job);
      } catch {
        return end("fallback", pieces.slice(i).join(" "));
      }
      if (this.active !== act) return;
      const next = i + 1 < pieces.length ? this.take(pieces[i + 1], sid, act) : null;
      const playing = this.deps.play(audio, () => {
        if (started) return;
        started = true;
        onStart?.();
      });
      act.playing = playing;
      await playing.done;
      act.playing = undefined;
      if (this.active !== act) return;
      if (next) job = next;
    }
    end("done");
  }
}
