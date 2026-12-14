import { speakerName, speakerParts } from "../../lib/meetings";
import { speakerColor } from "./ui";

/** Text with "You", "Others" and renamed speaker names highlighted (renames swapped in for display). */
export function SpeakerText({ text, speakers }: { text: string; speakers?: Record<string, string> }) {
  const you = speakerName({ speakers }, "You");
  return <>{speakerParts(text, speakers).map((p, i) => p.speaker
    ? <span key={i} className={`font-medium ${speakerColor(p.speaker === you)}`}>{p.speaker}</span>
    : <span key={i}>{p.text}</span>)}</>;
}
