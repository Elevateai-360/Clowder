/** Supertonic 3 on sherpa-onnx-node: one OfflineTts, 1 thread, from the downloaded folder. */
import path from "node:path";
import type { MakeSpeech } from "./speechQueue";

export function createSupertonic(dir: string): MakeSpeech {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sherpa = require("sherpa-onnx-node");
  const f = (name: string) => path.join(dir, name);
  const tts = new sherpa.OfflineTts({
    model: {
      supertonic: {
        durationPredictor: f("duration_predictor.int8.onnx"),
        textEncoder: f("text_encoder.int8.onnx"),
        vectorEstimator: f("vector_estimator.int8.onnx"),
        vocoder: f("vocoder.int8.onnx"),
        ttsJson: f("tts.json"),
        unicodeIndexer: f("unicode_indexer.bin"),
        voiceStyle: f("voice.bin"),
      },
    },
    numThreads: 1,
    maxNumSentences: 1,
  });
  return (text, sid) => {
    // Electron refuses external buffers ("External buffers are not allowed"): copy the samples instead
    const a = tts.generate({ text, sid, speed: 1.0, enableExternalBuffer: false });
    return { samples: a.samples as Float32Array, sampleRate: a.sampleRate as number };
  };
}
