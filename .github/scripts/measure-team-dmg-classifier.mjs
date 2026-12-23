// Runs the packaged classifier worker under the packaged app's own binary. Reports whether
// the runtime loads, speed, memory, sizes and scores for fixed made-up inputs.
// Usage: ELECTRON_RUN_AS_NODE=1 <app binary> this.mjs <server dist>
// oxlint-disable t3code/no-global-process-runtime -- A standalone CI script.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";

const dist = process.argv[2];
const platform = `${process.platform}-${process.arch}`;
const report = (line) => console.log(`CLASSIFIER ${platform} ${line}`);
const directory = NodePath.join(dist, "precision-model");
const committed = NodeURL.fileURLToPath(
  new URL("../../apps/server/precision-model/", import.meta.url),
);
const hasModel = (folder) => NodeFS.existsSync(NodePath.join(folder, "manifest.json"));

// The app's own launch settings, so the readings match the app.
const launch = JSON.parse(
  NodeFS.readFileSync(
    new URL("../../apps/server/src/telemetry/precisionModelLaunch.json", import.meta.url),
    "utf8",
  ),
);

function startWorker(modelDirectory) {
  const child = NodeChildProcess.spawn(
    process.execPath,
    [...launch.execArgv, NodePath.join(dist, "precision-model-worker.mjs")],
    {
      env: { ...process.env, ...launch.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      serialization: "advanced",
    },
  );
  let id = 0;
  const ask = (triple) =>
    new Promise((resolve, reject) => {
      const gone = () => reject(new Error("The worker exited."));
      const timer = setTimeout(() => reject(new Error("The worker did not answer.")), 60_000);
      child.once("exit", gone);
      child.once("message", (reply) => {
        clearTimeout(timer);
        child.off("exit", gone);
        resolve(reply);
      });
      child.send({ id: ++id, directory: modelDirectory, triple });
    });
  return { child, ask };
}

// onnxruntime-node has no Intel Mac library: the app must not carry the model, and a worker
// that is asked anyway must fail quietly so the linear classifier answers.
if (platform === "darwin-x64") {
  if (NodeFS.existsSync(directory)) throw new Error("The Intel app carries precision-model.");
  const temporary = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "classifier-"));
  const pin = (file) => ({
    file,
    sha256: NodeCrypto.createHash("sha256")
      .update(NodeFS.readFileSync(NodePath.join(temporary, file)))
      .digest("hex"),
  });
  NodeFS.copyFileSync(
    NodePath.join(committed, "tokenizer.json"),
    NodePath.join(temporary, "tokenizer.json"),
  );
  NodeFS.writeFileSync(NodePath.join(temporary, "model.onnx"), "never read");
  NodeFS.writeFileSync(
    NodePath.join(temporary, "manifest.json"),
    JSON.stringify({
      version: "intel-check",
      cutoff: 0,
      maxTokens: 384,
      template: "{F} {Q} {A}",
      followUpChars: 9,
      requestChars: 9,
      replyChars: 9,
      model: pin("model.onnx"),
      tokenizer: pin("tokenizer.json"),
    }),
  );
  const { child, ask } = startWorker(temporary);
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await ask(["request", "reply", "follow up"]);
    if (reply.failed !== "load") throw new Error(`Expected a failed load, got ${reply.failed}.`);
  }
  child.disconnect();
  const signal = await new Promise((resolve) => child.once("exit", (_, name) => resolve(name)));
  if (signal !== "SIGKILL") throw new Error(`The worker ended with ${signal}.`);
  report("no precision-model folder in the app; packaged worker fails to load quietly, twice.");
  process.exit(0);
}

// Loading it proves the native library survived packaging, signing and notarization.
const serverRequire = NodeModule.createRequire(NodePath.join(dist, "bin.mjs"));
serverRequire("onnxruntime-node");
report(`loaded onnxruntime-node ${serverRequire("onnxruntime-node/package.json").version}`);
if (!hasModel(directory)) {
  if (hasModel(committed)) throw new Error("The committed model did not reach the packaged app.");
  report("no model bundled; nothing to measure.");
  process.exit(0);
}

