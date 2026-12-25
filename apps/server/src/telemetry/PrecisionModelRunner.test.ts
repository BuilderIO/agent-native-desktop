// oxlint-disable effecttsgo/node-builtin-import -- Fixtures pin real bytes by digest.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import * as PrecisionModelRunner from "./PrecisionModelRunner.ts";
import { encodePrecisionModelInput } from "./PrecisionModelInput.ts";

// logit = sum(input_ids * attention_mask): 265 bytes standing in for a classifier.
const TINY_MODEL = Buffer.from(
  "CAg6gAIKKAoJaW5wdXRfaWRzCg5hdHRlbnRpb25fbWFzaxIGbWFza2VkIgNNdWwKMgoGbWFza2VkCgRheGVzEgZzdW1tZWQiCVJlZHVjZVN1bSoPCghrZWVwZGltcxgAoAECCiAKBnN1bW1lZBIFbG9naXQiBENhc3QqCQoCdG8YAaABAhIBZyoMCAEQBzgBQgRheGVzWiYKCWlucHV0X2lkcxIZChcIBxITCgcSBWJhdGNoCggSBnRva2Vuc1orCg5hdHRlbnRpb25fbWFzaxIZChcIBxITCgcSBWJhdGNoCggSBnRva2Vuc2IYCgVsb2dpdBIPCg0IARIJCgcSBWJhdGNoQgIQEQ==",
  "base64",
);

const TRIPLE = ["Make the header blue.", "I changed the header.", "It is still red."] as const;

const pin = (file: string, bytes: Uint8Array) => ({
  file,
  size: bytes.byteLength,
  sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
});

const modelFolder = Effect.fn(function* (
  overrides: Readonly<Record<string, unknown>> = {},
  installedModel: Uint8Array = TINY_MODEL,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped();
  const tokenizer = yield* fs.readFile(
    yield* path.fromFileUrl(new URL("../../precision-model/tokenizer.json", import.meta.url)),
  );
  yield* fs.writeFile(path.join(directory, "model.onnx"), installedModel);
  yield* fs.writeFile(path.join(directory, "tokenizer.json"), tokenizer);
  yield* fs.writeFileString(
    path.join(directory, "manifest.json"),
    JSON.stringify({
      version: "test-v1",
      cutoff: 0,
      maxTokens: 320,
      followUpTokens: 160,
      requestTokens: 56,
      followUpChars: 1200,
      requestChars: 500,
      replyChars: 600,
      model: pin("model.onnx", TINY_MODEL),
      tokenizer: pin("tokenizer.json", tokenizer),
      ...overrides,
    }),
  );
  return directory;
});

const scoreWith = (options: PrecisionModelRunner.PrecisionModelOptions) =>
  PrecisionModelRunner.make(options).pipe(Effect.flatMap((model) => model.score(TRIPLE)));

