// Check the same release assets as the installer without downloading hundreds of MB in CI.
import {
  AUDIO_CPP_CLIP_VOICES,
  AUDIO_CPP_ESPEAK_DATA,
  RUNTIMES,
} from "../packages/audio-cpp/src/runtime.ts";

const files = [
  ...Object.values(RUNTIMES),
  AUDIO_CPP_ESPEAK_DATA,
  ...AUDIO_CPP_CLIP_VOICES.map(({ clip }) => clip.file),
];
await Promise.all(
  files.map(async ({ url, size, filename }) => {
    const response = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(30000) });
    const length = response.headers.get("content-length");
    if (!response.ok || Number(length) !== size) {
      throw new Error(
        `${filename}: HTTP ${response.status}, expected ${size} bytes, got ${length}`,
      );
    }
    console.log(filename, size);
  }),
);
