/** Bundle (platform=node, format=cjs) and run. Where Clowder looks for the Mac helper. */
import assert from "node:assert/strict";
import path from "node:path";
import { PassThrough } from "node:stream";
import { logHelperStderr, MAC_HELPER_MISSING, MAC_NEEDS_INPUT_MONITORING, macHelperPath } from "./macHelper";

const packaged = macHelperPath({ packaged: true, resourcesPath: "/Applications/Clowder.app/Contents/Resources", appRoot: "/ignored" });
assert.equal(packaged, path.join("/Applications/Clowder.app/Contents/Resources", "bin", "clowder-computer"));

const dev = macHelperPath({ packaged: false, resourcesPath: "/ignored", appRoot: "/Users/me/tombot" });
assert.equal(dev, path.join("/Users/me/tombot", "native", "mac-computer", ".build", "release", "clowder-computer"));

assert.equal(MAC_HELPER_MISSING, "The Mac helper isn't built. Run npm run mac-helper, then restart Clowder.");
assert.equal(MAC_NEEDS_INPUT_MONITORING, false);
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
