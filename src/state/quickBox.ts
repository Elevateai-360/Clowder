/**
 * The quick box (src/host/quickBox.ts): keeps its shortcut on or off with the setting, and posts what was typed
 * in it to the Chief of Staff's current thread, as if typed in Clowder (queued while the Chief is busy).
 */
import { sendUserMessage, toast } from "./actions";
import { getState, subscribe } from "./store";
import { chiefOf } from "./voiceBridge";

export function startQuickBox(): () => void {
  const api = window.desktop?.quickBox;
  if (!api || window.desktop?.worker) return () => undefined;
  let want: boolean | null = null;
  const sync = () => {
    const on = getState().prefs.quickBox !== false;
    if (on === want) return;
    want = on;
    void api.set(on).then(
      (ok) => {
        if (on && !ok) toast("Ctrl+Alt+K is already used by another app, so the quick box can't open with it.");
      },
      () => undefined,
    );
  };
  sync();
  const offStore = subscribe(sync);
  const offSend = api.onSend(({ text }) => {
    const chief = chiefOf(getState());
    if (!chief) {
      toast("There's no Chief of Staff to send that to. Add one in Team.");
      return;
    }
    void sendUserMessage(String(text ?? ""), { botId: chief.id });
  });
  return () => {
    offStore();
    offSend();
    void api.set(false).catch(() => undefined);
  };
}
