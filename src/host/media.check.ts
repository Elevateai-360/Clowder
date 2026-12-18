// Run: npx esbuild src/host/media.check.ts --bundle --platform=node --external:electron --outfile=node_modules/.cache/media.cjs && node node_modules/.cache/media.cjs
// 18 Dec: asked to pause a video, the agent pressed K, said "Paused", and the video played on.
import assert from "node:assert/strict";
import { mediaList, mediaResult, pickMedia, type Media } from "./media";

const yt: Media = { app: "Brave", title: "He Knew EVERYTHING", artist: "Some Channel", status: "Playing" };
const song: Media = { app: "Spotify.exe", title: "Blue", artist: "Band", status: "Playing" };
const old: Media = { app: "Chrome", title: "Old talk", artist: "", status: "Paused" };

// pause: the one that plays, not one that is paused already
assert.deepEqual(pickMedia([old, yt], "pause"), yt);
assert.deepEqual(pickMedia([old], "play"), old);
// two play: ask which, do nothing
assert.throws(() => pickMedia([yt, song], "pause"), /More than one.*He Knew EVERYTHING.*Blue.*Nothing was changed/s);
assert.deepEqual(pickMedia([yt, song], "pause", "spotify"), song);
assert.deepEqual(pickMedia([yt, song], "pause", "he knew everything"), yt);
assert.deepEqual(pickMedia([yt, song], "pause", "Band"), song);
// a name that fits nothing: never the wrong one
assert.throws(() => pickMedia([song, old], "pause", "lecture"), /Nothing.*"lecture".*Blue/s);
// nothing to do
assert.throws(() => pickMedia([], "pause"), /Nothing.*playing/);
assert.throws(() => pickMedia([old], "pause"), /already paused/i);
assert.throws(() => pickMedia([yt], "play"), /already playing/i);

// what is said afterwards is what Windows says, not what was asked for
assert.match(mediaResult(yt, "pause", "Paused"), /^Paused "He Knew EVERYTHING"/);
assert.match(mediaResult(yt, "pause", "Playing"), /did NOT pause.*still playing/i);
assert.match(mediaResult(old, "play", "Playing"), /^Playing "Old talk"/);
assert.match(mediaResult(yt, "pause", ""), /can't tell/i);
assert.match(mediaList([yt, old]), /Playing: "He Knew EVERYTHING" by Some Channel \(Brave\)\n- Paused: "Old talk" \(Chrome\)/);
assert.match(mediaList([]), /Nothing/);
console.log("media ok");
