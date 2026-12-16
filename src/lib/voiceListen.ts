/** Shared by the main process and the page: no node or electron imports. */
import type { Strictness, VoiceResult } from "./voiceCheck";

export interface VoiceListenSettings {
  enabled: boolean;
  deviceId: string;
  /** label of the chosen mic: device ids differ per page origin, so the capture page falls back to matching this */
  deviceLabel: string;
  /** 0 = not muted, -1 = until unmuted, else epoch ms */
  muteUntil: number;
  /** how the voice check treats other voices (only when a voiceprint exists) */
  strictness: Strictness;
}
export type VoiceListenPhase = "off" | "needs-models" | "downloading" | "starting" | "listening" | "muted" | "locked" | "error";
export interface VoiceListenStatus {
  phase: VoiceListenPhase;
  message: string;
  progress?: number;
  mutedUntil?: number;
  /** set on an error the user can retry from the card ("download": the model download stopped) */
  retry?: "download";
  /** a voiceprint is saved: the voice check is on */
  voiceprint: boolean;
}
export interface VoiceHeard {
  text: string;
  seconds: number;
  followUp: boolean;
  at: number;
  /** the voice check's result for this speech, and its score (null when not judged) */
  voice: VoiceResult;
  score: number | null;
}
/** A wake (or a follow-up window) that gave no words. */
export interface VoiceMissed {
  followUp: boolean;
  at: number;
}
/** The status message while listening normally (anything else while listening is a notice worth showing). */
export const LISTENING_MESSAGE = 'Listening for "Hey Chief".';
/** Size of the one-time speech model download, for the confirmation copy. */
export const PARAKEET_MB = 661;
