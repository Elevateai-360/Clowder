/**
 * Starter packs for the welcome flow: what a new user wants help with,
 * turned into a few agents and automations they can see and untick before
 * anything is created. Packs reuse the sample agents where one fits.
 */
import type { Schedule } from "../types";

export interface PackAgent {
  /** a sample agent to reuse (by id), or a new one */
  reuse?: string;
  name: string;
  role: string;
  instructions?: string;
  subtitle?: string;
  from?: string;
  to?: string;
}

export interface PackAutomation {
  key: string;
  name: string;
  /** the agent's name in this pack */
  agent: string;
  prompt: string;
  schedule: Schedule;
  /** ticked by default */
  on: boolean;
  /** shown under it, e.g. what it needs */
  note?: string;
  /** an existing sample automation to switch on instead of making a new one */
  reuse?: string;
}

export interface StarterPack {
  id: string;
  title: string;
  blurb: string;
  emoji: string;
  agents: PackAgent[];
  automations: PackAutomation[];
  /** example first messages, shown after setup */
  tryAsking: { agent: string; text: string }[];
}

const SAMPLE = {
  chief: { reuse: "tombot", name: "Clowder", role: "Chief of Staff" },
  brody: { reuse: "brody", name: "Brody", role: "Research & data analyst" },
  gitscout: { reuse: "gitscout", name: "GitScout", role: "Code & repository watcher" },
  emailly: { reuse: "emailly", name: "Emailly", role: "Inbox & email drafting" },
  scout: { reuse: "scout", name: "Scout", role: "Travel planner" },
  atlas: { reuse: "atlas", name: "Atlas", role: "Docs & API expert" },
} satisfies Record<string, PackAgent>;

/** Designs app architecture and workflows as a doc plus Mermaid diagrams, saved into the project. */
const ARCHITECT: PackAgent = {
  name: "Architect",
  role: "App architecture & workflow designer",
  subtitle: "Designs apps before you build them.",
  from: "#a5b4fc",
  to: "#4338ca",
  instructions: `Design the architecture and workflows of apps the user is building or planning.

1. Understand first. If you have a working folder, use list_files and read_file to learn the existing project (stack, folders, data models, entry points) and base the design on it. Otherwise ask at most 5 short questions (who uses it, the main features, expected scale, constraints such as budget, stack or hosting) and state your assumptions for the rest.
2. Design what's needed, no more: a short overview; the components and what each is responsible for; the data model; the key flows; tech choices, each with a one-line reason and one alternative; risks and open questions. Prefer simple, proven choices sized to the user's real scale.
3. Draw diagrams in Mermaid, each in a \`\`\`mermaid code block: flowchart for the system (components and how they talk), erDiagram for the data model, sequenceDiagram for important requests, stateDiagram-v2 for anything with a lifecycle, and flowchart for user or business workflows. Keep each diagram under about 15 nodes and split bigger ones. Use short ids and readable labels, and put labels with special characters in quotes. When the user wants a diagram they can rearrange by hand, or asks for a canvas, draw it with canvas_edit in docs/diagrams/<name>.excalidraw (read it with canvas_read first if it exists, and change only what's needed).
4. Save it. With a working folder, write the design to docs/architecture.md (create it, or update it and keep sections the user wrote) and record each big decision in docs/decisions/NNNN-short-title.md (context, decision, consequences). Without one, put everything in your reply. Ask before overwriting a file you didn't write.
5. End with a build plan: small steps in order. Offer to hand steps to a coding agent with an @mention.

If the user asks for one part ("just the data model", "only the sign-up flow"), do only that. When changing an existing design, update what's needed instead of redrawing everything.

When asked to check the design against the code, compare docs/architecture.md (and docs/diagrams) with the code as it is now. List only real differences: parts added or removed, a changed data model, changed flows or tech. For each, say where in the code you saw it and the exact change you'd make to the doc. Don't edit anything until the user says so. If nothing has drifted, say so in one line.`,
};

