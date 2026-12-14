export const LOCAL_SPEECH_ID = "local:faster-whisper:turbo-v2";
export interface LocalSpeechStatus {
  phase: "missing" | "installing" | "ready" | "error";
  message: string;
}
