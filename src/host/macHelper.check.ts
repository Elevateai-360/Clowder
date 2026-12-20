/** Bundle (platform=node, format=cjs) and run. Where Clowder looks for the Mac helper. */
import assert from "node:assert/strict";
import path from "node:path";
import { PassThrough } from "node:stream";
import fs from "node:fs";
import { logHelperStderr, MAC_HELPER_MISSING, MAC_NEEDS_INPUT_MONITORING, MAC_NO_SCREEN_RECORDING, macHelperPath } from "./macHelper";

const packaged = macHelperPath({ packaged: true, resourcesPath: "/Applications/Clowder.app/Contents/Resources", appRoot: "/ignored" });
assert.equal(packaged, path.join("/Applications/Clowder.app/Contents/Resources", "bin", "clowder-computer"));

const dev = macHelperPath({ packaged: false, resourcesPath: "/ignored", appRoot: "/Users/me/tombot" });
assert.equal(dev, path.join("/Users/me/tombot", "native", "mac-computer", ".build", "release", "clowder-computer"));

assert.equal(MAC_HELPER_MISSING, "The Mac helper isn't built. Run npm run mac-helper, then restart Clowder.");
assert.equal(MAC_NEEDS_INPUT_MONITORING, false);
assert.equal(MAC_NO_SCREEN_RECORDING, "Clowder needs Screen Recording permission to see this window.");
// the Swift helper answers a capture without Screen Recording with the same text
const capture = fs.readFileSync(path.join("native", "mac-computer", "Sources", "clowder-computer", "Capture.swift"), "utf8");
assert.ok(capture.includes(`let noScreenRecordingText = ${JSON.stringify(MAC_NO_SCREEN_RECORDING)}`), "Capture.swift has the same Screen Recording text");
// review fix: the helper's stderr goes to the log, line by line, tagged
void (async () => {
  const stderr = new PassThrough();
  const got: string[] = [];
  logHelperStderr({ stderr }, "[mac-helper]", (s) => got.push(s));
  stderr.write("first li");
  stderr.write("ne\n\nsecond\r\nlast");
  stderr.end();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(got, ["[mac-helper] first line", "[mac-helper] second", "[mac-helper] last"]);
  console.log("macHelper checks passed");
})();
