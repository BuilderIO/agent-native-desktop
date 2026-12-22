// Runs the packaged classifier worker under the packaged app's own binary and reports
// speed and memory. Usage: ELECTRON_RUN_AS_NODE=1 <app binary> this.mjs <server dist>
// oxlint-disable t3code/no-global-process-runtime -- A standalone CI script.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

// onnxruntime-node has no Intel Mac library, so the app keeps its linear classifier there.
if (process.platform === "darwin" && process.arch === "x64") {
  console.log("No onnxruntime-node for Intel Macs; nothing to measure.");
  process.exit(0);
}
const dist = process.argv[2];
// Loading it proves the native library survived packaging, signing and notarization.
NodeModule.createRequire(NodePath.join(dist, "bin.mjs"))("onnxruntime-node");
console.log(`Loaded onnxruntime-node on ${process.platform}-${process.arch}`);
const directory = NodePath.join(dist, "precision-model");
if (!NodeFS.existsSync(NodePath.join(directory, "manifest.json"))) {
  console.log("No model bundled; nothing to measure.");
  process.exit(0);
}

const words = "the save button still shows red instead of blue please fix the header ".repeat(40);
const sized = (request, reply, followUp) => [
  words.slice(0, request),
  words.slice(0, reply),
  words.slice(0, followUp),
];
const child = NodeChildProcess.spawn(
  process.execPath,
  [NodePath.join(dist, "precision-model-worker.mjs")],
  {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    serialization: "advanced",
  },
);
let id = 0;
const ask = (triple) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The worker did not answer.")), 60_000);
    child.once("message", (reply) => {
      clearTimeout(timer);
      if (reply.failed) reject(new Error(`The worker failed: ${reply.failed}`));
      else resolve(reply);
    });
    child.send({ id: ++id, directory, triple });
  });

async function time(triple) {
  const times = [];
  let last;
  for (let run = 0; run < 25; run++) {
    const before = performance.now();
    last = await ask(triple);
    times.push(performance.now() - before);
  }
  times.sort((a, b) => a - b);
  return { median: Math.round(times[12]), worst: Math.round(times[24]), last };
}

const before = performance.now();
await ask(sized(500, 600, 1200));
const load = Math.round(performance.now() - before);
const long = await time(sized(500, 600, 1200));
const short = await time(sized(100, 150, 150));
let size = 0;
let compressed = 0;
for (const file of NodeFS.readdirSync(directory)) {
  const bytes = NodeFS.readFileSync(NodePath.join(directory, file));
  size += bytes.byteLength;
  compressed += NodeZlib.deflateSync(bytes, { level: 9 }).byteLength;
}
console.log(
  `CLASSIFIER ${process.platform}-${process.arch} ${NodeOS.cpus()[0].model}: ` +
    `first answer with load ${load}ms; 384 tokens median ${long.median}ms worst ${long.worst}ms; ` +
    `~100 tokens median ${short.median}ms worst ${short.worst}ms; ` +
    `worker peak RSS ${Math.round(short.last.peakRssKb / 1024)}MB; files ${(size / 1048576).toFixed(1)}MB, ${(compressed / 1048576).toFixed(1)}MB compressed`,
);
child.disconnect();
