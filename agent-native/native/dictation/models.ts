import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";

export type VoiceModelArtifact = {
  id: string;
  url: string;
  sha256: string;
  bytes: number;
  license: string;
  noticeUrl: string;
};

export const voiceModelArtifacts: readonly VoiceModelArtifact[] = [
  {
    id: "unified-en",
    url: "https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/resolve/843b1b175ace04f5a89d379c79e2518c0d065b25/parakeet-unified-en-0.6b-Q8_0.gguf",
    sha256: "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795",
    bytes: 731357568,
    license: "NVIDIA Open Model License",
    noticeUrl: "https://huggingface.co/nvidia/parakeet-unified-en-0.6b",
  },
  {
    id: "moonshine-medium",
    url: "https://huggingface.co/handy-computer/moonshine-streaming-medium-gguf/resolve/56302cde2ae162d1357a833d91775bcd06e91e1b/moonshine-streaming-medium-Q8_0.gguf",
    sha256: "f7c9564249b508f6012927ec4f9e536087da53a7047f858ca9975bea5f75299e",
    bytes: 295793568,
    license: "MIT",
    noticeUrl: "https://github.com/moonshine-ai/moonshine/blob/main/LICENSE",
  },
  {
    id: "parakeet-v3",
    url: "https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/d8d8c32cb2017c57e5307767343e97870f8a7f53/parakeet-tdt-0.6b-v3-Q8_0.gguf",
    sha256: "5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7",
    bytes: 739508576,
    license: "CC-BY-4.0",
    noticeUrl: "https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3",
  },
  {
    id: "nemotron-streaming",
    url: "https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf/resolve/53ce288f69326b415aeef030cfcb02a08a8096dd/nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf",
    sha256: "b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c",
    bytes: 751094240,
    license: "OpenMDW-1.1",
    noticeUrl: "https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b",
  },
  {
    id: "granite",
    url: "https://huggingface.co/handy-computer/granite-speech-5.0-470m-turboctc-gguf/resolve/0cf5be9f4bcd479989e6a24d142094d34d552daa/granite-speech-5.0-470m-turboctc-Q8_0.gguf",
    sha256: "0408fe0b33be19af5be423d8ba6b43768608b6f065e1ac97b78c84b55c140738",
    bytes: 505606496,
    license: "Apache-2.0",
    noticeUrl: "https://huggingface.co/ibm-granite/granite-speech-5.0-470m-turboctc",
  },
  {
    id: "whisper-turbo",
    url: "https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf/resolve/18ada752005f5fddef499256f9a458d0b37a203a/whisper-large-v3-turbo-Q8_0.gguf",
    sha256: "257aa7ec9121c22c167d5e2c49e3e76b4ba0e6e27ebc13074eba0a80f8190220",
    bytes: 886381728,
    license: "MIT",
    noticeUrl: "https://huggingface.co/openai/whisper-large-v3-turbo",
  },
  {
    id: "cohere",
    url: "https://huggingface.co/handy-computer/cohere-transcribe-03-2026-gguf/resolve/7353b6040bdc1be9e5a3823d99d5fe12afe88264/cohere-transcribe-03-2026-Q8_0.gguf",
    sha256: "931916663432fd895423a4291a8400221802b288967ca2d435fc5e3141c9e71e",
    bytes: 2410655232,
    license: "Apache-2.0",
    noticeUrl: "https://huggingface.co/CohereLabs/cohere-transcribe-03-2026",
  },
  {
    id: "silero-vad",
    url: "https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/resolve/a9b2d61c20ae4ddf3644edb34969e8185a485448/silero-vad-v6.2-F32.gguf",
    sha256: "0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6",
    bytes: 1241056,
    license: "MIT",
    noticeUrl: "https://github.com/snakers4/silero-vad/blob/master/LICENSE",
  },
];

async function sizeMatches(file: string, artifact: VoiceModelArtifact): Promise<boolean> {
  try {
    return (await NodeFSP.stat(file)).size === artifact.bytes;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
      return false;
    throw error;
  }
}

async function verify(file: string, artifact: VoiceModelArtifact): Promise<boolean> {
  try {
    if ((await NodeFSP.stat(file)).size !== artifact.bytes) return false;
    const hash = NodeCrypto.createHash("sha256");
    for await (const chunk of NodeFS.createReadStream(file)) hash.update(chunk);
    return hash.digest("hex") === artifact.sha256;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
      return false;
    throw error;
  }
}

