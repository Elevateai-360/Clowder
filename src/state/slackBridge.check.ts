// The real Slack bridge, store and actions, with a fake run host and a fake Slack connection.
import assert from "node:assert/strict";
import type { SlackRequest } from "../host/slackChannel";

const runs: { runId: string; threadId: string; botId: string; messageId: string }[] = [];
const approves: [string, boolean][] = [];
const replies: { channel: string; text: string; threadTs?: string }[] = [];
let hostEvent: (e: object) => void = () => undefined;
let request: (r: SlackRequest) => void = () => undefined;
let slackBot = "";
const anything: unknown = new Proxy(() => undefined, { get: (_t, k) => (k === "then" ? undefined : anything), apply: () => Promise.resolve(undefined) });
const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
g.window = Object.assign(globalThis, {
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  setTimeout,
  clearTimeout,
  desktop: {
    platform: "win32",
    device: { self: () => Promise.resolve({ name: "PC", paused: false }) },
    host: {
      onEvent: (cb: typeof hostEvent) => ((hostEvent = cb), () => undefined),
      run: (r: (typeof runs)[number]) => (runs.push(r), Promise.resolve({ status: "accepted" })),
      cancel: () => Promise.resolve(),
      approve: (id: string, ok: boolean) => (approves.push([id, ok]), Promise.resolve()),
      ack: () => Promise.resolve(),
      attach: () => Promise.resolve([]),
      complete: () => Promise.resolve({ text: "", input: 0, output: 0 }),
    },
    slack: {
      status: () => Promise.resolve({ state: "connected", message: "", botId: slackBot }),
      reply: (channel: string, text: string, threadTs?: string) => (replies.push({ channel, text, ...(threadTs ? { threadTs } : {}) }), Promise.resolve()),
      onRequest: (cb: typeof request) => ((request = cb), () => undefined),
      onStatus: () => () => undefined,
    },
  },
  ...{ anything },
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const { getState, setState } = await import("./store");
  const { answerSlack } = await import("./slackBridge");
  setState((s) => ({
    connections: [{ id: "c", name: "Test", kind: "openai", baseUrl: "http://127.0.0.1:1", hasKey: true, createdAt: 0, enabled: true, models: [{ id: "m", label: "M" }] } as never],
    bots: s.bots.map((b) => ({ ...b, modelId: "c::m" })),
    prefs: { ...s.prefs, suggestReplies: false },
  }));
  slackBot = getState().bots[0]!.id;
  const off = answerSlack();
  let seq = 0;
  const run = () => runs.at(-1)!;
  const event = (type: string, more: object = {}, r = run()) => hostEvent({ type, runId: r.runId, threadId: r.threadId, botId: r.botId, messageId: r.messageId, seq: ++seq, ...more });
  const done = (text: string, r = run()) => {
    event("text", { delta: text }, r);
    event("done", { result: { text, usage: { input: 1, output: 1 } } }, r);
  };

  // a DM: a 💬 Slack thread for the agent, run with its tools; the answer goes back to the DM
  request({ key: "dm:D1", text: "what's on today?", channel: "D1" });
  await wait(50);
  assert.equal(runs.length, 1);
  const t1 = getState().threads[run().threadId]!;
  assert.equal(t1.slackKey, "dm:D1");
  assert.equal(t1.botId, slackBot);
  assert.match(t1.title, /^💬 Slack: what's on today\?/);
  assert.ok(!t1.toolsOff, "it works with its tools");
  done("Two meetings.");
  await wait(50);
  assert.deepEqual(replies.at(-1), { channel: "D1", text: "Two meetings." });

  // the same DM again: the same thread
  request({ key: "dm:D1", text: "and tomorrow?", channel: "D1" });
  await wait(50);
  assert.equal(run().threadId, t1.id);

  // a card while it works: asked in Slack, and "yes" there answers it at once (not behind the run)
  event("approval", { approvalId: "a1", tool: "mcp_mail", summary: "Send email to Sam" });
  await wait(50);
  assert.match(replies.at(-1)!.text, /I need your OK first: Send email to Sam/);
  // anything else while it waits is answered, not queued behind the run that waits for the yes
  request({ key: "dm:D1", text: "yes please", channel: "D1" });
  await wait(50);
  assert.equal(replies.at(-1)!.text, "I'm waiting on a yes or no first: Send email to Sam.");
  assert.equal(runs.length, 2);
  request({ key: "dm:D1", text: "yes", channel: "D1" });
  await wait(50);
  assert.deepEqual(approves, [["a1", true]]);
  assert.equal(replies.at(-1)!.text, "Okay, going ahead.");
  assert.equal(runs.length, 2, "a yes isn't a new request");
  done("Sent.");
  await wait(50);
  assert.equal(replies.at(-1)!.text, "Sent.");

  // a "no": denied
  request({ key: "dm:D1", text: "email Ana too", channel: "D1" });
  await wait(50);
  event("approval", { approvalId: "a2", tool: "mcp_mail", summary: "Send email to Ana" });
  await wait(50);
  request({ key: "dm:D1", text: "no", channel: "D1" });
  await wait(50);
  assert.deepEqual(approves.at(-1), ["a2", false]);
  event("error", { message: "Denied" });
  await wait(50);

  // a channel mention: its own thread, answered in the Slack thread
  request({ key: "C1:5.0", text: "summarise the doc", channel: "C1", threadTs: "5.0" });
  await wait(50);
  assert.notEqual(run().threadId, t1.id);
  done("Summary.");
  await wait(50);
  assert.deepEqual(replies.at(-1), { channel: "C1", text: "Summary.", threadTs: "5.0" });

  // nobody at the PC and the agent's ChatGPT plan is over the background share: Slack hears when to ask again
  {
    const { notePlanSignal, resetPlanShare } = await import("./planShare");
    const before = getState();
    setState((s) => ({
      connections: [...s.connections, { id: "gpt", name: "ChatGPT plan", kind: "chatgpt", baseUrl: "http://127.0.0.1:1", hasKey: true, createdAt: 0, enabled: true, background: true, models: [{ id: "g", label: "G" }] } as never],
      bots: s.bots.map((b) => (b.id === slackBot ? { ...b, modelId: "gpt::g" } : b)),
    }));
    notePlanSignal("gpt", { kind: "limit" });
    const count = runs.length;
    request({ key: "dm:D9", text: "anything new?", channel: "D9" });
    await wait(50);
    assert.equal(runs.length, count, "no run started");
    assert.match(replies.at(-1)!.text, /^Holding off: your ChatGPT plan reached its usage limit, background work is kept under 80%\. Ask again after .+\.$/);
    resetPlanShare();
    setState({ connections: before.connections, bots: before.bots });
  }

  // the agent was deleted: Slack hears why
  slackBot = "gone";
  request({ key: "dm:D1", text: "hello", channel: "D1" });
  await wait(50);
  assert.match(replies.at(-1)!.text, /isn't in Clowder any more/);

  off();
  console.log("slackBridge checks passed");
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
