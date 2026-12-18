/**
 * Real engines for the "Hey Chief" pipeline, built on sherpa-onnx-node:
 * a keyword spotter, Silero VAD, Parakeet speech-to-text and the CAM++ voice check.
 * Every call that returns audio passes `false` for the external-buffer flag
 * (Electron's memory cage rejects external buffers).
 */
import fs from "node:fs";
import path from "node:path";
import { hotwordString } from "./hotwords";
import { AudioHistory } from "./padding";
import { SAMPLE_RATE, VAD_SILENCE_MS, type Engines, type Speaker, type Spotter, type Transcriber, type Vad } from "./pipeline";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const sherpa = require("sherpa-onnx-node");

export interface EngineDirs {
  /** build/voice-models (dev) or resources/voice-models (packaged). */
  bundled: string;
  /** Folder with the Parakeet encoder/decoder/joiner .int8.onnx and tokens.txt. */
  parakeet: string;
}

const KEYWORDS = ["▁HE Y ▁CHI E F :1.0 #0.25 @HEY_CHIEF", "▁HE Y ▁C HE F :1.0 #0.25 @HEY_CHIEF"];
/**
 * The spotter works in fixed time slices, and misses the phrase when it falls badly across them. So the same
 * audio goes through four streams, each starting 80 ms later. On 20 real recordings at 8 timings each, one
 * stream caught 69% and four caught 93% (2026-12-17); a lower threshold barely helped.
 */
const SPOTTER_OFFSETS = [0, 1280, 2560, 3840];
const VAD_WINDOW = 512;
const MIN_TRANSCRIBE_SAMPLES = SAMPLE_RATE / 10; // under 100 ms is never speech

export function makeSpotter(bundled: string, scratch: string): Spotter {
  const kws = path.join(bundled, "kws");
  const keywordsFile = path.join(scratch, "keywords.txt");
  fs.mkdirSync(scratch, { recursive: true });
  fs.writeFileSync(keywordsFile, KEYWORDS.join("\n") + "\n");
  const spotter = new sherpa.KeywordSpotter({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: path.join(kws, "encoder.int8.onnx"),
        decoder: path.join(kws, "decoder.int8.onnx"),
        joiner: path.join(kws, "joiner.int8.onnx"),
      },
      tokens: path.join(kws, "tokens.txt"),
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    },
    maxActivePaths: 16,
    keywordsScore: 1.0,
    keywordsThreshold: 0.25,
    keywordsFile,
  });
  const open = () =>
    SPOTTER_OFFSETS.map((offset) => {
      const stream = spotter.createStream();
      if (offset) stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: new Float32Array(offset) });
      return stream;
    });
  let streams = open();
  return {
    accept(frame) {
      let hit = false;
      for (const stream of streams) {
        stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: frame });
        while (!hit && spotter.isReady(stream)) {
          spotter.decode(stream);
          hit = !!spotter.getResult(stream).keyword;
        }
        if (hit) break;
      }
      // all of them start again, or the others would report the same "Hey Chief" a moment later
      if (hit) streams = open();
      return hit;
    },
    reset() {
      streams = open();
    },
  };
}

function makeVad(bundled: string): Vad {
  const config = {
    sileroVad: {
      model: path.join(bundled, "silero_vad.onnx"),
      threshold: 0.5, // the library default, chosen deliberately
      minSilenceDuration: VAD_SILENCE_MS / 1000,
      minSpeechDuration: 0.25,
      maxSpeechDuration: 12,
      windowSize: VAD_WINDOW,
    },
    sampleRate: SAMPLE_RATE,
    numThreads: 1,
    provider: "cpu",
    debug: 0,
  };
  const vad = new sherpa.Vad(config, 30);
  let pending = new Float32Array(0);
  // what the VAD has been fed, by the same sample index as its segments' start
  // a whole piece (up to maxSpeechDuration 12 s), the 600 ms silence after it and both margins
  const history = new AudioHistory(SAMPLE_RATE * 14);
  return {
    accept(frame) {
      const joined = new Float32Array(pending.length + frame.length);
      joined.set(pending);
      joined.set(frame, pending.length);
      let at = 0;
      for (; at + VAD_WINDOW <= joined.length; at += VAD_WINDOW) {
        vad.acceptWaveform(joined.subarray(at, at + VAD_WINDOW));
      }
      history.push(joined.subarray(0, at));
      pending = joined.slice(at);
      const out: Float32Array[] = [];
      while (!vad.isEmpty()) {
        const seg = vad.front(false);
        out.push(history.padded(Number(seg.start), seg.samples.length));
        vad.pop();
      }
      return out;
    },
    speaking: () => vad.isDetected(),
    reset() {
      pending = new Float32Array(0);
      history.reset();
      vad.clear();
      vad.reset();
    },
  };
}

function makeTranscriber(dir: string): Transcriber {
  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: path.join(dir, "encoder.int8.onnx"),
        decoder: path.join(dir, "decoder.int8.onnx"),
        joiner: path.join(dir, "joiner.int8.onnx"),
      },
      tokens: path.join(dir, "tokens.txt"),
      numThreads: 4,
      provider: "cpu",
      modelType: "nemo_transducer",
      debug: 0,
    },
    // beam search, so the word list can lean towards names; light weight (heavier made it invent words)
    decodingMethod: "modified_beam_search",
    maxActivePaths: 4,
    hotwordsScore: 1.0,
  });
  const vocab = new Set(
    fs.readFileSync(path.join(dir, "tokens.txt"), "utf8").split(/\r?\n/).map((l) => l.split(" ")[0]!).filter(Boolean),
  );
  let hotwords = "";
  return {
    setHotwords(phrases) {
      hotwords = hotwordString(phrases, vocab);
    },
    transcribe(audio) {
      if (audio.length < MIN_TRANSCRIBE_SAMPLES) return "";
      const stream = hotwords ? recognizer.createStream(hotwords) : recognizer.createStream();
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: audio });
      recognizer.decode(stream);
      return String(recognizer.getResult(stream).text ?? "").trim();
    },
  };
}

/** Voice fingerprints from the bundled CAM++ model (`<bundled>/speaker/campplus.onnx`), L2-normalised. */
export function makeSpeaker(bundled: string): Speaker {
  const extractor = new sherpa.SpeakerEmbeddingExtractor({
    model: path.join(bundled, "speaker", "campplus.onnx"),
    numThreads: 1,
    provider: "cpu",
    debug: 0,
  });
  return {
    embed(audio) {
      const stream = extractor.createStream();
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: audio });
      stream.inputFinished();
      const v = Float32Array.from(extractor.compute(stream, false) as Float32Array);
      let n = 0;
      for (const x of v) n += x * x;
      n = Math.sqrt(n);
      if (n > 0) for (let i = 0; i < v.length; i++) v[i] = v[i]! / n;
      return v;
    },
  };
}

/** `scratch` is a writable folder for the generated keywords.txt. */
export function createEngines(dirs: EngineDirs, scratch: string): Engines {
  return {
    spotter: makeSpotter(dirs.bundled, scratch),
    vad: makeVad(dirs.bundled),
    transcriber: makeTranscriber(dirs.parakeet),
    speaker: makeSpeaker(dirs.bundled),
  };
}
