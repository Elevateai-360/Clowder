/**
 * The natural voice and the Chief: when the download first turns Ready (from Settings or any agent's voice
 * list), the Chief switches to Natural voice 4 and remembers its voice; Remove gives that voice back.
 * Other agents keep their choice.
 */
import { chiefRestore, chiefSwitch, type NaturalVoiceStatus } from "../lib/naturalVoice";
import { setPrefs, updateBot } from "./actions";
import { getState } from "./store";
import { chiefOf } from "./voiceBridge";

export function watchNaturalVoiceSwitch(): () => void {
  const api = typeof window === "undefined" ? undefined : window.desktop?.naturalVoice;
  if (!api) return () => undefined;
  let last: NaturalVoiceStatus["state"] | null = null;
  const apply = (s: NaturalVoiceStatus) => {
    const st = getState();
    const chief = chiefOf(st);
    if (s.state === "ready") {
      const sw = chiefSwitch({ status: s, chief, switched: !!st.prefs.naturalVoiceSwitched });
      if (sw && chief) {
        updateBot(chief.id, sw);
        setPrefs({ naturalVoiceSwitched: true });
      }
    } else if (s.state === "missing" && last === "ready") {
      const back = chiefRestore(chief);
      if (back && chief) updateBot(chief.id, back);
      setPrefs({ naturalVoiceSwitched: false });
    }
    last = s.state;
  };
  void api.get().then(apply, () => undefined);
  return api.onStatus(apply);
}
