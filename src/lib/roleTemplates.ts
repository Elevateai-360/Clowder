/**
 * Role templates for "New agent", and building one from a plain-English job description.
 * Pure: the editor fills its fields from these; "Describe the job" asks a model (the
 * page does that) and reads its answer with parseDescribed.
 */

export interface RoleTemplate {
  id: string;
  name: string;
  role: string;
  instructions: string;
  /** connected apps (ids from src/lib/appConnections.ts) that make this one worth suggesting */
  apps?: string[];
}

export const ROLE_TEMPLATES: RoleTemplate[] = [
  {
    id: "chief",
    name: "Chief of Staff",
    role: "Chief of Staff",
    instructions:
      "Keep track of what I'm juggling: priorities, deadlines, open loops and who is waiting on what. Start each day with a short brief, hand work to the teammate who fits it, and chase anything that's slipping. Ask before committing my time or sending anything on my behalf.",
    apps: ["calendar", "gmail"],
  },
  {
    id: "support",
    name: "Support Manager",
    role: "Customer support manager",
    instructions:
      "Answer customer questions clearly and kindly, from our docs and past answers. Sort requests by urgency, draft replies for anything sensitive instead of sending, and keep a running list of repeated problems worth fixing. Never promise refunds, dates or features.",
    apps: ["gmail", "slack", "hubspot"],
  },
  {
    id: "pm",
    name: "Project Manager",
    role: "Project manager",
    instructions:
      "Turn goals into tasks with owners and dates, keep the tracker current, and post a short status each week: done, next, blocked. Flag risks early and say what decision is needed from whom.",
    apps: ["linear", "github", "slack", "notion"],
  },
  { id: "research", name: "Researcher", role: "Research analyst", instructions: "Find facts, cite sources, and say plainly where the evidence is thin.", apps: ["exa", "serpapi", "firecrawl"] },
  { id: "writer", name: "Writer", role: "Writer & editor", instructions: "Draft clear, concise copy and tighten whatever you're given. Match the voice of earlier pieces, and ask who it's for when that isn't clear.", apps: ["notion", "drive"] },
  { id: "coder", name: "Coder", role: "Software engineer", instructions: "Write correct, idiomatic code with short explanations. Ask before big refactors.", apps: ["github"] },
  { id: "inbox", name: "Inbox Assistant", role: "Inbox & email drafting", instructions: "Sort my email into what needs me, what can wait and what's noise. Draft replies in my voice for me to check; never send without asking.", apps: ["gmail"] },
  { id: "sales", name: "Sales Assistant", role: "Sales & outreach", instructions: "Research prospects, keep the pipeline notes current and draft short, specific outreach. Log every touch, and never send without asking.", apps: ["hubspot", "pdl"] },
  { id: "planner", name: "Planner", role: "Project planner", instructions: "Turn goals into concrete steps with owners and dates." },
];

/**
 * Up to `max` templates worth suggesting: one of their apps is connected and no agent on the
 * team has that role yet. Order follows ROLE_TEMPLATES.
 */
export function suggestedTemplates(connectedApps: string[], teamRoles: string[], max = 3): RoleTemplate[] {
  const connected = new Set(connectedApps);
  const roles = new Set(teamRoles.map((r) => r.trim().toLowerCase()));
  return ROLE_TEMPLATES.filter((t) => t.apps?.some((a) => connected.has(a)) && !roles.has(t.role.toLowerCase())).slice(0, max);
}

/**
 * Words in the user's own messages that point at a template's kind of work. Matched on this PC only; nothing is
 * sent anywhere. The Chief of Staff is left out: every team already has one.
 */
