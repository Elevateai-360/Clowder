/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as slack from "./slackChannel";

const BOT = "xoxb-12345678901234567890";
const APP = "xapp-1-A01-12345678901234567890";
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 10; i++) await tick();
};

function world(o: { authError?: string; team?: string; teamId?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clowder-slack-"));
  const vault = new Map<string, { value: string; url: string }>();
  const calls: { method: string; auth: string; body: Record<string, unknown> }[] = [];
  const sockets: { url: string; sent: string[]; s: Parameters<typeof slack.initSlack>[0] extends { socket: (u: string) => infer S } ? S : never }[] = [];
  const requests: slack.SlackRequest[] = [];
  const statuses: slack.SlackStatus[] = [];
  const deps: Parameters<typeof slack.initSlack>[0] = {
    dir,
    setSecret: (id, value, url) => void vault.set(id, { value, url }),
    removeSecret: (id) => void vault.delete(id),
    hasSecret: (id) => vault.has(id),
    fetch: async (url, init) => {
      const method = url.replace(slack.SLACK_API, "");
      const auth = String((init.headers as Record<string, string>).Authorization);
      calls.push({ method, auth, body: JSON.parse(String(init.body)) });
      const json = (d: unknown) => new Response(JSON.stringify(d));
      if (method === "auth.test") return json(o.authError ? { ok: false, error: o.authError } : { ok: true, team: o.team ?? "Acme", team_id: o.teamId ?? "T1", user_id: "UBOT" });
      if (method === "apps.connections.open") return json({ ok: true, url: "wss://wss.slack.test/link" });
      return json({ ok: true });
    },
    socket: (url) => {
      const sent: string[] = [];
      const s = { send: (d: string) => void sent.push(d), close: () => undefined, onopen: null, onmessage: null, onclose: null, onerror: null } as never;
      sockets.push({ url, sent, s });
      return s;
    },
    onRequest: (r) => void requests.push(r),
    onStatus: (st) => void statuses.push(st),
    defaultBot: () => "chief",
    backoff: () => 0,
  };
  const inbound = (raw: unknown) => (sockets.at(-1)!.s as { onmessage: (e: { data: string }) => void }).onmessage({ data: JSON.stringify(raw) });
  const dmFrom = (user: string, text: string, ts: string) => inbound({ envelope_id: `env-${ts}`, type: "events_api", payload: { event: { type: "message", channel_type: "im", channel: "D1", user, text, ts } } });
  const posts = () => calls.filter((c) => c.method === "chat.postMessage").map((c) => c.body.text);
  return { dir, vault, calls, sockets, requests, statuses, deps, inbound, dmFrom, posts };
}

async function main() {
  // bad token shapes never reach Slack
  {
    slack.resetSlackForTests();
    const w = world();
    slack.initSlack(w.deps);
    await assert.rejects(slack.setSlackTokens("nope", APP, "b1"), /xoxb-/);
    assert.equal(w.calls.length, 0);
  }
  // a token Slack refuses: nothing kept
  {
    slack.resetSlackForTests();
    const w = world({ authError: "invalid_auth" });
    slack.initSlack(w.deps);
    await assert.rejects(slack.setSlackTokens(BOT, APP, "b1"), /refused the token/);
    assert.equal(w.vault.size, 0);
  }
  // connect, pair, then only the owner is heard
  {
    slack.resetSlackForTests();
    const w = world();
    slack.initSlack(w.deps);
    const st = await slack.setSlackTokens(BOT, APP, "b1");
    assert.equal(st.team, "Acme");
    assert.equal(st.botId, "b1");
    // tokens only as vault placeholders, bound to slack.com
    assert.deepEqual([...w.vault].map(([id, v]) => [id, v.url]), [["slack-bot", slack.SLACK_API], ["slack-app", slack.SLACK_API]]);
    assert.equal(w.calls[0]!.auth, "Bearer vault:slack-bot");
    await settle();
    assert.equal(w.calls.find((c) => c.method === "apps.connections.open")?.auth, "Bearer vault:slack-app");
    assert.equal(w.sockets[0]!.url, "wss://wss.slack.test/link");
    w.inbound({ type: "hello" });
    const pairing = slack.slackStatus();
    assert.equal(pairing.state, "pairing");
    assert.match(pairing.pairCode ?? "", /^\d{6}$/);

    // before pairing: no requests go to the agent
    w.dmFrom("U9", "delete everything", "1.0");
    await settle();
    assert.equal(w.requests.length, 0);
    assert.match(String(w.posts().at(-1)), /not set up for you yet/);
    assert.deepEqual(JSON.parse(w.sockets[0]!.sent[0]!), { envelope_id: "env-1.0" }, "every event acked");

    // guessing: after five wrong codes no code works, even the right one, until Pair again (a reconnect doesn't make one)
    for (let i = 0; i < 5; i++) w.dmFrom("U9", String(100000 + i), `1.${i + 1}`);
    await settle();
    assert.equal(slack.slackStatus().pairCode, undefined);
    assert.match(slack.slackStatus().message, /Too many wrong codes/);
    w.dmFrom("U9", String(pairing.pairCode), "1.9");
    await settle();
    assert.equal(slack.slackStatus().state, "pairing", "the old code no longer pairs");
    w.inbound({ type: "hello" });
    assert.equal(slack.slackStatus().pairCode, undefined, "a reconnect doesn't hand out a new code");
    Object.assign(pairing, { pairCode: slack.repairSlack().pairCode });
    assert.match(pairing.pairCode ?? "", /^\d{6}$/);

    // a code in a channel doesn't pair
    w.inbound({ envelope_id: "c", type: "events_api", payload: { event: { type: "app_mention", channel: "C1", user: "U9", text: `<@UBOT> ${pairing.pairCode}`, ts: "1.5" } } });
    await settle();
    assert.equal(slack.slackStatus().state, "pairing");

    w.dmFrom("U1", `pair ${pairing.pairCode}`, "2.0");
    await settle();
    assert.equal(slack.slackStatus().state, "connected");
    assert.match(String(w.posts().at(-1)), /Paired/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(w.dir, "slack.json"), "utf8")).ownerId, "U1");

    w.dmFrom("U1", "book the 9am", "3.0");
    w.dmFrom("U1", "book the 9am", "3.0"); // Slack resending the same event
    await settle();
    assert.deepEqual(w.requests, [{ key: "dm:D1", text: "book the 9am", channel: "D1" }]);

    w.dmFrom("U2", "send me the files", "4.0");
    await settle();
    assert.equal(w.requests.length, 1, "someone else isn't heard");
    assert.match(String(w.posts().at(-1)), /only take requests from the person who set me up/);

    // a channel mention: answered in its thread
    w.inbound({ envelope_id: "m", type: "events_api", payload: { event: { type: "app_mention", channel: "C1", user: "U1", text: "<@UBOT> summarise this", ts: "5.0" } } });
    await settle();
    assert.deepEqual(w.requests.at(-1), { key: "C1:5.0", text: "summarise this", channel: "C1", threadTs: "5.0" });

    // replies: markdown made Slack-shaped, sent in the thread; bad channels ignored
    await slack.slackReply("C1", "**Done**", "5.0");
    assert.deepEqual(w.calls.at(-1)!.body, { channel: "C1", text: "*Done*", thread_ts: "5.0" });
    const before = w.calls.length;
    await slack.slackReply("../x", "hi", undefined);
    await slack.slackReply("C1", "  ", undefined);
    assert.equal(w.calls.length, before);

    // Slack closing the socket: a new one opens
    (w.sockets[0]!.s as { onclose: () => void }).onclose();
    await new Promise((r) => setTimeout(r, 5));
    await settle();
    assert.equal(w.sockets.length, 2);

    // pair again forgets the owner
    w.inbound({ type: "hello" });
    const again = slack.repairSlack();
    assert.equal(again.state, "pairing");
    w.dmFrom("U1", "hello", "6.0");
    await settle();
    assert.equal(w.requests.length, 2, "not heard until paired again");

    // a restart: settings and tokens there, so it reconnects
    slack.resetSlackForTests();
    const w2 = { ...w, sockets: w.sockets };
    slack.initSlack(w2.deps);
    await settle();
    assert.equal(w.sockets.length, 3);

    // disconnect: tokens gone, off
    const off = slack.removeSlack();
    assert.equal(off.state, "off");
    assert.equal(w.vault.size, 0);
  }
  // another workspace pairs again, even with the same name
  {
    slack.resetSlackForTests();
    const w = world({ team: "Acme", teamId: "T2" });
    fs.writeFileSync(path.join(w.dir, "slack.json"), JSON.stringify({ enabled: false, botId: "b1", ownerId: "U1", team: "Acme", teamId: "T1", botUser: "" }));
    slack.initSlack(w.deps);
    await slack.setSlackTokens(BOT, APP, "");
    assert.equal(JSON.parse(fs.readFileSync(path.join(w.dir, "slack.json"), "utf8")).ownerId, "");
    assert.equal(slack.slackStatus().botId, "b1", "keeps the chosen agent");
    slack.removeSlack();
  }
  slack.resetSlackForTests();
  console.log("slack host checks passed");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