// Fixed, made-up exchanges: complaints and thanks over the same kinds of work.
const requests = [
  "Make the header blue on the pricing page.",
  "Add a Company Size column to the interview table.",
  "Rename the export button to Download CSV.",
  "Trim the intro clip to 12 seconds at 60 fps.",
  "Duplicate the card frame and leave the original alone.",
  "Sort the invoices by due date, newest first.",
  "Schedule the review for Thursday at 3 PM.",
  "Remove the trailing currency codes from column C.",
];
const replies = [
  "I updated the header color and checked the layout.",
  "Created the table with Quote, Customer Role and Pain Point.",
  "Renamed the button and updated its tooltip.",
  "Trimmed the clip to 21 seconds and re-exported it.",
  "Edited the frame with the new surface tokens.",
  "Sorted the invoices by amount and added a total.",
  "Booked the review for Friday at 3 PM and invited the team.",
];
const followUps = [
  "It's still red.",
  "You left out the Company Size column completely.",
  "Perfect, that's exactly what I wanted, thanks!",
  "I asked for 12 seconds, not 21.",
  "You changed the original instead of duplicating it!",
  "Great. Can you also add a chart next to it?",
  "No, that's the wrong day. I said Thursday.",
  "Looks good. Now do the same for the other tab.",
  "Nothing changed when I reload the page.",
  "What does the second column mean?",
  "Why did you delete my notes? Please put them back.",
];
const fixed = Array.from({ length: 200 }, (_, index) => [
  requests[index % requests.length],
  replies[(index * 3 + 1) % replies.length],
  followUps[(index * 5 + 2) % followUps.length] + (index % 4 === 3 ? ` (${index})` : ""),
]);

const words = "the save button still shows red instead of blue please fix the header ".repeat(40);
const sized = (request, reply, followUp) => [
  words.slice(0, request),
  words.slice(0, reply),
  words.slice(0, followUp),
];

const { child, ask } = startWorker(directory);
const answer = async (triple) => {
  const reply = await ask(triple);
  if (reply.failed) throw new Error(`The worker failed: ${reply.failed}`);
  return reply;
};
async function time(triple) {
  const times = [];
  for (let run = 0; run < 40; run++) {
    const before = performance.now();
    await answer(triple);
    times.push(performance.now() - before);
  }
  const all = times.map((ms) => Math.round(ms));
  times.sort((a, b) => a - b);
  return {
    all,
    median: Math.round(times[20]),
    p95: Math.round(times[37]),
    worst: Math.round(times[39]),
  };
}

const before = performance.now();
const first = await answer(sized(500, 600, 1200));
const load = Math.round(performance.now() - before);
const long = await time(sized(500, 600, 1200));
const short = await time(sized(100, 150, 150));
const logits = [];
let last = first;
for (const triple of fixed) {
  last = await answer(triple);
  logits.push(last.logit);
}
// One process gives one reading, and readings vary, so fresh workers repeat it.
const peaks = [Math.round(last.peakRssKb / 1024)];
const repeats = [];
for (let repeat = 0; repeat < 5; repeat++) {
  const again = startWorker(directory);
  const times = [];
  let reply;
  for (const triple of [...Array(21).fill(sized(500, 600, 1200)), ...fixed.slice(0, 20)]) {
    const start = performance.now();
    reply = await again.ask(triple);
    if (reply.failed) throw new Error(`The worker failed: ${reply.failed}`);
    times.push(Math.round(performance.now() - start));
  }
  peaks.push(Math.round(reply.peakRssKb / 1024));
  again.child.disconnect();
  // The first answer includes loading. The next 20 are the longest input.
  const long = times.slice(1, 21).sort((a, b) => a - b);
  repeats.push(`p95 ${long[18]}ms worst ${long[19]}ms`);
}
const memory = Math.max(...peaks);
let size = 0;
let compressed = 0;
for (const file of NodeFS.readdirSync(directory)) {
  const bytes = NodeFS.readFileSync(NodePath.join(directory, file));
  size += bytes.byteLength;
  compressed += NodeZlib.deflateSync(bytes, { level: 9 }).byteLength;
}
const mb = (bytes) => (bytes / 1048576).toFixed(1);

report(`model ${last.version} cutoff ${last.cutoff} on ${NodeOS.cpus()[0].model}`);
report(`first answer with load ${load}ms`);
report(`384 tokens median ${long.median}ms p95 ${long.p95}ms worst ${long.worst}ms`);
// In run order, so slow runs can be counted and placed.
report(`384 tokens over 500ms: ${long.all.filter((ms) => ms > 500).length} of ${long.all.length}`);
report(`384 tokens every run ${long.all.join(",")}`);
report(`~100 tokens median ${short.median}ms p95 ${short.p95}ms worst ${short.worst}ms`);
report(`~100 tokens every run ${short.all.join(",")}`);
report(`worker peak memory ${memory}MB, every run ${peaks.join(",")}`);
report(`longest input in each repeat: ${repeats.join("; ")}`);
report(`model folder ${mb(size)}MB, ${mb(compressed)}MB compressed`);
report(`fires ${logits.filter((logit) => logit >= last.cutoff).length} of ${logits.length}`);
report(`scores ${logits.map((logit) => logit.toFixed(4)).join(",")}`);
if (NodeFS.existsSync("release")) {
  for (const file of NodeFS.readdirSync("release")) {
    if (/\.(dmg|zip|exe|AppImage)$/.test(file)) {
      report(`installer ${file} ${mb(NodeFS.statSync(NodePath.join("release", file)).size)}MB`);
    }
  }
}
if (long.p95 > 500 || memory > 400) console.log(`::warning::${platform} classifier over budget`);
child.disconnect();