export function createVoiceModelStore(options: {
  directory: string;
  fetch?: typeof fetch;
  artifacts?: readonly VoiceModelArtifact[];
  onProgress?(
    modelId: string,
    state: "downloading" | "verifying" | "ready",
    progress?: { downloadedBytes: number; totalBytes: number },
  ): void;
}) {
  const active = new Map<
    string,
    { promise: Promise<string>; controller: AbortController; users: number }
  >();
  const prepare = async (modelId: string, signal: AbortSignal): Promise<string> => {
    signal.throwIfAborted();
    const artifact = (options.artifacts ?? voiceModelArtifacts).find((item) => item.id === modelId);
    if (!artifact) throw new Error("This local speech model is not available in this build"); // placeholder-row: UB-desktop-1 owner=t3-integrate eta=11/07 - unbundled model id is a real limit, not a removed feature
    if (
      !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
      !Number.isSafeInteger(artifact.bytes) ||
      artifact.bytes < 1
    )
      throw new Error("Invalid local speech model artifact");
    const file = NodePath.join(options.directory, `${artifact.sha256}.gguf`);
    const download = async (downloadSignal: AbortSignal) => {
      await NodeFSP.mkdir(options.directory, { recursive: true, mode: 0o700 });
      options.onProgress?.(modelId, "verifying");
      if (await verify(file, artifact)) {
        options.onProgress?.(modelId, "ready");
        return file;
      }
      const disk = await NodeFSP.statfs(options.directory);
      const free = disk.bavail * disk.bsize;
      const needed = artifact.bytes + 15 * 1024 ** 3;
      if (free < needed) {
        const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
        throw new Error(
          `Not enough free disk space to download the local speech model: it needs ${gb(needed)} GB free and ${gb(free)} GB is available. Free up space, or choose a smaller model or Cloud in Voice settings.`,
        );
      }
      const temporary = `${file}.${NodeCrypto.randomUUID()}.download`;
      try {
        options.onProgress?.(modelId, "downloading", {
          downloadedBytes: 0,
          totalBytes: artifact.bytes,
        });
        const response = await (options.fetch ?? fetch)(artifact.url, {
          signal: downloadSignal,
          redirect: "follow",
        });
        if (!response.ok || !response.body) throw new Error("Local speech model download failed");
        const header = response.headers.get("content-length");
        if (header && Number(header) !== artifact.bytes)
          throw new Error("Local speech model size mismatch");
        let size = 0;
        let percentage = 0;
        const body = response.body;
        const source = async function* () {
          const reader = body.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) return;
              size += value.length;
              if (size > artifact.bytes) throw new Error("Local speech model size mismatch");
              const nextPercentage = Math.floor((100 * size) / artifact.bytes);
              if (!downloadSignal.aborted && nextPercentage !== percentage) {
                percentage = nextPercentage;
                options.onProgress?.(modelId, "downloading", {
                  downloadedBytes: size,
                  totalBytes: artifact.bytes,
                });
              }
              yield value;
            }
          } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
          }
        };
        const handle = await NodeFSP.open(temporary, "wx", 0o600);
        try {
          await NodeStreamPromises.pipeline(source(), handle.createWriteStream(), {
            signal: downloadSignal,
          });
        } finally {
          await handle.close();
        }
        options.onProgress?.(modelId, "verifying");
        if (!(await verify(temporary, artifact)))
          throw new Error("Local speech model integrity check failed");
        downloadSignal.throwIfAborted();
        await NodeFSP.rename(temporary, file);
        options.onProgress?.(modelId, "ready");
        return file;
      } finally {
        await NodeFSP.rm(temporary, { force: true });
      }
    };
    let shared = active.get(modelId);
    if (!shared) {
      const controller = new AbortController();
      shared = { promise: download(controller.signal), controller, users: 0 };
      active.set(modelId, shared);
      const current = shared;
      const clear = () => {
        if (active.get(modelId) === current) active.delete(modelId);
      };
      void shared.promise.then(clear, clear);
    }
    shared.users++;
    try {
      return await new Promise<string>((resolve, reject) => {
        const abort = () => reject(new Error("Local speech model download cancelled"));
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
        void shared.promise.then(
          (file) => {
            signal.removeEventListener("abort", abort);
            if (!signal.aborted) resolve(file);
          },
          (error) => {
            signal.removeEventListener("abort", abort);
            reject(error);
          },
        );
      });
    } finally {
      shared.users--;
      if (shared.users === 0) {
        shared.controller.abort();
        if (active.get(modelId) === shared) active.delete(modelId);
      }
    }
  };
  return {
    prepare,
    /** Cheap status for the loopback surface: existence + byte length, no full re-hash. */
    async status() {
      const artifacts = options.artifacts ?? voiceModelArtifacts;
      return Promise.all(
        artifacts.map(async (artifact) => {
          const file = NodePath.join(options.directory, `${artifact.sha256}.gguf`);
          const ready = await sizeMatches(file, artifact);
          return {
            id: artifact.id,
            state: (ready ? "ready" : "missing") as "ready" | "missing",
            bytes: artifact.bytes,
            downloadedBytes: ready ? artifact.bytes : 0,
            license: artifact.license,
          };
        }),
      );
    },
  };
}
