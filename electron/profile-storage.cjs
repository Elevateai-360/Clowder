const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

/** Prove the profile supports the same atomic write used for chats before opening a session. */
function assertProfileWritable(directory, io = fs) {
  const root = path.resolve(directory);
  const name = `.clowder-save-check-${randomUUID()}`;
  const temporary = path.join(root, name + ".tmp");
  const committed = path.join(root, name + ".json");
  try {
    io.mkdirSync(root, { recursive: true });
    io.writeFileSync(temporary, "{}", { encoding: "utf8", mode: 0o600, flag: "wx" });
    io.renameSync(temporary, committed);
    const state = path.join(root, "state.json");
    if (io.existsSync(state)) io.accessSync(state, fs.constants.R_OK | fs.constants.W_OK);
  } catch (cause) {
    const error = new Error(
      `Clowder cannot save chats to its data folder:\n${root}\n\n` +
      `Windows or the filesystem blocked saving (${cause.code || "write failed"}). ` +
      "Open the installed Clowder app from your shortcut. A development runtime in a restricted folder may not be allowed to save here.\n\n" +
      "Your existing chats have not been changed.",
      { cause },
    );
    error.code = cause.code;
    throw error;
  } finally {
    // Only remove the uniquely named canaries this check owns, never user files.
    for (const file of [temporary, committed]) {
      if (path.dirname(file) !== root) continue;
      try { io.unlinkSync(file); } catch { /* absent, or a read-only profile */ }
    }
  }
}

module.exports = { assertProfileWritable };