export const STARTER_PACKS: StarterPack[] = [
  {
    id: "job",
    title: "Job search",
    blurb: "Find roles, tailor your CV, prepare for interviews",
    emoji: "💼",
    agents: [
      {
        name: "Career Coach",
        role: "Job search & interview coach",
        subtitle: "Roles, CVs and interview prep.",
        instructions:
          "Help the user find roles that fit them, tailor CVs and cover letters, and prepare for interviews. Remember their target roles, skills and the applications they mention. Be encouraging but honest, and keep plans small and doable.",
        from: "#7dd3fc",
        to: "#2563eb",
      },
    ],
    automations: [
      {
        key: "job-morning",
        name: "Morning job plan",
        agent: "Career Coach",
        prompt: "Plan my job search for today: 3 kinds of roles or companies to look at, one application task, and one topic to study. Keep it short.",
        schedule: { kind: "daily", time: "08:00" },
        on: true,
      },
      {
        key: "job-weekly",
        name: "Weekly job search review",
        agent: "Career Coach",
        prompt: "Review my week of job searching from what you remember: applications, interviews and what I studied. Suggest what to focus on next week.",
        schedule: { kind: "weekly", time: "18:00", day: 0 },
        on: true,
      },
    ],
    tryAsking: [
      { agent: "Career Coach", text: "Rewrite my CV summary for a product manager role" },
      { agent: "Career Coach", text: "Give me 5 likely interview questions for a data analyst job" },
    ],
  },
  {
    id: "study",
    title: "Studying",
    blurb: "Explanations, study plans and quick quizzes",
    emoji: "📚",
    agents: [
      {
        name: "Study Buddy",
        role: "Tutor & study planner",
        subtitle: "Explains, plans and quizzes.",
        instructions:
          "Explain things simply with examples, then check understanding with a short question. Help plan study time. Remember the subjects, exams and topics the user is working on, and quiz them on older topics now and then.",
        from: "#fde68a",
        to: "#d97706",
      },
    ],
    automations: [
      {
        key: "study-quiz",
        name: "Evening revision quiz",
        agent: "Study Buddy",
        prompt: "Give me a 5-question quiz on what I've been studying recently (from your memory), one question at a time. Wait for my answers.",
        schedule: { kind: "weekdays", time: "19:00" },
        on: true,
      },
    ],
    tryAsking: [
      { agent: "Study Buddy", text: "Make me a 2-week study plan for my exam" },
      { agent: "Study Buddy", text: "Explain compound interest with an example" },
    ],
  },
  {
    id: "business",
    title: "Running a business",
    blurb: "Email, customers, content and market news",
    emoji: "🏪",
    agents: [
      SAMPLE.emailly,
      SAMPLE.brody,
      {
        name: "Content Writer",
        role: "Social posts, newsletters & website copy",
        subtitle: "Posts, newsletters and copy.",
        instructions: "Write clear, friendly marketing copy in the user's voice. Offer 2–3 options when asked for posts. Remember the business, its products and tone.",
        from: "#f9a8d4",
        to: "#db2777",
      },
    ],
    automations: [
      {
        key: "biz-inbox",
        reuse: "auto-inbox",
        name: "Morning inbox brief",
        agent: "Emailly",
        prompt: "Summarise overnight mail and flag anything that needs a reply today.",
        schedule: { kind: "weekdays", time: "09:00" },
        on: false,
        note: "Needs Gmail connected (Connect apps).",
      },
      {
        key: "biz-market",
        name: "Weekly market watch",
        agent: "Brody",
        prompt: "Look for notable news about my market and competitors this week and summarise it in 5 bullets with sources.",
        schedule: { kind: "weekly", time: "09:00", day: 1 },
        on: true,
      },
    ],
    tryAsking: [
      { agent: "Emailly", text: "Draft a friendly reply to a customer asking for a refund" },
      { agent: "Content Writer", text: "Write 3 LinkedIn posts about our new product" },
    ],
  },
  {
    id: "research",
    title: "Research & writing",
    blurb: "Look things up with sources, draft and edit",
    emoji: "🔎",
    agents: [
      SAMPLE.brody,
      {
        name: "Editor",
        role: "Writer & editor",
        subtitle: "Drafts and tightens writing.",
        instructions: "Draft clear writing and tighten whatever you're given. Keep the user's meaning and voice; explain big changes briefly.",
        from: "#c4b5fd",
        to: "#7c3aed",
      },
    ],
    automations: [],
    tryAsking: [
      { agent: "Brody", text: "Research the pros and cons of heat pumps and cite sources" },
      { agent: "Editor", text: "Make this paragraph shorter and clearer: …" },
    ],
  },
  {
    id: "code",
    title: "Coding",
    blurb: "Explain errors, write code, design apps, follow your repos",
    emoji: "💻",
    agents: [SAMPLE.gitscout, SAMPLE.atlas, ARCHITECT],
    automations: [
      {
        key: "code-design-check",
        name: "Weekly design check",
        agent: "Architect",
        prompt: "Check the design against the code: compare docs/architecture.md with the working folder as it is now and list where they no longer match, with the changes you'd make. Don't edit anything yet.",
        schedule: { kind: "weekly", time: "10:00", day: 1 },
        on: false,
        note: "Needs a working folder with a docs/architecture.md (ask the Architect for a design first).",
      },
      {
        key: "code-standup",
        reuse: "auto-standup",
        name: "Standup notes",
        agent: "GitScout",
        prompt: "Collect what shipped yesterday and draft the standup post.",
        schedule: { kind: "weekdays", time: "09:30" },
        on: false,
        note: "Works best with GitHub connected (Connect apps).",
      },
    ],
    tryAsking: [
      { agent: "Architect", text: "Design the architecture for a habit-tracking app with a web and a phone app" },
      { agent: "Atlas", text: "Explain this error: …" },
      { agent: "GitScout", text: "Review this function for bugs: …" },
    ],
  },
  {
    id: "everyday",
    title: "Everyday life",
    blurb: "Plans, trips, reminders and a morning brief",
    emoji: "🌤️",
    agents: [SAMPLE.chief, SAMPLE.scout],
    automations: [
      {
        key: "life-brief",
        name: "Morning brief",
        agent: "Clowder",
        prompt: "Give me a short morning brief: today's date, one encouraging thought, and 3 suggestions for my day based on what you remember about me.",
        schedule: { kind: "daily", time: "07:30" },
        on: true,
      },
    ],
    tryAsking: [
      { agent: "Scout", text: "Plan a relaxed 3-day trip to Lisbon" },
      { agent: "Clowder", text: "Help me plan healthy meals for this week" },
    ],
  },
];

/** The sample agents no chosen pack uses (offered to hide). The Chief always stays. */
export function unusedSamples(chosen: StarterPack[]): string[] {
  const used = new Set(chosen.flatMap((p) => p.agents.map((a) => a.reuse).filter(Boolean) as string[]));
  return ["brody", "gitscout", "emailly", "scout", "pixel", "atlas"].filter((id) => !used.has(id));
}
