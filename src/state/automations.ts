import { nextAutomationRun } from "../lib/taskTriggers";
import type { Automation } from "../types";
import { setState } from "./store";

export function saveAutomation(draft: Omit<Automation, "nextRun">): Automation {
  const routine: Automation = { ...draft, nextRun: nextAutomationRun(draft, Date.now() - 1) };
  setState((s) => ({
    automations: s.automations.some((a) => a.id === routine.id)
      ? s.automations.map((a) => a.id === routine.id ? { ...a, ...routine } : a)
      : [routine, ...s.automations],
  }));
  return routine;
}
