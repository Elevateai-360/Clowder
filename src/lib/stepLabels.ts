/** What a running tool is doing, for the voice pill: never what it types, opens or sends. */
import type { Thread, ToolActivity } from "../types";

const LABELS: Record<string, string> = {
  screen_wait: "Waiting for the screen…",
  screen_waited: "Waiting for the screen…",
  request_app_connection: "Offering an app connection…",
  web_search: "Searching the web…",
  web_fetch: "Reading a page…",
  fetch_url: "Reading a page…",
  list_files: "Looking through files…",
  read_file: "Reading a file…",
  write_file: "Writing a file…",
  canvas_read: "Reading a canvas…",
  canvas_edit: "Editing a canvas…",
  query_workspace: "Looking through your workspace…",
  recall_past_work: "Looking back at past work…",
  memory_read: "Checking its notes…",
  memory_save: "Saving a note…",
  memory_rewrite: "Updating its notes…",
  memory_forget: "Updating its notes…",
  computer_task: "Using your computer…",
  computer_windows: "Looking at your windows…",
  computer_open: "Opening an app…",
  computer_media: "Using the media controls…",
  computer_focus: "Switching windows…",
  computer_read: "Reading the screen…",
  computer_click: "Clicking…",
  computer_type: "Typing…",
  computer_key: "Pressing a key…",
  browser_open: "Opening a page…",
  browser_read: "Reading a page…",
  browser_click: "Clicking…",
  browser_type: "Typing…",
  browser_scroll: "Scrolling…",
  browser_back: "Going back a page…",
  cloud_screenshot: "Looking at its screen…",
  cloud_click: "Clicking…",
  cloud_type: "Typing…",
  cloud_key: "Pressing a key…",
  cloud_scroll: "Scrolling…",
  cloud_bash: "Running a command…",
};

export function stepLabel(t: ToolActivity): string {
  const label = LABELS[t.name];
  if (label) return label;
  // "<app> · <tool and more>": only the app's name is safe to show
  const app = t.name.startsWith("mcp_") && t.detail?.includes(" · ") ? t.detail.split(" · ")[0]!.trim().slice(0, 40) : "";
  return app ? `Using ${app}…` : "Working…";
}

/** What these threads are doing right now, and in which thread: the running tool of the newest reply, or null between tools. */
export function currentStepOf(threads: Thread[]): { label: string; threadId: string } | null {
  let newest: { at: number; tool: ToolActivity; threadId: string } | null = null;
  for (const t of threads) {
    const m = t.messages.at(-1);
    const tool = m?.tools?.findLast((x) => x.status === "running");
    if (m && tool && (!newest || m.at > newest.at)) newest = { at: m.at, tool, threadId: t.id };
  }
  return newest && { label: stepLabel(newest.tool), threadId: newest.threadId };
}

/** What these threads are doing right now: the running tool of the newest reply, or null between tools. */
export function currentStep(threads: Thread[]): string | null {
  return currentStepOf(threads)?.label ?? null;
}