const WORK_WORDS: Record<string, RegExp> = {
  inbox: /\b(e-?mails?|inbox|gmail|unread|draft (a |an )?repl(y|ies)|reply to (him|her|them|this))\b/i,
  support: /\b(customer (e-?mails?|questions?|tickets?|complaints?|requests?)|support (tickets?|requests?|inbox|queue)|refund requests?|helpdesk|zendesk|intercom)\b/i,
  pm: /\b(status updates?|roadmap|sprints?|milestones?|stand-?ups?|backlog|project tracker|linear issues?|jira)\b/i,
  research: /\b(research|look into|competitors?|market size|literature review|find (me )?(sources|studies|data|stats))\b/i,
  writer: /\b(blog posts?|newsletters?|proofread|copywriting|linkedin posts?|press release|(write|draft) (an?|the|my) (article|essay|post)|edit (my|this) (draft|essay|post))\b/i,
  coder: /\b(bugs?|repo|pull request|stack trace|typescript|javascript|python|code review|refactor|unit tests?|compile|build fails?)\b/i,
  sales: /\b(prospects?|(sales|new|hot|warm|cold|inbound) leads?|outreach|sales pipeline|crm|hubspot|cold (e-?mails?|calls?)|close the deal)\b/i,
  planner: /\b(itinerar(y|ies)|agenda|checklist|plan (a|my|the|out) (trip|day|week|event|party|move)|trip plan)\b/i,
};

/** a topic needs this many separate chats in the window */
export const WORK_MIN_CHATS = 3;
export const WORK_WINDOW = 30 * 86_400_000;

export interface WorkSuggestion {
  template: RoleTemplate;
  /** separate chats in the last 30 days where the user asked for this kind of work */
  chats: number;
}

/** What workSuggestions reads from a thread. */
export interface WorkThread {
  automationId?: string;
  messages: { author: string; at: number; body: { kind: string; text?: string } }[];
}

/**
 * Up to `max` templates the user's own recent requests keep asking for: a topic seen in WORK_MIN_CHATS or more
 * separate chats in the last 30 days (automation runs don't count), whose role isn't on the team yet. Most chats first.
 */
export function workSuggestions(threads: WorkThread[], teamRoles: string[], now: number, skip: string[] = [], max = 2): WorkSuggestion[] {
  const roles = new Set(teamRoles.map((r) => r.trim().toLowerCase()));
  const counts = new Map<string, number>();
  for (const t of threads) {
    if (t.automationId) continue;
    const text = t.messages
      .filter((m) => m.author === "user" && m.at >= now - WORK_WINDOW && m.body.kind === "text" && typeof m.body.text === "string")
      // the start of each request: pasted documents further down shouldn't decide what the user's work is
      .map((m) => m.body.text!.slice(0, 600))
      .join("\n");
    if (!text) continue;
    for (const [id, words] of Object.entries(WORK_WORDS)) if (words.test(text)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return ROLE_TEMPLATES.filter((t) => (counts.get(t.id) ?? 0) >= WORK_MIN_CHATS && !roles.has(t.role.toLowerCase()) && !skip.includes(t.id))
    .map((template) => ({ template, chats: counts.get(template.id)! }))
    .sort((a, b) => b.chats - a.chats)
    .slice(0, max);
}

/** The shortest description worth sending to a model. */
export const DESCRIBE_MIN = 12;
export const DESCRIBE_MAX = 2000;

export const DESCRIBE_SYSTEM =
  'You set up AI agents in Clowder from a job description. Answer with JSON only, no other text: {"name": "...", "role": "...", "instructions": "..."}. name: a short first name for the agent (one word, at most 24 characters). role: the job title, at most 60 characters. instructions: 2 to 5 plain sentences of standing guidance in the second person ("Do X. Ask before Y."), covering what to do, how, and what to check with the user before doing.';

export function describePrompt(job: string): string {
  return `The job:\n\n${job.trim().slice(0, DESCRIBE_MAX)}`;
}

export interface Described {
  name: string;
  role: string;
  instructions: string;
}

/** Read the model's answer; null when it isn't the JSON asked for. */
export function parseDescribed(text: string): Described | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o: unknown;
  try {
    o = JSON.parse(m[0]);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  const r = o as Record<string, unknown>;
  const s = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const name = s(r.name, 24).split(" ")[0] ?? "";
  const role = s(r.role, 60);
  const instructions = typeof r.instructions === "string" ? r.instructions.trim().slice(0, 4000) : "";
  if (!name || !role || !instructions) return null;
  return { name, role, instructions };
}
