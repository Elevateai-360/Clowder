// One push-to-talk press in the main process. The shortcut fires press(); the release helper
// says when the keys come up; the worker says when the request ended (heard or nothing).
// The mic is opened for the press and closed when it ends.
import { pressKind } from "../../lib/pushToTalk";
import type { ToWorker } from "./worker";

export interface PushControllerDeps {
  now(): number;
  /** The engine is up, the screen isn't locked, and voice + push-to-talk are on. */
  canPress(): boolean;
  toWorker(m: ToWorker): void;
  setMic(on: boolean): void;
  keys: { readonly alive: boolean; watch(vks: number[], onUp: () => void): void; cancel(): void };
  /** The keys of the current shortcut (it can change while the app runs). */
  vks(): number[];
  onPush(): void;
}

/** Windows repeats a held shortcut about every 30-500 ms; a quieter gap than this means the keys were let go. */
const REPEAT_GAP_MS = 700;

export class PushController {
  private downAt = 0;
  /** A request is being collected for this press. */
  private active = false;
  /** The release of this press is still being watched for (the keys may still be down). */
  private watching = false;
  /** The worker was told the keys are up (or never will be watched). */
  private ended = false;
  /** When the shortcut last fired (Windows repeats it while held), and whether its release can't be seen. */
  private lastFireAt = -Infinity;
  private blind = false;

  constructor(private deps: PushControllerDeps) {}

  get pushing(): boolean {
    return this.active;
  }

  /** A press would be taken now (the engine is up, not locked, voice and push-to-talk on). */
  canPressNow(): boolean {
    return this.deps.canPress();
  }

  press(): void {
    const now = this.deps.now();
    const sinceLast = now - this.lastFireAt;
    this.lastFireAt = now;
    // A held shortcut repeats; a press whose keys are still down never starts a second request.
    if (this.active || this.watching) return;
    // Without the helper the release can't be seen: a shortcut still firing within REPEAT_GAP_MS is the same hold.
    if (this.blind && sinceLast < REPEAT_GAP_MS) return;
    if (!this.deps.canPress()) return;
    this.active = true;
    this.ended = false;
    this.downAt = now;
    this.blind = !this.deps.keys.alive;
    this.deps.setMic(true);
    this.deps.toWorker({ type: "push-start" });
    this.deps.onPush();
    if (!this.deps.keys.alive) {
      // No way to see the release: every press is a tap, ended by silence.
      this.end(false);
      return;
    }
    this.watching = true;
    this.deps.keys.watch(this.deps.vks(), () => {
      this.watching = false;
      if (!this.active || this.ended) return;
      this.end(pressKind(this.downAt, this.deps.now()) === "hold");
    });
  }

  /** The worker finished this press's request (heard something or gave up). */
  heardOrNothing(): void {
    if (!this.active) return;
    this.active = false;
    this.deps.setMic(false);
  }

  /** The release helper died. A hold in progress ends like a tap, so silence ends it. */
  helperExited(): void {
    this.watching = false;
    this.blind = true;
    if (this.active && !this.ended) this.end(false);
  }

  /** Lock, mute on, Hey Chief or push-to-talk turned off, or voice stopped. */
  cancel(): void {
    if (!this.active) return;
    this.active = false;
    this.watching = false;
    this.deps.toWorker({ type: "cancel" });
    this.deps.keys.cancel();
    this.deps.setMic(false);
  }

  private end(hold: boolean): void {
    this.ended = true;
    this.deps.toWorker({ type: "push-end", hold });
  }
}
