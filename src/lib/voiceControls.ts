import type { VoiceListenStatus } from "./voiceListen";

/** Accessible name for the dot: the muted state must not rely on colour alone. */
export function dotLabel(muted: boolean, inUse = false): string {
  if (inUse) return "Hey Chief is in use";
  return muted ? "Hey Chief is muted" : "Listening for Hey Chief";
}

const labels = {
  off: "Voice is off",
  "needs-models": "Speech model required",
  downloading: "Downloading speech model",
  starting: "Starting voice",
  listening: dotLabel(false),
  "push-only": "Push-to-talk only",
  idle: "Voice is idle",
  muted: dotLabel(true),
  locked: "Voice is paused",
  error: "Voice needs attention",
};

const actionLabels = {
  stop: "Stop current request",
  hour: "Mute for 1 hour",
  mute: "Mute until I unmute",
  unmute: "Unmute",
  off: "Turn off voice",
};
export type VoiceAction = keyof typeof actionLabels;
export const muteValues = { hour: 60, mute: "forever", unmute: "unmute" } as const;

/** Only expose the state and valid commands to the native tray, never conversation text. */
export function voiceControls(status: VoiceListenStatus) {
  const { phase, inUse, mutedUntil } = status;
  const actions: VoiceAction[] = [];
  if (inUse) actions.push("stop");
  if (phase === "listening") actions.push("hour", "mute");
  if (phase === "muted") actions.push("unmute");
  if (phase !== "off") actions.push("off");
  let label = labels[phase];
  if (inUse) {
    label = dotLabel(phase === "muted", true);
  } else if (phase === "muted" && mutedUntil) {
    label = "Muted until " + new Date(mutedUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  return { label, actions: actions.map((action) => ({ action, label: actionLabels[action] })) };
}
