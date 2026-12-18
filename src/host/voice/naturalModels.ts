/** Supertonic 3 (int8) speech-making model: pinned files on the public clowder-models release. No Electron imports. */
import path from "node:path";
import type { ModelFile } from "./models";

const BASE = "https://github.com/Barry-Anil/clowder-models/releases/download/supertonic-3-int8/";

export const SUPERTONIC_FILES: ModelFile[] = [
  { name: "duration_predictor.int8.onnx", size: 3700147, sha256: "c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db" },
  { name: "text_encoder.int8.onnx", size: 36416150, sha256: "c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff" },
  { name: "vector_estimator.int8.onnx", size: 78400833, sha256: "20cd86fa5c6effedfda0e7cffe5b0569ca401c440a0c3a1d72bf39286c0db3fd" },
  { name: "vocoder.int8.onnx", size: 25991073, sha256: "e923d60f53f95eb1ce235f1dc33ec56d9c057823c96fa6f8acf98f32b0da6152" },
  { name: "tts.json", size: 8253, sha256: "42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09" },
  { name: "unicode_indexer.bin", size: 262144, sha256: "8402ca48e5189a8950138580b0fff64db6f072f24ac07cd54ba8b2fbb9883b30" },
  { name: "voice.bin", size: 517168, sha256: "67d5209b0ee8ce6c74105ffbe12fe6a7628aea3b4ba2fcb308a4a67938a93ce8" },
  // Supertone's MIT licence for the code, and the model's Open RAIL-M licence (its use restrictions travel with it).
  { name: "LICENSE", size: 1070, sha256: "0dfe0d0ba84416fe3879d9a34f4909d8d0137c78d1e95834177b0414ac096fa2" },
  { name: "MODEL_LICENSE", size: 15007, sha256: "0d944a9110fed9a9602d60e0423a272903e7bd21ab060490774efc77c2275e9f" },
  { name: "README.md", size: 19518, sha256: "a96c347945f7c8bc1673bea3525b1ac8d36fdde556e1e0a6a186052429caf863" },
].map((f) => ({ ...f, url: BASE + f.name }));

export const SUPERTONIC_BYTES = SUPERTONIC_FILES.reduce((n, f) => n + f.size, 0);

export function supertonicDir(userData: string): string {
  return path.join(userData, "voice-models", "supertonic-3-int8");
}
