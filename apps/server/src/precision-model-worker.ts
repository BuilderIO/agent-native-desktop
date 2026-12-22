/**
 * Child process that runs the bundled follow-up classifier. A process, not a thread, so
 * unloading returns all of its memory and a runtime crash cannot reach the server.
 */
// oxlint-disable effecttsgo/node-builtin-import, t3code/no-global-process-runtime -- A standalone process with no Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type * as OnnxRuntime from "onnxruntime-node";

import { makeBertTokenizer, type BertTokenizerFile } from "./telemetry/BertTokenizer.ts";
import {
  formatPrecisionModelInput,
  type PrecisionModelTextLimits,
} from "./telemetry/PrecisionModelInput.ts";
import type {
  PrecisionModelReply,
  PrecisionModelRequest,
} from "./telemetry/PrecisionModelRunner.ts";

interface Manifest extends PrecisionModelTextLimits {
  readonly version: string;
  readonly cutoff: number;
  readonly maxTokens: number;
  readonly model: { readonly file: string; readonly sha256: string };
  readonly tokenizer: { readonly file: string; readonly sha256: string };
}

function readPinned(directory: string, pinned: Manifest["model"]): Buffer {
  const bytes = NodeFS.readFileSync(NodePath.join(directory, pinned.file));
  if (NodeCrypto.createHash("sha256").update(bytes).digest("hex") !== pinned.sha256) {
    throw new Error("Model file does not match its manifest.");
  }
  return bytes;
}

async function load(directory: string) {
  const manifest = JSON.parse(
    NodeFS.readFileSync(NodePath.join(directory, "manifest.json"), "utf8"),
  ) as Manifest;
  if (
    typeof manifest.version !== "string" ||
    !Number.isFinite(manifest.cutoff) ||
    !Number.isInteger(manifest.maxTokens)
  ) {
    throw new Error("Invalid model manifest.");
  }
  const encode = makeBertTokenizer(
    JSON.parse(readPinned(directory, manifest.tokenizer).toString("utf8")) as BertTokenizerFile,
  );
  // Required here so a missing or blocked native library is just another failed load.
  const ort = NodeModule.createRequire(import.meta.url)("onnxruntime-node") as typeof OnnxRuntime;
  // Two threads keep Intel Macs inside the time budget; one is enough elsewhere.
  const session = await ort.InferenceSession.create(readPinned(directory, manifest.model), {
    executionProviders: ["cpu"],
    intraOpNumThreads: process.platform === "darwin" && process.arch === "x64" ? 2 : 1,
    interOpNumThreads: 1,
    graphOptimizationLevel: "all",
    enableCpuMemArena: false,
    enableMemPattern: false,
    logSeverityLevel: 3,
  });
  return { manifest, encode, session, Tensor: ort.Tensor };
}

let loaded: ReturnType<typeof load> | undefined;

async function answer(request: PrecisionModelRequest): Promise<PrecisionModelReply> {
  let model: Awaited<ReturnType<typeof load>>;
  try {
    loaded ??= load(request.directory);
    model = await loaded;
  } catch {
    return { id: request.id, failed: "load" };
  }
  try {
    const { manifest, encode, session, Tensor } = model;
    const ids = encode(formatPrecisionModelInput(request.triple, manifest), manifest.maxTokens);
    const shape = [1, ids.length];
    const output = await session.run({
      input_ids: new Tensor("int64", BigInt64Array.from(ids, BigInt), shape),
      attention_mask: new Tensor("int64", new BigInt64Array(ids.length).fill(1n), shape),
    });
    const logit = Number(output["logit"]?.data[0]);
    if (!Number.isFinite(logit)) return { id: request.id, failed: "inference" };
    return {
      id: request.id,
      logit,
      cutoff: manifest.cutoff,
      version: manifest.version,
      // Only the packaged-build measurement reads this.
      peakRssKb: process.resourceUsage().maxRSS,
    };
  } catch {
    return { id: request.id, failed: "inference" };
  }
}

if (process.send !== undefined) {
  try {
    NodeOS.setPriority(NodeOS.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // Priority is a courtesy; a sandbox may refuse it.
  }
  // `process.exit` with a live onnxruntime session aborts, which macOS reports as a crash.
  process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
  process.on("message", (request: PrecisionModelRequest) => {
    void answer(request).then((reply) => {
      if (process.connected) process.send!(reply);
    });
  });
}
