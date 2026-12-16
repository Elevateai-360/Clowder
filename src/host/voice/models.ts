/** Parakeet speech model: pinned download with checksums, progress and cancel. No Electron imports. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

export interface ModelFile {
  name: string;
  url: string;
  size: number;
  sha256: string;
}

const BASE =
  "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/84b478d541cdbf0c296a7ab5f1e20a6f8f998114/";

export const PARAKEET_FILES: ModelFile[] = [
  { name: "encoder.int8.onnx", size: 652282309, sha256: "92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b" },
  { name: "decoder.int8.onnx", size: 7257753, sha256: "4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41" },
  { name: "joiner.int8.onnx", size: 1739080, sha256: "77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428" },
  { name: "tokens.txt", size: 9384, sha256: "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d" },
].map((f) => ({ ...f, url: BASE + f.name }));

export const PARAKEET_BYTES = PARAKEET_FILES.reduce((n, f) => n + f.size, 0);

const VERIFIED = ".verified";

export function parakeetDir(userData: string): string {
  return path.join(userData, "voice-models", "parakeet-tdt-0.6b-v2-int8");
}

function sizeOf(p: string): number {
  try {
    return fs.statSync(p).size;
  } catch {
    return -1;
  }
}

/** Every file present at its expected size and the `.verified` marker exists. */
export function modelsReady(dir: string, files: ModelFile[] = PARAKEET_FILES): boolean {
  if (!fs.existsSync(path.join(dir, VERIFIED))) return false;
  return files.every((f) => sizeOf(path.join(dir, f.name)) === f.size);
}

async function hashFile(p: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of fs.createReadStream(p)) h.update(chunk as Buffer);
  return h.digest("hex");
}

function abortError(): Error {
  const e = new Error("The download was cancelled.");
  e.name = "AbortError";
  return e;
}

function closeStream(ws: fs.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    if (ws.closed) return resolve();
    ws.once("close", () => resolve());
    ws.destroy();
  });
}

/** Resolve on drain; reject if the stream errors or closes first (disk full, I/O error). */
function drained(ws: fs.WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    const off = () => {
      ws.off("drain", onDrain);
      ws.off("error", onError);
      ws.off("close", onClose);
    };
    const onDrain = () => (off(), resolve());
    const onError = (e: Error) => (off(), reject(e));
    const onClose = () => (off(), reject(new Error("The model file couldn't be written.")));
    ws.on("drain", onDrain);
    ws.on("error", onError);
    ws.on("close", onClose);
  });
}

/** Download one file to `<name>.part`, hashing as bytes arrive; rename on match. */
async function fetchOne(
  dir: string,
  f: ModelFile,
  signal: AbortSignal,
  onBytes: (n: number) => void,
): Promise<void> {
  const final = path.join(dir, f.name);
  const part = final + ".part";
  const res = await fetch(f.url, { signal });
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Couldn't download ${f.name} (HTTP ${res.status}). Try again.`);
  }

  const hash = createHash("sha256");
  const ws = fs.createWriteStream(part);
  let failure: unknown;
  let wsError: unknown;
  ws.on("error", (e) => (wsError = e));
  try {
    const src = Readable.fromWeb(res.body as never);
    for await (const chunk of src) {
      if (signal.aborted) throw abortError();
      if (wsError) throw wsError;
      const buf = chunk as Buffer;
      hash.update(buf);
      if (!ws.write(buf)) await drained(ws);
      if (wsError) throw wsError;
      onBytes(buf.length);
    }
    if (signal.aborted) throw abortError();
    await new Promise<void>((resolve, reject) => {
      if (wsError) return reject(wsError);
      ws.once("error", reject);
      ws.end(() => resolve());
    });
  } catch (e) {
    failure = signal.aborted ? abortError() : e;
  }
  await closeStream(ws);

  if (!failure && hash.digest("hex") !== f.sha256) {
    failure = new Error(`The download of ${f.name} didn't match. Try again.`);
  }
  if (failure) {
    fs.rmSync(part, { force: true, recursive: true });
    throw failure;
  }
  try {
    fs.renameSync(part, final);
  } catch (e) {
    fs.rmSync(part, { force: true, recursive: true });
    throw e;
  }
}

export async function downloadModels(
  dir: string,
  files: ModelFile[],
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<void> {
  if (modelsReady(dir, files)) {
    onProgress(1);
    return;
  }
  fs.mkdirSync(dir, { recursive: true });
  // Never leave a marker from an earlier set while files are being replaced.
  fs.rmSync(path.join(dir, VERIFIED), { force: true });

  const total = files.reduce((n, f) => n + f.size, 0) || 1;
  let done = 0;
  let last = -1;
  const report = () => {
    const v = Math.min(1, done / total);
    if (v !== last) {
      last = v;
      onProgress(v);
    }
  };

  for (const f of files) {
    if (signal.aborted) throw abortError();
    const final = path.join(dir, f.name);
    // Keep a file already on disk only if it still hashes right.
    if (sizeOf(final) === f.size && (await hashFile(final)) === f.sha256) {
      done += f.size;
      report();
      continue;
    }
    fs.rmSync(final, { force: true });
    const before = done;
    try {
      await fetchOne(dir, f, signal, (n) => {
        done += n;
        report();
      });
    } catch (e) {
      done = before;
      throw e;
    }
    done = before + f.size;
    report();
  }
  fs.writeFileSync(path.join(dir, VERIFIED), new Date().toISOString());
  onProgress(1);
}
