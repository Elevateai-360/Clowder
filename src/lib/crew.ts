/** Crew plan types and price. Safe for the page: no node or electron imports. */

export interface CrewMember {
  userId: string;
  email: string;
  name: string | null;
  role: "owner" | "member";
  joinedAt: string;
}

export interface CrewInvite {
  id: string;
  email: string;
  createdAt: string;
}

/** What the captain lets crewmates do. Applied by the server only while the crew has two or more seats. */
export interface CrewRules {
  share_agents: "anyone" | "captain";
  edit_agents: "anyone" | "owner";
  publish_library: "anyone" | "captain";
  share_outside: boolean;
}

export const CREW_RULE_DEFAULTS: CrewRules = { share_agents: "anyone", edit_agents: "anyone", publish_library: "anyone", share_outside: true };

/** The rules from whatever the server sent: missing, unknown or bad values read as the defaults. */
export function effectiveRules(raw: unknown): CrewRules {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const D = CREW_RULE_DEFAULTS;
  return {
    share_agents: r.share_agents === "captain" ? "captain" : D.share_agents,
    edit_agents: r.edit_agents === "owner" ? "owner" : D.edit_agents,
    publish_library: r.publish_library === "captain" ? "captain" : D.publish_library,
    share_outside: typeof r.share_outside === "boolean" ? r.share_outside : D.share_outside,
  };
}

/** How each rule reads in Settings and in the activity log. Choice rules list their values as [value, text]. */
export const CREW_RULE_LABELS: {
  [K in keyof CrewRules]: { label: string; options: [CrewRules[K] & string, string][] | null };
} = {
  share_agents: { label: "Who can share agents with the crew", options: [["anyone", "Anyone in the crew"], ["captain", "Captain only"]] },
  edit_agents: { label: "Who can change a crew agent", options: [["anyone", "Anyone in the crew"], ["owner", "Whoever shared it and the captain"]] },
  publish_library: { label: "Who can publish to the crew library", options: [["anyone", "Anyone in the crew"], ["captain", "Captain only"]] },
  share_outside: { label: "Crewmates can share agents outside the crew", options: null },
};

export interface CrewInfo {
  id: string;
  name: string;
  role: "owner" | "member";
  seats: number;
  members: CrewMember[];
  /** only the captain gets these; empty for crewmates */
  invites: CrewInvite[];
  /** the rules in force (all four keys) */
  rules: CrewRules;
  /** the Paddle subscription behind the plan; null when the plan was not bought through Clowder */
  billing: { status: string; seats: number; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean } | null;
  /** the plan was set up by Clowder, not bought: nothing to manage in the browser */
  comped: boolean;
}

/** One line of the crew's activity log (captain only). */
export interface CrewEvent {
  id: number;
  at: string;
  /** null for a service write */
  actorId: string | null;
  actorName: string;
  kind: string;
  subject: string | null;
  detail: Record<string, unknown>;
}

export interface InviteToMe {
  id: string;
  crewName: string;
  captainEmail: string | null;
  captainName: string | null;
  createdAt: string;
}

/** The crew's Clowder credits: what was added, what is left, and (to the captain) who spent what. */
export interface CreditsStatus {
  /** the crew's pool; absent for someone with no paid crew */
  balanceCents?: number;
  remainingCents?: number;
  members?: { userId: string; name: string; spentCents: number }[];
  /** the caller's own credits, when they have bought any */
  own?: { balanceCents: number; remainingCents: number; spentCents: number };
}

export interface CrewPlan {
  plan: "free" | "crew";
  sharesLeft: number;
  sharesPerMonth: number;
  crew: CrewInfo | null;
  invitesToMe: InviteToMe[];
  /** the caller has bought credits of their own */
  ownCredits: boolean;
}

/** Clowder credits come with a paid crew, or from credits the person bought themselves. */
export function creditsAvailable(plan: CrewPlan | null | undefined): boolean {
  return (plan?.plan === "crew" && !!plan.crew) || plan?.ownCredits === true;
}

/** free shares a month to anyone outside the crew */
export const FREE_SHARES = 3;

/** dollars a month for a crew of two (captain included) */
export const CREW_BASE_PRICE = 29;
/** dollars of Clowder credits the plan adds each month */
export const CREW_MONTHLY_CREDITS = 10;
/** the credit packs on sale, in dollars */
export const CREDIT_PACKS = [10, 25] as const;
/** dollars a month for each crewmate after the first */
export const CREW_EXTRA_PRICE = 7;

/** Dollars a month for a crew of `seats` people (captain included). */
export function crewPrice(seats: number): number {
  return seats < 2 ? 0 : CREW_BASE_PRICE + CREW_EXTRA_PRICE * (seats - 2);
}

/** Rules bind crewmates of a paid crew only; the captain, no crew and a lapsed crew are never limited. */
function bound(plan: CrewPlan | null | undefined): CrewInfo | null {
  const c = plan?.crew;
  return c && c.seats >= 2 && c.role !== "owner" ? c : null;
}

export function canShareWithCrew(plan: CrewPlan | null | undefined, _me?: string | null): boolean {
  const c = bound(plan);
  return !c || effectiveRules(c.rules).share_agents === "anyone";
}

/** `link.createdBy` is whoever shared the agent with the crew. */
export function canEditCrewAgent(plan: CrewPlan | null | undefined, me: string | null | undefined, link: { createdBy?: string } | null | undefined): boolean {
  const c = bound(plan);
  if (!c || effectiveRules(c.rules).edit_agents === "anyone") return true;
  return !!me && link?.createdBy === me;
}

export function canPublishLibrary(plan: CrewPlan | null | undefined, _me?: string | null): boolean {
  const c = bound(plan);
  return !c || effectiveRules(c.rules).publish_library === "anyone";
}

export function canShareOutside(plan: CrewPlan | null | undefined, _me?: string | null): boolean {
  const c = bound(plan);
  return !c || effectiveRules(c.rules).share_outside;
}
