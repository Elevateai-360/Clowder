import { useMemo, useState } from "react";
import { Check, Crown, FolderInput, FolderOutput, Loader2, Share2, Sparkles, TerminalSquare, TriangleAlert, ChevronDown } from "lucide-react";
import { ACP_PRESETS } from "../host/protocol";
import { allConnections, modelRef, resolveModel } from "../lib/providers";
import { changedFields } from "../lib/agentForm";
import { closeSheet, createBot, openSheet, setChief, sideComplete, toast, uid, updateBot } from "../state/actions";
import { getState, useApp } from "../state/store";
import { chiefOf } from "../state/voiceBridge";
import { exportAgentToFolder, importAgentFromFile } from "../state/sharing";
import { DESCRIBE_MAX, DESCRIBE_MIN, DESCRIBE_SYSTEM, describePrompt, parseDescribed, ROLE_TEMPLATES, suggestedTemplates, workSuggestions, type Described } from "../lib/roleTemplates";
import { creditsAvailable } from "../lib/crew";
import { useCrewPlan } from "../state/crew";
import { CatAvatar } from "./CatAvatar";
import { Sheet, Switch } from "./Sheet";
import { AgentFolder, BackupModels, MemorySection, ProfileHistory, useToolSizes } from "./AgentExtras";
import type { Bot, SlashCommand } from "../types";
import { AgentApiKey, AgentVoice } from "./VoiceAndApi";
import { LearnedSection } from "./LearnedSection";
import { CrewShareRow, EDIT_REFUSED_NOTE, useCrewAgentRights } from "./CrewAgentBits";

import { Select } from "./Select";
const COLORS: [string, string][] = [
  ["#ff7a85", "#e8434f"],
  ["#5ce68a", "#1c9d4e"],
  ["#3ff0d0", "#0e9e93"],
  ["#c9f26d", "#5f8f1f"],
  ["#ffc46b", "#ee8420"],
  ["#e879f9", "#9333ea"],
  ["#7fb2ff", "#2f6bff"],
  ["#d9d9d9", "#7a7a7a"],
];

const CHIP = "lift rounded-full bg-white/[0.05] px-3 py-1 text-[12px] text-ink-secondary ring-1 ring-white/[0.07] hover:text-ink";

