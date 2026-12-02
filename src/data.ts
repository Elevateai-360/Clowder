import { DEMO_MODEL } from "./lib/providers";
import { nextRunAfter } from "./lib/schedule";
import type { AppIntegration, Automation, Bot, Message, Skill, Thread } from "./types";

const HOUR = 3_600_000;
const hoursAgo = (h: number) => Date.now() - h * HOUR;

const bot = (b: Partial<Bot> & Pick<Bot, "id" | "name" | "from" | "to" | "role">): Bot => ({
  subtitle: "",
  modelId: DEMO_MODEL,
  thinking: "auto",
  instructions: "",
  skills: [],
  workplace: "auto",
  computerLabel: `${b.name}'s screen`,
  ...b,
});

export const seedBots: Bot[] = [
  bot({
    id: "tombot",
    name: "Clowder",
    from: "#d9d9d9",
    to: "#7a7a7a",
    chief: true,
    role: "Chief of Staff",
    instructions:
      "You coordinate the team. When a request clearly belongs to a teammate, ask them with @ask and then give the user one combined answer. Keep answers short and concrete.",
    subtitle: "Task me with anything — I'll route it.",
    skills: ["skill-brief"],
  }),
  bot({
    id: "brody",
    name: "Brody",
    from: "#ff7a85",
    to: "#e8434f",
    role: "Research & data analyst",
    instructions: "Build datasets and spreadsheets. Always say where the data falls short.",
    subtitle: "Datasets, spreadsheets and research.",
    skills: ["skill-sheets"],
  }),
  bot({
    id: "gitscout",
    name: "GitScout",
    from: "#5ce68a",
    to: "#1c9d4e",
    role: "Code & repository watcher",
    instructions: "Summarise repository activity. Quote file names and commit counts.",
    subtitle: "Watches repos and drafts standups.",
  }),
  bot({
    id: "emailly",
    name: "Emailly",
    from: "#3ff0d0",
    to: "#0e9e93",
    role: "Inbox & email drafting",
    instructions: "Triage email and draft replies in the user's voice. Never send without approval.",
    subtitle: "Sorts your inbox and drafts replies.",
  }),
  bot({
    id: "scout",
    name: "Scout",
    from: "#c9f26d",
    to: "#5f8f1f",
    role: "Travel planner",
    instructions: "Plan trips that respect jet lag and budget.",
    subtitle: "Plans trips and itineraries.",
  }),
  bot({
    id: "pixel",
    name: "Pixel",
    from: "#ffc46b",
    to: "#ee8420",
    role: "Image & design helper",
    instructions: "Resize, crop and export images; suggest layouts.",
    subtitle: "Images and design ideas.",
  }),
  bot({
    id: "atlas",
    name: "Atlas",
    from: "#e879f9",
    to: "#9333ea",
    role: "Docs & API expert",
    instructions: "Explain APIs, code patterns and documentation precisely.",
    subtitle: "Answers questions about docs and APIs.",
  }),
];

const m = (id: string, author: Message["author"], at: number, text: string, extra: Partial<Message> = {}): Message => ({
  id,
  author,
  at,
  body: { kind: "text", text },
  ...extra,
});

/** A fresh install starts with the welcome only: example work looked like real history ("needs you" items nobody asked for). */
export function seedThreads(): Record<string, Thread> {
  const list: Thread[] = [
    {
      id: "tombot-t1",
      botId: "tombot",
      title: "Welcome",
      at: hoursAgo(0.2),
      status: "active",
      messages: [
        m("tb-1", "bot", hoursAgo(0.2), "Hey! I'm Clowder, your Chief of Staff. I can manage your other agents — task me with anything and I'll make sure it gets to the right one."),
        m("tb-2", "bot", hoursAgo(0.19), "Every agent here can see a digest of what the others are working on, and any of them can ask a teammate directly. Type **@** in the composer to pull someone in, or branch any message into a **sub-thread**."),
        {
          id: "tb-3",
          author: "bot",
          at: hoursAgo(0.19),
          body: {
            kind: "suggestions",
            items: [
              { id: "providers", label: "Connect an AI provider", icon: "key" },
              { id: "apps", label: "Connect email & calendar", icon: "mail" },
              { id: "skills", label: "Bring in my skills", icon: "download" },
              { id: "team", label: "Show the team map", icon: "users" },
            ],
          },
        },
      ],
    },
  ];
  return Object.fromEntries(list.map((t) => [t.id, t]));
}

