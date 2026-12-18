// Choosing the text of a "Hey Chief" request when cloud recognition is on: the cloud's words when it
// gave a request, else the words this PC heard.
import { hasWake, stripWake } from "./pipeline";

const SOUNDS_LIKE_HEY = /^(?:h\w{0,3}|i)$/i;
const SOUNDS_LIKE_CHIEF = /^(?:ch|sh|c)(?:ee|ie|ei|e|i)(?:f+|sh|ef)?$/i;
const FIRST_TWO = /^\s*([\p{L}\p{N}]+)[\s,.]+([\p{L}\p{N}]+)(?=[\s,.!?;:-]|$)[\s,.!?;:-]*/u;

/** The request without its wake phrase, including Whisper's spellings of it ("Hey Ceef", "I, Cheef", "Hey Chish"). */
export function stripCloudWake(text: string): string {
  if (hasWake(text)) return stripWake(text);
  const m = FIRST_TWO.exec(text);
  if (m && SOUNDS_LIKE_HEY.test(m[1]!) && SOUNDS_LIKE_CHIEF.test(m[2]!)) return stripWake(text.slice(m[0].length));
  return text.trim();
}

/** `followUp`: a reply in the reply window, which has no wake phrase to remove. */
export function requestText(local: string, cloud: { text?: string; error?: string }, followUp: boolean): { text: string; used: "cloud" | "local"; why?: string } {
  if (cloud.error) return { text: local, used: "local", why: cloud.error };
  const said = String(cloud.text ?? "").trim();
  if (!said) return { text: local, used: "local", why: "empty" };
  // a reply may call the wake word again ("Hey Chief, no", "Hey Ceef, can you…"): the wake phrase goes;
  // a reply without one is kept whole
  if (followUp) return { text: stripCloudWake(said) || said, used: "cloud" };
  const request = stripCloudWake(said);
  if (!request) return { text: local, used: "local", why: "only the wake phrase" };
  // a wake spelling we don't know ("Hey Keith, stop.") would stay in the request: this PC's words are safer
  if (request === said) return { text: local, used: "local", why: "wake phrase not found" };
  return { text: request, used: "cloud" };
}
