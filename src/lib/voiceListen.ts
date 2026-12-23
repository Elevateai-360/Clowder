/** Shared by the main process and the page: no node or electron imports. */
import type { Strictness, VoiceResult } from "./voiceCheck";
import type { ProviderConnection } from "../types";

/** relaxed: a request starts straight away. strict: it is repeated back and waits for "yes". */
export type RepeatBack = "relaxed" | "strict";
/** where a request (the words after "Hey Chief") is turned into text; listening for "Hey Chief" is always on this PC */
export type Recognition = "local" | "cloud";

export interface VoiceListenSettings {
  enabled: boolean;
  deviceId: string;
  /** label of the chosen mic: device ids differ per page origin, so the capture page falls back to matching this */
  deviceLabel: string;
  /** 0 = not muted, -1 = until unmuted, else epoch ms */
  muteUntil: number;
  /** how the voice check treats other voices (only when a voiceprint exists) */
  strictness: Strictness;
  repeatBack: RepeatBack;
  /** the pill at the bottom of the screen while Hey Chief is in use */
  showPill: boolean;
  /** the chime on a wake and when the reply window opens */
  sounds: boolean;
  recognition: Recognition;
  /** listen for "Hey Chief" (off: only push-to-talk starts a request, and the mic is closed between presses) */
  wakeWord: boolean;
  pushToTalk: boolean;
  /** the push-to-talk shortcut, an Electron accelerator such as "Control+Alt+Space" */
  pushToTalkKeys: string;
  /** say a short line now and then while long work goes on */
  sayProgress: boolean;
  /** a fast model decides the unclear approval steps (src/lib/riskJudge.ts); on by default */
  riskJudge: boolean;
  /** talk over Chief: speaking while it talks stops it and is heard as a request; on by default */
  talkOver: boolean;
  /** head start: the Chief starts on a request at a pause and waits for the user to finish before acting; on by default */
  headStart: boolean;
}
export const DEFAULT_VOICE_SETTINGS: VoiceListenSettings = { enabled: false, deviceId: "", deviceLabel: "", muteUntil: 0, strictness: "normal", repeatBack: "relaxed", showPill: true, sounds: true, recognition: "local", wakeWord: true, pushToTalk: false, pushToTalkKeys: "Control+Alt+Space", sayProgress: true, riskJudge: true, talkOver: true, headStart: true };

/** The Groq account that cloud recognition uses: switched on and with a key. */
export function groqReady(connections: ProviderConnection[]): ProviderConnection | undefined {
  return connections.find((c) => c.kind === "groq" && c.enabled && c.hasKey);
}
/** push-only: the engine runs but only push-to-talk starts a request; idle: on, but neither way to start is on */
export type VoiceListenPhase = "off" | "needs-models" | "downloading" | "starting" | "listening" | "push-only" | "idle" | "muted" | "locked" | "error";
export interface VoiceListenStatus {
  phase: VoiceListenPhase;
  message: string;
  progress?: number;
  mutedUntil?: number;
  /** set on an error the user can retry from the card ("download": the model download stopped) */
  retry?: "download";
  /** a voiceprint is saved: the voice check is on */
  voiceprint: boolean;
  /** ms from the end of the last request to its first spoken word */
  lastFirstWordMs?: number;
  /** a voice conversation is under way (what the pill shows) */
  inUse?: true;
  /** the push-to-talk shortcut couldn't be registered (another app has it) */
  pushError?: string;
  /** the release helper isn't running: every press is a tap */
  holdUnavailable?: true;
}
export interface VoiceHeard {
  text: string;
  seconds: number;
  followUp: boolean;
  at: number;
  /** the voice check's result for this speech, and its score (null when not judged) */
  voice: VoiceResult;
  score: number | null;
  /** ms from when the user stopped speaking to this text */
  endedMs: number;
  /** the text had the wake phrase (or needed none); false = maybe a false wake, or cut off at the time limit */
  wakeConfirmed: boolean;
  /** started by the push-to-talk shortcut */
  pushed?: true;
  /** started by talking over Chief */
  barged?: true;
}
/** Head start: the words so far at a short pause (wake phrase stripped); seq starts at 1 per request. */
export interface VoicePartial {
  text: string;
  seq: number;
}
/** A wake (or a follow-up window) that gave no words. */
export interface VoiceMissed {
  followUp: boolean;
  at: number;
  /** what was heard after the wake, if anything: the wake phrase on its own */
  heard?: string;
  /** a push-to-talk press that gave no words */
  pushed?: true;
  /** talking over Chief that gave no words */
  barged?: true;
}
/** The status message while listening normally (anything else while listening is a notice worth showing). */
export const LISTENING_MESSAGE = 'Listening for "Hey Chief".';
/** Size of the one-time speech model download, for the confirmation copy. */
export const PARAKEET_MB = 661;
