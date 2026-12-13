/** Turns a crew activity event into a sentence (no time). Safe for the page: no node or electron imports. */
import { CREW_RULE_LABELS, type CrewEvent, type CrewRules } from "./crew";

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const centsOf = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** One rule value the way Settings words it. */
function ruleValue(key: keyof CrewRules, value: unknown): string {
  const { options } = CREW_RULE_LABELS[key];
  if (!options) return value === false ? "Off" : "On";
  return options.find(([v]) => v === value)?.[1] ?? String(value);
}

function rulesSentence(detail: Record<string, unknown>): string {
  const to = obj(detail.to);
  const parts = (Object.keys(CREW_RULE_LABELS) as (keyof CrewRules)[])
    .filter((k) => k in to)
    .map((k) => `${CREW_RULE_LABELS[k].label[0].toLowerCase()}${CREW_RULE_LABELS[k].label.slice(1)} → ${ruleValue(k, to[k])}`);
  return parts.length ? `: ${parts.join("; ")}` : "";
}

/** The sentence for one event, without the time. Unknown kinds and missing details still read sensibly. */
export function describeEvent(e: CrewEvent): string {
  const who = e.actorName || "Someone";
  const subject = str(e.subject);
  const d = obj(e.detail);
  const agent = subject ?? "an agent";
  switch (e.kind) {
    case "crew_created":
      return subject ? `${who} created the crew ${subject}` : `${who} created the crew`;
    case "crew_renamed":
      return str(d.from) && str(d.to) ? `${who} renamed the crew from ${d.from} to ${d.to}` : `${who} renamed the crew`;
    case "seats_changed":
      return `The crew went from ${String(d.from)} to ${String(d.to)} seats`;
    case "rules_changed":
      return `${who} changed the rules${rulesSentence(d)}`;
    case "invite_sent":
      return subject ? `${who} invited ${subject}` : `${who} sent an invite`;
    case "invite_revoked":
      return subject ? `${who} withdrew the invite to ${subject}` : `${who} withdrew an invite`;
    case "invite_accepted":
      return `${who} accepted the invite to join the crew`;
    case "invite_declined":
      return `${who} declined the invite to join the crew`;
    case "member_left":
      return `${who} left the crew`;
    case "member_removed":
      return `${who} removed ${subject ?? "someone"} from the crew`;
    case "agent_shared_with_crew":
      return `${who} shared ${agent} with the crew`;
    case "crew_agent_changed": {
      const fields = Array.isArray(d.fields) ? d.fields.filter((f): f is string => typeof f === "string" && !!f) : [];
      return `${who} changed ${agent}${fields.length ? `: ${fields.join(", ")}` : ""}`;
    }
    case "crew_agent_stopped":
      return `${who} stopped sharing ${agent} with the crew`;
    case "credits_added": {
      const cents = centsOf(d.cents);
      if (d.source === "paddle") return cents === null ? "Credits were bought" : `$${(cents / 100).toFixed(2)} of credits were bought`;
      return cents === null ? "Clowder added credits" : `Clowder added $${(cents / 100).toFixed(2)} of credits`;
    }
    case "credits_refunded": {
      const cents = centsOf(d.cents);
      return cents === null ? "A refund removed credits" : `A refund removed $${(Math.abs(cents) / 100).toFixed(2)} of credits`;
    }
    case "plan_started":
      return "The Crew plan started";
    case "plan_ended":
      return "The Crew plan ended";
    case "library_published":
      return `${who} published ${agent} to the crew library`;
    case "library_updated":
      return `${who} updated ${agent} in the crew library`;
    case "library_removed":
      return `${who} removed ${agent} from the crew library`;
    case "agent_shared": {
      const to = str(d.to);
      if (!to) return `${who} shared ${agent}`;
      return `${who} shared ${agent} with ${to}${d.crewmate === true ? "" : " (outside the crew)"}`;
    }
    default:
      return `${who} did something`;
  }
}
