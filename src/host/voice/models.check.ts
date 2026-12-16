/** Run: esbuild this file to a temp .cjs (bundle, platform=node), then node it. Not part of the app bundle. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { PARAKEET_BYTES, PARAKEET_FILES, downloadModels, modelsReady, parakeetDir, type ModelFile } from "./models";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const bodies: Record<string, Buffer> = {
  "a.bin": Buffer.alloc(300_000, 1),
  "b.bin": Buffer.alloc(120_000, 2),
  "c.txt": Buffer.from("tokens here"),
};
let hits = 0;
let mode: "good" | "wrong" | "drop" | "slow" = "good";

const server = http.createServer((req, res) => {
  hits++;
  const name = (req.url ?? "").slice(1);
  const body = bodies[name];
  if (!body) {
    res.statusCode = 404;
    return res.end();
  }
  if (mode === "wrong" && name === "b.bin") {
    const bad = Buffer.from(body);
    bad[0] = 99;
    res.setHeader("content-length", bad.length);
    return res.end(bad);
  }
  if (mode === "drop" && name === "b.bin") {
    res.setHeader("content-length", body.length);
    res.write(body.subarray(0, 1000));
    setTimeout(() => res.destroy(), 20);
    return;
  }
  if (mode === "slow") {
    res.setHeader("content-length", body.length);
    res.write(body.subarray(0, 1000));
    const t = setInterval(() => res.write(Buffer.alloc(100)), 20);
    res.on("close", () => clearInterval(t));
    return;
  }
  res.setHeader("content-length", body.length);
  res.end(body);
});

function filesFor(port: number): ModelFile[] {
  return Object.entries(bodies).map(([name, b]) => ({
    name,
    url: `http://127.0.0.1:${port}/${name}`,
    size: b.length,
    sha256: sha(b),
  }));
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "models-check-"));
const noop = () => {};

async function main() {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const files = filesFor(port);
  const ac = () => new AbortController().signal;

  // constants
  assert.equal(PARAKEET_BYTES, 661288526);
  assert.equal(PARAKEET_FILES.reduce((n, f) => n + f.size, 0), PARAKEET_BYTES);
  assert.ok(parakeetDir("/u").replace(/\\/g, "/").endsWith("/u/voice-models/parakeet-tdt-0.6b-v2-int8"));

  // good
  {
    const dir = path.join(tmp(), "m");
    const seen: number[] = [];
    assert.equal(modelsReady(dir, files), false);
    await downloadModels(dir, files, (f) => seen.push(f), ac());
    assert.equal(modelsReady(dir, files), true);
    assert.ok(seen.length > 0);
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1]);
    assert.equal(seen[seen.length - 1], 1);
    // already verified: no new requests
    const before = hits;
    await downloadModels(dir, files, noop, ac());
    assert.equal(hits, before);
    // truncated file -> not ready
    fs.truncateSync(path.join(dir, "a.bin"), 10);
    assert.equal(modelsReady(dir, files), false);
  }

  // wrong checksum
  {
    mode = "wrong";
    const dir = path.join(tmp(), "m");
    await assert.rejects(downloadModels(dir, files, noop, ac()), /didn't match/);
    assert.equal(fs.existsSync(path.join(dir, "b.bin")), false);
    assert.equal(fs.existsSync(path.join(dir, "b.bin.part")), false);
    assert.equal(modelsReady(dir, files), false);
  }

  // dropped connection, then retry
  {
    mode = "drop";
    const dir = path.join(tmp(), "m");
    await assert.rejects(downloadModels(dir, files, noop, ac()));
    assert.equal(fs.existsSync(path.join(dir, "b.bin.part")), false);
    mode = "good";
    await downloadModels(dir, files, noop, ac());
    assert.equal(modelsReady(dir, files), true);
  }

  // abort mid-download
  {
    mode = "slow";
    const dir = path.join(tmp(), "m");
    const c = new AbortController();
    const p = downloadModels(dir, files, noop, c.signal);
    setTimeout(() => c.abort(), 150);
    await assert.rejects(p, (e: Error) => e.name === "AbortError");
    const leftovers = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith(".part")) : [];
    assert.deepEqual(leftovers, []);
    assert.equal(modelsReady(dir, files), false);
  }

  // a failed re-download clears a stale .verified
  {
    mode = "good";
    const dir = path.join(tmp(), "m");
    await downloadModels(dir, files, noop, ac());
    fs.rmSync(path.join(dir, "b.bin"));
    mode = "wrong";
    await downloadModels(dir, files, noop, ac()).catch(() => {});
    assert.equal(fs.existsSync(path.join(dir, ".verified")), false);
  }

  // write error (a directory sits where the .part file goes) rejects instead of hanging
  {
    mode = "good";
    const dir = path.join(tmp(), "m");
    fs.mkdirSync(path.join(dir, "a.bin.part"), { recursive: true });
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("hung")), 5000).unref());
    await assert.rejects(Promise.race([downloadModels(dir, files, noop, ac()), timeout]), (e: Error) => e.message !== "hung");
    assert.equal(fs.existsSync(path.join(dir, "a.bin.part")), false);
    assert.equal(modelsReady(dir, files), false);
    assert.equal(fs.existsSync(path.join(dir, "a.bin")), false);
  }

  console.log("models.check: ok");
}

main()
  .then(() => {
    server.closeAllConnections();
    server.close();
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
