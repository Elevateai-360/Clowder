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
    blurb: "Explain errors, write code, follow your repos",
    emoji: "💻",
    agents: [SAMPLE.gitscout, SAMPLE.atlas],
    automations: [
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
