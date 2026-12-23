const { contextBridge, ipcRenderer } = require("electron");

// Sandboxed preloads expose a reduced `process`; never let a missing field take
// the whole bridge down, or the window would lose its own caption buttons.
let platform = null;
try {
  const argv = Array.isArray(process && process.argv) ? process.argv : [];
  const arg = argv.find(
    (a) =>
      typeof a === "string" &&
      a.startsWith("--tombot-platform="),
  );
  platform = arg ? arg.split("=")[1] : (process?.platform ?? null);
} catch {
  platform = null;
}

let worker = false;
try {
  worker = (Array.isArray(process && process.argv) ? process.argv : []).includes("--clowder-worker=1");
} catch {
  worker = false;
}

try {
  contextBridge.exposeInMainWorld("desktop", {
    platform,
    // a cloud desktop: the same app running headless
    worker,
    meetings: {
      localSpeechStatus: () => ipcRenderer.invoke("meetings:local-speech-status"),
      setupLocalSpeech: () => ipcRenderer.invoke("meetings:local-speech-setup"),
      cancelLocalSpeechSetup: () => ipcRenderer.invoke("meetings:local-speech-cancel"),
      list: () => ipcRenderer.invoke("meetings:list"),
      get: (id) => ipcRenderer.invoke("meetings:get", id),
      create: (title, url) => ipcRenderer.invoke("meetings:create", title, url),
      recover: (except) => ipcRenderer.invoke("meetings:recover", except),
      armCapture: (computerAudio) => ipcRenderer.invoke("meetings:arm-capture", computerAudio),
      captureDone: () => ipcRenderer.invoke("meetings:capture-done"),
      onRequestStop: (fn) => { const handler = () => fn(); ipcRenderer.on("meetings:request-stop", handler); return () => ipcRenderer.removeListener("meetings:request-stop", handler); },
      begin: (id) => ipcRenderer.invoke("meetings:begin", id),
      append: (id, index, start, end, audio, mime, track) => ipcRenderer.invoke("meetings:append", id, index, start, end, audio, mime, track),
      finish: (id, interrupted) => ipcRenderer.invoke("meetings:finish", id, interrupted),
      setTranscript: (id, text) => ipcRenderer.invoke("meetings:transcript", id, text),
      editTurn: (id, revision, ids, text) => ipcRenderer.invoke("meetings:edit-turn", id, revision, ids, text),
      update: (id, patch) => ipcRenderer.invoke("meetings:update", id, patch),
      askRun: (id, revision, thread) => ipcRenderer.invoke("meetings:ask-run", id, revision, thread),
      transcribe: (id, connection, language) => ipcRenderer.invoke("meetings:transcribe", id, connection, language),
      cancelTranscription: (id) => ipcRenderer.invoke("meetings:cancel-transcription", id),
      summaryRun: (id, revision, thread) => ipcRenderer.invoke("meetings:summary-run", id, revision, thread),
      saveSummary: (id, revision, thread, reply, value, error) => ipcRenderer.invoke("meetings:summary", id, revision, thread, reply, value, error),
      remove: (id) => ipcRenderer.invoke("meetings:remove", id),
      open: (url) => ipcRenderer.invoke("meetings:open", url),
      onChanged: (fn) => { const handler = () => fn(); ipcRenderer.on("meetings:changed", handler); return () => ipcRenderer.removeListener("meetings:changed", handler); },
    },
    events: {
      test: (watch) => ipcRenderer.invoke("events:test", watch),
      check: (id, sig) => ipcRenderer.invoke("events:check", id, sig),
      begin: (id, sig, batch, ids) => ipcRenderer.invoke("events:begin", id, sig, batch, ids),
      link: (id, sig, batch, thread) => ipcRenderer.invoke("events:link", id, sig, batch, thread),
      complete: (id, sig, batch, error) => ipcRenderer.invoke("events:complete", id, sig, batch, error),
      resume: (id, sig) => ipcRenderer.invoke("events:resume", id, sig),
      reset: (id) => ipcRenderer.invoke("events:reset", id),
    },
    device: {
      self: () => ipcRenderer.invoke("device:self"),
      list: () => ipcRenderer.invoke("device:list"),
      claim: (job, ttl) => ipcRenderer.invoke("device:claim", job, ttl),
      release: (job) => ipcRenderer.invoke("device:release", job),
      desktopOnline: () => ipcRenderer.invoke("device:desktop-online"),
      set: (id, patch) => ipcRenderer.invoke("device:set", id, patch),
      remove: (id) => ipcRenderer.invoke("device:remove", id),
      updateAll: () => ipcRenderer.invoke("device:update-all"),
    },
    cloud: {
      saveKit: (files) => ipcRenderer.invoke("cloud:save-kit", files),
    },
    minimize: () => ipcRenderer.invoke("window:minimize"),
    toggleMaximize: () => ipcRenderer.invoke("window:toggle-maximize"),
    close: () => ipcRenderer.invoke("window:close"),
    isMaximized: () => ipcRenderer.invoke("window:is-maximized"),
    onMaximizeChange: (cb) => {
      const handler = (_event, value) => cb(value);
      ipcRenderer.on("window:maximized", handler);
      return () => ipcRenderer.removeListener("window:maximized", handler);
    },
    net: {
      start: (id, req) => ipcRenderer.invoke("net:start", id, req),
      abort: (id) => ipcRenderer.invoke("net:abort", id),
      onChunk: (cb) => {
        const handler = (_event, id, chunk) => cb(id, chunk);
        ipcRenderer.on("net:chunk", handler);
        return () => ipcRenderer.removeListener("net:chunk", handler);
      },
      onEnd: (cb) => {
        const handler = (_event, id) => cb(id);
        ipcRenderer.on("net:end", handler);
        return () => ipcRenderer.removeListener("net:end", handler);
      },
      onError: (cb) => {
        const handler = (_event, id, message) => cb(id, message);
        ipcRenderer.on("net:error", handler);
        return () => ipcRenderer.removeListener("net:error", handler);
      },
    },
    // write-only from the page's point of view: keys can be stored and
    // removed, never read back
    vault: {
      set: (id, key, forUrl) => ipcRenderer.invoke("vault:set", id, key, forUrl),
      remove: (id) => ipcRenderer.invoke("vault:remove", id),
      list: () => ipcRenderer.invoke("vault:list"),
      status: () => ipcRenderer.invoke("vault:status"),
    },
    // keys for any API, used by agents through call_api; the value is write-only
    serviceKeys: {
      list: () => ipcRenderer.invoke("serviceKeys:list"),
      add: (input) => ipcRenderer.invoke("serviceKeys:add", input),
      remove: (id) => ipcRenderer.invoke("serviceKeys:remove", id),
    },
    pickFolder: () => ipcRenderer.invoke("dialog:pick-folder"),
    // the agents' built-in browser: a real page main draws over the Browser tab
    browser: {
      state: (key) => ipcRenderer.invoke("browser:state", key),
      navigate: (url, key) => ipcRenderer.invoke("browser:navigate", url, key),
      go: (action, key) => ipcRenderer.invoke("browser:go", action, key),
      getProxy: () => ipcRenderer.invoke("browser:get-proxy"),
      setProxy: (rule) => ipcRenderer.invoke("browser:set-proxy", rule),
      forget: (key) => ipcRenderer.invoke("browser:forget", key),
      control: (on, key) => ipcRenderer.invoke("browser:control", on === true, key),
      bounds: (rect, key) => ipcRenderer.send("browser:bounds", rect, key),
      onState: (fn) => {
        const listener = (_event, state) => fn(state);
        ipcRenderer.on("browser:state", listener);
        return () => ipcRenderer.removeListener("browser:state", listener);
      },
    },
    // each agent's MEMORY.md and its versions
    memory: {
      info: (botId) => ipcRenderer.invoke("memory:info", botId),
      set: (botId, content) => ipcRenderer.invoke("memory:set", botId, content),
      undo: (botId, versionId) => ipcRenderer.invoke("memory:undo", botId, versionId),
      open: (botId) => ipcRenderer.invoke("memory:open", botId),
      reviewApply: (botId, plan, memoryRead) => ipcRenderer.invoke("memory:review-apply", botId, plan, memoryRead),
      reviewFailed: (botId, reason) => ipcRenderer.invoke("memory:review-failed", botId, reason),
      reviewLast: (botId) => ipcRenderer.invoke("memory:review-last", botId),
      reviewUndo: (botId, force) => ipcRenderer.invoke("memory:review-undo", botId, force === true),
    },
    learning: {
      view: (botId) => ipcRenderer.invoke("learning:view", botId),
      add: (botId, input) => ipcRenderer.invoke("learning:add", botId, input),
      remove: (botId, kind, id) => ipcRenderer.invoke("learning:remove", botId, kind, id),
      edit: (botId, id, patch) => ipcRenderer.invoke("learning:edit", botId, id, patch),
      share: (botId, kind, id, on) => ipcRenderer.invoke("learning:share", botId, kind, id, on === true),
    },
    recall: {
      onSearch: (fn) => {
        const listener = (_event, id, botId, threadId, query) => fn(String(id), String(botId), String(threadId), String(query));
        ipcRenderer.on("recall:search", listener);
        return () => ipcRenderer.removeListener("recall:search", listener);
      },
      answer: (id, text) => ipcRenderer.send("recall:answer", id, String(text ?? "")),
    },
    voice: {
      transcribe: (connection, audio, mime, lang) => ipcRenderer.invoke("voice:transcribe", connection, audio, mime, lang),
    },
    // Slack: DM the agent, or @mention it in a channel (Socket Mode from this PC)
    slack: {
      status: () => ipcRenderer.invoke("slack:status"),
      setTokens: (bot, app, botId) => ipcRenderer.invoke("slack:set-tokens", bot, app, botId),
      setAgent: (botId) => ipcRenderer.invoke("slack:set-agent", botId),
      repair: () => ipcRenderer.invoke("slack:repair"),
      remove: () => ipcRenderer.invoke("slack:remove"),
      reply: (channel, text, threadTs) => ipcRenderer.invoke("slack:reply", channel, text, threadTs),
      onStatus: (fn) => {
        const listener = (_event, s) => fn(s);
        ipcRenderer.on("slack:status", listener);
        return () => ipcRenderer.removeListener("slack:status", listener);
      },
      onRequest: (fn) => {
        const listener = (_event, r) => fn(r);
        ipcRenderer.on("slack:request", listener);
        return () => ipcRenderer.removeListener("slack:request", listener);
      },
    },
    // the local Bot API / webhook server, and the page's side of its requests
    botApi: {
      status: () => ipcRenderer.invoke("botapi:status"),
      enable: (on, port) => ipcRenderer.invoke("botapi:enable", on === true, port),
      newKey: (botId) => ipcRenderer.invoke("botapi:new-key", botId),
      revokeKey: (botId) => ipcRenderer.invoke("botapi:revoke-key", botId),
      newHook: (automationId) => ipcRenderer.invoke("botapi:new-hook", automationId),
      removeHooks: (automationId) => ipcRenderer.invoke("botapi:remove-hooks", automationId),
      tailscale: () => ipcRenderer.invoke("tailscale:status"),
      publishToTailnet: (on) => ipcRenderer.invoke("tailscale:publish", on === true),
      onAsk: (fn) => {
        const listener = (_event, id, botId, text) => fn(String(id), String(botId), String(text));
        ipcRenderer.on("botapi:ask", listener);
        return () => ipcRenderer.removeListener("botapi:ask", listener);
      },
      onHook: (fn) => {
        const listener = (_event, id, automationId, payload) => fn(String(id), String(automationId), String(payload));
        ipcRenderer.on("botapi:hook", listener);
        return () => ipcRenderer.removeListener("botapi:hook", listener);
      },
      answer: (id, res) => ipcRenderer.send("botapi:answer", id, { ok: !!(res && res.ok), text: String((res && res.text) || ""), ...(res && Number.isFinite(res.retryAfter) ? { retryAfter: Number(res.retryAfter) } : {}) }),
    },
    // outgoing events: signed POSTs to other apps (the main process keeps the secrets and the queue)
    outgoing: {
      list: () => ipcRenderer.invoke("outgoing:list"),
      add: (input) => ipcRenderer.invoke("outgoing:add", input),
      update: (id, patch) => ipcRenderer.invoke("outgoing:update", String(id ?? ""), patch),
      remove: (id) => ipcRenderer.invoke("outgoing:remove", String(id ?? "")),
      test: (id) => ipcRenderer.invoke("outgoing:test", String(id ?? "")),
      raise: (type, data) => {
        try {
          ipcRenderer.send("outgoing:raise", String(type), data && typeof data === "object" ? data : {});
        } catch {
          /* an event that can't be raised never affects the run */
        }
      },
    },
    // Clowder as an MCP server for outside agents; the page answers each allowed call from its state
    outside: {
      status: () => ipcRenderer.invoke("outside:status"),
      enable: (on) => ipcRenderer.invoke("outside:enable", on === true),
      rotate: () => ipcRenderer.invoke("outside:rotate"),
      activity: () => ipcRenderer.invoke("outside:activity"),
      onActivity: (fn) => {
        const listener = (_event, entry) => {
          if (entry && typeof entry === "object") fn(entry);
        };
        ipcRenderer.on("outside:activity", listener);
        return () => ipcRenderer.removeListener("outside:activity", listener);
      },
      preview: (target) => ipcRenderer.invoke("outside:install-preview", String(target)),
      apply: (target, fingerprint) => ipcRenderer.invoke("outside:install-apply", String(target), String(fingerprint ?? "")),
      onCall: (fn) => {
        const listener = (_event, id, tool, args, client) => fn(String(id), String(tool), args && typeof args === "object" ? args : {}, String(client || ""));
        ipcRenderer.on("outside:call", listener);
        return () => ipcRenderer.removeListener("outside:call", listener);
      },
      answer: (id, r) => ipcRenderer.send("outside:answer", String(id), { ok: !!(r && r.ok), text: String((r && r.text) || ""), data: r && r.data }),
    },
    // phone monitoring: pairing a phone, and the page's side of the relay (the main process does the network)
    mobile: {
      pairStart: () => ipcRenderer.invoke("mobile:pair-start"),
      onPairing: (fn) => {
        const listener = (_event, p) => fn(p && typeof p === "object" ? p : { id: "", state: "" });
        ipcRenderer.on("mobile:pairing", listener);
        return () => ipcRenderer.removeListener("mobile:pairing", listener);
      },
      pairDecide: (id, approve) => ipcRenderer.invoke("mobile:pair-decide", String(id ?? ""), approve === true),
      devices: () => ipcRenderer.invoke("mobile:devices"),
      unpair: (id) => ipcRenderer.invoke("mobile:unpair", String(id ?? "")),
      publish: (snapshot, events) => ipcRenderer.send("mobile:publish", snapshot, Array.isArray(events) ? events : []),
      // registering tells the main process the page can take commands (it holds them until then)
      onCommand: (fn) => {
        const listener = (_event, cmd) => {
          if (cmd && typeof cmd === "object") fn(cmd);
        };
        ipcRenderer.on("mobile:command", listener);
        ipcRenderer.send("mobile:ready");
        return () => {
          ipcRenderer.removeListener("mobile:command", listener);
          ipcRenderer.send("mobile:unready");
        };
      },
      finish: (id, r) => ipcRenderer.send("mobile:finish", String(id ?? ""), { state: String((r && r.state) || ""), result: String((r && r.result) || "") }),
    },
    notify: {
      show: (n) => ipcRenderer.invoke("notify:show", n),
      onOpen: (fn) => {
        const listener = (_event, threadId) => fn(String(threadId));
        ipcRenderer.on("notify:open", listener);
        return () => ipcRenderer.removeListener("notify:open", listener);
      },
    },
    // the Chief's approved changes to agents, automations and tasks, carried out by this page
    workspace: {
      onAction: (fn) => {
        const listener = (_event, id, action, input, botId, threadId) => fn(String(id), String(action), input && typeof input === "object" ? input : {}, String(botId), String(threadId));
        ipcRenderer.on("workspace:act", listener);
        return () => ipcRenderer.removeListener("workspace:act", listener);
      },
      answer: (id, res) => ipcRenderer.send("workspace:answer", id, { ok: !!(res && res.ok), text: String((res && res.text) || "") }),
    },
    // agents' read-only queries over workspace data, answered by this page
    data: {
      onQuery: (fn) => {
        const listener = (_event, id, sql) => fn(String(id), String(sql));
        ipcRenderer.on("data:query", listener);
        return () => ipcRenderer.removeListener("data:query", listener);
      },
      answer: (id, text) => ipcRenderer.send("data:answer", id, String(text)),
    },
    power: {
      keepAwake: (on) => ipcRenderer.invoke("power:keep-awake", on === true),
      idleSeconds: () => ipcRenderer.invoke("power:idle-seconds"),
    },
    updates: {
      state: () => ipcRenderer.invoke("updates:state"),
      check: () => ipcRenderer.invoke("updates:check"),
      download: () => ipcRenderer.invoke("updates:download"),
      install: () => ipcRenderer.invoke("updates:install"),
      onStatus: (cb) => {
        const handler = (_event, state) => cb(state);
        ipcRenderer.on("updates:status", handler);
        return () => ipcRenderer.removeListener("updates:status", handler);
      },
    },
    files: {
      root: (botId) => ipcRenderer.invoke("fs:root", botId),
      list: (rel, botId) => ipcRenderer.invoke("fs:list", rel, botId),
      read: (rel, botId) => ipcRenderer.invoke("fs:read", rel, botId),
      writeCanvas: (rel, content, botId) => ipcRenderer.invoke("fs:write-canvas", rel, content, botId),
      pickFor: (botId) => ipcRenderer.invoke("dialog:pick-folder-for", botId),
      clearFor: (botId) => ipcRenderer.invoke("folder:clear-for", botId),
    },
    // local-first state: the main process keeps the cache and syncs it
    state: {
      load: () => ipcRenderer.sendSync("state:load"),
      save: (snapshot) => ipcRenderer.send("state:save", snapshot),
      flush: (snapshot) => ipcRenderer.sendSync("state:flush", snapshot),
      onRemote: (cb) => {
        const handler = (_event, changes) => cb(changes);
        ipcRenderer.on("state:remote", handler);
        return () => ipcRenderer.removeListener("state:remote", handler);
      },
    },
    // the agent host: model calls and tools run in the main process
    host: {
      run: (req) => ipcRenderer.invoke("host:run", req),
      attach: () => ipcRenderer.invoke("host:attach"),
      ack: (runId) => ipcRenderer.invoke("host:ack", runId),
      cancel: (runId) => ipcRenderer.invoke("host:cancel", runId),
      forget: (runId) => ipcRenderer.invoke("host:forget", runId),
      release: (runId) => ipcRenderer.invoke("host:release", runId),
      approve: (approvalId, ok, scope) => ipcRenderer.invoke("host:approve", approvalId, ok, scope === "window" || scope === "mine" ? scope : undefined),
      access: (approvalId, level) => ipcRenderer.invoke("host:access", approvalId, level),
      threadAccess: (threadId) => ipcRenderer.invoke("host:thread-access", threadId),
      setThreadAccess: (threadId, level) => ipcRenderer.invoke("host:set-thread-access", threadId, level),
      runs: () => ipcRenderer.invoke("host:runs"),
      complete: (req) => ipcRenderer.invoke("host:complete", req),
      toolSizes: () => ipcRenderer.invoke("host:tool-sizes"),
      onEvent: (cb) => {
        const handler = (_event, e) => cb(e);
        ipcRenderer.on("host:event", handler);
        return () => ipcRenderer.removeListener("host:event", handler);
      },
    },
    // the Clowder account (Google sign-in); the session token stays in the main process
    account: {
      status: () => ipcRenderer.invoke("account:status"),
      signIn: () => ipcRenderer.invoke("account:sign-in"),
      cancel: () => ipcRenderer.invoke("account:cancel"),
      signOut: () => ipcRenderer.invoke("account:sign-out"),
      onChange: (cb) => {
        const handler = (_event, s) => cb(s);
        ipcRenderer.on("account:changed", handler);
        return () => ipcRenderer.removeListener("account:changed", handler);
      },
    },
    // Sign in with ChatGPT: agents run on the user's ChatGPT plan; tokens stay in the main process
    chatgpt: {
      status: () => ipcRenderer.invoke("chatgpt:status"),
      signIn: () => ipcRenderer.invoke("chatgpt:sign-in"),
      cancel: () => ipcRenderer.invoke("chatgpt:cancel"),
      signOut: () => ipcRenderer.invoke("chatgpt:sign-out"),
      models: () => ipcRenderer.invoke("chatgpt:models"),
      onChange: (cb) => {
        const handler = (_event, s) => cb(s);
        ipcRenderer.on("chatgpt:changed", handler);
        return () => ipcRenderer.removeListener("chatgpt:changed", handler);
      },
      // what ChatGPT's replies said about the plan's usage (headers or a limit reply)
      onPlan: (cb) => {
        const handler = (_event, connectionId, signal) => cb(String(connectionId), signal);
        ipcRenderer.on("chatgpt:plan", handler);
        return () => ipcRenderer.removeListener("chatgpt:plan", handler);
      },
    },
    // Mac: whether Clowder may use other apps, and opening the System Settings pane for it
    computerTrust: {
      get: () => ipcRenderer.invoke("computer:trust-get"),
      open: (which) => ipcRenderer.invoke("computer:trust-open", which),
    },
    // This PC: how long an agent waits after the user stops using the computer, and the key watch
    quickBox: {
      set: (on) => ipcRenderer.invoke("quickbox:set", on === true),
      onSend: (cb) => { const handler = (_event, m) => cb(m); ipcRenderer.on("quickbox:send", handler); return () => ipcRenderer.removeListener("quickbox:send", handler); },
    },
    takeover: {
      get: () => ipcRenderer.invoke("computer:takeover-get"),
      set: (v) => ipcRenderer.invoke("computer:takeover-set", v),
      // Esc pressed twice stopped the agents using this PC
      onEscStop: (cb) => { const handler = (_event, e) => cb(e); ipcRenderer.on("computer:esc-stop", handler); return () => ipcRenderer.removeListener("computer:esc-stop", handler); },
    },
    // "Hey Chief": always-listening voice on this computer
    voiceListen: {
      action: (action) => ipcRenderer.invoke("voice-listen:action", action),
      onOpenSettings: (cb) => {
        const handler = () => cb();
        ipcRenderer.on("voice-listen:settings", handler);
        return () => ipcRenderer.removeListener("voice-listen:settings", handler);
      },
      get: () => ipcRenderer.invoke("voice-listen:get"),
      set: (patch) => ipcRenderer.invoke("voice-listen:set", patch),
      mute: (v) => ipcRenderer.invoke("voice-listen:mute", v),
      cancelDownload: () => ipcRenderer.invoke("voice-listen:cancel"),
      retryDownload: () => ipcRenderer.invoke("voice-listen:retry"),
      enroll: () => ipcRenderer.invoke("voice-listen:enroll"),
      finishEnroll: () => ipcRenderer.invoke("voice-listen:enroll-finish"),
      cancelEnroll: () => ipcRenderer.invoke("voice-listen:enroll-cancel"),
      deleteVoiceprint: () => ipcRenderer.invoke("voice-listen:voiceprint-delete"),
      onStatus: (cb) => { const handler = (_event, s) => cb(s); ipcRenderer.on("voice-listen:status", handler); return () => ipcRenderer.removeListener("voice-listen:status", handler); },
      onWake: (cb) => { const handler = () => cb(); ipcRenderer.on("voice-listen:wake", handler); return () => ipcRenderer.removeListener("voice-listen:wake", handler); },
      onHeard: (cb) => { const handler = (_event, h) => cb(h); ipcRenderer.on("voice-listen:heard", handler); return () => ipcRenderer.removeListener("voice-listen:heard", handler); },
      onMissed: (cb) => { const handler = (_event, m) => cb(m); ipcRenderer.on("voice-listen:missed", handler); return () => ipcRenderer.removeListener("voice-listen:missed", handler); },
      onStop: (cb) => { const handler = () => cb(); ipcRenderer.on("voice-listen:stop", handler); return () => ipcRenderer.removeListener("voice-listen:stop", handler); },
      onPush: (cb) => { const handler = () => cb(); ipcRenderer.on("voice-listen:push", handler); return () => ipcRenderer.removeListener("voice-listen:push", handler); },
      onBarge: (cb) => { const handler = () => cb(); ipcRenderer.on("voice-listen:barge", handler); return () => ipcRenderer.removeListener("voice-listen:barge", handler); },
      onPartial: (cb) => { const handler = (_event, p) => cb(p); ipcRenderer.on("voice-listen:partial", handler); return () => ipcRenderer.removeListener("voice-listen:partial", handler); },
      speaking: (on, text) => ipcRenderer.send("voice-listen:speaking", on === true, typeof text === "string" ? text : undefined),
      followUp: () => ipcRenderer.send("voice-listen:follow-up"),
      timing: (t) => ipcRenderer.send("voice-listen:timing", t),
      pill: (view) => ipcRenderer.send("voice-listen:pill", view),
    },
    // natural voice (Supertonic 3, made on this computer): Windows only for now
    ...(process.platform === "win32"
      ? {
          naturalVoice: {
            get: () => ipcRenderer.invoke("natural-voice:get"),
            download: () => ipcRenderer.invoke("natural-voice:download"),
            cancel: () => ipcRenderer.invoke("natural-voice:cancel"),
            remove: () => ipcRenderer.invoke("natural-voice:remove"),
            say: (text, sid, id) => ipcRenderer.invoke("natural-voice:say", text, sid, id),
            stop: () => ipcRenderer.send("natural-voice:stop"),
            drop: (id) => ipcRenderer.send("natural-voice:drop", id),
            onStatus: (cb) => { const handler = (_event, s) => cb(s); ipcRenderer.on("natural-voice:status", handler); return () => ipcRenderer.removeListener("natural-voice:status", handler); },
          },
        }
      : {}),
    // this computer as the always-on home for the agents
    alwaysOn: {
      get: () => ipcRenderer.invoke("alwaysOn:get"),
      set: (on) => ipcRenderer.invoke("alwaysOn:set", on === true),
    },
    // Settings → Storage
    storage: {
      info: () => ipcRenderer.invoke("storage:info"),
      clear: (kind) => ipcRenderer.invoke("storage:clear", kind),
    },
    // cloud computers on the user's own Orgo account; the key never comes back to the page
    orgo: {
      status: () => ipcRenderer.invoke("orgo:status"),
      setKey: (key) => ipcRenderer.invoke("orgo:set-key", key),
      removeKey: () => ipcRenderer.invoke("orgo:remove-key"),
      setWorkspace: (id) => ipcRenderer.invoke("orgo:workspace", id),
      create: (input) => ipcRenderer.invoke("orgo:create", input),
      action: (id, action) => ipcRenderer.invoke("orgo:action", id, action),
      screenshot: (id) => ipcRenderer.invoke("orgo:screenshot", id),
    },
    // the private desktop: a Linux desktop in WSL on this PC, for agents
    privateDesktop: {
      status: () => ipcRenderer.invoke("private:status"),
      installWsl: () => ipcRenderer.invoke("private:install-wsl"),
      setup: () => ipcRenderer.invoke("private:setup"),
      start: () => ipcRenderer.invoke("private:start"),
      stop: () => ipcRenderer.invoke("private:stop"),
      remove: () => ipcRenderer.invoke("private:remove"),
      screenshot: () => ipcRenderer.invoke("private:screenshot"),
    },
    // your own computers on your tailnet, for agents to work on over Tailscale SSH
    tailnet: {
      machines: () => ipcRenderer.invoke("tailnet:machines"),
      test: (host, user) => ipcRenderer.invoke("tailnet:test", host, user),
    },
    // Share agent: packing, upload and the share list run in the main process
    credits: {
      // the crew's Clowder credits; the key itself never comes to the page
      status: () => ipcRenderer.invoke("credits:status"),
      test: () => ipcRenderer.invoke("credits:test"),
      // the crew's price over list price (null until the host has heard it), and its changes
      markup: () => ipcRenderer.invoke("credits:markup"),
      onMarkup: (cb) => {
        const handler = (_event, m) => cb(m);
        ipcRenderer.on("credits:markup", handler);
        return () => ipcRenderer.removeListener("credits:markup", handler);
      },
    },
    billing: {
      // buying Clowder: the host asks the server for a checkout or portal page and opens it in the browser
      checkout: (item) => ipcRenderer.invoke("billing:checkout", item),
      seats: (seats) => ipcRenderer.invoke("billing:seats", seats),
      portal: () => ipcRenderer.invoke("billing:portal"),
      recover: () => ipcRenderer.invoke("billing:recover"),
    },
    crew: {
      plan: () => ipcRenderer.invoke("crew:plan"),
      createCrew: (name) => ipcRenderer.invoke("crew:create", name),
      renameCrew: (name) => ipcRenderer.invoke("crew:rename", name),
      invite: (email) => ipcRenderer.invoke("crew:invite", email),
      revokeInvite: (id) => ipcRenderer.invoke("crew:revoke-invite", id),
      respondInvite: (id, accept) => ipcRenderer.invoke("crew:respond", id, accept),
      removeMember: (userId) => ipcRenderer.invoke("crew:remove", userId),
      setRules: (rules) => ipcRenderer.invoke("crew:set-rules", rules),
      activity: (opts) => ipcRenderer.invoke("crew:activity", opts),
      leave: () => ipcRenderer.invoke("crew:leave"),
      deleteCrew: () => ipcRenderer.invoke("crew:delete"),
    },
    share: {
      preview: (payload, parts) => ipcRenderer.invoke("share:preview", payload, parts),
      send: (payload, parts, email) => ipcRenderer.invoke("share:send", payload, parts, email),
      listSent: () => ipcRenderer.invoke("share:list-sent"),
      revoke: (id) => ipcRenderer.invoke("share:revoke", id),
      listReceived: () => ipcRenderer.invoke("share:list-received"),
      open: (id) => ipcRenderer.invoke("share:open", id),
      respond: (id, answer) => ipcRenderer.invoke("share:respond", id, answer),
      writeLocal: (id, botId) => ipcRenderer.invoke("share:write-local", id, botId),
    },
    // Export an agent to a readable folder, or import one back
    agentFile: {
      export: (payload, parts) => ipcRenderer.invoke("agent-file:export", payload, parts),
      open: () => ipcRenderer.invoke("agent-file:open"),
      writeLocal: (id, botId) => ipcRenderer.invoke("agent-file:write-local", id, botId),
      reveal: (folder) => ipcRenderer.invoke("agent-file:reveal", folder),
    },
    // Crew library: a paid crew's shelf of agents
    library: {
      list: () => ipcRenderer.invoke("library:list"),
      publish: (payload, parts, entryId) => ipcRenderer.invoke("library:publish", payload, parts, entryId ?? null),
      open: (id) => ipcRenderer.invoke("library:open", id),
      writeLocal: (id, botId) => ipcRenderer.invoke("library:write-local", id, botId),
      mergeLearned: (id, botId) => ipcRenderer.invoke("library:merge-learned", id, botId),
      remove: (id) => ipcRenderer.invoke("library:remove", id),
    },
    // Crew agents: shared setup, lessons and playbooks of a paid crew
    crewAgents: {
      create: (setup) => ipcRenderer.invoke("crewAgents:create", setup),
      edit: (id, patch, base) => ipcRenderer.invoke("crewAgents:edit", id, patch, base),
      stop: (id) => ipcRenderer.invoke("crewAgents:stop", id),
      poll: (links, opts) => ipcRenderer.invoke("crewAgents:poll", links, opts ?? {}),
    },
    // app connections through Composio; the key never comes back to the page
    apps: {
      status: () => ipcRenderer.invoke("apps:status"),
      refresh: () => ipcRenderer.invoke("apps:refresh"),
      setKey: (key) => ipcRenderer.invoke("apps:set-key", key),
      removeKey: () => ipcRenderer.invoke("apps:remove-key"),
      connect: (appId) => ipcRenderer.invoke("apps:connect", appId),
      cancel: (appId) => ipcRenderer.invoke("apps:cancel", appId),
      openSignIn: (appId) => ipcRenderer.invoke("apps:open-sign-in", appId),
      copySignInLink: (appId) => ipcRenderer.invoke("apps:copy-sign-in", appId),
      disconnect: (appId) => ipcRenderer.invoke("apps:disconnect", appId),
      onStatus: (cb) => {
        const handler = (_event, s) => cb(s);
        ipcRenderer.on("apps:status", handler);
        return () => ipcRenderer.removeListener("apps:status", handler);
      },
    },
    // MCP plugins that run locally; commands are confirmed natively, secrets stay in main
    mcp: {
      add: (payload) => ipcRenderer.invoke("mcp:add", payload),
      test: (server) => ipcRenderer.invoke("mcp:test", server),
      remove: (serverId) => ipcRenderer.invoke("mcp:remove", serverId),
      registry: (query) => ipcRenderer.invoke("mcp:registry", query),
      importScan: () => ipcRenderer.invoke("mcp:import-scan"),
    },
    permissions: {
      list: () => ipcRenderer.invoke("perm:list"),
      set: (agentId, tool, decision) => ipcRenderer.invoke("perm:set", agentId, tool, decision),
      // Your domains and numbers (the outbound check)
      mine: () => ipcRenderer.invoke("perm:mine"),
      setMine: (lines) => ipcRenderer.invoke("perm:set-mine", lines),
    },
    audit: {
      list: (limit) => ipcRenderer.invoke("audit:list", limit),
      verify: () => ipcRenderer.invoke("audit:verify"),
      path: () => ipcRenderer.invoke("audit:path"),
      voice: (entry) => ipcRenderer.invoke("audit:voice", entry),
    },
    db: {
      status: () => ipcRenderer.invoke("db:status"),
      configure: (url) => ipcRenderer.invoke("db:configure", url),
      disconnect: () => ipcRenderer.invoke("db:disconnect"),
      sync: () => ipcRenderer.invoke("db:sync"),
      confirmDeletes: () => ipcRenderer.invoke("db:confirm-deletes"),
      onStatus: (cb) => {
        const handler = (_event, s) => cb(s);
        ipcRenderer.on("db:status", handler);
        return () => ipcRenderer.removeListener("db:status", handler);
      },
    },
    openPath: (target) => ipcRenderer.invoke("shell:open-path", target),
  });
} catch (error) {
  console.error("desktop bridge unavailable", error);
}
