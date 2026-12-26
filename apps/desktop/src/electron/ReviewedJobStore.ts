// oxlint-disable effecttsgo/node-builtin-import -- Bounded reads and atomic replacement in the private launcher directory.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import { ReviewedFailure } from "@t3tools/contracts/reviewedMods";
import { directory, readJson } from "./SourceModStore.ts";
import { withLocalModWork } from "./LocalModActivity.ts";

const identifier = Schema.NonEmptyString.check(Schema.isMaxLength(128));
export const ReviewedDiagnosisThread = Schema.Struct({
  environmentId: identifier,
  threadId: identifier,
});
export type ReviewedDiagnosisThread = typeof ReviewedDiagnosisThread.Type;

// Editor cards keep the same id across older installed versions. Pin both
// sides of the Update without putting source text in the recovery journal.
export function updateRevision(patch: string, replacement: string) {
  return NodeCrypto.hash("sha256", JSON.stringify([patch, replacement]));
}

const snapshot = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    attemptId: Schema.optionalKey(Schema.String),
    phase: Schema.Literals(["waiting", "preparing", "building", "failed"]),
    failure: Schema.optionalKey(ReviewedFailure),
    replacementId: Schema.optionalKey(Schema.String),
    update: Schema.optionalKey(Schema.Struct({ appId: Schema.String, revision: Schema.String })),
    diagnosis: Schema.optionalKey(
      Schema.Union([Schema.Literal("pending"), ReviewedDiagnosisThread]),
    ),
  }),
);
export type ReviewedJobs = typeof snapshot.Type;
const limit = 128 * 1024;

export function createReviewedJobStore(root: string) {
  const file = NodePath.join(root, "reviewed-jobs-v1.json");
  let tail = Promise.resolve();
  let last = "[]";
  async function write(text: string) {
    await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
    await directory(root);
    if (text === "[]") return NodeFSP.rm(file, { force: true });
    if (Buffer.byteLength(text) > limit) throw new Error("Too many pending mods.");
    const temp = file + "." + NodeCrypto.randomUUID();
    try {
      await NodeFSP.writeFile(temp, text, { flag: "wx", mode: 0o600 });
      await NodeFSP.rename(temp, file);
    } finally {
      await NodeFSP.rm(temp, { force: true });
    }
  }
  return {
    drain: () => tail,
    async read(): Promise<ReviewedJobs> {
      await tail;
      try {
        await directory(root);
        const rows = Schema.decodeUnknownSync(snapshot)(await readJson(file, limit));
        last = JSON.stringify(rows);
        return rows;
      } catch {
        return [];
      }
    },
    save(rows: ReviewedJobs) {
      const text = JSON.stringify(rows);
      if (text === last) return tail;
      last = text;
      // A full or unavailable disk must never turn a committed edition into a failed install.
      tail = withLocalModWork(() => tail.then(() => write(text))).catch(() => {
        if (last === text) last = "";
      });
      return tail;
    },
  };
}