/** New agent: start from a role template (apps you've connected suggest some), a job description, or an export. */
function RoleStart({ onPick }: { onPick: (d: Described) => void }) {
  const bots = useApp((s) => s.bots);
  const appStatus = useApp((s) => s.appStatus);
  const connected = (appStatus?.accounts ?? []).filter((a) => a.status === "ACTIVE").map((a) => a.appId);
  const roles = bots.map((b) => b.role ?? "");
  const suggested = suggestedTemplates(connected, roles);
  // read once when the sheet opens: the user's own recent requests, matched on this PC
  const [workOnOpen] = useState(() => workSuggestions(Object.values(getState().threads), roles, Date.now()));
  // apps can finish loading after the sheet opens: a template shows in one row only
  const fromWork = workOnOpen.filter((w) => !suggested.includes(w.template));
  const others = ROLE_TEMPLATES.filter((t) => !suggested.includes(t) && !fromWork.some((w) => w.template === t));
  const [describing, setDescribing] = useState(false);
  const [job, setJob] = useState("");
  const [busy, setBusy] = useState(false);

  const write = async () => {
    const s = getState();
    const real = (b: Bot | undefined): b is Bot => !!b && !b.engine && resolveModel(b.modelId, s.connections).connection.kind !== "demo";
    const writer = [chiefOf(s), ...s.bots].find(real);
    if (!writer) return toast("Connect an AI account in Settings → AI providers to write it for you.");
    setBusy(true);
    const text = await sideComplete(writer, DESCRIBE_SYSTEM, describePrompt(job), "describe-agent", true).catch(() => null);
    setBusy(false);
    const d = text ? parseDescribed(text) : null;
    if (!d) return toast(text === null ? "Couldn't reach the model. Try again in a moment." : "Couldn't make an agent from that. Try saying a bit more about the job.");
    onPick(d);
    setDescribing(false);
    toast("Filled in from your description. Check it, then create the agent.");
  };

  const chip = (t: Described & { id: string }, accent = false, title?: string) => (
    <button key={t.id} type="button" title={title} onClick={() => onPick(t)} className={accent ? "lift rounded-full bg-accent/10 px-3 py-1 text-[12px] text-ink ring-1 ring-accent/40 hover:bg-accent/15" : CHIP}>
      {t.name}
    </button>
  );

  return (
    <div className="space-y-2">
      {suggested.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11.5px] text-ink-tertiary">Suggested for your apps</span>
          {suggested.map((t) => chip(t, true))}
        </div>
      )}
      {fromWork.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11.5px] text-ink-tertiary">Suggested from your work</span>
          {fromWork.map((w) => chip(w.template, true, `You asked for this kind of work in ${w.chats} chats in the last 30 days`))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {others.map((t) => chip(t))}
        <button type="button" aria-expanded={describing} onClick={() => setDescribing((v) => !v)} className={`${CHIP} flex items-center gap-1`}>
          <Sparkles size={12} /> Describe the job
        </button>
        <button type="button" onClick={() => void importAgentFromFile().then((id) => id && closeSheet())} className="ml-auto flex items-center gap-1.5 text-[12px] text-ink-tertiary hover:text-ink">
          <FolderInput size={13} /> Import an agent
        </button>
      </div>
      {describing && (
        <div className="animate-pop-in space-y-2 rounded-[12px] bg-white/[0.03] p-3 ring-1 ring-white/[0.07]">
          <textarea
            autoFocus
            value={job}
            onChange={(e) => setJob(e.target.value)}
            maxLength={DESCRIBE_MAX}
            rows={3}
            aria-label="Describe the job"
            placeholder="e.g. Answer questions from our Shopify customers, flag refunds for me, and keep a list of common complaints."
            className="w-full resize-y rounded-[9px] bg-white/[0.04] px-3 py-2 text-[13px] leading-5 text-ink ring-1 ring-white/[0.08] outline-none focus:ring-accent/60"
          />
          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={() => setDescribing(false)} className="h-8 rounded-[8px] px-3 text-[12.5px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink">
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || job.trim().length < DESCRIBE_MIN}
              onClick={() => void write()}
              className="flex h-8 items-center gap-1.5 rounded-[8px] bg-accent px-3 text-[12.5px] font-medium text-accent-ink transition hover:brightness-110 disabled:bg-white/[0.07] disabled:text-ink-tertiary"
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />} {busy ? "Writing…" : "Write it for me"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface FormValues {
  name: string;
  role: string;
  instructions: string;
  color: [string, string];
  model: string;
  picked: string[];
  disabled: string[];
  runsOn: string;
  command: string;
  budget: string;
  paused: boolean;
  backups: string[];
  memoryOn: boolean;
  upkeep: boolean;
  learnOn: boolean;
  checkDone: boolean;
  browserChoice: string;
  commands: SlashCommand[];
  voice: string;
  speakReplies: boolean;
}

/** Bot fields the crew shares (the same paths as the crew setup): read-only when the crew's rules lock the agent. */
const SHARED_KEYS = ["name", "from", "to", "role", "instructions", "thinking", "skills", "disabledTools", "commands", "checkBeforeDone", "learning"];

/** The agent fields a form state stands for (the same for the form as it opened and as it is). */
function toPatch(v: FormValues) {
  return {
    name: v.name.trim(),
    role: v.role.trim() || "General assistant",
    instructions: v.instructions.trim(),
    from: v.color[0],
    to: v.color[1],
    modelId: v.model,
    skills: v.picked,
    disabledTools: v.disabled,
    budget: Number(v.budget) > 0 ? Number(v.budget) : undefined,
    paused: v.paused,
    backupModels: v.backups.filter((m) => m !== v.model),
    memory: v.memoryOn,
    memoryUpkeep: v.upkeep,
    learning: v.learnOn,
    checkBeforeDone: v.checkDone,
    ownBrowser: v.browserChoice === "own",
    browserProfile: v.browserChoice !== "own" && v.browserChoice !== "shared" ? v.browserChoice : undefined,
    voice: v.voice,
    speakReplies: v.speakReplies,
    commands: v.commands.filter((c) => c.name.trim() && c.prompt.trim()).map((c) => ({ ...c, name: c.name.trim().replace(/^\//, "").replace(/\s+/g, "-").toLowerCase() })),
    computerLabel: `${v.name.trim()}'s screen`,
    engine: v.runsOn === "model" ? undefined : { kind: "acp" as const, preset: v.runsOn, command: (v.command.trim() || ACP_PRESETS[v.runsOn]?.command || "").trim() },
  } satisfies Partial<Bot>;
}

/** Create a new agent, or edit one ("Edit profile" in the agent menu). */
export function AgentEditor() {
  const editingId = useApp((s) => s.ui.editingBotId);
  const bots = useApp((s) => s.bots);
  const skills = useApp((s) => s.skills);
  const connections = useApp((s) => s.connections);
  const defaultModel = useApp((s) => s.prefs.defaultModel);
  const [draftId] = useState(() => uid("bot"));
  const existing = editingId ? bots.find((b) => b.id === editingId) : undefined;
  const browserProfiles = useApp((s) => s.prefs.browserProfiles) ?? [];
  // the crew's rules may make a crew agent's shared fields (setup) read-only here; private ones stay editable
  const locked = !useCrewAgentRights(existing).canEdit;

  // the form as it opened: Save sends only what moved from it (a crew agent may change meanwhile)
  const [opened] = useState<FormValues>(() => ({
    name: existing?.name ?? "",
    role: existing?.role ?? "",
    instructions: existing?.instructions ?? "",
    color: existing ? [existing.from, existing.to] : COLORS[6]!,
    model: existing?.modelId ?? defaultModel,
    picked: existing?.skills ?? [],
    disabled: existing?.disabledTools ?? [],
    runsOn: existing?.engine?.preset ?? "model",
    command: existing?.engine?.command ?? "",
    budget: existing?.budget ? String(existing.budget) : "",
    paused: !!existing?.paused,
    backups: existing?.backupModels ?? [],
    memoryOn: existing?.memory !== false,
    upkeep: existing?.memoryUpkeep !== false,
    learnOn: existing?.learning !== false,
    checkDone: !!existing?.checkBeforeDone,
    browserChoice: existing?.browserProfile && browserProfiles.some((p) => p.id === existing.browserProfile) ? existing.browserProfile : existing?.ownBrowser ? "own" : "shared",
    commands: existing?.commands ?? [],
    voice: existing?.voice ?? "",
    speakReplies: !!existing?.speakReplies,
  }));
  const [name, setName] = useState(opened.name);
  const [role, setRole] = useState(opened.role);
  const [instructions, setInstructions] = useState(opened.instructions);
  const [color, setColor] = useState<[string, string]>(opened.color);
  const [model, setModel] = useState(opened.model);
  const [picked, setPicked] = useState<string[]>(opened.picked);
  const [disabled, setDisabled] = useState<string[]>(opened.disabled);
  // "model" or a CLI preset id (or "custom"): what answers for this agent
  const [runsOn, setRunsOn] = useState<string>(opened.runsOn);
  const [command, setCommand] = useState(opened.command);
  const [budget, setBudget] = useState(opened.budget);
  const [paused, setPaused] = useState(opened.paused);
  const [backups, setBackups] = useState<string[]>(opened.backups);
  const [memoryOn, setMemoryOn] = useState(opened.memoryOn);
  const [upkeep, setUpkeep] = useState(opened.upkeep);
  const [learnOn, setLearnOn] = useState(opened.learnOn);
  const [checkDone, setCheckDone] = useState(opened.checkDone);
  const [browserChoice, setBrowserChoice] = useState<string>(opened.browserChoice);
  const [commands, setCommands] = useState<SlashCommand[]>(opened.commands);
  const [voice, setVoice] = useState(opened.voice);
  const [speakReplies, setSpeakReplies] = useState(opened.speakReplies);
  const desktop = !!window.desktop?.host;
  // Simple mode keeps the form short; everything else is one click away
  const advancedMode = useApp((s) => s.prefs.advanced);
  const [moreOpen, setMoreOpen] = useState(false);
  const showMore = advancedMode || moreOpen;
  const mcpServers = useApp((s) => s.mcpServers);
  const features = useApp((s) => s.prefs.features);
  const folder = useApp((s) => s.prefs.workingFolder);
  const sizes = useToolSizes();
  const toolGroups = [
    { id: "web", label: "Web search & reading", note: features.webTools ? "" : "off in Settings" },
    { id: "files", label: "Files in the working folder", note: !features.fileTools ? "off in Settings" : !folder && !existing?.workingFolder ? "no folder chosen" : "" },
    { id: "browser", label: "Built-in browser", note: features.browser ? "" : "off in the Browser tab" },
    { id: "data", label: "Workspace data", note: "" },
    { id: "computer", label: "This PC (when picked on the Screen tab)", note: "" },
    ...mcpServers.map((s) => ({ id: s.id, label: `MCP · ${s.name}`, note: s.enabled ? "" : "server disabled" })),
  ];

  // Clowder credits can be newly picked only while the crew is paid; an agent already on them keeps its model
  const credits = creditsAvailable(useCrewPlan());
  const options = useMemo(
    () => allConnections(connections).filter((c) => c.enabled && (credits || c.kind !== "credits" || opened.model.startsWith(`${c.id}::`))).flatMap((c) => c.models.map((m) => ({ value: modelRef(c.id, m.id), label: `${c.name} · ${m.label}` }))),
    [connections, credits, opened.model],
  );
  const clash = bots.some((b) => b.id !== existing?.id && b.name.toLowerCase() === name.trim().toLowerCase());
  const cliCommand = runsOn === "model" ? "" : command.trim() || ACP_PRESETS[runsOn]?.command || "";
  const ready = name.trim().length > 0 && !clash && /^[\w .'-]+$/.test(name.trim()) && (runsOn === "model" || cliCommand.length > 0);

  const save = () => {
    const patch = toPatch({ name, role, instructions, color, model, picked, disabled, runsOn, command, budget, paused, backups, memoryOn, upkeep, learnOn, checkDone, browserChoice, commands, voice, speakReplies });
    if (existing) {
      // only what changed in the form: a crewmate's edit pulled meanwhile isn't written back over
      const changed = changedFields(toPatch(opened), patch, existing) as Record<string, unknown>;
      // the rules may have locked this agent while the form was open: never write shared fields then
      if (locked) for (const k of SHARED_KEYS) delete changed[k];
      updateBot(existing.id, changed);
      toast(`${patch.name} updated`);
    } else {
      createBot({ ...patch, id: draftId });
      toast(`${patch.name} joined the team`);
    }
    closeSheet();
  };

  return (
    <Sheet title={existing ? `Edit ${existing.name}` : "New agent"} subtitle="Choose a role, model and tools for this agent." onClose={closeSheet} width="max-w-[640px]">
      <div className="space-y-4 p-5">
        {locked && (
          <p id="crew-lock-note" role="status" className="rounded-[10px] bg-white/[0.04] px-3 py-2 text-[12px] leading-4 text-ink-secondary ring-1 ring-white/[0.07]">
            {EDIT_REFUSED_NOTE} Your private settings, like memory and model, you can still change.
          </p>
        )}
        {!existing && (
          <RoleStart
            onPick={(t) => {
              setName(t.name);
              setRole(t.role);
              setInstructions(t.instructions);
            }}
          />
        )}

        <div className="panel-feature flex items-start gap-4 rounded-2xl bg-card p-4 ring-1 ring-white/[0.08]">
          <CatAvatar bot={{ id: existing?.id ?? draftId, from: color[0], to: color[1] }} size={64} full />
          <Shared locked={locked} className="min-w-0 flex-1 space-y-3">
            <Field label="Name" error={clash ? "Another agent already has this name." : undefined}>
              <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={24} placeholder="e.g. Nova" className={input} />
            </Field>
            <div className="flex flex-wrap gap-1.5">
              {COLORS.map((c) => (
                <button
                  key={c[0]}
                  type="button"
                  aria-label={`Color ${c[0]}`}
                  onClick={() => setColor(c)}
                  style={{ background: `linear-gradient(135deg, ${c[0]}, ${c[1]})` }}
                  className={`grid size-6 place-items-center rounded-full transition ${color[0] === c[0] ? "ring-2 ring-white/80 ring-offset-2 ring-offset-panel" : "hover:scale-110"}`}
                >
                  {color[0] === c[0] && <Check size={12} strokeWidth={3} className="text-black/70" />}
                </button>
              ))}
            </div>
          </Shared>
        </div>

        <Shared locked={locked} className="space-y-4">
        <Field label="Role" hint="Teammates see this when deciding who to ask.">
          <input value={role} onChange={(e) => setRole(e.target.value)} maxLength={60} placeholder="e.g. Market researcher" className={input} />
        </Field>
        <Field label="Instructions" hint="Standing guidance, part of every prompt.">
          <textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={4} placeholder="How should this agent work?" className={`${input} h-auto resize-y py-2 leading-5`} />
        </Field>
        </Shared>
        {(showMore || runsOn !== "model") && (
        <Field label="Runs on" hint="A model, or a CLI agent on this computer.">
          <Select
            value={runsOn}
            onChange={(e) => {
              setRunsOn(e.target.value);
              setCommand(e.target.value === "custom" ? command : "");
            }}
            className={input}
          >
            <option value="model">A model (Clowder runs it)</option>
            {Object.entries(ACP_PRESETS).map(([id, p]) => (
              <option key={id} value={id}>CLI agent · {p.name}</option>
            ))}
            <option value="custom">CLI agent · custom command</option>
          </Select>
        </Field>
        )}
        {runsOn === "model" ? (
          <>
            <Field label="Model">
              <Select value={model} onChange={(e) => setModel(e.target.value)} className={input}>
                {options.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </Select>
            </Field>
            {showMore && (
              <Field label="Backup models" hint="Tried in order when the model is at its limit or down">
                <BackupModels value={backups} onChange={setBackups} options={options} primary={model} />
              </Field>
            )}
          </>
        ) : (
          <div className="space-y-2 rounded-[12px] bg-white/[0.03] p-3 ring-1 ring-white/[0.06]">
            <Field label="Command" hint={runsOn === "custom" ? "Any program that speaks the Agent Client Protocol on stdin/stdout. You'll confirm it the first time it runs." : ACP_PRESETS[runsOn]?.note}>
              <div className="flex items-center gap-2">
                <TerminalSquare size={15} className="shrink-0 text-ink-tertiary" />
                <input
                  value={runsOn === "custom" ? command : command || ACP_PRESETS[runsOn]?.command || ""}
                  onChange={(e) => setCommand(e.target.value)}
                  spellCheck={false}
                  placeholder="e.g. my-agent --acp"
                  className={`${input} font-mono text-[12px]`}
                />
              </div>
            </Field>
            <p className="flex items-start gap-1.5 text-[11.5px] leading-4 text-ink-tertiary">
              <TriangleAlert size={12} className="mt-0.5 shrink-0 text-[#f5a524]" />
              It runs in the working folder with your user account and its own tools, plus the Clowder tools turned on below (browser, computer, memory, canvases, apps). When it asks permission, Clowder asks you (Settings → Permissions → its CLI row); Clowder's tools follow their usual permissions. Edited commands need your confirmation before they run.
              {!desktop && " Needs the desktop app."}
            </p>
          </div>
        )}
        {showMore ? (
          <>
        <Shared locked={locked}>
        <Field label="Skills">
          <div className="flex flex-wrap gap-1.5">
            {skills.map((s) => {
              const on = picked.includes(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPicked((p) => (on ? p.filter((x) => x !== s.id) : [...p, s.id]))}
                  className={`rounded-full px-3 py-1 text-[12px] ring-1 transition ${on ? "bg-accent/15 text-ink ring-accent/60" : "bg-white/[0.04] text-ink-secondary ring-white/[0.07] hover:text-ink"}`}
                >
                  {s.emoji} {s.name}
                </button>
              );
            })}
          </div>
        </Field>
        </Shared>

        <Shared locked={locked}>
        <Field label="Tools" hint="What this agent may use beyond chatting.">
          <div className="flex flex-wrap gap-1.5">
            {toolGroups.map((g) => {
              const on = !disabled.includes(g.id);
              return (
                <button
                  key={g.id}
                  type="button"
                  aria-pressed={on}
                  title={g.note || undefined}
                  onClick={() => setDisabled((d) => (on ? [...d, g.id] : d.filter((x) => x !== g.id)))}
                  className={`rounded-full px-3 py-1 text-[12px] ring-1 transition ${on ? "bg-accent/15 text-ink ring-accent/60" : "bg-white/[0.04] text-ink-tertiary ring-white/[0.07] hover:text-ink"} ${g.note ? "opacity-60" : ""}`}
                >
                  {g.label}
                  {g.note && <span className="ml-1 text-[10.5px] text-ink-tertiary">({g.note})</span>}
                  {sizes[g.id] ? <span className="ml-1 text-[10.5px] text-ink-tertiary">~{sizes[g.id]!.toLocaleString()} tok</span> : null}
                </button>
              );
            })}
          </div>
        </Field>
        </Shared>

        {existing && (
          <div>
            <span className="mb-1 flex items-baseline justify-between">
              <span className="text-[12.5px] text-ink">Working folder</span>
              <span className="text-[11px] text-ink-tertiary">Where its file tools and CLI runs start</span>
            </span>
            <AgentFolder bot={existing} />
          </div>
        )}

        <label className="flex items-start justify-between gap-3 rounded-[12px] bg-white/[0.03] p-3 ring-1 ring-white/[0.06]">
          <span>
            <span className="block text-[12.5px] text-ink">Browser logins</span>
            <span className="block text-[11.5px] leading-4 text-ink-tertiary">The team's shared sign-ins, its own, or a profile from Settings → Desktops & browser.</span>
          </span>
          <Select
            value={browserChoice}
            onChange={(e) => setBrowserChoice(e.target.value)}
            aria-label="Browser logins"
            className="h-8 shrink-0 rounded-[8px] bg-field px-2 text-[12.5px] text-ink outline-none ring-1 ring-white/[0.08] focus:ring-white/25"
          >
            <option value="shared">Shared</option>
            <option value="own">Its own</option>
            {browserProfiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </label>

        <Shared locked={locked}>
        <label className="flex items-start justify-between gap-3 rounded-[12px] bg-white/[0.03] p-3 ring-1 ring-white/[0.06]">
          <span>
            <span className="block text-[12.5px] text-ink">Check before done</span>
            <span className="block text-[11.5px] leading-4 text-ink-tertiary">Another AI checks each finished answer against your request before it counts: up to 3 checks and 2 fixes per answer, each a full turn.</span>
          </span>
          <Switch label="Check before done" checked={checkDone} onChange={setCheckDone} />
        </label>
        </Shared>

        <Shared locked={locked}>
        <div>
          <span className="mb-1 flex items-baseline justify-between">
            <span className="text-[12.5px] text-ink">Commands</span>
            <span className="text-[11px] text-ink-tertiary">Type /name in its chat; {"{input}"} is what follows</span>
          </span>
          <div className="space-y-2">
            {commands.map((c, i) => (
              <div key={i} className="space-y-1.5 rounded-[10px] bg-white/[0.03] p-2 ring-1 ring-white/[0.06]">
                <div className="flex gap-1.5">
                  <input value={c.name} onChange={(e) => setCommands((l) => l.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} placeholder="/name" aria-label="Command name" className={`${input} w-[130px] font-mono`} />
                  <input value={c.description ?? ""} onChange={(e) => setCommands((l) => l.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} placeholder="What it does, in one line" aria-label="Command description" className={input} />
                  <button type="button" aria-label="Remove command" onClick={() => setCommands((l) => l.filter((_, j) => j !== i))} className="h-9 rounded-[9px] px-2.5 text-[12px] text-ink-tertiary hover:text-danger">
                    Remove
                  </button>
                </div>
                <textarea value={c.prompt} onChange={(e) => setCommands((l) => l.map((x, j) => (j === i ? { ...x, prompt: e.target.value } : x)))} rows={2} placeholder="What the agent should do. Use {input} for the text typed after the command." aria-label="Command prompt" className={`${input} h-auto py-2`} />
              </div>
            ))}
            <button type="button" onClick={() => setCommands((l) => [...l, { name: "", prompt: "" }])} className="text-[12px] text-ink-secondary hover:text-ink">
              + Add a command
            </button>
          </div>
        </div>
        </Shared>

        <div>
          <span className="mb-1 block text-[12.5px] text-ink">Memory</span>
          {existing ? (
            <>
              <MemorySection bot={existing} enabled={memoryOn} upkeep={upkeep} onEnabled={setMemoryOn} onUpkeep={setUpkeep} />
              <span className="mb-1 mt-3 block text-[12.5px] text-ink">What it learned</span>
              <LearnedSection bot={existing} enabled={learnOn && memoryOn} onEnabled={setLearnOn} locked={locked} onCommand={(c) => !locked && setCommands((l) => [...l, c])} />
            </>
          ) : (
            <label className="flex items-center justify-between gap-3 rounded-[12px] bg-white/[0.03] p-3 text-[12.5px] text-ink ring-1 ring-white/[0.06]">
              Keep notes between conversations
              <Switch label="Memory" checked={memoryOn} onChange={setMemoryOn} />
            </label>
          )}
        </div>

        <div>
          <span className="mb-1 block text-[12.5px] text-ink">Voice</span>
          <AgentVoice voice={voice} speakReplies={speakReplies} onVoice={setVoice} onSpeak={setSpeakReplies} />
        </div>

        {existing && (
          <div>
            <span className="mb-1 block text-[12.5px] text-ink">Bot API</span>
            <AgentApiKey bot={existing} />
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Monthly budget" hint="Warns at 80%, stops at 100%">
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] text-ink-tertiary">$</span>
              <input value={budget} onChange={(e) => setBudget(e.target.value.replace(/[^\d.]/g, ""))} placeholder="No cap" inputMode="decimal" className={input} />
            </div>
          </Field>
          <div>
            <span className="mb-1 flex items-baseline justify-between gap-3">
              <span className="text-[12.5px] text-ink">Paused</span>
              <span className="text-[11px] text-ink-tertiary">Starts nothing new until resumed</span>
            </span>
            <div className="flex h-9 items-center">
              <Switch label="Paused" checked={paused} onChange={setPaused} />
            </div>
          </div>
        </div>

        {existing && (
          <div>
            <span className="mb-1 block text-[12.5px] text-ink">History</span>
            <ProfileHistory bot={existing} />
          </div>
        )}

          </>
        ) : (
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className="flex w-full items-center justify-between rounded-[12px] bg-white/[0.03] px-3.5 py-3 text-left ring-1 ring-white/[0.06] transition hover:bg-white/[0.05]"
          >
            <span>
              <span className="block text-[12.5px] text-ink">More settings</span>
              <span className="block text-[11.5px] text-ink-tertiary">Skills, tools, memory, voice, budget and more. The defaults work well.</span>
            </span>
            <ChevronDown size={15} className="text-ink-tertiary" />
          </button>
        )}

        {/* a paused agent stays obvious, even with More settings closed */}
        {!showMore && existing?.paused && (
          <label className="flex items-center justify-between gap-3 rounded-[12px] bg-[#f5a524]/10 p-3 ring-1 ring-[#f5a524]/30">
            <span>
              <span className="block text-[12.5px] text-ink">Paused</span>
              <span className="block text-[11.5px] text-ink-tertiary">{paused ? "It starts nothing new until resumed. Turn this off, then Save." : "Will resume when you Save."}</span>
            </span>
            <Switch label="Paused" checked={paused} onChange={setPaused} />
          </label>
        )}

        {existing && <CrewShareRow bot={existing} />}

        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-4">
            {existing && !existing.chief && (
              <button type="button" onClick={() => { setChief(existing.id); toast(`${existing.name} is now Chief of Staff`); }} className="flex items-center gap-1.5 text-[12px] text-ink-tertiary hover:text-ink">
                <Crown size={13} /> Make Chief of Staff
              </button>
            )}
            {existing && (
              <button type="button" title="Saved changes go with it; unsaved ones don't" onClick={() => openSheet("share", { botId: existing.id })} className="flex items-center gap-1.5 text-[12px] text-ink-tertiary hover:text-ink">
                <Share2 size={13} /> Share agent
              </button>
            )}
            {existing && (
              <button type="button" title="Saved changes go with it; unsaved ones don't" onClick={() => void exportAgentToFolder(existing.id)} className="flex items-center gap-1.5 text-[12px] text-ink-tertiary hover:text-ink">
                <FolderOutput size={13} /> Export
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={closeSheet} className="h-9 rounded-[9px] px-4 text-[13px] text-ink-secondary hover:bg-white/[0.06] hover:text-ink">Cancel</button>
            <button type="button" disabled={!ready} onClick={save} className="h-9 rounded-[9px] bg-accent px-4 text-[13px] font-medium text-accent-ink transition hover:brightness-110 disabled:bg-white/[0.07] disabled:text-ink-tertiary">
              {existing ? "Save" : "Create agent"}
            </button>
          </div>
        </div>
      </div>
    </Sheet>
  );
}

/** A group of a crew agent's shared fields: read-only (dimmed) while the crew's rules don't let this person change them. */
function Shared({ locked, className = "", children }: { locked: boolean; className?: string; children: React.ReactNode }) {
  return (
    <fieldset disabled={locked} aria-describedby={locked ? "crew-lock-note" : undefined} className={`m-0 min-w-0 border-0 p-0 ${locked ? "opacity-60" : ""} ${className}`}>
      {children}
    </fieldset>
  );
}

const input = "h-9 w-full rounded-[9px] bg-field px-3 text-[13px] text-ink outline-none ring-1 ring-white/[0.07] transition placeholder:text-ink-tertiary focus:ring-white/20";

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 flex items-baseline justify-between gap-3">
        <span className="text-[12.5px] text-ink">{label}</span>
        {(error || hint) && <span className={`text-[11px] ${error ? "text-[#ff8a83]" : "text-ink-tertiary"}`}>{error ?? hint}</span>}
      </span>
      {children}
    </label>
  );
}