// Real child processes, so real time.
describe("PrecisionModelRunner", () => {
  it.live("scores in a child process, and the manifest decides version and cutoff", () =>
    Effect.gen(function* () {
      const first = yield* scoreWith({ directory: yield* modelFolder() });
      expect(first).toEqual({ fired: true, version: "test-v1" });
      const swapped = yield* scoreWith({
        directory: yield* modelFolder({ version: "test-v2", cutoff: 1e12 }),
      });
      expect(swapped).toEqual({ fired: false, version: "test-v2" });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("answers nothing for a missing, corrupt or mismatched model", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const corrupt = new Uint8Array([1, 2, 3]);
      const directories = [
        yield* fs.makeTempDirectoryScoped(),
        yield* modelFolder({}, corrupt),
        yield* modelFolder({ model: pin("model.onnx", corrupt) }, corrupt),
        yield* modelFolder({ tokenizer: pin("tokenizer.json", corrupt) }),
      ];
      for (const directory of directories) {
        expect(yield* scoreWith({ directory })).toBeNull();
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("never loads a working model whose hash is not the pinned one", () =>
    Effect.gen(function* () {
      const file = { ...pin("model.onnx", TINY_MODEL), sha256: "0".repeat(64) };
      expect(yield* scoreWith({ directory: yield* modelFolder({ model: file }) })).toBeNull();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("stops the process when it has been idle, and starts it again when needed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* modelFolder();
      const started = path.join(directory, "started");
      const workerPath = path.join(directory, "worker.mjs");
      yield* fs.writeFileString(
        workerPath,
        `import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(started)}, process.pid + " ");
process.on("message", ({ id }) => process.send({ id, logit: 1, cutoff: 0, version: "v" }));
`,
      );
      const model = yield* PrecisionModelRunner.make({ directory, workerPath, idle: "300 millis" });
      const pids = Effect.map(fs.readFileString(started), (text) => text.trim().split(" "));
      const running = (pid: string) => {
        try {
          return process.kill(Number(pid), 0);
        } catch {
          return false;
        }
      };
      yield* model.score(TRIPLE);
      yield* model.score(TRIPLE);
      const [first, ...others] = yield* pids;
      expect(others).toEqual([]);
      expect(running(first!)).toBe(true);
      yield* Effect.sync(() => running(first!)).pipe(
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Another process ending sends this one no event.
        Effect.repeat({ while: (alive) => alive, schedule: Schedule.spaced("50 millis") }),
        Effect.timeout("10 seconds"),
      );
      expect(yield* model.score(TRIPLE)).toEqual({ fired: true, version: "v" });
      expect((yield* pids).length).toBe(2);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("leaves without crashing when the server goes away", () =>
    Effect.gen(function* () {
      const directory = yield* modelFolder();
      const worker = NodeChildProcess.spawn(
        process.execPath,
        [
          "--experimental-strip-types",
          NodeURL.fileURLToPath(new URL("../precision-model-worker.ts", import.meta.url)),
        ],
        { stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced" },
      );
      const exit = yield* Effect.callback<NodeJS.Signals | number | null>((resume) => {
        worker.once("message", () => worker.disconnect());
        worker.once("exit", (code, signal) => resume(Effect.succeed(signal ?? code)));
        worker.send({ id: 1, directory, triple: TRIPLE });
      });
      // Exiting through the native destructors would report SIGABRT here.
      // Windows reports a terminated process by exit code.
      expect(exit).toBe((yield* HostProcess.Platform) === "win32" ? 1 : "SIGKILL");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("survives a worker that crashes or hangs, and stops starting it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* modelFolder();
      const starts = path.join(directory, "starts");
      for (const [name, body] of [
        ["crash", "process.exit(1)"],
        ["hang", "process.on('message', () => {})"],
      ] as const) {
        const workerPath = path.join(directory, `${name}.mjs`);
        yield* fs.writeFileString(
          workerPath,
          `import fs from "node:fs";\nfs.appendFileSync(${JSON.stringify(starts)}, ".");\n${body};\n`,
        );
        yield* fs.writeFileString(starts, "");
        const model = yield* PrecisionModelRunner.make({
          directory,
          workerPath,
          timeout: "500 millis",
        });
        for (let call = 0; call < 5; call++) expect(yield* model.score(TRIPLE)).toBeNull();
        expect((yield* fs.readFileString(starts)).length).toBeLessThanOrEqual(3);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("precision model input", () => {
  it("slices by code point before collapsing Python whitespace, and leaves braces alone", () => {
    const parts: Array<string> = [];
    const tokenizer = {
      encode: (text: string) => {
        parts.push(text);
        return [7];
      },
      open: 1,
      close: 2,
    };
    const limits = {
      maxTokens: 320,
      followUpTokens: 160,
      requestTokens: 56,
      followUpChars: 5,
      requestChars: 3,
      replyChars: 3,
    };
    expect(
      encodePrecisionModelInput(
        [
          "\u0085a\u001cbcd",
          "xyz\u{1f600}\u{1f600} ",
          "\u{1f44d}\u{1f44d}\n\t\u{1f44d}\u{1f44d}ignored",
        ],
        limits,
        tokenizer,
      ),
    ).toEqual([1, 7, 7, 7, 7, 2]);
    expect(parts).toEqual([
      "Follow-up: \u{1f44d}\u{1f44d} \u{1f44d}",
      "Request: a",
      "Reply:",
      "\u{1f600}\u{1f600}",
    ]);
    parts.length = 0;
    encodePrecisionModelInput(["{A}", "r", "{Q}"], limits, tokenizer);
    expect(parts).toEqual(["Follow-up: {Q}", "Request: {A}", "Reply:", "r"]);
  });
});
