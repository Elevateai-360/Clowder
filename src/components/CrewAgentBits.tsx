import { useEffect, useState } from "react";
import { confirmDialog } from "./ConfirmDialog";
import type { Bot } from "../types";
import { removeJustForMe, shareWithCrew, stopSharing, crewUserId } from "../state/crewAgents";
import { useCrewPlan } from "../state/crew";
import { canEditCrewAgent, canShareWithCrew } from "../lib/crew";
import { toast } from "../state/actions";
import { Sheet, Switch } from "./Sheet";
import { ago } from "./ThreadTree";

export const STOP_SHARING_CONFIRM = "Everyone keeps a private copy as it is now.";

export const EDIT_REFUSED_NOTE = "Only whoever shared this agent, or the captain, can change it.";
export const SHARE_REFUSED_NOTE = "Only the captain can share agents with this crew.";

/** The signed-in user's id; undefined until it is known. */
function useCrewMe(): string | null | undefined {
  const [me, setMe] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void crewUserId().then((id) => live && setMe(id));
    return () => {
      live = false;
    };
  }, []);
  return me;
}

/** Whether this person may change a given agent's shared setup under the crew's rules. Editable until the user id is known (the server still refuses). */
export function useCrewEditCheck(): (bot: Bot | undefined) => boolean {
  const plan = useCrewPlan();
  const me = useCrewMe();
  return (bot) => !bot?.crewAgent || me === undefined || canEditCrewAgent(plan, me, bot.crewAgent);
}

/** Paid crew (two seats or more, same rule as the crew library), whether this person may stop sharing a given agent, and what the crew's rules let them do. */
export function useCrewAgentRights(bot: Bot | undefined): { paid: boolean; canStop: boolean; canShare: boolean; canEdit: boolean } {
  const plan = useCrewPlan();
  const me = useCrewMe();
  const paid = !!plan?.crew && plan.crew.seats >= 2 && !!window.desktop?.crewAgents;
  const captain = plan?.crew?.role === "owner";
  const link = bot?.crewAgent;
  const canStop = !!link && (captain || (!!me && link.createdBy === me));
  const canShare = canShareWithCrew(plan, me);
  const canEdit = !link || me === undefined || canEditCrewAgent(plan, me, link);
  return { paid, canStop, canShare, canEdit };
}

/** Stop sharing, after a confirm. True when it stopped. */
export async function confirmStopSharing(bot: Bot): Promise<boolean> {
  if (!(await confirmDialog({ title: `Stop sharing ${bot.name}?`, body: STOP_SHARING_CONFIRM, confirmLabel: "Stop sharing", danger: true }))) return false;
  return stopSharing(bot.id);
}

/** "just now" / "5m ago" for an ISO time */
function agoText(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "a while ago";
  const a = ago(t);
  return a === "now" ? "just now" : `${a} ago`;
}

/** The agent editor's crew row: the Share with crew switch, and what the crew sees once it's shared. */
export function CrewShareRow({ bot }: { bot: Bot }) {
  const { paid, canStop, canShare } = useCrewAgentRights(bot);
  const [busy, setBusy] = useState(false);
  const link = bot.crewAgent;
  if (!paid && !link) return null; // not a paid crew: nothing to offer

  const edited = link?.editedBy;
  const onChange = async (next: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      if (next) await shareWithCrew(bot.id);
      else if (canStop) await confirmStopSharing(bot);
    } finally {
      setBusy(false);
    }
  };
  // a crewmate who isn't the creator or captain gets no off switch; they leave via Remove just for me when deleting
  const showSwitch = link ? canStop && paid : paid && canShare;
  return (
    <div className="flex items-start justify-between gap-3 rounded-[12px] bg-white/[0.03] p-3 ring-1 ring-white/[0.06]">
      <span className="min-w-0 flex-1">
        <span className="block text-[12.5px] text-ink">Share with crew</span>
        <span role="status" aria-live="polite" className="block break-words text-[11.5px] leading-4 text-ink-tertiary">
          {link ? (
            <>
              Shared with your crew
              {edited ? (
                <>
                  {" · edited by "}
                  <span className="inline-block max-w-[11rem] truncate align-bottom">{edited.name}</span>
                  {`, ${agoText(edited.at)}`}
                </>
              ) : null}
              {link.paused ? " · Crew paused" : ""}
              {!showSwitch ? ". Only whoever shared it, or the captain, can stop sharing. Delete it to remove it just for you." : ""}
            </>
          ) : !canShare ? (
            SHARE_REFUSED_NOTE
          ) : (
            "Everyone in your crew gets this agent. Its setup, lessons and playbooks stay in sync. Its model, memory and threads stay yours."
          )}
        </span>
      </span>
      {showSwitch && (
        <span aria-busy={busy}>
          <Switch label="Share with crew" checked={!!link} onChange={(v) => void onChange(v)} />
        </span>
      )}
    </div>
  );
}

/** Deleting a crew agent: take it off this computer only, or (creator/captain) stop sharing it. */
export function CrewRemoveDialog({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const { canStop } = useCrewAgentRights(bot);
  const [busy, setBusy] = useState(false);
  const justMe = () => {
    removeJustForMe(bot.id);
    toast(`${bot.name} removed just for you`);
    onClose();
  };
  const stop = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (await confirmStopSharing(bot)) onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title="Remove a crew agent" subtitle="This agent is shared with your crew." onClose={onClose} width="max-w-[460px]">
      <div className="space-y-3 p-5">
        <p className="break-words text-[12.5px] leading-5 text-ink-secondary">
          <span className="inline-block max-w-full truncate align-bottom font-medium text-ink">{bot.name}</span> stays with the rest of the crew. Removing it just for you takes it off this computer, and it won't come back.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className="h-9 rounded-[9px] px-4 text-[13px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink">
            Cancel
          </button>
          {canStop && (
            <button type="button" disabled={busy} onClick={() => void stop()} className="h-9 rounded-[9px] bg-white/[0.07] px-4 text-[13px] text-ink hover:bg-white/[0.1] disabled:text-ink-tertiary">
              Stop sharing
            </button>
          )}
          <button type="button" onClick={justMe} className="h-9 rounded-[9px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110">
            Remove just for me
          </button>
        </div>
      </div>
    </Sheet>
  );
}
