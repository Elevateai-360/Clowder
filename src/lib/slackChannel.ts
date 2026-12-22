/**
 * Slack as a channel to one agent: DM it (or @mention it in a channel) and it works, replies
 * in the same place, and asks there before risky steps. The connection is Slack's Socket Mode,
 * opened from this PC, so nothing needs a public address. Pure: Socket Mode messages in,
 * plain text and conversation keys out.
 */

export interface SlackIncoming {
  channel: string;
  user: string;
  text: string;
  ts: string;
  /** the thread it was said in, when it was a reply in a thread */
  threadTs?: string;
  /** a direct message to the bot */
  dm: boolean;
}

export type SlackEnvelope =
  | { kind: "hello" }
  /** Slack is about to close the socket (it does every few hours): reconnect */
  | { kind: "disconnect"; envelopeId?: string }
  | { kind: "event"; envelopeId: string; event: SlackIncoming | null }
  | { kind: "other"; envelopeId?: string };

const s = (v: unknown) => (typeof v === "string" ? v : "");

/** One Socket Mode message. Events that aren't a person talking to the bot come back with event null (still acked). */
export function parseEnvelope(raw: string): SlackEnvelope {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { kind: "other" };
  }
  if (!o || typeof o !== "object") return { kind: "other" };
  const envelopeId = s(o.envelope_id) || undefined;
  if (o.type === "hello") return { kind: "hello" };
  if (o.type === "disconnect") return { kind: "disconnect", envelopeId };
  if (o.type !== "events_api" || !envelopeId) return { kind: "other", envelopeId };
  const payload = (o.payload ?? {}) as Record<string, unknown>;
  const e = (payload.event ?? {}) as Record<string, unknown>;
  // other bots (and this one's own replies), edits, joins and the like aren't requests
  const person = !e.bot_id && !e.subtype && !!s(e.user) && !!s(e.channel) && !!s(e.ts);
  const dm = e.type === "message" && e.channel_type === "im";
  if (!person || !(dm || e.type === "app_mention")) return { kind: "event", envelopeId, event: null };
  return {
    kind: "event",
    envelopeId,
    event: { channel: s(e.channel), user: s(e.user), text: s(e.text), ts: s(e.ts), ...(s(e.thread_ts) ? { threadTs: s(e.thread_ts) } : {}), dm },
  };
}

/** Slack's text as a person wrote it: the bot's @mention gone, links and entities plain. */
export function cleanSlackText(text: string): string {
  return text
    .replace(/<@[A-Z0-9]+(?:\|[^>]*)?>/g, "")
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:[^>]+)>/g, "$1")
    .replace(/<mailto:[^|>]+\|([^>]+)>/g, "$1")
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, "#$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** One Clowder thread per DM, and one per Slack thread in a channel. */
export function conversationKey(m: SlackIncoming): string {
  return m.dm ? `dm:${m.channel}` : `${m.channel}:${m.threadTs ?? m.ts}`;
}

/** Where a reply goes: in a channel, the thread the mention started (or was in); in a DM, the DM itself. */
export function replyThread(m: SlackIncoming): string | undefined {
  return m.dm ? m.threadTs : (m.threadTs ?? m.ts);
}

/** Slack's message limit is 40,000 characters, but long ones are hard to read: split at paragraphs. */
export function splitForSlack(text: string, max = 3500): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Markdown the agents write, as Slack shows it: bold, headings and links. Slack's own markup is
 * escaped first, so text from a web page or an email can't become an @channel or a disguised link.
 */
export function toSlackText(md: string): string {
  return md
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/__(.+?)__/g, "*$1*")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, "<$2|$1>");
}

/** The code the user sends the bot once, so only they can use it. */
export function matchesPairCode(text: string, code: string): boolean {
  const t = cleanSlackText(text).toLowerCase().replace(/^pair\s+/, "");
  return !!code && t === code.toLowerCase();
}

/** A reply to "Should I…?": true for yes, false for no, null for anything else. */
export function yesOrNo(text: string): boolean | null {
  const t = cleanSlackText(text).toLowerCase().replace(/[.!]+$/, "");
  if (/^(?:y|yes|yep|yeah|ok|okay|sure|approve|approved|go ahead|do it|allow)$/.test(t)) return true;
  if (/^(?:n|no|nope|deny|denied|don'?t|do not|stop|cancel)$/.test(t)) return false;
  return null;
}

/** The Slack app to create (api.slack.com/apps → Create from a manifest): Socket Mode, DMs and @mentions. */
export function slackManifest(agentName: string): string {
  const name = (agentName.replace(/[^\p{L}\p{N} ._-]/gu, "").trim() || "Clowder").slice(0, 35);
  return [
    "display_information:",
    `  name: ${name}`,
    "  description: Your Clowder agent, from Slack.",
    "features:",
    "  app_home:",
    "    messages_tab_enabled: true",
    "    messages_tab_read_only_enabled: false",
    "  bot_user:",
    `    display_name: ${name}`,
    "    always_online: true",
    "oauth_config:",
    "  scopes:",
    "    bot:",
    "      - app_mentions:read",
    "      - chat:write",
    "      - im:history",
    "      - im:read",
    "      - im:write",
    "settings:",
    "  event_subscriptions:",
    "    bot_events:",
    "      - app_mention",
    "      - message.im",
    "  interactivity:",
    "    is_enabled: false",
    "  org_deploy_enabled: false",
    "  socket_mode_enabled: true",
    "  token_rotation_enabled: false",
    "",
  ].join("\n");
}

/** Token shapes: a bot token (xoxb-) for posting, an app-level token (xapp-) for the socket. */
export function tokenProblem(bot: string, app: string): string | null {
  if (!/^xoxb-[A-Za-z0-9-]{20,}$/.test(bot.trim())) return "The bot token starts with xoxb- (OAuth & Permissions → Bot User OAuth Token).";
  if (!/^xapp-[A-Za-z0-9-]{20,}$/.test(app.trim())) return "The app token starts with xapp- (Basic Information → App-Level Tokens, with connections:write).";
  return null;
}