export const seedSkills: Skill[] = [
  {
    id: "skill-brief",
    name: "Morning brief",
    emoji: "☕",
    description: "Summarise what matters today in five bullets.",
    instructions: "When asked for a brief, answer with at most five bullets ordered by urgency.",
  },
  {
    id: "skill-sheets",
    name: "Spreadsheet hygiene",
    emoji: "📊",
    description: "Name columns clearly and document provenance.",
    instructions: "Every table you produce gets a short provenance note and clear column names.",
  },
  {
    id: "skill-tone",
    name: "Warm, brief tone",
    emoji: "✉️",
    description: "Friendly, short messages with no filler.",
    instructions: "Write warmly and briefly. No filler phrases, no sign-off clichés.",
  },
];

export function seedAutomations(): Automation[] {
  const weekdays9 = { kind: "weekdays" as const, time: "09:00" };
  const weekdays930 = { kind: "weekdays" as const, time: "09:30" };
  return [
    {
      id: "auto-inbox",
      name: "Morning inbox brief",
      botId: "emailly",
      prompt: "Summarise overnight mail and flag anything that needs a reply today.",
      schedule: weekdays9,
      enabled: false,
      nextRun: nextRunAfter(weekdays9, Date.now()),
    },
    {
      id: "auto-standup",
      name: "Standup notes",
      botId: "gitscout",
      prompt: "Collect what shipped yesterday and draft the standup post.",
      schedule: weekdays930,
      enabled: false,
      nextRun: nextRunAfter(weekdays930, Date.now()),
    },
  ];
}

export const seedApps: AppIntegration[] = [
  { id: "gmail", name: "Gmail", category: "Communication", description: "Read and send email", connected: false, glyph: "M", tint: "#ea4335", suggested: true },
  { id: "calendar", name: "Google Calendar", category: "Productivity", description: "Read and create events", connected: false, glyph: "31", tint: "#4285f4", suggested: true },
  { id: "slack", name: "Slack", category: "Communication", description: "Post updates and read channels", connected: false, glyph: "#", tint: "#e01e5a", suggested: true },
  { id: "notion", name: "Notion", category: "Productivity", description: "Pages and databases", connected: false, glyph: "N", tint: "#e6e6e6", suggested: true },
  { id: "drive", name: "Google Drive", category: "Productivity", description: "Browse and manage files", connected: false, glyph: "▲", tint: "#1fa463", suggested: true },
  { id: "github", name: "GitHub", category: "Developer tools", description: "Issues, pull requests and code", connected: false, glyph: "GH", tint: "#8b949e", suggested: true },
  { id: "composio", name: "Composio", category: "Developer tools", description: "Tool router for AI agents", connected: true, glyph: "C", tint: "#3b82f6" },
  { id: "supabase", name: "Supabase", category: "Developer tools", description: "Open-source Postgres platform", connected: false, glyph: "S", tint: "#3ecf8e" },
  { id: "firecrawl", name: "Firecrawl", category: "Developer tools", description: "Crawl websites into clean data", connected: false, glyph: "F", tint: "#ff6a00" },
  { id: "linear", name: "Linear", category: "Developer tools", description: "Track issues and cycles", connected: false, glyph: "L", tint: "#5e6ad2" },
  { id: "serpapi", name: "SerpApi", category: "Analytics", description: "Real-time search results", connected: false, glyph: "Sp", tint: "#6c5ce7" },
  { id: "exa", name: "Exa", category: "Analytics", description: "Search built for AI", connected: false, glyph: "E", tint: "#1f40ff" },
  { id: "snowflake", name: "Snowflake", category: "Analytics", description: "Query your warehouse", connected: false, glyph: "❄", tint: "#29b5e8" },
  { id: "pdl", name: "People Data Labs", category: "Analytics", description: "Person and company data", connected: false, glyph: "P", tint: "#a855f7" },
  { id: "x", name: "X", category: "Social", description: "Read and post", connected: false, glyph: "X", tint: "#d4d4d4" },
  { id: "hubspot", name: "HubSpot", category: "Marketing", description: "CRM and campaigns", connected: false, glyph: "H", tint: "#ff7a59" },
];
