// Records the lines in voice-tune-lines.json for scripts/voice-tune.mjs. Nothing leaves this PC.
// Run from Windows Terminal: npx electron scripts/voice-record.cjs
// Another set of lines in its own folder: npx electron scripts/voice-record.cjs --set apps
//   (reads voice-tune-lines-apps.json, saves to clowder-voice-tuning\apps)
const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const base = path.join(process.env.LOCALAPPDATA || os.homedir(), "clowder-voice-tuning");
let dir = base;
let lines = [];

/** 16 kHz mono 16-bit WAV. */
function wav(samples) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((x, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), 44 + i * 2));
  return b;
}

app.setPath("userData", path.join(os.tmpdir(), "clowder-voice-record")); // not Clowder's own data
app.whenReady().then(async () => {
  const { insideGitRepo, recordingSet } = await import("./voice-tune.mjs");
  try {
    const set = recordingSet(process.argv, base, __dirname);
    dir = set.dir;
    lines = JSON.parse(fs.readFileSync(set.linesFile, "utf8"));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return app.exit(1);
  }
  if (insideGitRepo(path.dirname(dir))) {
    console.error(`${dir} is inside a git repository. Recordings must stay outside it.`);
    return app.exit(1);
  }
  fs.mkdirSync(dir, { recursive: true });
  ipcMain.handle("start", () => ({ lines, dir, saved: fs.readdirSync(dir).filter((f) => /^\d\d\.wav$/.test(f)).map((f) => f.slice(0, 2)) }));
  ipcMain.handle("save", (_e, name, samples) => {
    if (!/^\d\d$/.test(name)) throw new Error("bad name");
    fs.writeFileSync(path.join(dir, `${name}.wav`), wav(samples));
  });
  // our own local page only, so it may use Node directly
  const win = new BrowserWindow({ width: 720, height: 440, webPreferences: { nodeIntegration: true, contextIsolation: false } });
  win.removeMenu();
  await win.loadFile(path.join(__dirname, "voice-record.html"));
  console.log(`Recordings folder: ${dir}`);
});
app.on("window-all-closed", () => app.quit());
